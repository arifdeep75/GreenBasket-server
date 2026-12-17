import mongoose, { Schema, type Model, type Types } from "mongoose";

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "processing",
  "ready_for_delivery",
  "out_for_delivery",
  "delivered",
  "cancelled",
] as const;

export const PAYMENT_STATUSES = ["paid", "unpaid", "failed", "cancelled"] as const;
export const PAYMENT_METHODS = ["stripe", "cash_on_delivery", "sslcommerz"] as const;

const orderItemSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: "Product", required: true },
    name: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    orderNumber: { type: String, required: true, unique: true, trim: true },
    checkoutId: { type: String, required: true, index: true },
    customerId: { type: String, required: true, index: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true, index: true },
    storeName: { type: String, required: true, trim: true },
    deliveryName: { type: String, required: true, trim: true },
    deliveryPhone: { type: String, required: true, trim: true },
    deliveryAddress: { type: String, required: true, trim: true },
    items: { type: [orderItemSchema], required: true },
    subtotal: { type: Number, required: true, min: 0 },
    deliveryFee: { type: Number, required: true, min: 0, default: 0 },
    discountAmount: { type: Number, required: true, min: 0, default: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    paymentMethod: { type: String, enum: PAYMENT_METHODS, required: true },
    status: { type: String, enum: ORDER_STATUSES, default: "pending", index: true },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, default: "unpaid", index: true },
    transactionId: { type: String, default: null, index: true },
    paidAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

export type OrderLean = {
  _id: Types.ObjectId;
  orderNumber: string;
  checkoutId: string;
  customerId: string;
  storeId: Types.ObjectId;
  storeName: string;
  deliveryName: string;
  deliveryPhone: string;
  deliveryAddress: string;
  items: {
    productId: Types.ObjectId;
    name: string;
    quantity: number;
    unitPrice: number;
  }[];
  subtotal: number;
  deliveryFee: number;
  discountAmount?: number;
  totalAmount: number;
  paymentMethod: (typeof PAYMENT_METHODS)[number];
  status: (typeof ORDER_STATUSES)[number];
  paymentStatus: (typeof PAYMENT_STATUSES)[number];
  transactionId: string | null;
  paidAt: Date | null;
  createdAt: Date;
};

export const Order: Model<OrderLean> =
  (mongoose.models.Order as Model<OrderLean> | undefined) ??
  mongoose.model<OrderLean>("Order", orderSchema);
