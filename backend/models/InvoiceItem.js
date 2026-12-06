import mongoose from "mongoose";
import InventoryItem from './InventoryItem.js';
import { RentalAsset } from './Rental.js';

const invoiceItemSchema = new mongoose.Schema(
  {
    invoice_item_id: {
      type: String,
      required: true,
      unique: true,
      default: () => new mongoose.Types.ObjectId().toString(),
    },
    invoice_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Invoice",
      required: true,
    },
    shop_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Shop",
      required: true,
    },
    item_type: {
      type: String,
      enum: ["PRODUCT", "SERVICE"],
      default: "PRODUCT",
      required: true,
    },
    service_category: {
      type: String,
      trim: true,
      default: "REPAIR",
    },
    // Product Information
    serial_number: {
      type: String,
      trim: true,
      uppercase: true,
    },
    has_no_serial: {
      type: Boolean,
      default: false,
    },
    product_name: {
      type: String,
      required: false,
      trim: true,
    },
    product_category: {
      type: String,
      enum: [
        "BATTERY",
        "INVERTER",
        "UPS",
        "SOLAR_PANEL",
        "CHARGER",
        "ACCESSORIES",
        "OTHER",
      ],
      default: "OTHER",
    },
    battery_type: {
      type: String,
      enum: ["INVERTER_BATTERY", "VEHICLE_BATTERY"],
    },
    vehicle_name: {
      type: String,
      trim: true,
    },
    vehicle_number_plate: {
      type: String,
      trim: true,
      uppercase: true,
    },
    company: {
      type: String,
      trim: true,
    },
    model_number: {
      type: String,
      trim: true,
    },
    // Pricing
    selling_price: {
      type: Number,
      required: true,
      min: 0,
    },
    cost_price: {
      type: Number,
      min: 0,
    },
    margin: {
      type: Number,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      default: 1,
    },
    hsn_code: {
      type: String,
      trim: true,
    },
    gst_rate: {
      type: Number,
      default: 18,
    },
    taxable_amount: {
      type: Number,
      min: 0,
    },
    gst_amount: {
      type: Number,
      min: 0,
    },
    line_total: {
      type: Number,
      min: 0,
    },
    // Warranty Information
    warranty_start_date: {
      type: Date,
    },
    warranty_end_date: {
      type: Date,
    },
    pro_warranty_end_date: {
      type: Date,
    },
    warranty_type: {
      type: String,
      enum: ["STANDARD", "EXTENDED", "PRO"],
      default: "STANDARD",
    },
    warranty_duration_months: {
      type: Number,
      min: 0,
      default: 0,
    },
    // Product Metadata (Future-Safe)
    manufacturing_date: {
      type: Date,
    },
    capacity_rating: {
      type: String,
      trim: true,
    },
    voltage: {
      type: String,
      trim: true,
    },
    batch_number: {
      type: String,
      trim: true,
    },
    purchase_source: {
      type: String,
      trim: true,
    },
    dealer_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Dealer",
      default: null,
    },
    inventory_item_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventoryItem",
      default: null,
    },
    status: {
      type: String,
      enum: ["ACTIVE", "REPLACED", "RETURNED", "UNDER_SERVICE"],
      default: "ACTIVE",
    },
    // Serial Number Replacement Tracking
    is_serial_replaced: {
      type: Boolean,
      default: false,
    },
    previous_serial_number: {
      type: String,
      trim: true,
      uppercase: true,
      default: null,
    },
    replacement_date: {
      type: Date,
      default: null,
    },
    replacement_reason: {
      type: String,
      trim: true,
      default: "",
    },
    replacement_history: [
      {
        previous_serial_number: {
          type: String,
          uppercase: true,
          trim: true,
        },
        new_serial_number: {
          type: String,
          uppercase: true,
          trim: true,
        },
        replacement_date: {
          type: Date,
          default: Date.now,
        },
        replacement_reason: {
          type: String,
          trim: true,
        },
      },
    ],
    // Attachments
    product_images: [
      {
        type: String, // File paths/URLs
      },
    ],
    serial_number_image: {
      type: String,
    },
    warranty_card_image: {
      type: String,
    },
    installation_image: {
      type: String,
    },
    customer_with_product_image: {
      type: String,
    },
    additional_files: [
      {
        type: String,
      },
    ],
    notes: {
      type: String,
      trim: true,
    },
    deleted_at: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

// Indexes
invoiceItemSchema.index(
  { serial_number: 1, shop_id: 1, deleted_at: 1 },
  {
    unique: true,
    partialFilterExpression: { item_type: "PRODUCT" },
  },
);
invoiceItemSchema.index({ invoice_item_id: 1, deleted_at: 1 });
invoiceItemSchema.index({ invoice_id: 1, deleted_at: 1 });
invoiceItemSchema.index({ shop_id: 1, deleted_at: 1, createdAt: -1 });
invoiceItemSchema.index({ shop_id: 1, deleted_at: 1, item_type: 1 });
invoiceItemSchema.index({ shop_id: 1, deleted_at: 1, warranty_end_date: 1 });
invoiceItemSchema.index({ shop_id: 1, deleted_at: 1, company: 1, product_name: 1 });
invoiceItemSchema.index({ shop_id: 1, deleted_at: 1 });
invoiceItemSchema.index({ product_category: 1, deleted_at: 1 });
invoiceItemSchema.index({ company: 1, deleted_at: 1 });
invoiceItemSchema.index({ warranty_end_date: 1, deleted_at: 1 });
invoiceItemSchema.index({ warranty_start_date: 1, deleted_at: 1 });
invoiceItemSchema.index({ status: 1, deleted_at: 1 });
invoiceItemSchema.index({ is_serial_replaced: 1, shop_id: 1, deleted_at: 1 });

// Virtual for active invoice items
invoiceItemSchema.virtual("isActive").get(function () {
  return this.deleted_at === null;
});

// Pre-save middleware to calculate margin and ensure product_name fallback
invoiceItemSchema.pre("save", async function () {
  if (!this.product_name || !this.product_name.trim()) {
    this.product_name =
      [this.company, this.model_number].filter(Boolean).join(" ").trim() ||
      this.product_category ||
      "Product";
  }
  if (this.cost_price && this.selling_price) {
    this.margin = this.selling_price - this.cost_price;
  }
});

invoiceItemSchema.pre('save', async function () {
  if (this.item_type === 'SERVICE' || (!this.isNew && !this.isModified('serial_number') && !this.isModified('inventory_item_id'))) return;
  const selectors = [];
  if (this.inventory_item_id) selectors.push({ _id: this.inventory_item_id });
  if (this.serial_number?.trim()) selectors.push({ serial_number: this.serial_number.trim().toUpperCase() });
  if (!selectors.length) return;
  const reserved = await InventoryItem.exists({ shop_id: this.shop_id, deleted_at: null, rental_asset_id: { $ne: null }, $or: selectors }).session(this.$session());
  if (reserved) throw new Error('This unit is reserved for rentals and cannot be sold.');
  if (this.serial_number?.trim()) {
    const rentalOnly = await RentalAsset.exists({ shop_id: this.shop_id, serial_number: this.serial_number.trim().toUpperCase() }).session(this.$session());
    if (rentalOnly) throw new Error('This serial number belongs to a rental asset and cannot be sold.');
  }
});

const InvoiceItem = mongoose.model("InvoiceItem", invoiceItemSchema);

export default InvoiceItem;
