import React, { useState, useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  History,
  ShieldCheck,
  User,
  Phone,
  Tag,
  Calendar,
  Clock,
  CheckCircle2,
  AlertCircle,
  ChevronDown,
  RotateCcw,
  PlusCircle,
  FileText,
  UserCheck,
  UserPlus,
  ScanLine,
  IndianRupee,
  Wallet,
  Camera,
  ImagePlus,
  X,
  CreditCard,
  Edit3,
} from "lucide-react";
import {
  useCreateOldInvoiceQuickEntryMutation,
  useSearchCustomerMutation,
  useCheckSerialNumberMutation,
  useGetInvoiceByIdQuery,
} from "../../features/invoices/invoiceApi.js";
import { Button, LoadingSpinner } from "../../components/ui/index.js";
import SerialScanner from "../../components/invoice/SerialScanner.jsx";
import { ROUTES } from "../../utils/constants.js";
import { formatDate } from "../../utils/date.js";
import { getToken } from "../../utils/token.js";

const API_BASE_URL =
  import.meta.env.VITE_ENVIRONMENT === "production"
    ? import.meta.env.VITE_PROD_API_URL
    : import.meta.env.VITE_LOCAL_API_URL;

// Helper to compress image before uploading
const compressImage = (file) =>
  new Promise((resolve, reject) => {
    const MAX_PX = 1000;
    const QUALITY = 0.8;
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const ratio = Math.min(MAX_PX / img.width, MAX_PX / img.height, 1);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * ratio);
      canvas.height = Math.round(img.height * ratio);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Canvas compression failed"));
        },
        "image/jpeg",
        QUALITY,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Failed to load image"));
    };
    img.src = objectUrl;
  });

