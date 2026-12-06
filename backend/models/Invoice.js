import mongoose from "mongoose";

const invoiceSchema = new mongoose.Schema(
  {
    invoice_id: {
      type: String,
      required: true,
      unique: true,
      default: () => new mongoose.Types.ObjectId().toString(),
    },
    invoice_number: {
      type: String,
      required: true,
      trim: true,
    },
    customer_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: false,
      default: null,
    },
    shop_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Shop",
      required: true,
    },
    invoice_date: {
      type: Date,
      required: true,
    },
    payment_status: {
      type: String,
      enum: ["PAID", "PARTIAL", "UNPAID", "DETAILS_UNAVAILABLE"],
      default: "UNPAID",
    },
    payment_mode: {
      type: String,
      enum: [
        "EMI",
        "CASH",
        "UPI",
        "CARD",
        "BANK_TRANSFER",
        "CHEQUE",
        "MIXED",
        "CREDIT",
        "ADVANCE",
        "ADVANCE_WALLET",
      ],
      default: "CASH",
    },
    is_old_invoice: {
      type: Boolean,
      default: false,
    },
    is_opening_due: {
      type: Boolean,
      default: false,
    },
    bill_photo_url: {
      type: String,
      default: null,
    },
    transaction_reference: {
      type: String,
      default: null,
      trim: true,
    },
    emi: {
      type: new mongoose.Schema({
        amount: { type: Number, required: true, min: 0.01 },
        installments: { type: Number, required: true, min: 1, max: 360 },
        first_due_date: { type: String, required: true },
        reminder_days_before: { type: Number, default: 3, min: 1, max: 28 },
        enabled: { type: Boolean, default: true },
      }, { _id: false }),
      default: null,
    },
    advance_amount_used: {
      type: Number,
      default: 0,
      min: 0,
    },
    subtotal: {
      type: Number,
      required: true,
      min: 0,
    },
    discount: {
      type: Number,
      default: 0,
      min: 0,
    },
    old_item_exchange_price: {
      type: Number,
      default: 0,
      min: 0,
    },
    excess_exchange_credit: {
      type: Number,
      default: 0,
      min: 0,
    },
    tax: {
      type: Number,
      default: 0,
      min: 0,
    },
    amount_paid: {
      type: Number,
      default: 0,
      min: 0,
    },
    amount_due: {
      type: Number,
      default: 0,
      min: 0,
    },
    due_date: {
      type: Date,
    },
    total_amount: {
      type: Number,
      required: true,
      min: 0,
    },
    created_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // Attachments & WhatsApp Status
    invoice_pdf: {
      type: String, // Cloudinary URL
    },
    pdf_public_id: {
      type: String, // Cloudinary public ID for deletion/management
    },
    pdf_error: {
      type: String, // Recorded error message if PDF auto-generation failed
    },
    send_whatsapp: {
      type: Boolean,
      default: true,
    },
    whatsapp_sent: {
      type: Boolean,
      default: false,
    },
    whatsapp_sent_at: {
      type: Date,
    },
    signed_invoice: {
      type: String,
    },
    extra_documents: [
      {
        type: String,
      },
    ],
    notes: {
      type: String,
      trim: true,
    },
    payments: [
      {
        amount: {
          type: Number,
          required: true,
        },
        payment_method: {
          type: String,
          default: "CASH",
        },
        payment_date: {
          type: Date,
          default: Date.now,
        },
        notes: {
          type: String,
          trim: true,
        },
        recorded_by: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
      },
    ],
    // Standalone Service Items (for billing & repairs)
    services: [
      {
        product_name: {
          type: String,
          required: true,
          trim: true,
        },
        service_category: {
          type: String,
          trim: true,
          default: "REPAIR",
        },
        selling_price: {
          type: Number,
          required: true,
          min: 0,
        },
        cost_price: {
          type: Number,
          default: 0,
        },
        quantity: {
          type: Number,
          default: 1,
          min: 1,
        },
        notes: {
          type: String,
          trim: true,
        },
        product_images: [
          {
            type: String,
          },
        ],
      },
    ],
    deleted_at: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

// Indexes
invoiceSchema.index(
  { invoice_number: 1, shop_id: 1, deleted_at: 1 },
  { unique: true },
);
invoiceSchema.index({ invoice_id: 1, deleted_at: 1 });
invoiceSchema.index({ customer_id: 1, deleted_at: 1 });
invoiceSchema.index({ shop_id: 1, deleted_at: 1, invoice_date: -1 });
invoiceSchema.index({ shop_id: 1, deleted_at: 1, payment_status: 1, due_date: 1 });
invoiceSchema.index({ shop_id: 1, deleted_at: 1, createdAt: -1 });
invoiceSchema.index({ shop_id: 1, deleted_at: 1 });
invoiceSchema.index({ invoice_date: 1, deleted_at: 1 });
invoiceSchema.index({ payment_status: 1, deleted_at: 1 });

// Virtual for active invoices
invoiceSchema.virtual("isActive").get(function () {
  return this.deleted_at === null;
});

// Virtual populate for invoice items
invoiceSchema.virtual("invoice_items", {
  ref: "InvoiceItem",
  localField: "_id",
  foreignField: "invoice_id",
  justOne: false,
});

const Invoice = mongoose.model("Invoice", invoiceSchema);

export default Invoice;
