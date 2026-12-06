import { normalizeEmi } from "../../shared/emiSchedule.js";
import { randomUUID } from "crypto";
import mongoose from "mongoose";
import Customer from "../models/Customer.js";
import Invoice from "../models/Invoice.js";
import InvoiceItem from "../models/InvoiceItem.js";
import Shop from "../models/Shop.js";
import ServicePlan from "../models/ServicePlan.js";
import ServiceSchedule from "../models/ServiceSchedule.js";
import { sendWhatsappMessageViaMSG91 } from "../config/msg91.js";
import { InvoiceDocumentService } from "../services/invoiceDocumentService.js";
import InvoiceCounter from "../models/InvoiceCounter.js";
import InventoryItem from "../models/InventoryItem.js";
import InventoryAuditLog from "../models/InventoryAuditLog.js";
import Dealer from "../models/Dealer.js";
import {
  buildInvoiceNumberPreview,
  calculateInvoiceTotals,
} from "../../shared/invoiceMath.js";
import { validateInvoicePayload } from "../utils/invoiceValidation.js";
import { schedulePdfAndWhatsappRetry, tempPdfRetryStore } from "../services/invoicePdfRetryService.js";
import { PaymentService } from "../services/paymentService.js";
import { PaymentReminderService } from "../services/paymentReminderService.js";

const getNextInvoiceSequence = async (shopId, datePart, session) => {
  const counter = await InvoiceCounter.findOneAndUpdate(
    { shop_id: shopId, date: datePart },
    { $inc: { sequence: 1 } },
    {
      new: true,
      upsert: true,
      session,
    },
  );

  return counter.sequence;
};

/**
 * Robustly generates a guaranteed-unique, sequential invoice number for a shop.
 * Automatically synchronizes with existing database records to prevent any duplicate key errors (E11000).
 */
const generateAuthoritativeInvoiceNumber = async (shopId, invoiceDate = new Date(), session) => {
  const dateObj = invoiceDate instanceof Date ? invoiceDate : new Date(invoiceDate);
  const { datePart } = buildInvoiceNumberPreview({ date: dateObj });

  // 1. Inspect existing active invoices for this shop + datePart
  const existingInvoices = await Invoice.find({
    shop_id: shopId,
    invoice_number: new RegExp(`^INV-${datePart}-\\d+$`),
    deleted_at: null,
  })
    .select("invoice_number")
    .session(session);

  let maxExistingSeq = 0;
  for (const inv of existingInvoices) {
    if (inv.invoice_number) {
      const match = inv.invoice_number.match(/-(\d+)$/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (!isNaN(num) && num > maxExistingSeq) {
          maxExistingSeq = num;
        }
      }
    }
  }

  // 2. Fast-forward InvoiceCounter if it lags behind existing records
  if (maxExistingSeq > 0) {
    await InvoiceCounter.findOneAndUpdate(
      { shop_id: shopId, date: datePart },
      { $max: { sequence: maxExistingSeq } },
      { upsert: true, new: true, session },
    );
  }

  // 3. Atomically increment and ensure candidate invoice number is unique
  let candidateNumber = "";
  let isUnique = false;
  let attempts = 0;
  const maxAttempts = 15;

  while (!isUnique && attempts < maxAttempts) {
    attempts++;
    const sequence = await getNextInvoiceSequence(shopId, datePart, session);
    candidateNumber = buildInvoiceNumberPreview({
      date: dateObj,
      sequence,
    }).invoice_number;

    const collision = await Invoice.findOne({
      shop_id: shopId,
      invoice_number: candidateNumber,
      deleted_at: null,
    }).session(session);

    if (!collision) {
      isUnique = true;
    }
  }

  if (!isUnique) {
    const fallbackSeq = Date.now().toString().slice(-4);
    candidateNumber = `INV-${datePart}-${fallbackSeq}`;
  }

  return candidateNumber;
};

// Temporary in-memory store for PDF buffers used during WhatsApp delivery.
// Meta/MSG91 fetches the URL we provide; serving from our own backend avoids
// Cloudinary CDN propagation race (error 131053). Tokens are single-use,
// expire in 5 minutes, and are keyed by a cryptographically random UUID.
const tempPdfStore = new Map();
const invoiceDocumentService = new InvoiceDocumentService();

