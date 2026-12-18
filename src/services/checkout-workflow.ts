import mongoose from "mongoose";
import { Cart } from "../models/cart.js";
import { Coupon } from "../models/bonus.js";
import { Order } from "../models/order.js";
import { PaymentTransaction } from "../models/payment-transaction.js";
import { Product } from "../models/product.js";
import { ApiError } from "../utils/api-error.js";

export type FinalPaymentStatus = "paid" | "failed" | "cancelled";

export async function finalizeCheckout(
  checkoutId: string,
  paymentStatus: FinalPaymentStatus,
  transactionId?: string,
) {
  const session = await mongoose.startSession();
  let finalPayment = null;

  try {
    await session.withTransaction(async () => {
      const current = await PaymentTransaction.findOne({ checkoutId })
        .session(session)
        .lean();
      if (!current) {
        throw new ApiError(404, "Checkout payment was not found.");
      }

      if (current.paymentStatus === "unpaid") {
        finalPayment = await PaymentTransaction.findOneAndUpdate(
          { _id: current._id, paymentStatus: "unpaid" },
          {
            $set: {
              paymentStatus,
              ...(paymentStatus === "paid"
                ? {
                    paidAt: new Date(),
                    ...(transactionId ? { transactionId } : {}),
                  }
                : {}),
            },
          },
          { new: true, session },
        ).lean();

        if (!finalPayment) {
          throw new ApiError(409, "Checkout payment status changed. Please refresh your orders.");
        }

        if (paymentStatus === "paid") {
          await Order.updateMany(
            { checkoutId, paymentStatus: "unpaid" },
            {
              $set: {
                paymentStatus: "paid",
                transactionId: transactionId ?? finalPayment.transactionId ?? null,
                paidAt: finalPayment.paidAt,
              },
            },
            { session },
          );
          await Cart.updateOne(
            { customerId: current.customerId },
            { $set: { items: [] } },
            { session },
          );
        } else {
          const orders = await Order.find({ checkoutId })
            .select("items")
            .session(session)
            .lean();
          await Order.updateMany(
            { checkoutId, paymentStatus: "unpaid" },
            { $set: { status: "cancelled", paymentStatus } },
            { session },
          );
          for (const order of orders) {
            for (const item of order.items) {
              await Product.updateOne(
                { _id: item.productId },
                { $inc: { stock: item.quantity } },
                { session },
              );
            }
          }
          if (current.couponCode) {
            await Coupon.updateOne(
              { code: current.couponCode, usedCount: { $gt: 0 } },
              { $inc: { usedCount: -1 } },
              { session },
            );
          }
        }
      } else {
        finalPayment = current;
        if (current.paymentStatus === "paid" && paymentStatus === "paid") {
          await Order.updateMany(
            { checkoutId, paymentStatus: "unpaid" },
            {
              $set: {
                paymentStatus: "paid",
                transactionId: current.transactionId ?? null,
                paidAt: current.paidAt,
              },
            },
            { session },
          );
        }
      }
    });
  } finally {
    await session.endSession();
  }

  if (!finalPayment) {
    throw new Error("Checkout finalization completed without a payment record.");
  }
  return finalPayment;
}
