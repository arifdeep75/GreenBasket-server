import mongoose, { Schema, type Model, type Types } from "mongoose";
import { PAYMENT_METHODS, PAYMENT_STATUSES } from "./order.js";

const paymentTransactionSchema = new Schema(
  {
    checkoutId: { type: String, required: true, unique: true, index: true },
    customerId: { type: String, required: true, index: true },
    orderIds: [{ type: Schema.Types.ObjectId, ref: "Order", required: true }],
    paymentMethod: { type: String, enum: PAYMENT_METHODS, required: true },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, default: "unpaid", index: true },
    transactionId: { type: String, default: undefined, index: true },
    stripeSessionId: { type: String, default: undefined },
    amount: { type: Number, required: true, min: 0 },
    deliveryFee: { type: Number, required: true, min: 0, default: 0 },
    currency: { type: String, required: true, default: "BDT" },
    couponCode: { type: String, default: null },
    paidAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

paymentTransactionSchema.index(
  { transactionId: 1 },
  { unique: true, sparse: true, name: "sslcommerz_transaction_id_unique" },
);
paymentTransactionSchema.index(
  { stripeSessionId: 1 },
  { unique: true, sparse: true, name: "stripe_checkout_session_id_unique" },
);

export type PaymentTransactionLean = {
  _id: Types.ObjectId;
  checkoutId: string;
  customerId: string;
  orderIds: Types.ObjectId[];
  paymentMethod: (typeof PAYMENT_METHODS)[number];
  paymentStatus: (typeof PAYMENT_STATUSES)[number];
  transactionId?: string;
  stripeSessionId?: string;
  amount: number;
  deliveryFee: number;
  currency: string;
  couponCode?: string | null;
  paidAt: Date | null;
  createdAt: Date;
};

export const PaymentTransaction: Model<PaymentTransactionLean> =
  (mongoose.models.PaymentTransaction as Model<PaymentTransactionLean> | undefined) ??
  mongoose.model<PaymentTransactionLean>("PaymentTransaction", paymentTransactionSchema);
