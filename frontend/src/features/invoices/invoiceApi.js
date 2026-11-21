import { baseApi } from "../../services/baseApi.js";

export const invoiceApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    // Get all invoices
    getInvoices: builder.query({
      query: (params) => ({
        url: "/invoices",
        params: params || {},
      }),
      providesTags: (result) => [
        ...(result?.invoices?.map(({ _id }) => ({
          type: "Invoice",
          id: _id,
        })) || []),
        { type: "Invoice", id: "LIST" },
      ],
      // Keep invoice list cache for 3 minutes
      keepUnusedDataFor: 180,
      transformResponse: (response) => response.data,
    }),

    // Get invoice by ID
    getInvoiceById: builder.query({
      query: (id) => `/invoices/${id}`,
      providesTags: (result, error, id) => [{ type: "Invoice", id }],
      // Keep individual invoice cache for 5 minutes
      keepUnusedDataFor: 300,
      transformResponse: (response) => response.data,
    }),

    // Get payments for an invoice
    getInvoicePayments: builder.query({
      query: (invoiceId) => `/invoices/${invoiceId}/payments`,
      providesTags: (result, error, invoiceId) => [
        { type: "Invoice", id: `${invoiceId}-PAYMENTS` },
        { type: "Invoice", id: invoiceId },
      ],
      transformResponse: (response) => response.data,
    }),

    // Create new invoice
    createInvoice: builder.mutation({
      query: (invoiceData) => ({
        url: "/invoices",
        method: "POST",
        body: invoiceData,
      }),
      // Only invalidate the invoice list, not individual cached invoices
      invalidatesTags: [
        { type: "Invoice", id: "LIST" },
        "DashboardSummary",
        "InvoiceStats",
      ],
      transformResponse: (response) => response.data,
    }),

    // Old invoice quick entry (minimal fields for warranty tracking & payment ledger)
    createOldInvoiceQuickEntry: builder.mutation({
      query: (invoiceData) => ({
        url: invoiceData.invoice_id
          ? `/invoices/old-entry/${invoiceData.invoice_id}`
          : "/invoices/old-entry",
        method: invoiceData.invoice_id ? "PUT" : "POST",
        body: invoiceData,
      }),
      invalidatesTags: (result, error, invoiceData) => [
        { type: "Invoice", id: "LIST" },
        { type: "Customer", id: "LIST" },
        { type: "Customer", id: "LEDGER_SUMMARY" },
        ...(invoiceData?.customer_id
          ? [{ type: "Customer", id: `${invoiceData.customer_id}-LEDGER` }]
          : []),
        "DashboardSummary",
        "InvoiceStats",
      ],
      transformResponse: (response) => response.data,
    }),

    // Update invoice
    updateInvoice: builder.mutation({
      query: ({ id, ...invoiceData }) => ({
        url: `/invoices/${id}`,
        method: "PUT",
        body: invoiceData,
      }),
      // Invalidate specific invoice and the list
      invalidatesTags: (result, error, { id }) => [
        { type: "Invoice", id },
        { type: "Invoice", id: "LIST" },
        "DashboardSummary",
        "InvoiceStats",
      ],
      transformResponse: (response) => response.data,
    }),

    // Delete invoice
    deleteInvoice: builder.mutation({
      query: (id) => ({
        url: `/invoices/${id}`,
        method: "DELETE",
      }),
      // Invalidate deleted invoice and the list
      invalidatesTags: (result, error, id) => [
        { type: "Invoice", id },
        { type: "Invoice", id: "LIST" },
        "DashboardSummary",
        "InvoiceStats",
      ],
    }),

    // Get next invoice number
    getNextInvoiceNumber: builder.query({
      query: () => "/invoices/next-number",
      transformResponse: (response) => response.data,
    }),

    // Check if serial number exists
    checkSerialNumber: builder.mutation({
      query: (serialNumber) => ({
        url: "/invoices/check-serial",
        method: "POST",
        body: { serial_number: serialNumber },
      }),
      transformResponse: (response) => response.data,
    }),

    // Search customer by WhatsApp number
    searchCustomer: builder.mutation({
      query: (whatsappNumber) => ({
        url: "/invoices/search-customer",
        method: "POST",
        body: { whatsapp_number: whatsappNumber },
      }),
      transformResponse: (response) => response.data,
    }),

    // Upload invoice attachments
    uploadInvoiceAttachment: builder.mutation({
      query: ({ invoiceId, formData }) => ({
        url: `/invoices/${invoiceId}/attachments`,
        method: "POST",
        body: formData,
      }),
      invalidatesTags: ["Invoice"],
      transformResponse: (response) => response.data,
    }),

    // Send invoice via WhatsApp
    sendInvoice: builder.mutation({
      query: (invoiceId) => ({
        url: `/invoices/${invoiceId}/send`,
        method: "POST",
      }),
      transformResponse: (response) => response.data,
    }),

    // Send payment reminder via WhatsApp (UNPAID/PARTIAL invoices only)
    sendPaymentReminder: builder.mutation({
      query: (invoiceId) => ({
        url: `/invoices/${invoiceId}/send-payment-reminder`,
        method: "POST",
      }),
      transformResponse: (response) => response.data,
    }),

    // Record a payment (full or partial) against an invoice
    recordPayment: builder.mutation({
      query: ({ invoiceId, amount, payment_mode, ...rest }) => ({
        url: `/invoices/${invoiceId}/record-payment`,
        method: "POST",
        body: { amount, payment_mode, ...rest },
      }),
      invalidatesTags: (result, error, { invoiceId }) => [
        { type: "Invoice", id: invoiceId },
        { type: "Invoice", id: "LIST" },
        { type: "Customer", id: "LIST" },
        "Customer",
        "DashboardSummary",
        "InvoiceStats",
      ],
      transformResponse: (response) => response.data,
    }),

    // Get services for a specific invoice item
    getInvoiceItemServices: builder.query({
      query: ({ invoiceId, itemId }) =>
        `/invoices/${invoiceId}/items/${itemId}/services`,
      providesTags: (result, error, { invoiceId, itemId }) => [
        { type: "Invoice", id: invoiceId },
        { type: "ServiceSchedule", id: itemId },
      ],
      transformResponse: (response) => response.data,
    }),

    // Create service plan for a specific invoice item
    createServicePlan: builder.mutation({
      query: ({ itemId, ...data }) => ({
        url: `/invoices/items/${itemId}/services`,
        method: "POST",
        body: data,
      }),
      invalidatesTags: (result, error, { itemId }) => [
        { type: "Product", id: itemId },
        { type: "ServiceSchedule", id: itemId },
        "Product",
      ],
      transformResponse: (response) => response.data,
    }),

    // Update full service plan details for a specific invoice item
    updateServicePlan: builder.mutation({
      query: ({ itemId, ...data }) => ({
        url: `/invoices/items/${itemId}/services`,
        method: "PUT",
        body: data,
      }),
      invalidatesTags: (result, error, { itemId }) => [
        { type: "Product", id: itemId },
        { type: "ServiceSchedule", id: itemId },
        "Product",
      ],
      transformResponse: (response) => response.data,
    }),

    // Download invoice PDF
    downloadInvoicePDF: builder.mutation({
      query: (invoiceId) => ({
        url: `/invoices/${invoiceId}/pdf`,
        method: "GET",
        responseHandler: (response) => response.blob(), // Return blob for download
      }),
    }),

    // Preview invoice PDF (returns blob for inline viewing)
    previewInvoicePDF: builder.mutation({
      query: (invoiceId) => ({
        url: `/invoices/${invoiceId}/preview`,
        method: "GET",
        responseHandler: (response) => response.blob(), // Return blob for preview
      }),
    }),
  }),
  overrideExisting: false,
});

// Update the baseApi tagTypes
baseApi.enhanceEndpoints({
  addTagTypes: ["Invoice"],
});

export const {
  useGetInvoicesQuery,
  useGetInvoiceByIdQuery,
  useGetInvoicePaymentsQuery,
  useCreateInvoiceMutation,
  useCreateOldInvoiceQuickEntryMutation,
  useUpdateInvoiceMutation,
  useDeleteInvoiceMutation,
  useSendInvoiceMutation,
  useSendPaymentReminderMutation,
  useRecordPaymentMutation,
  useGetNextInvoiceNumberQuery,
  useCheckSerialNumberMutation,
  useSearchCustomerMutation,
  useUploadInvoiceAttachmentMutation,
  useGetInvoiceItemServicesQuery,
  useCreateServicePlanMutation,
  useUpdateServicePlanMutation,
  useDownloadInvoicePDFMutation,
  usePreviewInvoicePDFMutation,
} = invoiceApi;