export default class InvoiceController {
  /**
   * Create a new invoice with customer and product tracking
   */
  async createInvoice(req, res) {
    const session = await mongoose.startSession();

    try {
      await session.startTransaction();

      const { customer, invoice, invoice_items } = req.body;
      const { user } = req; // From authentication middleware

      // (debug logs removed)

      const validation = validateInvoicePayload({
        customer,
        invoice,
        invoice_items,
      });

      if (!validation.isValid) {
        return res.status(400).json({
          success: false,
          message: validation.errors[0],
          errors: validation.errors,
        });
      }

      // Get user's shop
      const shop = await Shop.findById(user.shopId).session(session);
      if (!shop || shop.deleted_at) {
        return res.status(404).json({
          success: false,
          message: "Shop not found",
        });
      }

      // Step 1: Check if customer exists by WhatsApp number, if not create new customer
      let existingCustomer = await Customer.findOne({
        whatsapp_number: customer.whatsapp_number,
        shop_id: user.shopId,
        deleted_at: null,
      }).session(session);

      let customerId;

      if (existingCustomer) {
        // Update existing customer with any new information
        if (customer.first_name !== undefined) existingCustomer.first_name = customer.first_name;
        if (customer.last_name !== undefined) existingCustomer.last_name = customer.last_name;
        if (customer.full_name) existingCustomer.full_name = customer.full_name;
        existingCustomer.email = customer.email || existingCustomer.email;
        existingCustomer.alternate_phone =
          customer.alternate_phone || existingCustomer.alternate_phone;
        existingCustomer.address = {
          ...existingCustomer.address,
          ...customer.address,
        };
        existingCustomer.gst_number =
          customer.gst_number || existingCustomer.gst_number;
        existingCustomer.customer_type =
          customer.customer_type || existingCustomer.customer_type;
        existingCustomer.notes = customer.notes || existingCustomer.notes;

        await existingCustomer.save({ session });
        customerId = existingCustomer._id;
      } else {
        // Create new customer
        const newCustomer = new Customer({
          first_name: customer.first_name,
          last_name: customer.last_name,
          full_name: customer.full_name,
          whatsapp_number: customer.whatsapp_number,
          email: customer.email,
          alternate_phone: customer.alternate_phone,
          address: {
            line1: customer.address?.line1 || "",
            line2: customer.address?.line2 || "",
            city: customer.address?.city || "",
            state: customer.address?.state || "",
            pincode: customer.address?.pincode || "",
          },
          date_of_birth: customer.date_of_birth,
          gst_number: customer.gst_number,
          customer_type: customer.customer_type || "RETAIL",
          preferred_language: customer.preferred_language || "ENGLISH",
          notes: customer.notes,
          shop_id: user.shopId,
        });

        await newCustomer.save({ session });
        customerId = newCustomer._id;
      }

      // Step 2: Validate serial numbers are unique (for PRODUCT items)
      for (const item of invoice_items) {
        const itemType = String(item.item_type || "PRODUCT").toUpperCase();
        const isNoSerial = Boolean(
          item.has_no_serial ||
            (item.serial_number &&
              String(item.serial_number).trim().toUpperCase().startsWith("NS-")),
        );

        if (itemType === "PRODUCT" && item.serial_number && !isNoSerial) {
          const existingItem = await InvoiceItem.findOne({
            serial_number: item.serial_number.toUpperCase(),
            shop_id: user.shopId,
            deleted_at: null,
            item_type: "PRODUCT",
          }).session(session);

          if (existingItem) {
            throw new Error(`Serial number ${item.serial_number} already exists`);
          }
        }
      }

      // Step 3: Automatically generate authoritative, collision-free invoice number on backend
      const invoiceDate = invoice.invoice_date
        ? new Date(invoice.invoice_date)
        : new Date();
      const invoiceNumber = await generateAuthoritativeInvoiceNumber(
        user.shopId,
        invoiceDate,
        session,
      );

      // Step 4: Calculate totals
      const totals = calculateInvoiceTotals({
        invoice,
        items: invoice_items,
      });
      const discount = totals.discount;
      const oldItemExchangePrice = totals.old_item_exchange_price;
      const subtotal = totals.subtotal;
      const tax = totals.tax;
      const totalAmount = totals.total_amount;
      let amountPaid = totals.amount_paid;
      let amountDue = totals.amount_due;
      const derivedPaymentStatus = totals.payment_status;
      const dueDateToStore =
        derivedPaymentStatus === "PAID" ? null : invoice.due_date || null;

      // Step 5: Separate products and services
      const rawItems = Array.isArray(invoice_items) ? invoice_items : [];
      const serviceItems = rawItems.filter(
        (item) => String(item.item_type || "").toUpperCase() === "SERVICE",
      );
      const productItems = rawItems.filter(
        (item) => String(item.item_type || "PRODUCT").toUpperCase() !== "SERVICE",
      );

      const embeddedServices = serviceItems.map((s) => ({
        product_name: s.product_name || "Service",
        service_category: s.service_category || "REPAIR",
        selling_price: Number(s.selling_price ?? s.price ?? 0),
        cost_price: Number(s.cost_price || 0),
        quantity: Number(s.quantity || 1),
        notes: s.notes || "",
        product_images:
          s.product_images && s.product_images.length > 0
            ? s.product_images
            : s.product_image_url
            ? [s.product_image_url]
            : [],
      }));

      // Step 4b: Handle customer advance wallet deduction if requested
      let advanceDeducted = 0;
      let finalAmountPaid = amountPaid;
      let finalAmountDue = amountDue;
      let finalPaymentStatus = derivedPaymentStatus;
      let finalPaymentMode = invoice.payment_mode || "CASH";
      let finalDueDate = dueDateToStore;
      const initialPayments = [];

      const shouldDeductAdvance =
        Boolean(invoice.use_advance_wallet) ||
        Boolean(req.body.use_advance_wallet) ||
        Number(invoice.advance_amount_used || 0) > 0;

      const customerDoc = await Customer.findOne({
        _id: customerId,
        shop_id: user.shopId,
        deleted_at: null,
      }).session(session);

      if (
        shouldDeductAdvance &&
        customerDoc &&
        Number(customerDoc.advance_balance || 0) > 0
      ) {
        const availableAdv = Number(customerDoc.advance_balance || 0);
        const requestedAdv =
          Number(invoice.advance_amount_used) > 0
            ? Number(invoice.advance_amount_used)
            : availableAdv;
        advanceDeducted = Math.min(availableAdv, requestedAdv, totalAmount);

        if (advanceDeducted > 0) {
          customerDoc.advance_balance = Math.max(
            0,
            Number((availableAdv - advanceDeducted).toFixed(2)),
          );
          customerDoc.advance_history = customerDoc.advance_history || [];
          customerDoc.advance_history.push({
            amount: advanceDeducted,
            type: "DEBIT",
            payment_method: "ADVANCE_WALLET",
            payment_date: invoiceDate,
            notes: `Applied to invoice #${invoiceNumber}`,
            recorded_by: user.userId,
          });
          await customerDoc.save({ session });

          initialPayments.push({
            amount: advanceDeducted,
            payment_method: "ADVANCE_WALLET",
            payment_date: invoiceDate,
            notes: "Deducted from customer advance wallet balance",
            recorded_by: user.userId,
          });

          if (advanceDeducted >= totalAmount) {
            finalAmountPaid = totalAmount;
            finalAmountDue = 0;
            finalPaymentStatus = "PAID";
            finalPaymentMode = "ADVANCE_WALLET";
            finalDueDate = null;
          } else {
            // Check if counter payment was also provided
            const counterPayment = Math.max(
              0,
              Number(invoice.amount_paid || 0) - advanceDeducted,
            );
            if (counterPayment > 0) {
              initialPayments.push({
                amount: counterPayment,
                payment_method: invoice.payment_mode || "CASH",
                payment_date: invoiceDate,
                notes: `Counter payment on invoice creation (${invoice.payment_mode || "CASH"})`,
                recorded_by: user.userId,
              });
            }

            finalAmountPaid = Math.min(
              totalAmount,
              advanceDeducted + counterPayment,
            );
            finalAmountDue = Math.max(0, totalAmount - finalAmountPaid);
            finalPaymentStatus = finalAmountDue === 0 ? "PAID" : "PARTIAL";
            finalPaymentMode =
              advanceDeducted >= totalAmount
                ? "ADVANCE_WALLET"
                : counterPayment > 0
                ? invoice.payment_mode || "MIXED"
                : "ADVANCE_WALLET";
            finalDueDate =
              finalPaymentStatus === "PAID" ? null : invoice.due_date || null;
          }
        }
      } else if (finalAmountPaid > 0) {
        initialPayments.push({
          amount: finalAmountPaid,
          payment_method: finalPaymentMode,
          payment_date: invoiceDate,
          notes: `Payment on invoice creation (${finalPaymentMode})`,
          recorded_by: user.userId,
        });
      }

      const shouldSendWhatsApp =
        invoice.send_whatsapp !== false &&
        invoice.send_whatsapp !== "false" &&
        req.body.send_whatsapp !== false &&
        req.body.send_whatsapp !== "false";

      // Step 5: Create invoice
      const newInvoice = new Invoice({
        invoice_number: invoiceNumber,
        customer_id: customerId,
        shop_id: user.shopId,
        invoice_date: invoice.invoice_date || new Date(),
        payment_status: finalPaymentStatus,
        payment_mode: finalPaymentMode,
        emi: normalizeEmi(invoice),
        subtotal,
        discount,
        old_item_exchange_price: oldItemExchangePrice,
        excess_exchange_credit: totals.excess_exchange_credit || 0,
        advance_amount_used: advanceDeducted,
        tax,
        total_amount: totalAmount,
        amount_paid: finalAmountPaid,
        amount_due: finalAmountDue,
        due_date: finalDueDate,
        created_by: user.userId,
        notes: invoice.notes,
        services: embeddedServices,
        payments: initialPayments,
        send_whatsapp: shouldSendWhatsApp,
      });

      await newInvoice.save({ session });

      // Step 6: Create invoice items (strictly for PRODUCT items)
      const createdInvoiceItems = [];

      for (const item of productItems) {
        const itemType = "PRODUCT";

        // Calculate warranty end date
        const warrantyStartDate = item.warranty_start_date
          ? new Date(item.warranty_start_date)
          : null;
        let warrantyEndDate = item.warranty_end_date
          ? new Date(item.warranty_end_date)
          : null;

        if (
          !warrantyEndDate &&
          warrantyStartDate &&
          Number(item.warranty_duration_months || 0) > 0
        ) {
          warrantyEndDate = new Date(warrantyStartDate);
          warrantyEndDate.setMonth(
            warrantyEndDate.getMonth() +
              parseInt(item.warranty_duration_months),
          );
        }

        // Pro warranty if provided
        let proWarrantyEndDate = null;
        if (item.pro_warranty_duration_months && warrantyStartDate) {
          proWarrantyEndDate = new Date(warrantyStartDate);
          proWarrantyEndDate.setMonth(
            proWarrantyEndDate.getMonth() + item.pro_warranty_duration_months,
          );
        }

        const isBattery =
          item.product_category === "BATTERY" &&
          item.battery_type &&
          ["INVERTER_BATTERY", "VEHICLE_BATTERY"].includes(item.battery_type);
        const batteryPayload = isBattery
          ? {
              battery_type: item.battery_type,
              vehicle_name:
                item.battery_type === "VEHICLE_BATTERY"
                  ? (item.vehicle_name || "").trim() || undefined
                  : undefined,
              vehicle_number_plate:
                item.battery_type === "VEHICLE_BATTERY"
                  ? (item.vehicle_number_plate || "").trim().toUpperCase() ||
                    undefined
                  : undefined,
            }
          : {};

        const isNoSerial = Boolean(
          item.has_no_serial ||
            (item.serial_number &&
              String(item.serial_number).trim().toUpperCase().startsWith("NS-")),
        );

        const invoiceItem = new InvoiceItem({
          invoice_id: newInvoice._id,
          shop_id: user.shopId,
          item_type: "PRODUCT",
          serial_number: (item.serial_number || "").toUpperCase(),
          has_no_serial: isNoSerial,
          product_name: item.product_name,
          product_category: item.product_category || "BATTERY",
          ...batteryPayload,
          company: item.company,
          model_number: item.model_number,
          selling_price: item.selling_price,
          cost_price: item.cost_price,
          quantity: item.quantity || 1,
          warranty_start_date: warrantyStartDate,
          warranty_end_date: warrantyEndDate,
          pro_warranty_end_date: proWarrantyEndDate,
          warranty_type: item.warranty_type || "STANDARD",
          warranty_duration_months: Number(item.warranty_duration_months || 0),
          manufacturing_date: item.manufacturing_date,
          capacity_rating: item.capacity_rating,
          voltage: item.voltage,
          batch_number: item.batch_number,
          purchase_source: item.purchase_source,
          notes: item.notes,
          // Product images uploaded to Cloudinary before invoice creation
          product_images:
            item.product_images && item.product_images.length > 0
              ? item.product_images
              : item.product_image_url
                ? [item.product_image_url]
                : [],
        });

        await invoiceItem.save({ session });
        createdInvoiceItems.push(invoiceItem);

        // Step 6b: Link and update InventoryItem status to SOLD if matching serial exists
        if (itemType === "PRODUCT" && item.product_name?.trim()) {
          try {
            const serialUpper = (item.serial_number || "").toUpperCase().trim();
            let invItem = null;

            if (serialUpper) {
              invItem = await InventoryItem.findOne({
                shop_id: user.shopId,
                serial_number: serialUpper,
                deleted_at: null,
              }).session(session);
            }

            if (invItem) {
              invItem.status = "SOLD";
              invItem.sold_at = new Date();
              invItem.invoice_id = newInvoice._id;
              invItem.invoice_item_id = invoiceItem._id;
              await invItem.save({ session });

              invoiceItem.inventory_item_id = invItem._id;
              if (invItem.dealer_id) {
                invoiceItem.dealer_id = invItem.dealer_id;
                const d = await Dealer.findById(invItem.dealer_id).session(session);
                if (d) invoiceItem.purchase_source = d.name;
              }
              await invoiceItem.save({ session });
            }
          } catch (stockErr) {
            console.error("Inventory link failed for", item.product_name, stockErr);
          }
        }

        // Step 7: Create service plan if enabled for this item
        if (item.service_plan_enabled && item.service_plan) {
          const intervalType =
            item.service_plan.service_interval_type || "MONTHLY";
          const intervalValue =
            Number(item.service_plan.service_interval_value) || 1;

          const serviceStart = item.service_plan.service_start_date
            ? new Date(item.service_plan.service_start_date)
            : new Date();

          let totalServices = Number(item.service_plan.total_services);
          if (!totalServices || totalServices <= 0) {
            const warrantyEnd =
              invoiceItem.warranty_end_date || invoiceItem.pro_warranty_end_date;
            totalServices = this.computeVisitsFromWarranty(
              serviceStart,
              warrantyEnd,
              intervalType,
              intervalValue,
            );
          }

          const serviceEnd = this.computeServiceEndDate(
            serviceStart,
            intervalType,
            intervalValue,
            totalServices,
          );

          const servicePlan = new ServicePlan({
            invoice_item_id: invoiceItem._id,
            shop_id: user.shopId,
            service_interval_type: intervalType,
            service_interval_value: intervalValue,
            total_services: totalServices,
            service_start_date: serviceStart,
            service_end_date: serviceEnd,
            service_description: item.service_plan.service_description,
            service_charge: parseFloat(item.service_plan.service_charge) || 0,
            is_active: item.service_plan.is_active !== false,
            created_by: user.userId,
            pending_services: totalServices,
          });

          await servicePlan.save({ session });

          // Generate service schedules based on the plan
          await this.generateServiceSchedules(servicePlan, session);
        } else {
          // no service plan for this item
        }
      }

      await session.commitTransaction();

      // Populate customer details for response
      await newInvoice.populate([
        { path: "customer_id", model: "Customer" },
        { path: "created_by", model: "User", select: "name email" },
      ]);

      // Generate and store PDF in Cloudinary after successful invoice creation
      let pdfBuffer = null; // kept accessible to the WhatsApp IIFE below
      try {
        const pdfResult = await invoiceDocumentService.generateAndStoreInvoicePdf(
          {
            invoice: newInvoice,
            customer: newInvoice.customer_id,
            invoiceItems: createdInvoiceItems,
            shop,
            userId: user.userId,
            tag: "auto-generated",
            replaceExisting: false,
          },
        );
        pdfBuffer = pdfResult.buffer;
        newInvoice.invoice_pdf = pdfResult.pdf_url;

        if (pdfResult.uploadError) {
          throw pdfResult.uploadError;
        }
      } catch (pdfError) {
        // PDF auto-generation failed (non-fatal) — record error for response
        console.error("PDF generation/upload error:", pdfError);
        try {
          // attach an error field to the invoice record for debugging (non-fatal)
          await Invoice.findByIdAndUpdate(newInvoice._id, {
            invoice_pdf: null,
            pdf_public_id: null,
            pdf_error: pdfError.message,
          });
        } catch (uErr) {
          console.error("Failed to update invoice with pdf error:", uErr);
        }
        // Also attach to the in-memory object sent in response
        newInvoice.pdf_error = pdfError.message;
      }

      // Respond immediately — WhatsApp notification is fired asynchronously below
      res.status(201).json({
        success: true,
        message: "Invoice created successfully",
        data: {
          invoice: newInvoice,
          invoice_items: createdInvoiceItems,
          invoice_number: invoiceNumber,
          total_amount: totalAmount,
          amount_paid: finalAmountPaid,
          amount_due: finalAmountDue,
          advance_amount_used: advanceDeducted,
          pdf_url: newInvoice.invoice_pdf, // Include PDF URL for immediate access
          pdf_error: newInvoice.pdf_error || null,
          send_whatsapp: shouldSendWhatsApp,
        },
      });

      // Google Contacts Auto-Sync — fire-and-forget asynchronous execution
      (async () => {
        try {
          const customerDoc = await Customer.findOne({
            _id: customerId,
            shop_id: user.shopId,
            deleted_at: null,
          });
          if (customerDoc) {
            const { syncCustomerToGoogleContacts } = await import(
              "../services/googleContactsService.js"
            );
            await syncCustomerToGoogleContacts({
              shopId: user.shopId,
              customer: customerDoc,
              invoiceId: newInvoice._id,
            });
          }
        } catch (syncErr) {
          console.error(
            "Google Contacts auto-sync background trigger error:",
            syncErr
          );
        }
      })();

      // Send WhatsApp notification asynchronously — fire-and-forget IIFE (only if enabled).
      // We serve the PDF from our own backend (tempPdfStore) rather than
      // passing the Cloudinary URL directly to Meta. This eliminates error 131053
      // caused by CDN propagation delays where Meta's edge hits a node that
      // hasn't yet received the freshly uploaded file.
      if (shouldSendWhatsApp) {
        (async () => {
          try {
            const { formatPhoneNumber, isValidWhatsAppNumber } =
              await import("../scheduler/core/utils.js");

            const customerNumber = newInvoice.customer_id?.whatsapp_number;
            const customerName = newInvoice.customer_id?.full_name || "";
            const formattedNumber = formatPhoneNumber(customerNumber);
            if (!formattedNumber || !isValidWhatsAppNumber(formattedNumber))
              return;

          // const vars = {
          //   1: invoiceNumber,
          //   2: new Date(newInvoice.invoice_date).toLocaleDateString(),
          //   3:
          //     typeof totalAmount === "number"
          //       ? totalAmount.toFixed(2)
          //       : String(totalAmount),
          //   4: newInvoice.due_date
          //     ? new Date(newInvoice.due_date).toLocaleDateString()
          //     : "",
          //   5: shop.shop_name_hi || shop.shop_name || "",
          // };

          const vars = {
            1: customerName || "",
            2: shop.shop_name_hi || shop.shop_name || "",
            3: invoiceNumber,
            4: new Date(newInvoice.invoice_date).toLocaleDateString("hi-IN"),
            5:
              typeof newInvoice.total_amount === "number"
                ? newInvoice.total_amount.toFixed(2)
                : String(newInvoice.total_amount),
            6:
              typeof newInvoice.amount_paid === "number"
                ? newInvoice.amount_paid.toFixed(2)
                : "0",
            7:
              typeof newInvoice.amount_due === "number"
                ? newInvoice.amount_due.toFixed(2)
                : (
                    (newInvoice.total_amount || 0) -
                    (newInvoice.amount_paid || 0)
                  ).toFixed(2),
            8:
              {
                PAID: "Paid",
                PARTIAL: "Partial",
                UNPAID: "Unpaid",
              }[newInvoice.payment_status] || "Pending",
            9: shop.contact_number || shop.mobile || shop.phone || "",
          };
          const msgConfig = {
            templateName: "invoice_generated_notification",
            to: formattedNumber,
            components: vars,
            campaignName: "invoice_generated_notification",
            hospitalId: shop._id,
            userName: newInvoice.customer_id?.full_name || "",
            messageType: "invoice_generated_notification",
          };

          const backendUrl = (process.env.BACKEND_URL || "").replace(
            /\/$/,
            "",
          );
          const isBackendUrlValid =
            backendUrl.startsWith("http://") ||
            backendUrl.startsWith("https://");

          let mediaUrl = null;
          if (
            newInvoice.invoice_pdf &&
            newInvoice.invoice_pdf.startsWith("http")
          ) {
            // Direct public CDN URL (Cloudinary) — immediately reachable by Meta from local & prod
            mediaUrl = newInvoice.invoice_pdf;
          } else if (
            pdfBuffer &&
            isBackendUrlValid &&
            !backendUrl.includes("localhost") &&
            !backendUrl.includes("127.0.0.1")
          ) {
            // Fallback to backend temporary endpoint if not on localhost
            const token = `${newInvoice._id}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
            tempPdfStore.set(token, {
              buffer: pdfBuffer,
              filename: `Invoice-${invoiceNumber}.pdf`,
              expires: Date.now() + 60 * 60 * 1000,
            });
            setTimeout(() => tempPdfStore.delete(token), 60 * 60 * 1000);
            mediaUrl = `${backendUrl}/v1/invoices/public-pdf/${token}`;
          }

          if (mediaUrl) {
            msgConfig.media = {
              url: mediaUrl,
              filename: `Invoice-${invoiceNumber}.pdf`,
            };
            const whatsappResult = await sendWhatsappMessageViaMSG91(msgConfig);

            // Mark invoice as sent successfully via WhatsApp
            if (!whatsappResult?.skipped) await Invoice.findByIdAndUpdate(newInvoice._id, {
              whatsapp_sent: true,
              whatsapp_sent_at: new Date(),
              pdf_error: null,
            }).catch(() => {});
          } else {
            console.warn(
              `Skipping immediate WhatsApp invoice_generated_notification for ${invoiceNumber}: PDF URL unavailable. Scheduling delayed retry in 90 seconds...`,
            );
            schedulePdfAndWhatsappRetry({
              invoiceId: newInvoice._id,
              shopId: user.shopId,
              userId: user.userId,
              delayMs: 90000, // 90 seconds (1.5 minutes)
              attempt: 1,
              sendWhatsapp: true,
            });
          }
        } catch (waErr) {
          console.error("WhatsApp send error (non-fatal):", waErr);
          schedulePdfAndWhatsappRetry({
            invoiceId: newInvoice._id,
            shopId: user.shopId,
            userId: user.userId,
            delayMs: 90000, // 90 seconds (1.5 minutes)
            attempt: 1,
            sendWhatsapp: true,
          });
        }
      })();
    } else {
      console.log(
        `[Invoice] WhatsApp notification skipped for invoice ${invoiceNumber} (send_whatsapp=false)`,
      );
      // If PDF generation failed during creation, schedule retry for PDF generation ONLY (never send WhatsApp)
      if (!newInvoice.invoice_pdf || newInvoice.pdf_error) {
        console.log(
          `[Invoice] Scheduling PDF generation retry for invoice ${invoiceNumber} (WhatsApp delivery disabled)...`,
        );
        schedulePdfAndWhatsappRetry({
          invoiceId: newInvoice._id,
          shopId: user.shopId,
          userId: user.userId,
          delayMs: 30000, // 30 seconds
          attempt: 1,
          sendWhatsapp: false,
        });
      }
    }
    } catch (error) {
      await session.abortTransaction();
      console.error("Invoice creation error:", error);

      res.status(500).json({
        success: false,
        message: error.message || "Failed to create invoice",
        error: process.env.NODE_ENV === "development" ? error.stack : undefined,
      });
    } finally {
      session.endSession();
    }
  }

  /**
   * Serve a PDF temporarily stored in memory for WhatsApp delivery.
   * This is a public (unauthenticated) endpoint — the token is
   * composed of the invoiceId and a random suffix (e.g. <invoiceId>_<suffix>).
   * If the in-memory cache expired or was wiped by a server restart/cold start,
   * it gracefully falls back to Cloudinary redirect or on-the-fly PDF regeneration
   * so Meta never receives a 404 JSON response (which causes "Format mismatch, expected DOCUMENT").
   * GET /invoices/public-pdf/:token
   */
  async servePublicPdf(req, res) {
    try {
      const { token } = req.params;
      const entry = tempPdfStore.get(token) || tempPdfRetryStore.get(token);
      if (entry && entry.buffer && entry.expires >= Date.now()) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
          "Content-Disposition",
          `inline; filename="${entry.filename || "invoice.pdf"}"`,
        );
        res.setHeader("Content-Length", entry.buffer.length);
        return res.send(entry.buffer);
      }

      // If not found in memory (e.g. server restarted / cold start on Render),
      // recover using the invoice ID embedded in the token
      const invoiceId = token?.includes("_") ? token.split("_")[0] : token;
      if (invoiceId && mongoose.Types.ObjectId.isValid(invoiceId)) {
        const invoice = await Invoice.findOne({
          _id: invoiceId,
          deleted_at: null,
        })
          .populate("customer_id")
          .populate("shop_id");

        if (invoice) {
          if (invoice.invoice_pdf && invoice.invoice_pdf.startsWith("http")) {
            return res.redirect(invoice.invoice_pdf);
          }

          // If Cloudinary URL not available, regenerate PDF buffer on the fly
          const invoiceItems = await InvoiceItem.find({
            invoice_id: invoice._id,
            deleted_at: null,
          });
          const shop =
            invoice.shop_id || (await Shop.findById(invoice.shop_id));

          const pdfResult =
            await invoiceDocumentService.generateAndStoreInvoicePdf({
              invoice,
              customer: invoice.customer_id,
              invoiceItems,
              shop,
              tag: "recovery",
            });

          if (pdfResult?.buffer) {
            tempPdfStore.set(token, {
              buffer: pdfResult.buffer,
              filename: `Invoice_${invoice.invoice_number || "doc"}.pdf`,
              expires: Date.now() + 60 * 60 * 1000,
            });
            res.setHeader("Content-Type", "application/pdf");
            res.setHeader(
              "Content-Disposition",
              `inline; filename="Invoice_${invoice.invoice_number || "doc"}.pdf"`,
            );
            res.setHeader("Content-Length", pdfResult.buffer.length);
            return res.send(pdfResult.buffer);
          }
        }
      }

      return res
        .status(404)
        .json({ success: false, message: "PDF not found or expired" });
    } catch (err) {
      console.error("servePublicPdf recovery error:", err);
      return res
        .status(500)
        .json({ success: false, message: "Error retrieving PDF document" });
    }
  }

  /**
   * Send invoice notification via WhatsApp for an existing invoice
   * POST /invoices/:id/send
   */
  async sendInvoice(req, res) {
    try {
      const { id } = req.params;
      const { user } = req;

      const invoice = await Invoice.findOne({
        _id: id,
        shop_id: user.shopId,
        deleted_at: null,
      })
        .populate("customer_id")
        .populate("shop_id");

      if (!invoice) {
        return res
          .status(404)
          .json({ success: false, message: "Invoice not found" });
      }

      // Find shop (ensure exists)
      const shop = await Shop.findById(user.shopId);
      if (!shop || shop.deleted_at) {
        return res
          .status(404)
          .json({ success: false, message: "Shop not found" });
      }

      const customer = invoice.customer_id;
      const customerNumber = customer?.whatsapp_number;

      let pdfBuffer;
      let pdfResult;
      try {
        const invoiceItems = await InvoiceItem.find({ invoice_id: id });
        pdfResult = await invoiceDocumentService.getOrCreateInvoicePdf({
          invoice,
          customer,
          invoiceItems,
          shop,
          userId: user.userId,
          tag: "regenerated",
        });
        pdfBuffer = pdfResult.buffer;
      } catch (pdfErr) {
        console.error("PDF generation failed in sendInvoice:", pdfErr);
        return res.status(500).json({
          success: false,
          message: "Cannot send invoice: PDF generation failed",
        });
      }

      // Store buffer in temp map — Meta will fetch from our backend URL
      const token = `${invoice._id}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const pdfFilename = `Invoice_${invoice.invoice_number}.pdf`;
      tempPdfStore.set(token, {
        buffer: pdfBuffer,
        filename: pdfFilename,
        expires: Date.now() + 60 * 60 * 1000,
      });
      setTimeout(() => tempPdfStore.delete(token), 60 * 60 * 1000);
      const backendUrl = (process.env.BACKEND_URL || "").replace(/\/$/, "");
      const isBackendUrlValid =
        backendUrl.startsWith("http://") || backendUrl.startsWith("https://");

      let pdfUrl = null;
      if (
        (pdfResult?.pdf_url && pdfResult.pdf_url.startsWith("http")) ||
        (invoice.invoice_pdf && invoice.invoice_pdf.startsWith("http"))
      ) {
        pdfUrl = pdfResult?.pdf_url || invoice.invoice_pdf;
      } else if (
        pdfBuffer &&
        isBackendUrlValid &&
        !backendUrl.includes("localhost") &&
        !backendUrl.includes("127.0.0.1")
      ) {
        pdfUrl = `${backendUrl}/v1/invoices/public-pdf/${token}`;
      }

      if (!pdfUrl) {
        return res.status(500).json({
          success: false,
          message: "Cannot send invoice: No public PDF URL available",
        });
      }

      const vars = {
        1: customer?.full_name || "",
        2: shop.shop_name_hi || shop.shop_name || "",
        3: invoice.invoice_number,
        4: new Date(invoice.invoice_date).toLocaleDateString("hi-IN"),
        5:
          typeof invoice.total_amount === "number"
            ? invoice.total_amount.toFixed(2)
            : String(invoice.total_amount),
        6:
          typeof invoice.amount_paid === "number"
            ? invoice.amount_paid.toFixed(2)
            : typeof invoice.paid_amount === "number"
              ? invoice.paid_amount.toFixed(2)
              : "0",
        7:
          typeof invoice.amount_due === "number"
            ? invoice.amount_due.toFixed(2)
            : typeof invoice.due_amount === "number"
              ? invoice.due_amount.toFixed(2)
              : (
                  (invoice.total_amount || 0) -
                  (invoice.amount_paid || invoice.paid_amount || 0)
                ).toFixed(2),
        8:
          {
            PAID: "Paid",
            PARTIAL: "Partial",
            UNPAID: "Unpaid",
          }[invoice.payment_status] || "Pending",
        9: shop.contact_number || shop.mobile || shop.phone || "",
      };
      // invoice_generated_notification template always requires header_1 document
      const msgConfig = {
        templateName: "invoice_generated_notification",
        to: customerNumber,
        components: vars,
        campaignName: "invoice_generated_notification",
        hospitalId: shop._id,
        userName: customer?.full_name || "",
        messageType: "invoice_generated_notification",
        media: {
          url: pdfUrl,
          filename: `Invoice-${invoice.invoice_number}.pdf`,
        },
      };

      // Use MSG91 sender
      const sendResp = await sendWhatsappMessageViaMSG91(msgConfig);
      if (sendResp?.skipped) return res.status(409).json({ success: false, skipped: true, message: sendResp.message, error_code: sendResp.code });

      if (!sendResp) {
        return res
          .status(500)
          .json({ success: false, message: "Failed to send WhatsApp message" });
      }

      await Invoice.findByIdAndUpdate(invoice._id, {
        whatsapp_sent: true,
        whatsapp_sent_at: new Date(),
        pdf_error: null,
      }).catch(() => {});

      return res.json({
        success: true,
        message: "Invoice sent via WhatsApp",
        data: sendResp,
      });
    } catch (error) {
      console.error("sendInvoice error:", error);
      return res.status(500).json({
        success: false,
        message: error.message || "Failed to send invoice",
      });
    }
  }

  /**
   * Send payment reminder via WhatsApp for an unpaid/partial invoice
   * Dispatches a consolidated customer-level reminder based on authoritative ledger balance.
   * POST /invoices/:id/send-payment-reminder
   */
  async sendPaymentReminder(req, res) {
    try {
      const { id } = req.params;
      const { user } = req;
      const { force } = req.body || {};

      const invoice = await Invoice.findOne({
        _id: id,
        shop_id: user.shopId,
        deleted_at: null,
      });

      if (!invoice) {
        return res
          .status(404)
          .json({ success: false, message: "Invoice not found" });
      }

      if (!["UNPAID", "PARTIAL"].includes(invoice.payment_status)) {
        return res.status(400).json({
          success: false,
          message:
            "Payment reminder can only be sent for unpaid or partially paid invoices",
        });
      }

      if (!invoice.customer_id) {
        return res.status(400).json({
          success: false,
          message: "Customer not found for this invoice",
        });
      }

      const result = await PaymentReminderService.sendCustomerPaymentReminder({
        shopId: user.shopId,
        customerId: invoice.customer_id,
        isManual: true,
        force: Boolean(force || req.query?.force),
        recordedBy: user.userId || user._id,
      });

      if (!result.success) {
        return res.status(400).json(result);
      }

      return res.json({
        success: true,
        message: result.message || "Payment reminder sent via WhatsApp",
        data: result.data || result,
      });
    } catch (error) {
      console.error("sendPaymentReminder error:", error);
      return res.status(500).json({
        success: false,
        message: error.message || "Failed to send payment reminder",
      });
    }
  }

  /**
   * Record a payment (full or partial) against an invoice
   * POST /invoices/:id/record-payment
   * Body: { amount, payment_mode }
   */
  async recordPayment(req, res) {
    try {
      const { id } = req.params;
      const { user } = req;
      const {
        amount,
        payment_mode,
        payment_method,
        notes = "",
        payment_date = new Date(),
        transaction_reference = "",
        send_whatsapp = true,
        idempotency_key,
      } = req.body;

      const paymentAmount = Number(amount);
      if (!paymentAmount || paymentAmount <= 0) {
        return res.status(400).json({
          success: false,
          message: "Payment amount must be a positive number",
        });
      }

      const invoice = await Invoice.findOne({
        _id: id,
        shop_id: user.shopId,
        deleted_at: null,
      }).populate("customer_id");

      if (!invoice) {
        return res
          .status(404)
          .json({ success: false, message: "Invoice not found" });
      }

      const rawMode = payment_mode || payment_method || "CASH";

      const paymentResult = await PaymentService.recordPayment({
        shopId: user.shopId,
        customerId: invoice.customer_id._id || invoice.customer_id,
        amount: paymentAmount,
        payment_method: rawMode,
        payment_date,
        transaction_reference,
        notes,
        recorded_by: user.userId,
        idempotency_key,
        allocation_mode: "SINGLE_INVOICE",
        target_invoice_id: id,
        send_whatsapp: send_whatsapp !== false,
      });

      // Refetch updated invoice with populated fields
      const updatedInvoice = await Invoice.findById(id)
        .populate("customer_id")
        .populate("invoice_items")
        .populate("shop_id");

      // Regenerate and update PDF in Cloudinary (non-fatal)
      try {
        const shop = await Shop.findById(user.shopId);
        if (shop && !shop.deleted_at && updatedInvoice) {
          const invoiceItems =
            updatedInvoice.invoice_items && updatedInvoice.invoice_items.length > 0
              ? updatedInvoice.invoice_items
              : await InvoiceItem.find({ invoice_id: id, deleted_at: null });

          const pdfResult = await invoiceDocumentService.generateAndStoreInvoicePdf({
            invoice: updatedInvoice,
            customer: updatedInvoice.customer_id,
            invoiceItems,
            shop,
            userId: user.userId,
            tag: "payment-recorded",
            replaceExisting: true,
          });

          if (pdfResult.pdf_url) {
            updatedInvoice.invoice_pdf = pdfResult.pdf_url;
            await Invoice.findByIdAndUpdate(id, { invoice_pdf: pdfResult.pdf_url });
          }
        }
      } catch (pdfErr) {
        console.error("PDF update on recordPayment failed (non-fatal):", pdfErr);
      }

      const reallocatedInvoices = (paymentResult.updated_invoices || []).filter(
        (inv) => String(inv.invoice_id) !== String(id)
      );

      return res.json({
        success: true,
        message: paymentResult.message,
        data: {
          invoice: updatedInvoice,
          amount_paid: updatedInvoice.amount_paid,
          amount_due: updatedInvoice.amount_due,
          payment_status: updatedInvoice.payment_status,
          reallocated_invoices: reallocatedInvoices,
          advance_added: paymentResult.advance_credited || 0,
          total_received: paymentAmount,
          receipt: paymentResult.receipt,
        },
      });
    } catch (error) {
      console.error("recordPayment error:", error);
      return res.status(500).json({
        success: false,
        message: error.message || "Failed to record payment",
      });
    }
  }

  /**
   * Get all payments recorded for an invoice
   */
  async getInvoicePayments(req, res) {
    try {
      const { id } = req.params;
      const { user } = req;
      const data = await PaymentService.getInvoicePayments(user.shopId, id);
      return res.json({ success: true, data });
    } catch (error) {
      console.error("getInvoicePayments error:", error);
      return res.status(500).json({
        success: false,
        message: error.message || "Failed to fetch invoice payments",
      });
    }
  }

  /**
   * Get all invoices for the shop
   */
  async getInvoices(req, res) {
    try {
      const { user } = req;
      const {
        page = 1,
        limit = 10,
        search,
        search_in,
        payment_status,
        payment_mode,
        date_from,
        date_to,
        due_date_from,
        due_date_to,
        customer_id,
        min_amount,
        max_amount,
        overdue,
        quick_filter,
      } = req.query;

      const pageNum = Math.max(1, parseInt(page, 10) || 1);
      const limitNum = Math.min(Math.max(1, parseInt(limit, 10) || 10), 100);
      const skip = (pageNum - 1) * limitNum;

      // ---------------- BASE MATCH ----------------
      const match = {
        shop_id: new mongoose.Types.ObjectId(user.shopId),
        deleted_at: null,
      };

      if (payment_status) match.payment_status = payment_status;
      if (payment_mode) match.payment_mode = payment_mode;

      if (customer_id) {
        match.customer_id = new mongoose.Types.ObjectId(customer_id);
      }

      // invoice_date filter
      if (date_from || date_to) {
        match.invoice_date = {};
        if (date_from) match.invoice_date.$gte = new Date(date_from);

        if (date_to) {
          const end = new Date(date_to);
          end.setDate(end.getDate() + 1);
          match.invoice_date.$lt = end;
        }
      }

      // due_date filter
      if (due_date_from || due_date_to) {
        match.due_date = {};

        if (due_date_from) {
          match.due_date.$gte = new Date(due_date_from);
        }

        if (due_date_to) {
          const end = new Date(due_date_to);
          end.setDate(end.getDate() + 1);
          match.due_date.$lt = end;
        }
      }

      // amount filter
      if (min_amount || max_amount) {
        match.total_amount = {};
        if (min_amount) match.total_amount.$gte = Number(min_amount);
        if (max_amount) match.total_amount.$lte = Number(max_amount);
      }

      // overdue filter
      if (overdue === "true") {
        match.due_date = { $lt: new Date() };
        match.payment_status = { $ne: "PAID" };
      }

      // quick filter (today)
      if (quick_filter === "today") {
        const start = new Date();
        start.setHours(0, 0, 0, 0);

        const end = new Date();
        end.setHours(23, 59, 59, 999);

        match.invoice_date = { $gte: start, $lte: end };
      }

      // ---------------- SEARCH RESOLUTION (INDEX-SAFE) ----------------
      if (search && search.trim()) {
        const searchTrimmed = search.trim();
        const escapedSearch = searchTrimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const regex = new RegExp(escapedSearch, "i");
        const searchNumber = Number(searchTrimmed);
        const isNumber = !isNaN(searchNumber);
        const searchDate = new Date(searchTrimmed);
        const isValidDate = !isNaN(searchDate.getTime());

        // Extract clean digits for phone numbers (handles +91, dashes, spaces, 10-digit formats)
        const cleanDigits = searchTrimmed.replace(/\D/g, "");
        const phoneRegexList = [regex];
        if (cleanDigits.length >= 3) {
          phoneRegexList.push(new RegExp(cleanDigits, "i"));
          if (cleanDigits.length >= 10) {
            phoneRegexList.push(new RegExp(cleanDigits.slice(-10), "i"));
          }
        }

        const buildPhoneConditions = () => {
          const conditions = [];
          for (const pRegex of phoneRegexList) {
            conditions.push(
              { whatsapp_number: pRegex },
              { alternate_phone: pRegex },
              { phone: pRegex },
            );
          }
          return conditions;
        };

        if (search_in === "invoice_number") {
          match.invoice_number = regex;
        } else if (search_in === "customer_name") {
          const customerIds = await Customer.distinct("_id", {
            shop_id: match.shop_id,
            deleted_at: null,
            full_name: regex,
          });
          match.customer_id = { $in: customerIds };
        } else if (
          search_in === "whatsapp_number" ||
          search_in === "phone" ||
          search_in === "alternate_phone" ||
          search_in === "alternate_number"
        ) {
          const customerIds = await Customer.distinct("_id", {
            shop_id: match.shop_id,
            deleted_at: null,
            $or: buildPhoneConditions(),
          });
          match.customer_id = { $in: customerIds };
        } else if (search_in === "product_name") {
          const invoiceIds = await InvoiceItem.distinct("invoice_id", {
            shop_id: match.shop_id,
            deleted_at: null,
            product_name: regex,
          });
          match._id = { $in: invoiceIds };
        } else if (search_in === "due_date" && isValidDate) {
          const next = new Date(searchDate);
          next.setDate(next.getDate() + 1);
          match.due_date = { $gte: searchDate, $lt: next };
        } else if (search_in === "invoice_date" && isValidDate) {
          const next = new Date(searchDate);
          next.setDate(next.getDate() + 1);
          match.invoice_date = { $gte: searchDate, $lt: next };
        } else if (search_in === "amount" && isNumber) {
          match.$or = [
            { total_amount: searchNumber },
            { amount_paid: searchNumber },
            { amount_due: searchNumber },
            { subtotal: searchNumber },
          ];
        } else {
          // Global search: Pre-resolve matching customer IDs and invoice item IDs
          const [matchingCustomerIds, matchingInvoiceIdsFromItems] = await Promise.all([
            Customer.distinct("_id", {
              shop_id: match.shop_id,
              deleted_at: null,
              $or: [
                { full_name: regex },
                ...buildPhoneConditions(),
                { email: regex },
              ],
            }),
            InvoiceItem.distinct("invoice_id", {
              shop_id: match.shop_id,
              deleted_at: null,
              $or: [
                { product_name: regex },
                { serial_number: regex },
                { model_number: regex },
              ],
            }),
          ]);

          const orConditions = [
            { invoice_number: regex },
            { payment_status: regex },
            { payment_mode: regex },
            { notes: regex },
            { customer_id: { $in: matchingCustomerIds } },
            { _id: { $in: matchingInvoiceIdsFromItems } },
          ];

          if (isNumber) {
            orConditions.push(
              { total_amount: searchNumber },
              { amount_paid: searchNumber },
              { amount_due: searchNumber },
              { subtotal: searchNumber },
            );
          }

          if (isValidDate) {
            const next = new Date(searchDate);
            next.setDate(next.getDate() + 1);
            orConditions.push(
              { invoice_date: { $gte: searchDate, $lt: next } },
              { due_date: { $gte: searchDate, $lt: next } },
            );
          }

          match.$or = orConditions;
        }
      }

      // ---------------- HIGH PERFORMANCE SLICE-BEFORE-LOOKUP PIPELINE ----------------
      const pipeline = [
        { $match: match },
        {
          $facet: {
            totalCount: [{ $count: "count" }],
            invoices: [
              { $sort: { createdAt: -1 } },
              { $skip: skip },
              { $limit: limitNum },
              // Lookups run ONLY on the sliced page items (e.g. 10 items)
              {
                $lookup: {
                  from: "customers",
                  localField: "customer_id",
                  foreignField: "_id",
                  as: "customer_id",
                },
              },
              { $unwind: { path: "$customer_id", preserveNullAndEmptyArrays: true } },
              {
                $lookup: {
                  from: "users",
                  localField: "created_by",
                  foreignField: "_id",
                  as: "created_by",
                },
              },
              { $unwind: { path: "$created_by", preserveNullAndEmptyArrays: true } },
              {
                $lookup: {
                  from: "invoiceitems",
                  localField: "_id",
                  foreignField: "invoice_id",
                  as: "invoice_items",
                },
              },
              {
                $project: {
                  _id: 1,
                  invoice_number: 1,
                  shop_id: 1,
                  invoice_date: 1,
                  payment_status: 1,
                  payment_mode: 1,
                  subtotal: 1,
                  discount: 1,
                  tax: 1,
                  amount_paid: 1,
                  amount_due: 1,
                  due_date: 1,
                  total_amount: 1,
                  extra_documents: 1,
                  deleted_at: 1,
                  invoice_id: 1,
                  createdAt: 1,
                  updatedAt: 1,
                  invoice_pdf: 1,
                  pdf_public_id: 1,
                  isActive: 1,

                  customer_id: {
                    $cond: {
                      if: { $ifNull: ["$customer_id._id", false] },
                      then: {
                        _id: "$customer_id._id",
                        full_name: "$customer_id.full_name",
                        whatsapp_number: "$customer_id.whatsapp_number",
                        customer_type: "$customer_id.customer_type",
                      },
                      else: null,
                    },
                  },

                  created_by: {
                    _id: "$created_by._id",
                    name: "$created_by.name",
                    email: "$created_by.email",
                  },

                  invoice_items: {
                    $map: {
                      input: "$invoice_items",
                      as: "item",
                      in: {
                        _id: "$$item._id",
                        invoice_id: "$$item.invoice_id",
                        product_name: "$$item.product_name",
                        quantity: "$$item.quantity",
                        serial_number: "$$item.serial_number",
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      ];

      const result = await Invoice.aggregate(pipeline);

      const invoices = result[0]?.invoices || [];
      const total = result[0]?.totalCount[0]?.count || 0;

      res.json({
        success: true,
        data: {
          invoices,
          pagination: {
            page: pageNum,
            limit: limitNum,
            total,
            pages: Math.ceil(total / limitNum) || 1,
          },
        },
      });
    } catch (error) {
      console.error("Get invoices error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to fetch invoices",
        error: process.env.NODE_ENV === "development" ? error.stack : undefined,
      });
    }
  }
  /**
   * Get single invoice by ID
   */
  async getInvoiceById(req, res) {
    try {
      const { user } = req;
      const { id } = req.params;

      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          message: "Invalid invoice ID format",
        });
      }

      const invoice = await Invoice.findOne({
        _id: id,
        shop_id: user.shopId,
        deleted_at: null,
      })
        .populate("customer_id")
        .populate("created_by", "name email");

      if (!invoice) {
        return res.status(404).json({
          success: false,
          message: "Invoice not found",
        });
      }

      // Get invoice items with populated dealer_id
      const invoiceItems = await InvoiceItem.find({
        invoice_id: invoice._id,
        deleted_at: null,
      }).populate("dealer_id");

      // Get service plans & inventory origin details for each item
      const itemsWithServicePlans = await Promise.all(
        invoiceItems.map(async (item) => {
          const itemData = item.toObject();

          // 1. Fetch InventoryItem origin details by serial_number or inventory_item_id
          if (item.serial_number || item.inventory_item_id) {
            const query = item.inventory_item_id
              ? { _id: item.inventory_item_id, shop_id: user.shopId }
              : { serial_number: item.serial_number.toUpperCase(), shop_id: user.shopId, deleted_at: null };

            const invItem = await InventoryItem.findOne(query)
              .populate("dealer_id")
              .populate("purchase_order_id");

            if (invItem) {
              itemData.inventory_item_id = invItem._id;
              if (invItem.dealer_id) {
                itemData.dealer_id = invItem.dealer_id;
              }
              if (invItem.purchase_invoice_ref) {
                itemData.purchase_invoice_ref = invItem.purchase_invoice_ref;
              }
              if (invItem.purchase_date) {
                itemData.purchase_date = invItem.purchase_date;
              }
              if (invItem.purchase_order_id) {
                if (invItem.purchase_order_id.purchase_bill_image) {
                  itemData.purchase_bill_image = invItem.purchase_order_id.purchase_bill_image;
                }
                if (invItem.purchase_order_id.dealer_invoice_no && !itemData.purchase_invoice_ref) {
                  itemData.purchase_invoice_ref = invItem.purchase_order_id.dealer_invoice_no;
                }
                if (invItem.purchase_order_id.purchase_date && !itemData.purchase_date) {
                  itemData.purchase_date = invItem.purchase_order_id.purchase_date;
                }
              }
            }
          }

          // 2. Fetch service plan
          const servicePlan = await ServicePlan.findOne({
            invoice_item_id: item._id,
            deleted_at: null,
          });

          if (servicePlan) {
            itemData.service_plan_enabled = servicePlan.is_active;
            itemData.service_plan = {
              service_interval_type: servicePlan.service_interval_type,
              service_interval_value: servicePlan.service_interval_value,
              total_services: servicePlan.total_services,
              service_start_date: servicePlan.service_start_date
                ?.toISOString()
                ?.split("T")[0],
              service_end_date: servicePlan.service_end_date
                ?.toISOString()
                ?.split("T")[0],
              service_description: servicePlan.notes || "",
              service_charge: 0,
              is_active: servicePlan.is_active,
            };
          } else {
            itemData.service_plan_enabled = false;
            itemData.service_plan = null;
          }

          return itemData;
        }),
      );

      res.json({
        success: true,
        data: {
          invoice,
          invoice_items: itemsWithServicePlans,
        },
      });
    } catch (error) {
      console.error("Get invoice error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to fetch invoice",
        error: process.env.NODE_ENV === "development" ? error.stack : undefined,
      });
    }
  }

  /**
   * Search product by serial number
   */
  async searchBySerialNumber(req, res) {
    try {
      const { user } = req;
      const { serial_number } = req.params;

      const invoiceItem = await InvoiceItem.findOne({
        serial_number: serial_number.toUpperCase(),
        shop_id: user.shopId,
        deleted_at: null,
      }).populate({
        path: "invoice_id",
        populate: {
          path: "customer_id",
          model: "Customer",
        },
      });

      if (!invoiceItem) {
        return res.status(404).json({
          success: false,
          message: "Product not found with this serial number",
        });
      }

      res.json({
        success: true,
        data: invoiceItem,
      });
    } catch (error) {
      console.error("Search serial number error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to search product",
        error: process.env.NODE_ENV === "development" ? error.stack : undefined,
      });
    }
  }

  /**
   * Get next invoice number
   */
  async getNextInvoiceNumber(req, res) {
    try {
      const { user } = req;
      const now = new Date();
      const preview = buildInvoiceNumberPreview({ date: now });
      const datePart = preview.datePart;

      const counter = await InvoiceCounter.findOne({
        shop_id: user.shopId,
        date: datePart,
      });

      const existingInvoices = await Invoice.find({
        shop_id: user.shopId,
        invoice_number: new RegExp(`^INV-${datePart}-\\d+$`),
        deleted_at: null,
      }).select("invoice_number");

      let maxExistingSeq = 0;
      for (const inv of existingInvoices) {
        if (inv.invoice_number) {
          const match = inv.invoice_number.match(/-(\d+)$/);
          if (match) {
            const num = parseInt(match[1], 10);
            if (!isNaN(num) && num > maxExistingSeq) {
              maxExistingSeq = num;
            }
          }
        }
      }

      const currentCounterSeq = counter?.sequence || 0;
      const effectiveCurrentSeq = Math.max(currentCounterSeq, maxExistingSeq);
      const nextSequence = effectiveCurrentSeq + 1;

      const nextInvoice = buildInvoiceNumberPreview({
        date: now,
        sequence: nextSequence,
      });

      res.json({
        success: true,
        data: {
          invoice_number: nextInvoice.invoice_number,
          date_part: nextInvoice.datePart,
          sequence: nextInvoice.sequence,
        },
      });
    } catch (error) {
      console.error("Get next invoice number error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to get next invoice number",
        error: process.env.NODE_ENV === "development" ? error.stack : undefined,
      });
    }
  }

  /**
   * Check if serial number exists
   */
  async checkSerialNumber(req, res) {
    try {
      const { user } = req;
      const { serial_number } = req.body;

      if (!serial_number) {
        return res.status(400).json({
          success: false,
          message: "Serial number is required",
        });
      }

      const existingItem = await InvoiceItem.findOne({
        serial_number: serial_number.toUpperCase(),
        shop_id: user.shopId,
        deleted_at: null,
      });

      res.json({
        success: true,
        data: {
          exists: !!existingItem,
          serial_number: serial_number.toUpperCase(),
          product: existingItem || null,
        },
      });
    } catch (error) {
      console.error("Check serial number error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to check serial number",
        error: process.env.NODE_ENV === "development" ? error.stack : undefined,
      });
    }
  }

  /**
   * Search customer by WhatsApp number, First Name, Last Name, or Full Name
   */
  async searchCustomer(req, res) {
    try {
      const { user } = req;
      const { whatsapp_number, query, name, search } = req.body;
      const searchTerm = (search || query || whatsapp_number || name || "").trim();

      if (!searchTerm) {
        return res.status(400).json({
          success: false,
          message: "Search query or WhatsApp number is required",
        });
      }

      const escapedTerm = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(escapedTerm, "i");
      const cleanDigits = searchTerm.replace(/\D/g, "");
      const phoneRegexList = [regex];
      if (cleanDigits.length >= 3) {
        phoneRegexList.push(new RegExp(cleanDigits, "i"));
        if (cleanDigits.length >= 10) {
          phoneRegexList.push(new RegExp(cleanDigits.slice(-10), "i"));
        }
      }

      const phoneConditions = [];
      for (const pRegex of phoneRegexList) {
        phoneConditions.push(
          { whatsapp_number: pRegex },
          { alternate_phone: pRegex },
          { phone: pRegex },
        );
      }

      const customers = await Customer.find({
        shop_id: user.shopId,
        deleted_at: null,
        $or: [
          ...phoneConditions,
          { first_name: regex },
          { last_name: regex },
          { full_name: regex },
          { email: regex },
        ],
      }).limit(10);

      const customer = customers.length > 0 ? customers[0] : null;

      if (!customer) {
        return res.status(404).json({
          success: false,
          message: "Customer not found",
          data: { customer: null, customers: [] },
        });
      }

      res.json({
        success: true,
        message: "Customer found",
        data: { customer, customers },
      });
    } catch (error) {
      console.error("Search customer error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to search customer",
        error: process.env.NODE_ENV === "development" ? error.stack : undefined,
      });
    }
  }

  /**
   * Update an existing invoice
   */
  async updateInvoice(req, res) {
    const session = await mongoose.startSession();
    let transactionCommitted = false;

    try {
      await session.startTransaction();

      const { id } = req.params;
      const { customer, invoice, invoice_items } = req.body;
      const { user } = req; // From authentication middleware

      const validation = validateInvoicePayload({
        customer,
        invoice,
        invoice_items,
        requireInvoiceNumber: true,
      });

      if (!validation.isValid) {
        return res.status(400).json({
          success: false,
          message: validation.errors[0],
          errors: validation.errors,
        });
      }

      // Check if invoice exists and belongs to user's shop
      const existingInvoice = await Invoice.findOne({
        _id: id,
        shop_id: user.shopId,
        deleted_at: null,
      }).session(session);

      if (!existingInvoice) {
        return res.status(404).json({
          success: false,
          message: "Invoice not found",
        });
      }

      // Get user's shop
      const shop = await Shop.findById(user.shopId).session(session);
      if (!shop || shop.deleted_at) {
        return res.status(404).json({
          success: false,
          message: "Shop not found",
        });
      }

      // Step 1: Update customer information
      let existingCustomer = await Customer.findOne({
        _id: existingInvoice.customer_id,
        shop_id: user.shopId,
        deleted_at: null,
      }).session(session);

      if (!existingCustomer) {
        return res.status(404).json({
          success: false,
          message: "Customer not found",
        });
      }

      // Update customer details
      if (customer.first_name !== undefined) existingCustomer.first_name = customer.first_name;
      if (customer.last_name !== undefined) existingCustomer.last_name = customer.last_name;
      if (customer.full_name) existingCustomer.full_name = customer.full_name;
      existingCustomer.whatsapp_number = customer.whatsapp_number;

      // Address may be sent as a string (legacy clients) or an object.
      // Preserve existing address fields where possible.
      if (customer.address) {
        if (typeof customer.address === "string") {
          existingCustomer.address = {
            line1: customer.address,
            line2: existingCustomer.address?.line2 || "",
            city: existingCustomer.address?.city || "",
            state: existingCustomer.address?.state || "",
            pincode: existingCustomer.address?.pincode || "",
          };
        } else if (typeof customer.address === "object") {
          existingCustomer.address = {
            line1:
              customer.address.line1 || existingCustomer.address?.line1 || "",
            line2:
              customer.address.line2 || existingCustomer.address?.line2 || "",
            city: customer.address.city || existingCustomer.address?.city || "",
            state:
              customer.address.state || existingCustomer.address?.state || "",
            pincode:
              customer.address.pincode ||
              existingCustomer.address?.pincode ||
              "",
          };
        }
      }

      existingCustomer.updated_at = new Date();
      await existingCustomer.save({ session });

      // Step 2: Delete existing invoice items and their related service plans
      // First, find all invoice items for this invoice to get their IDs
      const existingItems = await InvoiceItem.find({
        invoice_id: id,
        deleted_at: null,
      }).session(session);

      const existingItemIds = existingItems.map((item) => item._id);

      // Delete existing service plans for these invoice items
      if (existingItemIds.length > 0) {
        await ServicePlan.deleteMany({
          invoice_item_id: { $in: existingItemIds },
        }).session(session);
      }

      // Now delete the invoice items
      await InvoiceItem.deleteMany({
        invoice_id: id,
      }).session(session);

      // Step 3: Separate products and services
      const rawUpdateItems = Array.isArray(invoice_items) ? invoice_items : [];
      const updateServiceItems = rawUpdateItems.filter(
        (item) => String(item.item_type || "").toUpperCase() === "SERVICE",
      );
      const updateProductItems = rawUpdateItems.filter(
        (item) => String(item.item_type || "PRODUCT").toUpperCase() !== "SERVICE",
      );

      const embeddedUpdateServices = updateServiceItems.map((s) => ({
        product_name: s.product_name || "Service",
        service_category: s.service_category || "REPAIR",
        selling_price: Number(s.selling_price ?? s.price ?? 0),
        cost_price: Number(s.cost_price || 0),
        quantity: Number(s.quantity || 1),
        notes: s.notes || "",
        product_images:
          s.product_images && s.product_images.length > 0
            ? s.product_images
            : s.product_image_url
            ? [s.product_image_url]
            : [],
      }));

      // Create new invoice items for products
      const createdInvoiceItems = [];

      for (const item of updateProductItems) {
        // Compute warranty start/end
        const warrantyStartDate = item.warranty_start_date
          ? new Date(item.warranty_start_date)
          : new Date();
        const warrantyEndDate = new Date(warrantyStartDate);
        if (item.warranty_duration_months) {
          warrantyEndDate.setMonth(
            warrantyEndDate.getMonth() + item.warranty_duration_months,
          );
        }

        // Pro warranty
        let proWarrantyEndDate = null;
        if (item.pro_warranty_duration_months) {
          proWarrantyEndDate = new Date(warrantyStartDate);
          proWarrantyEndDate.setMonth(
            proWarrantyEndDate.getMonth() + item.pro_warranty_duration_months,
          );
        }

        const isBattery =
          item.product_category === "BATTERY" &&
          item.battery_type &&
          ["INVERTER_BATTERY", "VEHICLE_BATTERY"].includes(item.battery_type);
        const batteryPayload = isBattery
          ? {
              battery_type: item.battery_type,
              vehicle_name:
                item.battery_type === "VEHICLE_BATTERY"
                  ? (item.vehicle_name || "").trim() || undefined
                  : undefined,
              vehicle_number_plate:
                item.battery_type === "VEHICLE_BATTERY"
                  ? (item.vehicle_number_plate || "").trim().toUpperCase() ||
                    undefined
                  : undefined,
            }
          : {};

        const isNoSerial = Boolean(
          item.has_no_serial ||
            (item.serial_number &&
              String(item.serial_number).trim().toUpperCase().startsWith("NS-")),
        );

        const invoiceItem = new InvoiceItem({
          invoice_id: id,
          shop_id: user.shopId,
          item_type: "PRODUCT",
          serial_number: item.serial_number
            ? item.serial_number.toUpperCase()
            : undefined,
          has_no_serial: isNoSerial,
          product_name:
            item.product_name ||
            [item.company, item.model_number].filter(Boolean).join(" ").trim() ||
            "Product",
          product_category: item.product_category || "OTHER",
          ...batteryPayload,
          company: item.company || "UNKNOWN",
          model_number: item.model_number || "N/A",
          selling_price: item.selling_price || parseFloat(item.price) || 0,
          cost_price: item.cost_price,
          quantity: item.quantity || 1,
          warranty_start_date: warrantyStartDate,
          warranty_end_date: warrantyEndDate,
          pro_warranty_end_date: proWarrantyEndDate,
          warranty_type: item.warranty_type || "STANDARD",
          warranty_duration_months: item.warranty_duration_months
            ? item.warranty_duration_months
            : 1,
          manufacturing_date: item.manufacturing_date,
          capacity_rating: item.capacity_rating,
          voltage: item.voltage,
          batch_number: item.batch_number,
          purchase_source: item.purchase_source,
          notes: item.notes,
        });

        await invoiceItem.save({ session });
        createdInvoiceItems.push(invoiceItem);

        // If service plan info present on update, create/replace service plan
        if (item.service_plan_enabled && item.service_plan) {
          const intervalType =
            item.service_plan.service_interval_type || "MONTHLY";
          const intervalValue =
            Number(item.service_plan.service_interval_value) || 1;

          const serviceStart = item.service_plan.service_start_date
            ? new Date(item.service_plan.service_start_date)
            : new Date();

          let totalServices = Number(item.service_plan.total_services);
          if (!totalServices || totalServices <= 0) {
            const warrantyEnd =
              invoiceItem.warranty_end_date || invoiceItem.pro_warranty_end_date;
            totalServices = this.computeVisitsFromWarranty(
              serviceStart,
              warrantyEnd,
              intervalType,
              intervalValue,
            );
          }

          const serviceEnd = this.computeServiceEndDate(
            serviceStart,
            intervalType,
            intervalValue,
            totalServices,
          );

          const servicePlan = new ServicePlan({
            invoice_item_id: invoiceItem._id,
            shop_id: user.shopId,
            service_interval_type: intervalType,
            service_interval_value: intervalValue,
            total_services: totalServices,
            service_start_date: serviceStart,
            service_end_date: serviceEnd,
            service_description: item.service_plan.service_description,
            service_charge: parseFloat(item.service_plan.service_charge) || 0,
            notes: item.service_plan.service_description || "",
            is_active: item.service_plan.is_active !== false,
            created_by: user.userId,
          });

          await servicePlan.save({ session });
          // regenerate schedules for updated plan
          await this.generateServiceSchedules(servicePlan, session);
        }
      }

      // Step 4: Update invoice
      const totals = calculateInvoiceTotals({
        invoice,
        items: invoice_items,
      });

      existingInvoice.invoice_number =
        invoice.invoice_number || existingInvoice.invoice_number;
      existingInvoice.invoice_date = new Date(invoice.invoice_date);
      existingInvoice.payment_mode = invoice.payment_mode || "CASH";
      existingInvoice.emi = normalizeEmi(invoice);
      existingInvoice.payment_status = totals.payment_status;
      existingInvoice.subtotal = totals.subtotal;
      existingInvoice.discount = totals.discount;
      existingInvoice.old_item_exchange_price = totals.old_item_exchange_price;
      existingInvoice.excess_exchange_credit = totals.excess_exchange_credit || 0;
      existingInvoice.tax = totals.tax;
      existingInvoice.total_amount = totals.total_amount;
      existingInvoice.amount_paid = totals.amount_paid;
      existingInvoice.amount_due = totals.amount_due;
      existingInvoice.due_date =
        totals.payment_status === "PAID" ? null : invoice.due_date || null;
      existingInvoice.warranty_months = parseInt(invoice.warranty_months || 0);
      existingInvoice.notes = invoice.notes || "";
      existingInvoice.services = embeddedUpdateServices;
      if (typeof invoice.send_whatsapp === "boolean") {
        existingInvoice.send_whatsapp = invoice.send_whatsapp;
      } else if (typeof req.body.send_whatsapp === "boolean") {
        existingInvoice.send_whatsapp = req.body.send_whatsapp;
      }
      existingInvoice.updated_at = new Date();

      await existingInvoice.save({ session });

      await session.commitTransaction();
      transactionCommitted = true;

      // Return updated invoice with populated data
      const updatedInvoice = await Invoice.findById(id)
        .populate({
          path: "customer_id",
        })
        .populate({
          path: "invoice_items",
        })
        .populate({
          path: "shop_id",
        });

      // Regenerate and update PDF in Cloudinary with updated invoice details
      try {
        if (shop && !shop.deleted_at) {
          const invoiceItems =
            updatedInvoice.invoice_items && updatedInvoice.invoice_items.length > 0
              ? updatedInvoice.invoice_items
              : createdInvoiceItems;

          const pdfResult = await invoiceDocumentService.generateAndStoreInvoicePdf({
            invoice: updatedInvoice,
            customer: updatedInvoice.customer_id,
            invoiceItems,
            shop,
            userId: user.userId,
            tag: "updated",
            replaceExisting: true,
          });

          if (pdfResult.pdf_url) {
            updatedInvoice.invoice_pdf = pdfResult.pdf_url;
          }
        }
      } catch (pdfErr) {
        console.error("PDF update on updateInvoice failed (non-fatal):", pdfErr);
      }

      return res.status(200).json({
        success: true,
        message: "Invoice updated successfully",
        data: updatedInvoice,
      });
    } catch (error) {
      if (!transactionCommitted) {
        try {
          await session.abortTransaction();
        } catch (abortErr) {
          console.error("Failed to abort transaction:", abortErr);
        }
      }
      console.error("Update invoice error:", error);

      if (error.code === 11000) {
        // Handle duplicate key errors
        const duplicateField = Object.keys(error.keyValue)[0];
        return res.status(400).json({
          success: false,
          message: `${duplicateField} already exists`,
        });
      }

      return res.status(500).json({
        success: false,
        message: "Internal server error",
        error: process.env.NODE_ENV === "development" ? error.stack : undefined,
      });
    } finally {
      session.endSession();
    }
  }

  /**
   * Update full service plan details for an invoice item.
   * Keeps completed/cancelled schedules; deletes pending ones and regenerates.
   */
  async updateServicePlan(req, res) {
    const session = await mongoose.startSession();
    let transactionStarted = false;

    try {
      await session.startTransaction();
      transactionStarted = true;

      const { itemId } = req.params;
      const { user } = req;
      const {
        service_interval_type,
        service_interval_value,
        total_services,
        service_start_date,
        service_charge,
        service_description,
      } = req.body;

      if (!service_interval_type || !service_start_date) {
        return res.status(400).json({
          success: false,
          message: "service_interval_type and service_start_date are required",
        });
      }

      const intervalVal = Number(service_interval_value) || 1;

      // Validate invoice item belongs to this shop
      const invoiceItem = await InvoiceItem.findById(itemId)
        .populate({ path: "invoice_id", select: "shop_id" })
        .session(session);

      if (!invoiceItem || !invoiceItem.invoice_id) {
        return res
          .status(404)
          .json({ success: false, message: "Invoice item not found" });
      }

      if (
        invoiceItem.invoice_id.shop_id.toString() !== user.shopId.toString()
      ) {
        return res
          .status(403)
          .json({ success: false, message: "Access denied" });
      }

      // Find existing service plan
      const existingPlan = await ServicePlan.findOne({
        invoice_item_id: itemId,
        deleted_at: null,
      }).session(session);

      if (!existingPlan) {
        return res.status(404).json({
          success: false,
          message: "Service plan not found for this product",
        });
      }

      const totalServicesCount =
        total_services && Number(total_services) > 0
          ? Number(total_services)
          : 1;

      const serviceStart = new Date(service_start_date);
      const serviceEnd = this.computeServiceEndDate(
        serviceStart,
        service_interval_type,
        intervalVal,
        totalServicesCount,
      );

      // Update plan fields
      existingPlan.service_interval_type = service_interval_type;
      existingPlan.service_interval_value = intervalVal;
      existingPlan.total_services = totalServicesCount;
      existingPlan.service_start_date = serviceStart;
      existingPlan.service_end_date = serviceEnd;
      existingPlan.service_charge = parseFloat(service_charge) || 0;
      if (service_description !== undefined) {
        existingPlan.service_description = service_description;
        existingPlan.notes = service_description;
      }
      await existingPlan.save({ session });

      // Count already-completed schedules so we preserve them
      const completedCount = await ServiceSchedule.countDocuments({
        service_plan_id: existingPlan._id,
        status: { $in: ["COMPLETED"] },
        deleted_at: null,
      }).session(session);

      // Delete all non-terminal pending schedules
      await ServiceSchedule.deleteMany({
        service_plan_id: existingPlan._id,
        status: { $in: ["PENDING", "MISSED", "RESCHEDULED"] },
      }).session(session);

      // Regenerate pending schedules for remaining count
      const remainingCount = Math.max(totalServicesCount - completedCount, 0);

      if (remainingCount > 0) {
        const currentDate = new Date(serviceStart);
        for (let i = 0; i < remainingCount; i++) {
          const scheduledDate = new Date(currentDate);
          const serviceSchedule = new ServiceSchedule({
            service_plan_id: existingPlan._id,
            scheduled_date: scheduledDate,
            service_number: completedCount + i + 1,
            original_date: scheduledDate,
            status: "PENDING",
            service_charge: parseFloat(service_charge) || 0,
          });
          await serviceSchedule.save({ session });

          if (i < remainingCount - 1) {
            switch (service_interval_type) {
              case "MONTHLY":
                currentDate.setMonth(currentDate.getMonth() + 1 * intervalVal);
                break;
              case "QUARTERLY":
                currentDate.setMonth(currentDate.getMonth() + 3 * intervalVal);
                break;
              case "SEMI_ANNUALLY":
              case "HALF_YEARLY":
                currentDate.setMonth(currentDate.getMonth() + 6 * intervalVal);
                break;
              case "ANNUALLY":
              case "YEARLY":
                currentDate.setMonth(currentDate.getMonth() + 12 * intervalVal);
                break;
              case "CUSTOM":
              default:
                currentDate.setMonth(currentDate.getMonth() + intervalVal);
                break;
            }
          }
        }
      }

      await session.commitTransaction();
      transactionStarted = false;

      return res.status(200).json({
        success: true,
        message: "Service plan updated successfully",
        data: existingPlan,
      });
    } catch (error) {
      if (transactionStarted) {
        try {
          await session.abortTransaction();
        } catch (_) {}
      }
      console.error("Update service plan error:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to update service plan",
      });
    } finally {
      session.endSession();
    }
  }

  /**
   * Delete an invoice (soft delete)
   */
  async deleteInvoice(req, res) {
    const session = await mongoose.startSession();

    try {
      await session.startTransaction();

      const { id } = req.params;
      const { user } = req; // From authentication middleware

      // Check if invoice exists and belongs to user's shop
      const existingInvoice = await Invoice.findOne({
        _id: id,
        shop_id: user.shopId,
        deleted_at: null,
      }).session(session);

      if (!existingInvoice) {
        return res.status(404).json({
          success: false,
          message: "Invoice not found",
        });
      }

      // Soft delete the invoice
      existingInvoice.deleted_at = new Date();
      await existingInvoice.save({ session });

      // Soft delete associated invoice items
      await InvoiceItem.updateMany(
        { invoice_id: id },
        { deleted_at: new Date() },
      ).session(session);

      await session.commitTransaction();

      return res.status(200).json({
        success: true,
        message: "Invoice deleted successfully",
      });
    } catch (error) {
      await session.abortTransaction();
      console.error("Delete invoice error:", error);

      return res.status(500).json({
        success: false,
        message: "Internal server error",
        error: process.env.NODE_ENV === "development" ? error.stack : undefined,
      });
    } finally {
      session.endSession();
    }
  }

  /**
   * Helper method to generate service schedules for a service plan
   */
  async generateServiceSchedules(servicePlan, session = null) {
    try {
      const schedules = [];
      const currentDate = new Date(servicePlan.service_start_date);

      // Use total_services from the service plan, default to 1 if not set
      const totalServices = servicePlan.total_services || 1;

      // generating service schedules

      for (
        let scheduleCount = 0;
        scheduleCount < totalServices;
        scheduleCount++
      ) {
        const scheduledDate = new Date(currentDate);
        const serviceSchedule = new ServiceSchedule({
          service_plan_id: servicePlan._id,
          scheduled_date: scheduledDate,
          service_number: scheduleCount + 1,
          original_date: scheduledDate,
          status: "PENDING",
          service_charge: servicePlan.service_charge || 0,
        });

        if (session) {
          await serviceSchedule.save({ session });
        } else {
          await serviceSchedule.save();
        }

        schedules.push(serviceSchedule);

        // Calculate next service date based on interval (except for the last service)
        if (scheduleCount < totalServices - 1) {
          const val = Number(servicePlan.service_interval_value) || 1;
          switch (servicePlan.service_interval_type) {
            case "MONTHLY":
              currentDate.setMonth(currentDate.getMonth() + 1 * val);
              break;
            case "QUARTERLY":
              currentDate.setMonth(currentDate.getMonth() + 3 * val);
              break;
            case "SEMI_ANNUALLY":
            case "HALF_YEARLY":
              currentDate.setMonth(currentDate.getMonth() + 6 * val);
              break;
            case "ANNUALLY":
            case "YEARLY":
              currentDate.setMonth(currentDate.getMonth() + 12 * val);
              break;
            case "CUSTOM":
            default:
              currentDate.setMonth(currentDate.getMonth() + val);
              break;
          }
        }
      }

      // successfully generated service schedules
      return schedules;
    } catch (error) {
      console.error("Error generating service schedules:", error);
      throw error;
    }
  }

  // Compute service end date based on start date, interval type/value and total services
  computeServiceEndDate(
    serviceStartDate,
    intervalType,
    intervalValue,
    totalServices,
  ) {
    if (!serviceStartDate) return null;
    const start = new Date(serviceStartDate);
    let monthsDelta = 0;

    switch ((intervalType || "MONTHLY").toUpperCase()) {
      case "MONTHLY":
        monthsDelta = intervalValue || 1;
        break;
      case "QUARTERLY":
        monthsDelta = 3 * (intervalValue || 1);
        break;
      case "SEMI_ANNUALLY":
      case "HALF_YEARLY":
        monthsDelta = 6 * (intervalValue || 1);
        break;
      case "ANNUALLY":
      case "YEARLY":
        monthsDelta = 12 * (intervalValue || 1);
        break;
      case "CUSTOM":
        monthsDelta = intervalValue || 1;
        break;
      default:
        monthsDelta = intervalValue || 1;
    }

    const totalMonths = monthsDelta * Math.max((totalServices || 1) - 1, 0);
    const end = new Date(start);
    end.setMonth(end.getMonth() + totalMonths);
    return end;
  }

  // Compute visits based on warranty end date
  computeVisitsFromWarranty(
    serviceStartDate,
    warrantyEndDate,
    intervalType,
    intervalValue,
  ) {
    let deltaMonths = 1;
    switch ((intervalType || "MONTHLY").toUpperCase()) {
      case "QUARTERLY":
        deltaMonths = 3 * (Number(intervalValue) || 1);
        break;
      case "SEMI_ANNUALLY":
      case "HALF_YEARLY":
        deltaMonths = 6 * (Number(intervalValue) || 1);
        break;
      case "ANNUALLY":
      case "YEARLY":
        deltaMonths = 12 * (Number(intervalValue) || 1);
        break;
      case "CUSTOM":
      default:
        deltaMonths = Number(intervalValue) || 1;
        break;
    }

    if (!serviceStartDate || !warrantyEndDate || deltaMonths <= 0) {
      return 1;
    }

    const start = new Date(serviceStartDate);
    const end = new Date(warrantyEndDate);

    if (isNaN(start.getTime()) || isNaN(end.getTime()) || end < start) {
      return 1;
    }

    const monthsDiff =
      (end.getFullYear() - start.getFullYear()) * 12 +
      (end.getMonth() - start.getMonth()) +
      (end.getDate() >= start.getDate() ? 0 : -1);

    if (monthsDiff < 0) return 1;

    const visits = Math.floor(monthsDiff / deltaMonths) + 1;
    return Math.max(1, visits);
  }

  /**
   * Get services for a specific invoice item (product)
   */
  async getInvoiceItemServices(req, res) {
    try {
      const { invoiceId, itemId } = req.params;
      const { user } = req;

      // Validate invoice item exists and belongs to user's shop
      const invoiceItem = await InvoiceItem.findById(itemId).populate({
        path: "invoice_id",
        select: "shop_id invoice_number customer_id",
      });

      if (!invoiceItem || !invoiceItem.invoice_id) {
        return res.status(404).json({
          success: false,
          message: "Invoice item not found",
        });
      }

      if (
        invoiceItem.invoice_id.shop_id.toString() !== user.shopId.toString()
      ) {
        return res.status(403).json({
          success: false,
          message: "Access denied",
        });
      }

      // Get service plan for this item
      const servicePlan = await ServicePlan.findOne({
        invoice_item_id: itemId,
        deleted_at: null,
      });

      if (!servicePlan) {
        return res.json({
          success: true,
          data: {
            hasServicePlan: false,
            product: {
              _id: invoiceItem._id,
              product_name: invoiceItem.product_name,
              serial_number: invoiceItem.serial_number,
              company: invoiceItem.company,
              model_number: invoiceItem.model_number,
            },
          },
        });
      }

      // Get service schedules for this plan
      const schedules = await ServiceSchedule.find({
        service_plan_id: servicePlan._id,
        deleted_at: null,
      }).sort({ scheduled_date: 1 });

      // Transform schedules to frontend format
      const transformedSchedules = schedules.map((schedule) => {
        const now = new Date();
        const scheduledDate = new Date(schedule.scheduled_date);

        // Determine status based on backend status and dates
        let status = "scheduled";
        if (schedule.status === "COMPLETED") {
          status = "completed";
        } else if (schedule.status === "CANCELLED") {
          status = "cancelled";
        } else if (schedule.status === "MISSED" || scheduledDate < now) {
          status = "overdue";
        }

        return {
          _id: schedule._id,
          scheduled_date: schedule.scheduled_date,
          status: status,
          service_number: schedule.service_number,
          original_date: schedule.original_date,
          rescheduled_date: schedule.rescheduled_date,
          reschedule_reason: schedule.reschedule_reason,
          completed_at: schedule.completed_at,
          completed_by: schedule.completed_by,
          cancelled_at: schedule.cancelled_at,
          cancelled_by: schedule.cancelled_by,
          cancellation_reason: schedule.cancellation_reason,
          notes: schedule.notes,
          service_charge: schedule.service_charge,
          amount_collected: schedule.amount_collected,
          payment_status: schedule.payment_status,
          service_visit_id: schedule.service_visit_id,
        };
      });

      res.json({
        success: true,
        data: {
          hasServicePlan: true,
          plan: servicePlan,
          schedules: transformedSchedules,
          product: {
            _id: invoiceItem._id,
            product_name: invoiceItem.product_name,
            serial_number: invoiceItem.serial_number,
            company: invoiceItem.company,
            model_number: invoiceItem.model_number,
            warranty_end_date: invoiceItem.warranty_end_date,
          },
        },
      });
    } catch (error) {
      console.error("Get invoice item services error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to get services",
      });
    }
  }

  /**
   * Create service plan for an existing invoice item (product)
   */
  async createServiceForProduct(req, res) {
    const session = await mongoose.startSession();

    try {
      await session.startTransaction();

      const { itemId } = req.params;
      const { user } = req;
      const {
        service_interval_type,
        service_interval_value,
        service_start_date,
        total_services,
        service_description,
        service_charge,
      } = req.body;

      // Validate required fields
      if (!service_interval_type || !service_start_date) {
        return res.status(400).json({
          success: false,
          message: "Service interval type and start date are required",
        });
      }

      const intervalVal = Number(service_interval_value) || 1;

      // Validate invoice item exists and belongs to user's shop
      const invoiceItem = await InvoiceItem.findById(itemId)
        .populate("invoice_id")
        .session(session);

      if (!invoiceItem || !invoiceItem.invoice_id) {
        return res.status(404).json({
          success: false,
          message: "Invoice item not found",
        });
      }

      if (
        invoiceItem.invoice_id.shop_id.toString() !== user.shopId.toString()
      ) {
        return res.status(403).json({
          success: false,
          message: "Access denied",
        });
      }

      // Check if service plan already exists
      const existingPlan = await ServicePlan.findOne({
        invoice_item_id: itemId,
        deleted_at: null,
      }).session(session);

      if (existingPlan) {
        return res.status(400).json({
          success: false,
          message: "Service plan already exists for this product",
        });
      }

      // Calculate service end date and total visits count
      const serviceStart = new Date(service_start_date);
      let totalServicesCount = Number(total_services);
      if (!totalServicesCount || totalServicesCount <= 0) {
        const warrantyEnd =
          invoiceItem.warranty_end_date || invoiceItem.pro_warranty_end_date;
        totalServicesCount = this.computeVisitsFromWarranty(
          serviceStart,
          warrantyEnd,
          service_interval_type,
          intervalVal,
        );
      }
      const serviceEnd = this.computeServiceEndDate(
        serviceStart,
        service_interval_type,
        intervalVal,
        totalServicesCount,
      );

      // Create service plan
      const servicePlan = new ServicePlan({
        invoice_item_id: itemId,
        shop_id: user.shopId,
        service_interval_type,
        service_interval_value: intervalVal,
        total_services: totalServicesCount,
        service_start_date: serviceStart,
        service_end_date: serviceEnd,
        service_description:
          service_description || `Service for ${invoiceItem.product_name}`,
        service_charge: parseFloat(service_charge) || 0,
        is_active: true,
        created_by: user.userId,
      });

      await servicePlan.save({ session });

      // Generate service schedules
      await this.generateServiceSchedules(servicePlan, session);

      await session.commitTransaction();

      res.status(201).json({
        success: true,
        data: servicePlan,
        message: "Service plan created successfully",
      });
    } catch (error) {
      await session.abortTransaction();
      console.error("Create service for product error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to create service plan",
      });
    } finally {
      session.endSession();
    }
  }

  /**
   * Update service plan charges for existing service plans
   */
  async updateServicePlanCharges(req, res) {
    const session = await mongoose.startSession();
    let transactionStarted = false;

    try {
      await session.startTransaction();
      transactionStarted = true;

      const { itemId } = req.params;
      const { user } = req;
      const { service_charge } = req.body;

      // Validate invoice item exists and belongs to user's shop
      const invoiceItem = await InvoiceItem.findById(itemId)
        .populate({
          path: "invoice_id",
          select: "shop_id",
        })
        .session(session);

      if (!invoiceItem || !invoiceItem.invoice_id) {
        return res.status(404).json({
          success: false,
          message: "Invoice item not found",
        });
      }

      if (
        invoiceItem.invoice_id.shop_id.toString() !== user.shopId.toString()
      ) {
        return res.status(403).json({
          success: false,
          message: "Access denied",
        });
      }

      // Find existing service plan
      const existingPlan = await ServicePlan.findOne({
        invoice_item_id: itemId,
        deleted_at: null,
      }).session(session);

      if (!existingPlan) {
        return res.status(404).json({
          success: false,
          message: "Service plan not found for this product",
        });
      }

      // Update service plan charge
      existingPlan.service_charge = parseFloat(service_charge) || 0;
      await existingPlan.save({ session });

      // Update all existing service schedules with new charge
      await ServiceSchedule.updateMany(
        {
          service_plan_id: existingPlan._id,
          deleted_at: null,
        },
        {
          $set: {
            service_charge: parseFloat(service_charge) || 0,
          },
        },
        { session },
      );

      await session.commitTransaction();
      transactionStarted = false;

      res.status(200).json({
        success: true,
        data: existingPlan,
        message: "Service plan charges updated successfully",
      });
    } catch (error) {
      if (transactionStarted) {
        await session.abortTransaction();
      }
      console.error("Update service plan charges error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to update service plan charges",
      });
    } finally {
      session.endSession();
    }
  }