const OldInvoiceQuickEntry = () => {
  const [searchParams] = useSearchParams();
  const editInvoiceId = searchParams.get("id") || searchParams.get("invoice_id");

  // Query invoice if in edit mode
  const { data: editInvoiceData, isLoading: isLoadingEditData } =
    useGetInvoiceByIdQuery(editInvoiceId, {
      skip: !editInvoiceId,
    });

  // Mandatory Fields
  const [skipCustomer, setSkipCustomer] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [mobileNumber, setMobileNumber] = useState("");
  const [serialNumber, setSerialNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");

  // Payment Details (Optional)
  const [billAmount, setBillAmount] = useState("");
  const [paidAmount, setPaidAmount] = useState("");
  const [dueAmount, setDueAmount] = useState("");
  const [isOpeningDueOnly, setIsOpeningDueOnly] = useState(false);

  // Collapsible "Aur Details" (Optional)
  const [paperInvoiceNumber, setPaperInvoiceNumber] = useState("");
  const [productName, setProductName] = useState("");
  const [company, setCompany] = useState("");
  const [modelNumber, setModelNumber] = useState("");
  const [warrantyMonths, setWarrantyMonths] = useState("");
  const [paymentDate, setPaymentDate] = useState("");
  const [paymentMode, setPaymentMode] = useState("CASH");
  const [transactionReference, setTransactionReference] = useState("");
  const [billPhotoUrl, setBillPhotoUrl] = useState("");
  const [notes, setNotes] = useState("");

  // Customer resolution state
  const [selectedCustomerId, setSelectedCustomerId] = useState(null);
  const [customerMatches, setCustomerMatches] = useState([]);
  const [isSearchingCustomer, setIsSearchingCustomer] = useState(false);
  const [customerSearchStatus, setCustomerSearchStatus] = useState(null); // 'found' | 'new' | null

  // Serial check & scanner state
  const [serialStatus, setSerialStatus] = useState(null); // 'valid' | 'duplicate' | null
  const [serialWarning, setSerialWarning] = useState("");
  const [showScanner, setShowScanner] = useState(false);
  const [hasNoSerial, setHasNoSerial] = useState(false);

  // Photo upload state
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);

  // UI state
  const [showAurDetails, setShowAurDetails] = useState(false);
  const [errors, setErrors] = useState({});
  const [savedResult, setSavedResult] = useState(null);
  const [saveSuccessMessage, setSaveSuccessMessage] = useState("");

  // API mutations
  const [createOldInvoice, { isLoading: isSubmitting }] =
    useCreateOldInvoiceQuickEntryMutation();
  const [searchCustomerApi] = useSearchCustomerMutation();
  const [checkSerialApi] = useCheckSerialNumberMutation();

  const searchDebounceRef = useRef(null);

  // Pre-fill serial from URL query if present (e.g. from Warranty Lookup)
  useEffect(() => {
    const querySerial = searchParams.get("serial");
    if (querySerial && !editInvoiceId) {
      const upper = querySerial.trim().toUpperCase();
      setSerialNumber(upper);
      if (upper.startsWith("NS-")) {
        setHasNoSerial(true);
      }
    }
  }, [searchParams, editInvoiceId]);

  // Load existing invoice data for editing
  useEffect(() => {
    if (editInvoiceData?.invoice) {
      const inv = editInvoiceData.invoice;
      const firstItem =
        editInvoiceData.invoice_items?.[0] ||
        editInvoiceData.items?.[0] ||
        {};

      if (!inv.customer_id) {
        setSkipCustomer(true);
        setCustomerName("");
        setMobileNumber("");
        setSelectedCustomerId(null);
        setCustomerSearchStatus(null);
      } else {
        setSkipCustomer(false);
        setCustomerName(inv.customer_id?.full_name || "");
        setMobileNumber(inv.customer_id?.whatsapp_number || "");
        setSelectedCustomerId(inv.customer_id?._id || null);
        setCustomerSearchStatus("found");
      }

      if (inv.invoice_date) {
        setInvoiceDate(inv.invoice_date.split("T")[0]);
      }

      const serial = firstItem.serial_number || "";
      setSerialNumber(serial);
      setHasNoSerial(Boolean(firstItem.has_no_serial || serial.startsWith("NS-")));

      if (inv.is_opening_due) {
        setIsOpeningDueOnly(true);
        setDueAmount(String(inv.amount_due || inv.total_amount || ""));
        setBillAmount("");
        setPaidAmount("");
      } else if (inv.total_amount > 0 || inv.amount_paid > 0) {
        setIsOpeningDueOnly(false);
        setBillAmount(String(inv.total_amount || ""));
        setPaidAmount(String(inv.amount_paid || ""));
        setDueAmount(String(inv.amount_due || ""));
      }

      setPaperInvoiceNumber(inv.invoice_number || "");
      setProductName(firstItem.product_name !== "Old Invoice Product" ? (firstItem.product_name || "") : "");
      setCompany(firstItem.company || "");
      setModelNumber(firstItem.model_number || "");
      setWarrantyMonths(firstItem.warranty_duration_months ? String(firstItem.warranty_duration_months) : "");
      setPaymentMode(inv.payment_mode || "CASH");
      setTransactionReference(inv.transaction_reference || "");
      setBillPhotoUrl(inv.bill_photo_url || inv.extra_documents?.[0] || "");
      setNotes(inv.notes !== "Old Invoice Quick Entry" ? (inv.notes || "") : "");

      if (
        inv.notes ||
        inv.transaction_reference ||
        firstItem.company ||
        firstItem.model_number ||
        inv.bill_photo_url ||
        firstItem.warranty_duration_months
      ) {
        setShowAurDetails(true);
      }
    }
  }, [editInvoiceData]);

  // Auto-calculate Baaki Rakam (Due Amount)
  const handleBillAmountChange = (val) => {
    setBillAmount(val);
    if (!isOpeningDueOnly) {
      const b = parseFloat(val) || 0;
      const p = parseFloat(paidAmount) || 0;
      if (val === "" && paidAmount === "") {
        setDueAmount("");
      } else {
        const d = Math.max(0, b - p);
        setDueAmount(d > 0 ? String(d) : b > 0 && p >= b ? "0" : "");
      }
    }
  };

  const handlePaidAmountChange = (val) => {
    setPaidAmount(val);
    if (!isOpeningDueOnly) {
      const b = parseFloat(billAmount) || 0;
      const p = parseFloat(val) || 0;
      if (billAmount === "" && val === "") {
        setDueAmount("");
      } else {
        const d = Math.max(0, b - p);
        setDueAmount(d > 0 ? String(d) : b > 0 && p >= b ? "0" : "");
      }
    }
  };

  const handleDueAmountChange = (val) => {
    setDueAmount(val);
    if (isOpeningDueOnly) {
      // Direct opening due entry
      setBillAmount(val);
      setPaidAmount("0");
    }
  };

  const handleToggleOpeningDueOnly = (checked) => {
    setIsOpeningDueOnly(checked);
    if (checked) {
      // Opening due only mode
      const currentDue = dueAmount || billAmount || "";
      setDueAmount(currentDue);
      setBillAmount(currentDue);
      setPaidAmount("0");
    } else {
      // Standard bill amount & jama mode
      const b = parseFloat(billAmount) || 0;
      const p = parseFloat(paidAmount) || 0;
      setDueAmount(b > 0 ? String(Math.max(0, b - p)) : "");
    }
  };

  // Clean phone helper
  const cleanPhoneNumber = (val) => {
    let clean = String(val).replace(/[^\d]/g, "").trim();
    if (clean.startsWith("91") && clean.length === 12) {
      clean = clean.substring(2);
    } else if (clean.startsWith("0") && clean.length === 11) {
      clean = clean.substring(1);
    }
    return clean;
  };

  // Debounced search customer by phone number
  const handleMobileChange = (e) => {
    const rawVal = e.target.value;
    const cleaned = cleanPhoneNumber(rawVal);
    setMobileNumber(cleaned);
    setSavedResult(null);

    if (errors.mobileNumber) {
      setErrors((prev) => ({ ...prev, mobileNumber: "" }));
    }

    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
    }

    if (cleaned.length < 3) {
      setCustomerMatches([]);
      setCustomerSearchStatus(null);
      setSelectedCustomerId(null);
      return;
    }

    searchDebounceRef.current = setTimeout(async () => {
      setIsSearchingCustomer(true);
      try {
        const res = await searchCustomerApi(cleaned).unwrap();
        const foundList = res?.customers || (res?.customer ? [res.customer] : []);

        if (foundList.length > 0) {
          setCustomerMatches(foundList);
          const exact = foundList.find((c) => cleanPhoneNumber(c.whatsapp_number) === cleaned);
          if (exact) {
            setSelectedCustomerId(exact._id);
            setCustomerName(exact.full_name || "");
            setCustomerSearchStatus("found");
          } else {
            setCustomerSearchStatus("multiple");
          }
        } else {
          setCustomerMatches([]);
          setCustomerSearchStatus("new");
          setSelectedCustomerId(null);
        }
      } catch {
        setCustomerMatches([]);
        setCustomerSearchStatus("new");
        setSelectedCustomerId(null);
      } finally {
        setIsSearchingCustomer(false);
      }
    }, 350);
  };

  const handleSelectExistingCustomer = (cust) => {
    setSelectedCustomerId(cust._id);
    setCustomerName(cust.full_name || "");
    setMobileNumber(cleanPhoneNumber(cust.whatsapp_number));
    setCustomerSearchStatus("found");
    setCustomerMatches([]);
  };

  const handleClearSelectedCustomer = () => {
    setSelectedCustomerId(null);
    setCustomerSearchStatus("new");
  };

  // Serial check on blur or change
  const handleSerialBlur = async () => {
    if (hasNoSerial || (serialNumber && serialNumber.startsWith("NS-"))) {
      setSerialStatus(null);
      setSerialWarning("");
      return;
    }

    const cleanSerial = serialNumber.trim().toUpperCase();
    if (!cleanSerial) {
      setSerialStatus(null);
      setSerialWarning("");
      return;
    }

    try {
      const res = await checkSerialApi(cleanSerial).unwrap();
      if (res?.exists) {
        setSerialStatus("duplicate");
        setSerialWarning(`Serial number "${cleanSerial}" is already registered in an invoice for this shop.`);
      } else {
        setSerialStatus("valid");
        setSerialWarning("");
      }
    } catch {
      setSerialStatus(null);
      setSerialWarning("");
    }
  };

  // Date helper chips
  const setQuickDate = (monthsBack) => {
    const d = new Date();
    d.setMonth(d.getMonth() - monthsBack);
    const dateStr = d.toISOString().split("T")[0];
    setInvoiceDate(dateStr);
    if (!paymentDate) {
      setPaymentDate(dateStr);
    }
    if (errors.invoiceDate) {
      setErrors((prev) => ({ ...prev, invoiceDate: "" }));
    }
  };

  // Live calculated warranty expiry
  const getWarrantyPreview = () => {
    const months = parseInt(warrantyMonths, 10);
    if (!invoiceDate || isNaN(months) || months <= 0) {
      return {
        hasWarranty: false,
        statusText: "Warranty details unavailable",
        statusColor:
          "text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-dark-input border-slate-200 dark:border-dark-border",
        expiryDate: null,
      };
    }

    const start = new Date(invoiceDate);
    const end = new Date(start);
    end.setMonth(end.getMonth() + months);

    const isExpired = end < new Date();
    return {
      hasWarranty: true,
      expiryDate: end,
      isExpired,
      statusText: isExpired ? "Warranty Expired" : "Active Warranty",
      statusColor: isExpired
        ? "text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/50"
        : "text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/50",
    };
  };

  const warrantyPreview = getWarrantyPreview();

  // Photo upload handler
  const handlePhotoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setPhotoError("");
    setIsUploadingPhoto(true);

    try {
      const compressed = await compressImage(file);
      const formData = new FormData();
      formData.append("product_images", compressed, "bill_photo.jpg");

      const token = getToken();
      const response = await fetch(`${API_BASE_URL}/files/product-image`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });

      const json = await response.json();
      if (!response.ok || !json.success) {
        throw new Error(json.message || "Failed to upload photo");
      }

      const uploadedUrl = json.data?.images?.[0]?.image_url;
      if (uploadedUrl) {
        setBillPhotoUrl(uploadedUrl);
      }
    } catch (err) {
      console.error("Photo upload error:", err);
      setPhotoError(err.message || "Photo upload failed");
    } finally {
      setIsUploadingPhoto(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (cameraInputRef.current) cameraInputRef.current.value = "";
    }
  };

  // Validate form (Customer details mandatory only when not skipped)
  const validate = () => {
    const newErrors = {};

    if (!skipCustomer) {
      if (!mobileNumber || mobileNumber.length < 10) {
        newErrors.mobileNumber = "Valid 10-digit customer mobile number is required";
      }

      if (!customerName.trim()) {
        newErrors.customerName = "Customer name is required";
      }
    }

    if (!hasNoSerial && !serialNumber.trim()) {
      newErrors.serialNumber = "Product serial number is required";
    }

    if (!invoiceDate) {
      newErrors.invoiceDate = "Original invoice date is required";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // Handle Save
  const handleSave = async (addAnother = false) => {
    if (!validate()) return;

    try {
      const isNoSerial = Boolean(
        hasNoSerial || (serialNumber && serialNumber.startsWith("NS-")),
      );
      const autoSerial = isNoSerial
        ? serialNumber ||
          `NS-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`
        : serialNumber.trim().toUpperCase();

      const payload = {
        invoice_id: editInvoiceId || undefined,
        skip_customer: skipCustomer,
        customer_name: skipCustomer ? undefined : customerName.trim() || undefined,
        mobile_number: skipCustomer ? undefined : mobileNumber.trim() || undefined,
        serial_number: autoSerial,
        has_no_serial: isNoSerial,
        invoice_date: invoiceDate,
        // Payment details
        bill_amount: isOpeningDueOnly
          ? Number(dueAmount) || 0
          : billAmount !== ""
          ? Number(billAmount)
          : undefined,
        paid_amount: isOpeningDueOnly
          ? 0
          : paidAmount !== ""
          ? Number(paidAmount)
          : undefined,
        due_amount: dueAmount !== "" ? Number(dueAmount) : undefined,
        only_due: isOpeningDueOnly,
        is_opening_due: isOpeningDueOnly,
        payment_date: paymentDate || invoiceDate || undefined,
        payment_mode: paymentMode || "CASH",
        transaction_reference: transactionReference.trim() || undefined,
        // Additional details
        warranty_duration_months: warrantyMonths ? Number(warrantyMonths) : 0,
        customer_id: skipCustomer ? undefined : (selectedCustomerId || undefined),
        invoice_number: paperInvoiceNumber.trim() || undefined,
        product_name: productName.trim() || undefined,
        company: company.trim() || undefined,
        model_number: modelNumber.trim() || undefined,
        bill_photo_url: billPhotoUrl.trim() || undefined,
        notes: notes.trim() || undefined,
      };

      const res = await createOldInvoice(payload).unwrap();

      setSavedResult(res);
      setSaveSuccessMessage(
        editInvoiceId
          ? `Old invoice (${res?.invoice?.invoice_number || "updated"}) updated successfully!`
          : `Old invoice (${res?.invoice?.invoice_number || "saved"}) recorded successfully!`,
      );

      if (addAnother) {
        // Clear product & payment fields while keeping customer for convenient batch entry
        setSerialNumber("");
        setHasNoSerial(false);
        setSerialStatus(null);
        setSerialWarning("");
        setBillAmount("");
        setPaidAmount("");
        setDueAmount("");
        setIsOpeningDueOnly(false);
        setPaperInvoiceNumber("");
        setProductName("");
        setCompany("");
        setModelNumber("");
        setBillPhotoUrl("");
        setTransactionReference("");
        setNotes("");
      }
    } catch (err) {
      setErrors({
        submit:
          err?.data?.message ||
          err?.message ||
          "Failed to save old invoice. Please check your inputs.",
      });
    }
  };

  const handleResetForm = () => {
    setSkipCustomer(false);
    setCustomerName("");
    setMobileNumber("");
    setSerialNumber("");
    setHasNoSerial(false);
    setInvoiceDate("");
    setBillAmount("");
    setPaidAmount("");
    setDueAmount("");
    setIsOpeningDueOnly(false);
    setWarrantyMonths("");
    setPaperInvoiceNumber("");
    setProductName("");
    setCompany("");
    setModelNumber("");
    setPaymentDate("");
    setPaymentMode("CASH");
    setTransactionReference("");
    setBillPhotoUrl("");
    setNotes("");
    setSelectedCustomerId(null);
    setCustomerMatches([]);
    setCustomerSearchStatus(null);
    setSerialStatus(null);
    setSerialWarning("");
    setErrors({});
    setSavedResult(null);
    setSaveSuccessMessage("");
  };

  if (isLoadingEditData) {
    return (
      <div className="min-h-[50vh] flex items-center justify-center">
        <LoadingSpinner size="lg" message="Loading invoice details..." />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-dark-bg py-4 sm:py-8 pb-24 md:pb-8">
      <div className="max-w-4xl mx-auto px-3 sm:px-6 space-y-5">
        {/* Navigation & Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-dark-card p-4 sm:p-5 rounded-2xl shadow-xs border border-slate-200 dark:border-dark-border">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 rounded-xl shrink-0 border border-amber-200/60 dark:border-amber-900/40">
              <History className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100">
                  {editInvoiceId ? "Edit Old Invoice" : "Old Invoice Quick Entry"}
                </h1>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300 uppercase tracking-wide">
                  {editInvoiceId ? "Edit Mode" : "Purana Bill"}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Purane bill ki warranty aur hisaab save karein. Customer details na hone par Skip Customer check karke sirf Serial Number aur Date se save karein.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto">
            <Link to={ROUTES.WARRANTY}>
              <Button variant="outline" size="sm" className="text-xs gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-blue-500" />
                Warranty Lookup
              </Button>
            </Link>
            <Link to={ROUTES.INVOICES}>
              <Button variant="outline" size="sm" className="text-xs gap-1.5">
                <FileText className="w-3.5 h-3.5 text-slate-500" />
                All Invoices
              </Button>
            </Link>
          </div>
        </div>

        {/* Success Banner if saved */}
        {savedResult && (
          <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3 animate-in fade-in">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-bold text-sm">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>{saveSuccessMessage || "Old invoice recorded successfully!"}</span>
              </div>
              <div className="flex items-center gap-2">
                <Link
                  to={`${ROUTES.WARRANTY}?serial=${encodeURIComponent(savedResult?.item?.serial_number || "")}`}
                >
                  <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs gap-1.5 shadow-xs">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Warranty Lookup
                  </Button>
                </Link>
                {savedResult?.customer?._id && (
                  <Link to={`/customers/${savedResult.customer._id}`}>
                    <Button variant="outline" size="sm" className="text-xs gap-1.5 bg-white dark:bg-dark-card">
                      <Wallet className="w-3.5 h-3.5 text-indigo-500" />
                      Customer Ledger
                    </Button>
                  </Link>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs pt-2 border-t border-emerald-200/60 dark:border-emerald-900/60 text-slate-700 dark:text-slate-300">
              <div>
                <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Invoice #</span>
                <strong className="font-mono text-slate-900 dark:text-slate-100">
                  {savedResult?.invoice?.invoice_number}
                </strong>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Customer</span>
                <strong className="text-slate-900 dark:text-slate-100">
                  {savedResult?.customer
                    ? `${savedResult.customer.full_name} (${savedResult.customer.whatsapp_number})`
                    : "Not specified (Skipped)"}
                </strong>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Serial Number</span>
                <strong className="font-mono uppercase text-slate-900 dark:text-slate-100">
                  {savedResult?.item?.serial_number}
                </strong>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Payment Status</span>
                <span
                  className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold uppercase mt-0.5 ${
                    savedResult?.invoice?.payment_status === "PAID"
                      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-300"
                      : savedResult?.invoice?.payment_status === "PARTIAL"
                      ? "bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-300"
                      : savedResult?.invoice?.payment_status === "UNPAID"
                      ? "bg-rose-100 text-rose-800 dark:bg-rose-900/60 dark:text-rose-300"
                      : "bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-300"
                  }`}
                >
                  {savedResult?.invoice?.payment_status === "DETAILS_UNAVAILABLE"
                    ? "Details unavailable"
                    : savedResult?.invoice?.is_opening_due
                    ? `Opening Due: ₹${Number(savedResult?.invoice?.amount_due || 0).toLocaleString("en-IN")}`
                    : savedResult?.invoice?.payment_status}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Global Submit Error Alert */}
        {errors.submit && (
          <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl p-3.5 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errors.submit}</span>
          </div>
        )}

        {/* Form Container */}
        <div className="bg-white dark:bg-dark-card rounded-2xl shadow-xs border border-slate-200 dark:border-dark-border divide-y divide-slate-100 dark:divide-dark-border">
          {/* SECTION 1: Customer Details */}
          <div className="p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-full bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold text-xs">
                  1
                </div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wide">
                  Customer Details (ग्राहक जानकारी)
                </h2>
              </div>
              <span
                className={`text-[11px] font-semibold ${
                  skipCustomer
                    ? "text-slate-500 dark:text-slate-400"
                    : "text-rose-500"
                }`}
              >
                {skipCustomer ? "Optional (Skipped)" : "* 2 Mandatory Fields"}
              </span>
            </div>

            {/* Skip Customer Details Checkbox */}
            <div className="bg-slate-50 dark:bg-dark-input/60 p-3 rounded-xl border border-slate-200/80 dark:border-dark-border flex items-start gap-3">
              <input
                id="skip-customer-checkbox"
                type="checkbox"
                checked={skipCustomer}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setSkipCustomer(checked);
                  if (checked) {
                    setErrors((prev) => {
                      const copy = { ...prev };
                      delete copy.customerName;
                      delete copy.mobileNumber;
                      return copy;
                    });
                  }
                }}
                className="mt-0.5 w-4 h-4 rounded text-blue-600 focus:ring-blue-500 border-slate-300 dark:border-dark-border cursor-pointer shrink-0"
              />
              <label
                htmlFor="skip-customer-checkbox"
                className="text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none"
              >
                <span className="font-bold text-slate-900 dark:text-slate-100">
                  Skip Customer Details (ग्राहक जानकारी उपलब्ध नहीं है)
                </span>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Purane bill par customer ka naam ya mobile number nahi hai toh ye check karein. Bill sirf Product Serial Number aur Bill Date ke sath save ho jayega.
                </p>
              </label>
            </div>

            {skipCustomer ? (
              <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/50 rounded-xl text-amber-800 dark:text-amber-300 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Customer details skipped — purana bill bina customer ke save hoga. Serial number se warranty lookup hamesha kaam karega.
                </span>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Field 1: Mobile Number */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                    Customer Mobile Number <span className="text-rose-500 font-bold">*</span>
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                      <Phone className="w-4 h-4" />
                    </div>
                    <input
                      type="tel"
                      maxLength={10}
                      placeholder="Enter 10-digit mobile number"
                      value={mobileNumber}
                      onChange={handleMobileChange}
                      className={`w-full pl-9 pr-9 py-2 text-xs font-mono rounded-xl border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 transition-all ${
                        errors.mobileNumber
                          ? "border-rose-300 focus:ring-rose-400"
                          : "border-slate-300 dark:border-dark-border focus:ring-blue-500"
                      }`}
                    />
                    {isSearchingCustomer && (
                      <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                        <LoadingSpinner size="sm" />
                      </div>
                    )}
                  </div>
                  {errors.mobileNumber && (
                    <p className="text-[11px] text-rose-500 mt-1">{errors.mobileNumber}</p>
                  )}

                  {/* Customer Search Feedback Status */}
                  <div className="mt-1.5 min-h-[20px]">
                    {customerSearchStatus === "found" && (
                      <div className="flex items-center justify-between bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 px-2.5 py-1 rounded-lg text-[11px] border border-emerald-200/60 dark:border-emerald-900/40">
                        <div className="flex items-center gap-1.5">
                          <UserCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          <span>Registered Customer Found</span>
                        </div>
                        <button
                          type="button"
                          onClick={handleClearSelectedCustomer}
                          className="text-emerald-700 hover:text-emerald-900 font-semibold underline text-[10px] cursor-pointer"
                        >
                          Create New Instead
                        </button>
                      </div>
                    )}

                    {customerSearchStatus === "new" && (
                      <div className="flex items-center gap-1.5 text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/30 px-2.5 py-1 rounded-lg text-[11px] border border-blue-200/60 dark:border-blue-900/40">
                        <UserPlus className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                        <span>New Customer — enter name below to register automatically</span>
                      </div>
                    )}

                    {customerMatches.length > 0 && customerSearchStatus === "multiple" && (
                      <div className="mt-1 bg-white dark:bg-dark-card border border-slate-200 dark:border-dark-border rounded-xl shadow-md p-2 space-y-1 z-10">
                        <p className="text-[10px] font-bold text-slate-500 uppercase px-1">
                          Select matching customer:
                        </p>
                        {customerMatches.map((cust) => (
                          <button
                            key={cust._id}
                            type="button"
                            onClick={() => handleSelectExistingCustomer(cust)}
                            className="w-full text-left px-2 py-1.5 hover:bg-slate-100 dark:hover:bg-dark-input rounded-lg flex items-center justify-between text-xs transition-colors"
                          >
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {cust.full_name}
                            </span>
                            <span className="font-mono text-slate-500 text-[11px]">
                              {cust.whatsapp_number}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Field 2: Customer Name */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                    Customer Name <span className="text-rose-500 font-bold">*</span>
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                      <User className="w-4 h-4" />
                    </div>
                    <input
                      type="text"
                      placeholder="e.g. Ramesh Kumar"
                      value={customerName}
                      onChange={(e) => {
                        setCustomerName(e.target.value);
                        if (errors.customerName) {
                          setErrors((prev) => ({ ...prev, customerName: "" }));
                        }
                      }}
                      className={`w-full pl-9 pr-3 py-2 text-xs rounded-xl border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 transition-all ${
                        errors.customerName
                          ? "border-rose-300 focus:ring-rose-400"
                          : "border-slate-300 dark:border-dark-border focus:ring-blue-500"
                      }`}
                    />
                  </div>
                  {errors.customerName && (
                    <p className="text-[11px] text-rose-500 mt-1">{errors.customerName}</p>
                  )}
                  <p className="text-[11px] text-slate-400 mt-1">
                    Existing customer select karne par naam auto-fill ho jata hai.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* SECTION 2: Product Serial & Bill Date */}
          <div className="p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-full bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold text-xs">
                  2
                </div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wide">
                  Product & Invoice Date (प्रोडक्ट और बिल तारीख)
                </h2>
              </div>
              <span className="text-[11px] text-rose-500 font-semibold">* 2 Mandatory Fields</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Field 3: Product Serial Number */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Product Serial Number {!hasNoSerial && <span className="text-rose-500 font-bold">*</span>}
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] text-indigo-600 dark:text-indigo-400 font-semibold hover:underline">
                    <input
                      type="checkbox"
                      checked={Boolean(hasNoSerial || (serialNumber && serialNumber.startsWith("NS-")))}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        if (checked) {
                          const autoSerial = `NS-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
                          setHasNoSerial(true);
                          setSerialNumber(autoSerial);
                          setSerialStatus("valid");
                          setSerialWarning("");
                          if (errors.serialNumber) {
                            setErrors((prev) => ({ ...prev, serialNumber: "" }));
                          }
                        } else {
                          setHasNoSerial(false);
                          setSerialNumber("");
                          setSerialStatus(null);
                          setSerialWarning("");
                        }
                      }}
                      className="w-3.5 h-3.5 text-indigo-600 rounded border-slate-300 dark:border-dark-border focus:ring-indigo-500 cursor-pointer"
                    />
                    <span>No Serial Number</span>
                  </label>
                </div>

                {hasNoSerial || (serialNumber && serialNumber.startsWith("NS-")) ? (
                  <div className="h-[38px] px-3 bg-slate-100 dark:bg-dark-input/80 border border-slate-200 dark:border-dark-border rounded-xl flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 font-medium">
                    <span className="flex items-center gap-1.5 font-bold text-slate-700 dark:text-slate-200">
                      <span className="w-2 h-2 rounded-full bg-slate-400"></span>
                      No Serial Number
                    </span>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      (Ref: {serialNumber || "Auto-assigned"})
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                        <Tag className="w-4 h-4" />
                      </div>
                      <input
                        type="text"
                        placeholder="e.g. EXD150AH9842"
                        value={serialNumber}
                        onChange={(e) => {
                          setSerialNumber(e.target.value.toUpperCase());
                          setSerialStatus(null);
                          setSerialWarning("");
                          if (errors.serialNumber) {
                            setErrors((prev) => ({ ...prev, serialNumber: "" }));
                          }
                        }}
                        onBlur={handleSerialBlur}
                        className={`w-full pl-9 pr-8 py-2 text-xs font-mono uppercase rounded-xl border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 transition-all ${
                          serialStatus === "duplicate" || errors.serialNumber
                            ? "border-rose-400 focus:ring-rose-400"
                            : serialStatus === "valid"
                            ? "border-emerald-400 focus:ring-emerald-400"
                            : "border-slate-300 dark:border-dark-border focus:ring-blue-500"
                        }`}
                      />
                      {serialStatus === "valid" && (
                        <div className="absolute inset-y-0 right-0 pr-2.5 flex items-center pointer-events-none text-emerald-500">
                          <CheckCircle2 className="w-4 h-4" />
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowScanner(true)}
                      title="Scan serial barcode / QR code with camera"
                      className="shrink-0 h-[38px] px-3 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 shadow-xs transition-transform active:scale-95 cursor-pointer"
                      aria-label="Scan serial barcode with camera"
                    >
                      <ScanLine className="w-4 h-4" />
                      <span>Scan</span>
                    </button>
                  </div>
                )}
                {errors.serialNumber && !hasNoSerial && (
                  <p className="text-[11px] text-rose-500 mt-1">{errors.serialNumber}</p>
                )}
                {serialWarning && !hasNoSerial && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-1 flex items-center gap-1 font-medium">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{serialWarning}</span>
                  </p>
                )}
                <p className="text-[11px] text-slate-400 mt-1">
                  {hasNoSerial
                    ? "Dummy serial auto-assigned hai. Is item ko ledger aur invoice list mein track kiya ja sakega."
                    : "Camera se barcode/QR scan karein ya manually enter/edit karein."}
                </p>

                {/* Barcode / QR Scanner Modal */}
                {showScanner && !hasNoSerial && (
                  <SerialScanner
                    onScan={(value) => {
                      const upper = (value || "").toUpperCase().trim();
                      setSerialNumber(upper);
                      setShowScanner(false);
                      if (errors.serialNumber) {
                        setErrors((prev) => ({ ...prev, serialNumber: "" }));
                      }
                      if (upper) {
                        checkSerialApi(upper)
                          .unwrap()
                          .then((res) => {
                            if (res?.exists) {
                              setSerialStatus("duplicate");
                              setSerialWarning(
                                `Serial number "${upper}" is already registered in an invoice for this shop.`,
                              );
                            } else {
                              setSerialStatus("valid");
                              setSerialWarning("");
                            }
                          })
                          .catch(() => {
                            setSerialStatus(null);
                            setSerialWarning("");
                          });
                      }
                    }}
                    onClose={() => setShowScanner(false)}
                  />
                )}
              </div>

              {/* Field 4: Original Invoice Date */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  Original Invoice Date <span className="text-rose-500 font-bold">*</span>
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                    <Calendar className="w-4 h-4" />
                  </div>
                  <input
                    type="date"
                    value={invoiceDate}
                    max={new Date().toISOString().split("T")[0]}
                    onChange={(e) => {
                      setInvoiceDate(e.target.value);
                      if (!paymentDate) setPaymentDate(e.target.value);
                      if (errors.invoiceDate) {
                        setErrors((prev) => ({ ...prev, invoiceDate: "" }));
                      }
                    }}
                    className={`w-full pl-9 pr-3 py-2 text-xs rounded-xl border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 transition-all ${
                      errors.invoiceDate
                        ? "border-rose-300 focus:ring-rose-400"
                        : "border-slate-300 dark:border-dark-border focus:ring-blue-500"
                    }`}
                  />
                </div>
                {errors.invoiceDate && (
                  <p className="text-[11px] text-rose-500 mt-1">{errors.invoiceDate}</p>
                )}

                {/* Quick Date Chips */}
                <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                  <span className="text-[10px] text-slate-400 uppercase font-semibold">Quick Set:</span>
                  <button
                    type="button"
                    onClick={() => setQuickDate(0)}
                    className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-dark-input hover:bg-slate-200 dark:hover:bg-dark-border text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickDate(6)}
                    className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-dark-input hover:bg-slate-200 dark:hover:bg-dark-border text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    6M Ago
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickDate(12)}
                    className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-dark-input hover:bg-slate-200 dark:hover:bg-dark-border text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    1Y Ago
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickDate(24)}
                    className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-dark-input hover:bg-slate-200 dark:hover:bg-dark-border text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    2Y Ago
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickDate(36)}
                    className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-dark-input hover:bg-slate-200 dark:hover:bg-dark-border text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    3Y Ago
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* SECTION 3: Payment Details & Customer Ledger (Optional) */}
          <div className="p-4 sm:p-6 space-y-4 bg-amber-50/20 dark:bg-amber-950/10">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-full bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold text-xs">
                  3
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wide flex items-center gap-1.5">
                    <IndianRupee className="w-3.5 h-3.5 text-emerald-600" />
                    Payment Details (पेमेंट और खाता हिसाब)
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Optional — dukaan ke register ka hisaab customer ledger mein maintain karne ke liye.
                  </p>
                </div>
              </div>

              {/* Toggle for Opening Due Only */}
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-xs font-semibold text-amber-700 dark:text-amber-400 bg-amber-100/70 dark:bg-amber-950/50 px-2.5 py-1 rounded-lg border border-amber-200 dark:border-amber-800">
                <input
                  type="checkbox"
                  checked={isOpeningDueOnly}
                  onChange={(e) => handleToggleOpeningDueOnly(e.target.checked)}
                  className="w-3.5 h-3.5 text-amber-600 rounded border-amber-300 focus:ring-amber-500 cursor-pointer"
                />
                <span>Sirf Baaki Rakam pata hai? (Opening Due)</span>
              </label>
            </div>

            {skipCustomer && (
              <p className="text-[11px] text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-3 py-1.5 rounded-lg border border-amber-200 dark:border-amber-900/50">
                💡 Note: Customer details skip hone ke karan ye bill kisi customer ledger mein link nahi hoga.
              </p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              {/* Field A: Bill Amount (₹) */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  Bill Amount (₹) — कुल बिल रकम
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                    <IndianRupee className="w-3.5 h-3.5" />
                  </div>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    disabled={isOpeningDueOnly}
                    placeholder={isOpeningDueOnly ? "Disabled in opening due" : "e.g. 12000"}
                    value={isOpeningDueOnly ? "" : billAmount}
                    onChange={(e) => handleBillAmountChange(e.target.value)}
                    className={`w-full pl-8 pr-3 py-2 text-xs font-mono rounded-xl border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                      isOpeningDueOnly ? "opacity-50 cursor-not-allowed bg-slate-100 dark:bg-dark-input" : "border-slate-300 dark:border-dark-border"
                    }`}
                  />
                </div>
                <p className="text-[10px] text-slate-400 mt-1">Purane bill ki total value.</p>
              </div>

              {/* Field B: Jama Rakam (₹) */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  Jama Rakam (₹) — पहले से जमा
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                    <IndianRupee className="w-3.5 h-3.5" />
                  </div>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    disabled={isOpeningDueOnly}
                    placeholder={isOpeningDueOnly ? "₹0 (Opening Due)" : "e.g. 8000"}
                    value={isOpeningDueOnly ? "0" : paidAmount}
                    onChange={(e) => handlePaidAmountChange(e.target.value)}
                    className={`w-full pl-8 pr-3 py-2 text-xs font-mono rounded-xl border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                      isOpeningDueOnly ? "opacity-50 cursor-not-allowed bg-slate-100 dark:bg-dark-input" : "border-slate-300 dark:border-dark-border"
                    }`}
                  />
                </div>
                <p className="text-[10px] text-slate-400 mt-1">Customer pehle hi kitna de chuka hai.</p>
              </div>

              {/* Field C: Baaki Rakam (₹) */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  Baaki Rakam (₹) — बचा हुआ हिसाब
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                    <IndianRupee className="w-3.5 h-3.5" />
                  </div>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="e.g. 4000"
                    value={dueAmount}
                    onChange={(e) => handleDueAmountChange(e.target.value)}
                    className="w-full pl-8 pr-3 py-2 text-xs font-mono font-bold rounded-xl border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-rose-600 dark:text-rose-400 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500"
                  />
                </div>
                <p className="text-[10px] text-slate-400 mt-1">
                  {isOpeningDueOnly
                    ? "Seedha baaki rakam likhein (Opening Due)."
                    : "Bill aur Jama se auto-calculate hoti hai."}
                </p>
              </div>
            </div>

            {/* Live Customer Ledger Impact Preview */}
            <div className="p-3 bg-white dark:bg-dark-card rounded-xl border border-slate-200 dark:border-dark-border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Wallet className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="text-slate-700 dark:text-slate-300">
                  {isOpeningDueOnly && parseFloat(dueAmount) > 0 ? (
                    <>
                      <strong>Opening Due Record:</strong> Customer ke khate mein{" "}
                      <strong className="text-rose-600 font-mono">
                        ₹{Number(dueAmount).toLocaleString("en-IN")} (Debit)
                      </strong>{" "}
                      baaki darj hoga. Baad mein jama hone par hisaab kam ho jayega.
                    </>
                  ) : parseFloat(billAmount) > 0 ? (
                    <>
                      <strong>Ledger Posting:</strong> Bill{" "}
                      <strong className="font-mono text-slate-900 dark:text-slate-100">
                        ₹{Number(billAmount).toLocaleString("en-IN")}
                      </strong>{" "}
                      (Debit) | Jama{" "}
                      <strong className="font-mono text-emerald-600">
                        ₹{Number(paidAmount || 0).toLocaleString("en-IN")}
                      </strong>{" "}
                      (Credit) $\rightarrow$ Baaki:{" "}
                      <strong className="font-mono text-rose-600">
                        ₹{Number(dueAmount || 0).toLocaleString("en-IN")}
                      </strong>
                    </>
                  ) : (
                    <span className="text-slate-500 italic">
                      Payment details blank hain $\rightarrow$ Warranty save ho jayegi aur khate mein status{" "}
                      <strong>“Details unavailable”</strong> dikhega (zero impact on balance).
                    </span>
                  )}
                </span>
              </div>

              <div>
                <span
                  className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                    isOpeningDueOnly && parseFloat(dueAmount) > 0
                      ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                      : parseFloat(billAmount) > 0 && parseFloat(paidAmount) >= parseFloat(billAmount)
                      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                      : parseFloat(paidAmount) > 0
                      ? "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300"
                      : parseFloat(dueAmount) > 0
                      ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300"
                      : "bg-slate-100 text-slate-600 dark:bg-dark-input dark:text-slate-400"
                  }`}
                >
                  {isOpeningDueOnly && parseFloat(dueAmount) > 0
                    ? "Opening Due"
                    : parseFloat(billAmount) > 0 && parseFloat(paidAmount) >= parseFloat(billAmount)
                    ? "Fully Paid"
                    : parseFloat(paidAmount) > 0
                    ? "Partial Due"
                    : parseFloat(dueAmount) > 0
                    ? "Full Due"
                    : "Details unavailable"}
                </span>
              </div>
            </div>
          </div>

          {/* SECTION 4: Collapsible "Aur Details" Section */}
          <div className="p-4 sm:p-6 space-y-3">
            <button
              type="button"
              onClick={() => setShowAurDetails((prev) => !prev)}
              className="flex items-center justify-between w-full text-left text-xs font-semibold text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 py-1 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <ChevronDown
                  className={`w-4 h-4 text-blue-500 transition-transform duration-200 ${
                    showAurDetails ? "rotate-180" : ""
                  }`}
                />
                <span className="font-bold">
                  Aur Details (Optional) — बिल नंबर, ब्रांड/मॉडल, वारंटी अवधि, पेमेंट मोड, फोटो
                </span>
              </span>
              <span className="text-[11px] font-normal text-slate-400">
                {showAurDetails ? "Hide Details" : "Show More Details"}
              </span>
            </button>

            {showAurDetails && (
              <div className="pt-3 border-t border-slate-100 dark:border-dark-border space-y-4 animate-in fade-in duration-200">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                  {/* Purana Bill Number */}
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Purana Bill Number (Manual / Paper #)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. BILL-2023-89 (Auto if blank)"
                      value={paperInvoiceNumber}
                      onChange={(e) => setPaperInvoiceNumber(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs font-mono rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                    <p className="text-[10px] text-slate-400 mt-0.5">Blank chhodne par automatic number milega.</p>
                  </div>

                  {/* Product Name */}
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Product Name (Optional)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Tubular Inverter Battery"
                      value={productName}
                      onChange={(e) => setProductName(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>

                  {/* Brand / Company */}
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Brand / Company (Optional)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Exide, Luminous, Amaron"
                      value={company}
                      onChange={(e) => setCompany(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>

                  {/* Model Number */}
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Model Number (Optional)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. IT500, RC18000"
                      value={modelNumber}
                      onChange={(e) => setModelNumber(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>

                  {/* Payment Mode */}
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Payment Mode (Optional)
                    </label>
                    <select
                      value={paymentMode}
                      onChange={(e) => setPaymentMode(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    >
                      <option value="CASH">CASH (नकद)</option>
                      <option value="UPI">UPI (PhonePe, GPay, Paytm)</option>
                      <option value="CARD">CARD (डेबिट/क्रेडिट कार्ड)</option>
                      <option value="BANK_TRANSFER">BANK TRANSFER (NEFT/RTGS)</option>
                      <option value="CHEQUE">CHEQUE (चेक)</option>
                    </select>
                  </div>

                  {/* Transaction Reference */}
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Transaction Reference / Cheque #
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. UTR12345678 or Cheque 9821"
                      value={transactionReference}
                      onChange={(e) => setTransactionReference(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs font-mono rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>

                  {/* Payment Date */}
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Payment Date (Optional)
                    </label>
                    <input
                      type="date"
                      value={paymentDate || invoiceDate}
                      onChange={(e) => setPaymentDate(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>

                  {/* Short Note */}
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Short Note / Remarks (Optional)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Purana register record, customer promised balance next month"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                </div>

                {/* Warranty Period Quick Selector in Aur Details */}
                <div className="p-3 bg-slate-50/80 dark:bg-dark-input/40 rounded-xl border border-slate-200/80 dark:border-dark-border/80 space-y-2">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-amber-500" />
                      <span>Warranty Period (Optional)</span>
                      <span className="text-[10px] text-slate-400 font-normal">(Agar bill par available ho)</span>
                    </label>

                    <div className="flex items-center gap-1 flex-wrap">
                      {[
                        { label: "None", val: "" },
                        { label: "6M", val: "6" },
                        { label: "12M", val: "12" },
                        { label: "18M", val: "18" },
                        { label: "24M", val: "24" },
                        { label: "36M", val: "36" },
                      ].map((opt) => (
                        <button
                          key={opt.label}
                          type="button"
                          onClick={() => setWarrantyMonths(opt.val)}
                          className={`px-2 py-0.5 text-[10px] font-semibold rounded-md transition-all cursor-pointer ${
                            warrantyMonths === opt.val
                              ? "bg-amber-500 text-white shadow-xs"
                              : "bg-white dark:bg-dark-card text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-dark-border hover:bg-slate-100 dark:hover:bg-dark-border"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                    <div>
                      <input
                        type="number"
                        min={0}
                        placeholder="e.g. 12 or 24 (Months)"
                        value={warrantyMonths}
                        onChange={(e) => setWarrantyMonths(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500"
                      />
                    </div>

                    {/* Live Expiry Preview */}
                    <div
                      className={`px-3 py-1.5 rounded-lg border text-xs flex items-center justify-between ${warrantyPreview.statusColor}`}
                    >
                      <span>Calculated Status:</span>
                      <strong className="font-semibold uppercase tracking-wide">
                        {warrantyPreview.statusText}
                      </strong>
                    </div>
                  </div>

                  {warrantyPreview.hasWarranty && warrantyPreview.expiryDate && (
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 flex items-center justify-between pt-1 border-t border-slate-200/60 dark:border-dark-border/40">
                      <span>Warranty Expiry Date:</span>
                      <strong className="font-mono text-slate-900 dark:text-slate-100">
                        {formatDate(warrantyPreview.expiryDate)}
                      </strong>
                    </p>
                  )}
                </div>

                {/* Bill Ki Photo Upload */}
                <div className="pt-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Bill Ki Photo (Optional) — Purane bill ya register page ki tasveer
                  </label>

                  {billPhotoUrl ? (
                    <div className="flex items-center gap-3 p-2 bg-slate-50 dark:bg-dark-input rounded-xl border border-slate-200 dark:border-dark-border">
                      <img
                        src={billPhotoUrl}
                        alt="Bill Document"
                        className="w-16 h-16 object-cover rounded-lg border border-slate-200 dark:border-dark-border"
                      />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                          Bill photo attached
                        </p>
                        <a
                          href={billPhotoUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] text-blue-600 hover:underline"
                        >
                          View Full Image
                        </a>
                      </div>
                      <button
                        type="button"
                        onClick={() => setBillPhotoUrl("")}
                        className="p-1.5 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-lg cursor-pointer"
                        title="Remove photo"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      {/* Camera Button */}
                      <label className="flex items-center gap-1.5 px-3 py-2 bg-white dark:bg-dark-card border border-slate-300 dark:border-dark-border rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-dark-input cursor-pointer shadow-2xs">
                        <Camera className="w-4 h-4 text-blue-500" />
                        <span>Take Photo</span>
                        <input
                          ref={cameraInputRef}
                          type="file"
                          accept="image/*"
                          capture="environment"
                          className="hidden"
                          onChange={handlePhotoUpload}
                          disabled={isUploadingPhoto}
                        />
                      </label>

                      {/* File Pick Button */}
                      <label className="flex items-center gap-1.5 px-3 py-2 bg-white dark:bg-dark-card border border-slate-300 dark:border-dark-border rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-dark-input cursor-pointer shadow-2xs">
                        <ImagePlus className="w-4 h-4 text-emerald-500" />
                        <span>Choose File</span>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={handlePhotoUpload}
                          disabled={isUploadingPhoto}
                        />
                      </label>

                      {isUploadingPhoto && (
                        <div className="flex items-center gap-1.5 text-xs text-blue-600">
                          <LoadingSpinner size="sm" />
                          <span>Uploading bill...</span>
                        </div>
                      )}
                    </div>
                  )}
                  {photoError && (
                    <p className="text-[11px] text-rose-500 mt-1">{photoError}</p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Form Action Buttons */}
          <div className="p-4 sm:p-6 bg-slate-50/50 dark:bg-dark-card rounded-b-2xl flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={handleResetForm}
              className="text-xs text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 flex items-center gap-1.5 py-1 px-2 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Form
            </button>

            <div className="flex items-center gap-2.5">
              {!editInvoiceId && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={() => handleSave(true)}
                  className="text-xs gap-1.5 border-slate-300 dark:border-dark-border cursor-pointer"
                >
                  <PlusCircle className="w-3.5 h-3.5 text-slate-500" />
                  Save & Add Another
                </Button>
              )}

              <Button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleSave(false)}
                className="bg-blue-600 hover:bg-blue-700 text-white text-xs gap-1.5 shadow-sm px-5 cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <LoadingSpinner size="sm" />
                    <span>Saving...</span>
                  </>
                ) : editInvoiceId ? (
                  <>
                    <Edit3 className="w-4 h-4" />
                    <span>Update Old Invoice</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Save Old Invoice</span>
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>

        {/* Feature summary card for user peace-of-mind */}
        <div className="p-4 rounded-xl bg-white dark:bg-dark-card border border-slate-200/80 dark:border-dark-border/80 text-slate-600 dark:text-slate-400 text-xs space-y-1.5">
          <h4 className="font-bold text-slate-800 dark:text-slate-200 text-xs uppercase tracking-wider flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-500" />
            Warranty Desk Old Invoice & Ledger Guide
          </h4>
          <p className="text-[11px] leading-relaxed">
            • <strong>Sirf 4 Fields Mandatory:</strong> Customer Name, Mobile Number, Product Serial Number, Original Invoice Date.
          </p>
          <p className="text-[11px] leading-relaxed">
            • <strong>Hisaab & Customer Ledger:</strong> Bill Amount aur Jama Rakam bharne par Baaki Rakam auto-calculate hoti hai. Agar sirf baaki hisaab likha hai, toh <em>“Sirf Baaki Rakam pata hai”</em> tick karke direct Opening Due darj karein.
          </p>
          <p className="text-[11px] leading-relaxed">
            • <strong>Details Unavailable:</strong> Payment details khali chhodne par bhi warranty turant save hoti hai aur ledger mein status <strong>“Details unavailable”</strong> dikhta hai bina balance disturb kiye.
          </p>
          <p className="text-[11px] leading-relaxed">
            • <strong>No Duplicate Postings:</strong> Purane bill ko edit karne par customer ledger mein double entry nahi banti; hisaab in-place update hota hai.
          </p>
        </div>
      </div>
    </div>
  );
};

export default OldInvoiceQuickEntry;
