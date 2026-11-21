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
} from "lucide-react";
import {
  useCreateOldInvoiceQuickEntryMutation,
  useSearchCustomerMutation,
  useCheckSerialNumberMutation,
} from "../../features/invoices/invoiceApi.js";
import { Button, LoadingSpinner } from "../../components/ui/index.js";
import SerialScanner from "../../components/invoice/SerialScanner.jsx";
import { ROUTES } from "../../utils/constants.js";
import { formatDate } from "../../utils/date.js";

const OldInvoiceQuickEntry = () => {
  const [searchParams] = useSearchParams();

  // 4 Mandatory Fields
  const [customerName, setCustomerName] = useState("");
  const [mobileNumber, setMobileNumber] = useState("");
  const [serialNumber, setSerialNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");

  // Optional Fields
  const [warrantyMonths, setWarrantyMonths] = useState("");
  const [paperInvoiceNumber, setPaperInvoiceNumber] = useState("");
  const [productName, setProductName] = useState("");
  const [notes, setNotes] = useState("");

  // Customer resolution state
  const [selectedCustomerId, setSelectedCustomerId] = useState(null);
  const [customerMatches, setCustomerMatches] = useState([]);
  const [isSearchingCustomer, setIsSearchingCustomer] = useState(false);
  const [customerSearchStatus, setCustomerSearchStatus] = useState(null); // 'found' | 'new' | null

  // Serial check state
  const [serialStatus, setSerialStatus] = useState(null); // 'valid' | 'duplicate' | null
  const [serialWarning, setSerialWarning] = useState("");
  const [showScanner, setShowScanner] = useState(false);
  const [hasNoSerial, setHasNoSerial] = useState(false);

  // UI state
  const [showOptionalFields, setShowOptionalFields] = useState(false);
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
    if (querySerial) {
      const upper = querySerial.trim().toUpperCase();
      setSerialNumber(upper);
      if (upper.startsWith("NS-")) {
        setHasNoSerial(true);
      }
    }
  }, [searchParams]);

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
          // If exact phone match, auto-select first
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
        statusColor: "text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-dark-input border-slate-200 dark:border-dark-border",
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

  // Validate form
  const validate = () => {
    const newErrors = {};

    if (!mobileNumber || mobileNumber.length < 10) {
      newErrors.mobileNumber = "Valid 10-digit customer mobile number is required";
    }

    if (!customerName.trim()) {
      newErrors.customerName = "Customer name is required";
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
        customer_name: customerName.trim(),
        mobile_number: mobileNumber.trim(),
        serial_number: autoSerial,
        has_no_serial: isNoSerial,
        invoice_date: invoiceDate,
        warranty_duration_months: warrantyMonths ? Number(warrantyMonths) : 0,
        customer_id: selectedCustomerId || undefined,
        invoice_number: paperInvoiceNumber.trim() || undefined,
        product_name: productName.trim() || undefined,
        notes: notes.trim() || undefined,
      };

      const res = await createOldInvoice(payload).unwrap();

      setSavedResult(res);
      setSaveSuccessMessage(`Old invoice (${res?.invoice?.invoice_number || "saved"}) recorded successfully!`);

      if (addAnother) {
        // Clear product fields while keeping customer for convenient batch entry
        setSerialNumber("");
        setHasNoSerial(false);
        setSerialStatus(null);
        setSerialWarning("");
        setPaperInvoiceNumber("");
        setNotes("");
        // Keep customer and invoiceDate as defaults for rapid entry
      }
    } catch (err) {
      setErrors({
        submit: err?.data?.message || err?.message || "Failed to save old invoice. Please check your inputs.",
      });
    }
  };

  const handleResetForm = () => {
    setCustomerName("");
    setMobileNumber("");
    setSerialNumber("");
    setHasNoSerial(false);
    setInvoiceDate("");
    setWarrantyMonths("");
    setPaperInvoiceNumber("");
    setProductName("");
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

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-dark-bg py-4 sm:py-8">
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
                  Old Invoice Quick Entry
                </h1>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300 uppercase tracking-wide">
                  Purana Bill
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Sirf 4 mandatory fields bharein aur serial number se instant warranty check enable karein.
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
          <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-bold text-sm">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>{saveSuccessMessage || "Old invoice recorded successfully!"}</span>
              </div>
              <div className="flex items-center gap-2">
                <Link to={`${ROUTES.WARRANTY}?serial=${encodeURIComponent(savedResult?.item?.serial_number || "")}`}>
                  <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs gap-1.5 shadow-xs">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Check in Warranty Lookup
                  </Button>
                </Link>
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
                  {savedResult?.customer?.full_name} ({savedResult?.customer?.whatsapp_number})
                </strong>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Serial Number</span>
                <strong className="font-mono uppercase text-slate-900 dark:text-slate-100">
                  {savedResult?.item?.serial_number}
                </strong>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Warranty Status</span>
                <span
                  className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold uppercase mt-0.5 ${
                    savedResult?.warranty?.status === "ACTIVE"
                      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-300"
                      : savedResult?.warranty?.status === "EXPIRED"
                      ? "bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-300"
                      : "bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-300"
                  }`}
                >
                  {savedResult?.warranty?.status === "ACTIVE"
                    ? "Active Warranty"
                    : savedResult?.warranty?.status === "EXPIRED"
                    ? "Warranty Expired"
                    : "Warranty details unavailable"}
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
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-full bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold text-xs">
                  1
                </div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wide">
                  Customer Details (ग्राहक जानकारी)
                </h2>
              </div>
              <span className="text-[11px] text-rose-500 font-semibold">* 2 Mandatory Fields</span>
            </div>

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
                        className="text-emerald-700 hover:text-emerald-900 font-semibold underline text-[10px]"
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
          </div>

          {/* SECTION 2: Product & Invoice Details */}
          <div className="p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-full bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold text-xs">
                  2
                </div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wide">
                  Product & Invoice Details (बिल और वारंटी)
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
                    ? "Dummy serial auto-generate ho gaya hai. Bill save hone par yeh reference use hoga."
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
                    className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-dark-input hover:bg-slate-200 dark:hover:bg-dark-border text-slate-700 dark:text-slate-300"
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickDate(6)}
                    className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-dark-input hover:bg-slate-200 dark:hover:bg-dark-border text-slate-700 dark:text-slate-300"
                  >
                    6M Ago
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickDate(12)}
                    className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-dark-input hover:bg-slate-200 dark:hover:bg-dark-border text-slate-700 dark:text-slate-300"
                  >
                    1Y Ago
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickDate(24)}
                    className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-dark-input hover:bg-slate-200 dark:hover:bg-dark-border text-slate-700 dark:text-slate-300"
                  >
                    2Y Ago
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickDate(36)}
                    className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-dark-input hover:bg-slate-200 dark:hover:bg-dark-border text-slate-700 dark:text-slate-300"
                  >
                    3Y Ago
                  </button>
                </div>
              </div>
            </div>

            {/* Optional Field: Warranty Period (Months) */}
            <div className="pt-2">
              <div className="p-3.5 bg-slate-50/80 dark:bg-dark-input/40 rounded-xl border border-slate-200/80 dark:border-dark-border/80 space-y-2.5">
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
                        className={`px-2 py-0.5 text-[10px] font-semibold rounded-md transition-all ${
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
            </div>
          </div>

          {/* SECTION 3: Collapsible Optional Details */}
          <div className="p-4 sm:p-6">
            <button
              type="button"
              onClick={() => setShowOptionalFields((prev) => !prev)}
              className="flex items-center justify-between w-full text-left text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 py-1"
            >
              <span className="flex items-center gap-1.5">
                <ChevronDown
                  className={`w-4 h-4 transition-transform duration-200 ${
                    showOptionalFields ? "rotate-180" : ""
                  }`}
                />
                Additional Details (Optional) — Paper Invoice #, Product Name, Notes
              </span>
              <span className="text-[11px] font-normal text-slate-400">
                {showOptionalFields ? "Hide" : "Expand"}
              </span>
            </button>

            {showOptionalFields && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 mt-3 pt-3 border-t border-slate-100 dark:border-dark-border animate-in fade-in duration-200">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Paper Invoice Number (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. INV-2022-89 (Auto if blank)"
                    value={paperInvoiceNumber}
                    onChange={(e) => setPaperInvoiceNumber(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs font-mono rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                  <p className="text-[10px] text-slate-400 mt-0.5">Leave blank to auto-generate unique number.</p>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Product Name (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Exide Tubular 150Ah"
                    value={productName}
                    onChange={(e) => setProductName(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                  <p className="text-[10px] text-slate-400 mt-0.5">Defaults to "Old Invoice Product".</p>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Notes / Remarks (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Old register record"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-dark-border bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                  <p className="text-[10px] text-slate-400 mt-0.5">Internal notes for reference.</p>
                </div>
              </div>
            )}
          </div>

          {/* Form Action Buttons */}
          <div className="p-4 sm:p-6 bg-slate-50/50 dark:bg-dark-card rounded-b-2xl flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={handleResetForm}
              className="text-xs text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 flex items-center gap-1.5 py-1 px-2"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Form
            </button>

            <div className="flex items-center gap-2.5">
              <Button
                type="button"
                variant="outline"
                disabled={isSubmitting}
                onClick={() => handleSave(true)}
                className="text-xs gap-1.5 border-slate-300 dark:border-dark-border"
              >
                <PlusCircle className="w-3.5 h-3.5 text-slate-500" />
                Save & Add Another
              </Button>

              <Button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleSave(false)}
                className="bg-blue-600 hover:bg-blue-700 text-white text-xs gap-1.5 shadow-sm px-5"
              >
                {isSubmitting ? (
                  <>
                    <LoadingSpinner size="sm" />
                    <span>Saving...</span>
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
            Warranty Desk Quick Entry Guide
          </h4>
          <p className="text-[11px] leading-relaxed">
            • <strong>4 Mandatory Fields:</strong> Customer Name, Mobile Number, Product Serial Number, Original Invoice Date.
          </p>
          <p className="text-[11px] leading-relaxed">
            • <strong>Automatic Warranty Calculation:</strong> Agar warranty period diya hai, toh original invoice date se expiry date calculate hokar <strong>Active</strong> ya <strong>Expired</strong> dikhega. Agar warranty period nahi diya, toh Warranty Lookup mein <strong>“Warranty details unavailable”</strong> dikhega.
          </p>
          <p className="text-[11px] leading-relaxed">
            • <strong>No Unnecessary Clutter:</strong> Invoice number, amount, GST, aur extra details ke bina bhi entry turant save ho jaati hai. WhatsApp message old invoices ke liye automatic off rehta hai.
          </p>
        </div>
      </div>
    </div>
  );
};

export default OldInvoiceQuickEntry;