  /**
   * Generate and download invoice PDF
   */
  async generateInvoicePDF(req, res) {
    try {
      const { id } = req.params;
      const { user } = req;

      // Fetch invoice with all related data
      const invoice = await Invoice.findOne({
        _id: id,
        shop_id: user.shopId,
      })
        .populate("customer_id")
        .populate("invoice_items");
      // (PDF debug logs removed)

      if (!invoice) {
        return res.status(404).json({
          success: false,
          message: "Invoice not found",
        });
      }

      // Fetch shop details
      const shop = await Shop.findById(user.shopId);
      if (!shop) {
        return res.status(404).json({
          success: false,
          message: "Shop not found",
        });
      }

      const pdfResult = await invoiceDocumentService.getOrCreateInvoicePdf({
        invoice,
        customer: invoice.customer_id,
        invoiceItems: invoice.invoice_items,
        shop,
        userId: user.userId,
        tag: "generated",
      });

      // Set response headers for PDF download
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="Invoice_${invoice.invoice_number}.pdf"`,
      );
      res.setHeader("Content-Length", pdfResult.buffer.length);

      // Send PDF buffer
      res.send(pdfResult.buffer);
    } catch (error) {
      console.error("PDF generation error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to generate invoice PDF",
        error: error.message,
      });
    }
  }

  /**
   * Preview invoice PDF in browser (inline)
   */
  async previewInvoicePDF(req, res) {
    try {
      const { id } = req.params;
      const { user } = req;

      // Fetch invoice with all related data
      const invoice = await Invoice.findOne({
        _id: id,
        shop_id: user.shopId,
      })
        .populate("customer_id")
        .populate("invoice_items");

      if (!invoice) {
        return res.status(404).json({
          success: false,
          message: "Invoice not found",
        });
      }

      // Fetch shop details
      const shop = await Shop.findById(user.shopId);
      if (!shop) {
        return res.status(404).json({
          success: false,
          message: "Shop not found",
        });
      }

      const pdfResult = await invoiceDocumentService.getOrCreateInvoicePdf({
        invoice,
        customer: invoice.customer_id,
        invoiceItems: invoice.invoice_items,
        shop,
        userId: user.userId,
        tag: "generated",
      });

      // Set response headers for PDF preview (inline)
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="Invoice_${invoice.invoice_number}.pdf"`,
      );
      res.setHeader("Content-Length", pdfResult.buffer.length);

      // Send PDF buffer
      res.send(pdfResult.buffer);
    } catch (error) {
      console.error("PDF preview error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to generate invoice PDF preview",
        error: error.message,
      });
    }
  }

  /**
   * Old Invoice Quick Entry
   * Short and focused historical invoice creation for warranty tracking
   * Exactly 4 mandatory fields: customer_name, mobile_number, serial_number, invoice_date
   */
  async createOldInvoiceQuickEntry(req, res) {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const { user } = req;
      const shopId = user.shopId;
      const {
        customer_name,
        mobile_number,
        skip_customer,
        serial_number,
        has_no_serial,
        invoice_date,
        // Payment details (optional)
        bill_amount,
        paid_amount,
        due_amount,
        only_due,
        is_opening_due,
        payment_date,
        payment_mode,
        transaction_reference,
        // Additional details (optional)
        warranty_duration_months,
        customer_id,
        invoice_number,
        product_name,
        company,
        model_number,
        bill_photo_url,
        notes,
        invoice_id,
      } = req.body;

      const isNoSerial = Boolean(
        has_no_serial ||
          (serial_number &&
            String(serial_number).trim().toUpperCase().startsWith("NS-")),
      );

      const isSkipCustomer = Boolean(
        skip_customer ||
          (!customer_name && !mobile_number && !customer_id),
      );

      // 1. Mandatory validation
      if (!isSkipCustomer) {
        if (!customer_name || !String(customer_name).trim()) {
          await session.abortTransaction();
          session.endSession();
          return res.status(400).json({
            success: false,
            message: "Customer name is required",
          });
        }

        if (!mobile_number || !String(mobile_number).trim()) {
          await session.abortTransaction();
          session.endSession();
          return res.status(400).json({
            success: false,
            message: "Customer mobile number is required",
          });
        }
      }

      if (!isNoSerial && (!serial_number || !String(serial_number).trim())) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({
          success: false,
          message: "Product serial number is required",
        });
      }

      if (!invoice_date) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({
          success: false,
          message: "Original invoice date is required",
        });
      }

      const parsedInvoiceDate = new Date(invoice_date);
      if (isNaN(parsedInvoiceDate.getTime())) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({
          success: false,
          message: "Invalid original invoice date",
        });
      }

      // 2. Normalize and clean inputs
      let cleanPhone = "";
      if (!isSkipCustomer && mobile_number) {
        cleanPhone = String(mobile_number).replace(/[^\d]/g, "").trim();
        if (cleanPhone.startsWith("91") && cleanPhone.length === 12) {
          cleanPhone = cleanPhone.substring(2);
        } else if (cleanPhone.startsWith("0") && cleanPhone.length === 11) {
          cleanPhone = cleanPhone.substring(1);
        }

        if (cleanPhone.length < 10) {
          await session.abortTransaction();
          session.endSession();
          return res.status(400).json({
            success: false,
            message: "Please enter a valid 10-digit mobile number",
          });
        }
      }

      // Generate or normalize serial number
      let serialUpper = "";
      if (isNoSerial) {
        serialUpper =
          serial_number && String(serial_number).trim()
            ? String(serial_number).trim().toUpperCase()
            : `NS-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
      } else {
        serialUpper = String(serial_number).trim().toUpperCase();
      }

      // Check existing invoice if updating
      let existingInvoice = null;
      if (invoice_id && mongoose.Types.ObjectId.isValid(invoice_id)) {
        existingInvoice = await Invoice.findOne({
          _id: invoice_id,
          shop_id: shopId,
          deleted_at: null,
        }).session(session);
      }

      // 3. Check if serial number already exists in an active invoice item
      if (!isNoSerial) {
        const serialQuery = {
          shop_id: shopId,
          serial_number: serialUpper,
          deleted_at: null,
        };
        if (existingInvoice) {
          serialQuery.invoice_id = { $ne: existingInvoice._id };
        }

        const existingInvoiceItem = await InvoiceItem.findOne(serialQuery).session(session);

        if (existingInvoiceItem) {
          await session.abortTransaction();
          session.endSession();
          return res.status(400).json({
            success: false,
            message: `Serial number "${serialUpper}" is already registered in an invoice for this shop.`,
          });
        }
      }

      // 4. Resolve or create customer (only if customer details are provided)
      let customer = null;
      if (!isSkipCustomer) {
        if (customer_id && mongoose.Types.ObjectId.isValid(customer_id)) {
          customer = await Customer.findOne({
            _id: customer_id,
            shop_id: shopId,
            deleted_at: null,
          }).session(session);
        }

        if (!customer && cleanPhone) {
          // Look up by phone number
          customer = await Customer.findOne({
            shop_id: shopId,
            whatsapp_number: { $in: [cleanPhone, `91${cleanPhone}`, `+91${cleanPhone}`] },
            deleted_at: null,
          }).session(session);
        }

        if (!customer && customer_name) {
          // Create new customer with mandatory minimal details
          customer = new Customer({
            full_name: String(customer_name).trim(),
            whatsapp_number: cleanPhone,
            address: {
              line1: "N/A",
            },
            customer_type: "RETAIL",
            shop_id: shopId,
          });
          await customer.save({ session });
        } else if (customer && !customer.full_name && customer_name) {
          customer.full_name = String(customer_name).trim();
          await customer.save({ session });
        }
      }

      // 5. Determine invoice number
      let finalInvoiceNumber = existingInvoice?.invoice_number || "";
      if (invoice_number && String(invoice_number).trim()) {
        const customNumber = String(invoice_number).trim();
        const existingInv = await Invoice.findOne({
          shop_id: shopId,
          invoice_number: customNumber,
          _id: { $ne: existingInvoice?._id },
          deleted_at: null,
        }).session(session);

        if (existingInv) {
          await session.abortTransaction();
          session.endSession();
          return res.status(400).json({
            success: false,
            message: `Invoice number "${customNumber}" already exists. Please choose a unique invoice number or leave it blank to auto-generate.`,
          });
        }
        finalInvoiceNumber = customNumber;
      } else if (!finalInvoiceNumber) {
        finalInvoiceNumber = await generateAuthoritativeInvoiceNumber(
          shopId,
          parsedInvoiceDate,
          session,
        );
      }

      // 6. Process Financials / Payment Details
      const numBill = Number(bill_amount);
      const numPaid = Number(paid_amount);
      const numDue = Number(due_amount);
      const isDueOnlyMode = Boolean(only_due || is_opening_due);

      let finalTotal = 0;
      let finalPaid = 0;
      let finalDue = 0;
      let finalPaymentStatus = "DETAILS_UNAVAILABLE";
      let openingDueFlag = false;

      const hasAnyFinancial =
        (!isNaN(numBill) && numBill > 0) ||
        (!isNaN(numPaid) && numPaid > 0) ||
        (!isNaN(numDue) && numDue > 0) ||
        isDueOnlyMode;

      if (!hasAnyFinancial) {
        // Payment details blank: warranty record only, status "DETAILS_UNAVAILABLE"
        finalTotal = 0;
        finalPaid = 0;
        finalDue = 0;
        finalPaymentStatus = "DETAILS_UNAVAILABLE";
      } else if (isDueOnlyMode || (!isNaN(numDue) && numDue > 0 && (isNaN(numBill) || numBill <= 0))) {
        // Case: Only Baaki Rakam (Opening Due) known from old register
        const dueVal = Math.max(0, !isNaN(numDue) ? numDue : 0);
        finalTotal = dueVal;
        finalPaid = 0;
        finalDue = dueVal;
        finalPaymentStatus = "UNPAID";
        openingDueFlag = true;
      } else {
        // Case: Bill Amount and/or Jama Rakam entered
        const billVal = Math.max(0, !isNaN(numBill) ? numBill : 0);
        const paidVal = Math.max(0, !isNaN(numPaid) ? numPaid : 0);

        finalTotal = billVal;
        finalPaid = paidVal;
        finalDue = Math.max(0, billVal - paidVal);

        if (finalPaid >= finalTotal && finalTotal > 0) {
          finalPaymentStatus = "PAID";
        } else if (finalPaid > 0) {
          finalPaymentStatus = "PARTIAL";
        } else {
          finalPaymentStatus = "UNPAID";
        }
      }

      // Legacy payment entry for customer ledger (single initial payment; replaced on edit to prevent duplication)
      let paymentsList = [];
      if (!openingDueFlag && finalPaid > 0) {
        const payDateObj = payment_date ? new Date(payment_date) : parsedInvoiceDate;
        paymentsList.push({
          amount: finalPaid,
          payment_method: payment_mode || "CASH",
          payment_date: isNaN(payDateObj.getTime()) ? parsedInvoiceDate : payDateObj,
          notes: transaction_reference
            ? `Old bill payment [Ref: ${transaction_reference}]`
            : "Old bill payment",
          recorded_by: user.userId,
        });
      }

      // 7. Save or Update Invoice
      const finalProductName =
        product_name && String(product_name).trim()
          ? String(product_name).trim()
          : (openingDueFlag ? "Opening Due (Purana Baaki)" : "Old Invoice Product");

      let invoiceDoc = existingInvoice;
      if (!invoiceDoc) {
        invoiceDoc = new Invoice({
          invoice_number: finalInvoiceNumber,
          customer_id: customer ? customer._id : null,
          shop_id: shopId,
          created_by: user.userId,
          send_whatsapp: false,
        });
      }

      invoiceDoc.invoice_date = parsedInvoiceDate;
      invoiceDoc.customer_id = customer ? customer._id : null;
      invoiceDoc.payment_status = finalPaymentStatus;
      invoiceDoc.payment_mode = payment_mode || "CASH";
      invoiceDoc.subtotal = finalTotal;
      invoiceDoc.discount = 0;
      invoiceDoc.old_item_exchange_price = 0;
      invoiceDoc.tax = 0;
      invoiceDoc.total_amount = finalTotal;
      invoiceDoc.amount_paid = finalPaid;
      invoiceDoc.amount_due = finalDue;
      invoiceDoc.payments = paymentsList;
      invoiceDoc.is_opening_due = openingDueFlag;
      invoiceDoc.is_old_invoice = true;
      invoiceDoc.bill_photo_url = bill_photo_url || null;
      invoiceDoc.transaction_reference = transaction_reference || null;
      if (bill_photo_url) {
        invoiceDoc.extra_documents = [bill_photo_url];
      }
      invoiceDoc.notes = notes ? String(notes).trim() : (openingDueFlag ? "Opening Due (Purana Baaki)" : "Old Invoice Quick Entry");
      invoiceDoc.services = openingDueFlag
        ? [
            {
              product_name: "Opening Due (Purana Baaki)",
              selling_price: finalDue,
              quantity: 1,
              notes: notes || "Purane register ka baaki hisaab",
            },
          ]
        : [
            {
              product_name: finalProductName,
              selling_price: finalTotal,
              quantity: 1,
              notes: notes || "",
            },
          ];

      await invoiceDoc.save({ session });

      // 8. Calculate warranty details
      const months =
        warranty_duration_months !== undefined &&
        warranty_duration_months !== null &&
        String(warranty_duration_months).trim() !== ""
          ? Math.max(0, parseInt(warranty_duration_months, 10) || 0)
          : 0;

      let warrantyEndDate = null;
      if (months > 0) {
        warrantyEndDate = new Date(parsedInvoiceDate);
        warrantyEndDate.setMonth(warrantyEndDate.getMonth() + months);
      }

      // 9. Save or Update InvoiceItem
      let invoiceItem = null;
      if (existingInvoice) {
        invoiceItem = await InvoiceItem.findOne({
          invoice_id: existingInvoice._id,
          shop_id: shopId,
          deleted_at: null,
        }).session(session);
      }

      if (!invoiceItem) {
        invoiceItem = new InvoiceItem({
          invoice_id: invoiceDoc._id,
          shop_id: shopId,
          item_type: "PRODUCT",
          quantity: 1,
          status: "ACTIVE",
        });
      }

      invoiceItem.serial_number = serialUpper;
      invoiceItem.has_no_serial = isNoSerial;
      invoiceItem.product_name = finalProductName;
      if (company && String(company).trim()) {
        invoiceItem.company = String(company).trim();
      }
      if (model_number && String(model_number).trim()) {
        invoiceItem.model_number = String(model_number).trim();
      }
      invoiceItem.product_category = "OTHER";
      invoiceItem.selling_price = finalTotal;
      invoiceItem.warranty_start_date = parsedInvoiceDate;
      invoiceItem.warranty_duration_months = months;
      invoiceItem.warranty_end_date = warrantyEndDate;
      invoiceItem.warranty_type = "STANDARD";
      invoiceItem.notes = notes ? String(notes).trim() : "";

      await invoiceItem.save({ session });

      // 10. Sync InventoryItem & audit log
      let invItem = await InventoryItem.findOne({
        shop_id: shopId,
        serial_number: serialUpper,
        deleted_at: null,
      }).session(session);

      const previousStatus = invItem?.status || "IN_STOCK";

      if (invItem) {
        invItem.status = "SOLD";
        invItem.sold_at = parsedInvoiceDate;
        invItem.invoice_id = invoiceDoc._id;
        invItem.invoice_item_id = invoiceItem._id;
        await invItem.save({ session });
      } else {
        invItem = new InventoryItem({
          shop_id: shopId,
          serial_number: serialUpper,
          product_name: finalProductName,
          status: "SOLD",
          sold_at: parsedInvoiceDate,
          invoice_id: invoiceDoc._id,
          invoice_item_id: invoiceItem._id,
        });
        await invItem.save({ session });
      }

      await InventoryAuditLog.create(
        [
          {
            shop_id: shopId,
            inventory_item_id: invItem._id,
            user_id: user.userId,
            action: "STATUS_CHANGE",
            previous_state: { status: previousStatus },
            new_state: { status: "SOLD", invoice_id: invoiceDoc._id },
            notes: `Quick historical entry for invoice ${finalInvoiceNumber}`,
          },
        ],
        { session },
      );

      await session.commitTransaction();
      session.endSession();

      const now = new Date();
      const isExpired = warrantyEndDate ? warrantyEndDate < now : false;
      const warrantyStatus =
        months > 0 ? (isExpired ? "EXPIRED" : "ACTIVE") : "UNAVAILABLE";

      return res.status(existingInvoice ? 200 : 201).json({
        success: true,
        message: existingInvoice ? "Old invoice updated successfully" : "Old invoice saved successfully",
        data: {
          invoice: {
            _id: invoiceDoc._id,
            invoice_number: invoiceDoc.invoice_number,
            invoice_date: invoiceDoc.invoice_date,
            payment_status: invoiceDoc.payment_status,
            total_amount: invoiceDoc.total_amount,
            amount_paid: invoiceDoc.amount_paid,
            amount_due: invoiceDoc.amount_due,
            is_opening_due: invoiceDoc.is_opening_due,
            bill_photo_url: invoiceDoc.bill_photo_url,
          },
          customer: customer
            ? {
                _id: customer._id,
                full_name: customer.full_name,
                whatsapp_number: customer.whatsapp_number,
              }
            : null,
          item: {
            _id: invoiceItem._id,
            serial_number: invoiceItem.serial_number,
            product_name: invoiceItem.product_name,
            company: invoiceItem.company,
            model_number: invoiceItem.model_number,
          },
          warranty: {
            has_warranty: months > 0,
            duration_months: months,
            start_date: parsedInvoiceDate,
            end_date: warrantyEndDate,
            is_expired: isExpired,
            status: warrantyStatus,
          },
        },
      });
    } catch (error) {
      await session.abortTransaction();
      session.endSession();
      console.error("Create old invoice quick entry error:", error);
      return res.status(500).json({
        success: false,
        message: error.message || "Failed to save old invoice quick entry",
      });
    }
  }
}
