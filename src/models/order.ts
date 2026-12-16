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
    customerId: { type: String, required: true, index: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true, index: true },
    storeName: { type: String, required: true, trim: true },
    items: { type: [orderItemSchema], required: true },
    totalAmount: { type: Number, required: true, min: 0 },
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
  customerId: string;
  storeId: Types.ObjectId;
  storeName: string;
  items: {
    productId: Types.ObjectId;
    name: string;
    quantity: number;
    unitPrice: number;
  }[];
  totalAmount: number;
  status: (typeof ORDER_STATUSES)[number];
  paymentStatus: (typeof PAYMENT_STATUSES)[number];
  transactionId: string | null;
  paidAt: Date | null;
  createdAt: Date;
};

export const Order: Model<OrderLean> =
  (mongoose.models.Order as Model<OrderLean> | undefined) ??
  mongoose.model<OrderLean>("Order", orderSchema);
