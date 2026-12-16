import { Router, type NextFunction, type Request, type Response } from "express";
import Stripe from "stripe";
import { z } from "zod";
import { env } from "../config/env.js";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { Order } from "../models/order.js";
import { PaymentTransaction } from "../models/payment-transaction.js";
import { finalizeCheckout } from "../services/checkout-workflow.js";
import { getStripeClient, isStripeConfigured } from "../services/stripe.js";
import { ApiError } from "../utils/api-error.js";

export const paymentsRouter = Router();

paymentsRouter.get("/options", (_req, res) => {
  res.json({
    success: true,
    data: {
      stripeAvailable: isStripeConfigured(),
      cashOnDeliveryAvailable: true,
    },
  });
});

async function finalizeStripeSession(
  eventType: string,
  checkoutSession: Stripe.Checkout.Session,
): Promise<void> {
  const checkoutId = checkoutSession.metadata?.checkoutId;
  if (!checkoutId) return;
  if (checkoutSession.client_reference_id !== checkoutId) {
    throw new ApiError(400, "Stripe checkout metadata did not match.");
  }

  const payment = await PaymentTransaction.findOne({
    checkoutId,
    stripeSessionId: checkoutSession.id,
  }).lean();
  if (!payment) return;

  if (
    checkoutSession.mode !== "payment" ||
    checkoutSession.currency?.toUpperCase() !== payment.currency.toUpperCase() ||
    checkoutSession.amount_total !== Math.round(payment.amount * 100)
  ) {
    throw new ApiError(400, "Stripe checkout amount or currency did not match the order.");
  }

  if (
    (eventType === "checkout.session.completed" ||
      eventType === "checkout.session.async_payment_succeeded") &&
    checkoutSession.payment_status === "paid"
  ) {
    const transactionId =
      typeof checkoutSession.payment_intent === "string"
        ? checkoutSession.payment_intent
        : checkoutSession.payment_intent?.id;
    await finalizeCheckout(checkoutId, "paid", transactionId);
  } else if (eventType === "checkout.session.async_payment_failed") {
    await finalizeCheckout(checkoutId, "failed");
  } else if (eventType === "checkout.session.expired") {
    await finalizeCheckout(checkoutId, "cancelled");
  }
}

export async function stripeWebhookHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!isStripeConfigured() || !env.STRIPE_WEBHOOK_SECRET) {
      throw new ApiError(503, "Stripe webhook processing is not configured.");
    }

    const signature = req.header("stripe-signature");
    if (!signature || !Buffer.isBuffer(req.body)) {
      throw new ApiError(400, "A signed Stripe webhook request is required.");
    }

    let event: Stripe.Event;
    try {
      event = getStripeClient().webhooks.constructEvent(
        req.body,
        signature,
        env.STRIPE_WEBHOOK_SECRET,
      );
    } catch {
      throw new ApiError(400, "Stripe webhook signature verification failed.");
    }

    if (
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded" ||
      event.type === "checkout.session.async_payment_failed" ||
      event.type === "checkout.session.expired"
    ) {
      await finalizeStripeSession(
        event.type,
        event.data.object as Stripe.Checkout.Session,
      );
    }

    res.status(200).json({ received: true });
  } catch (error) {
    next(error);
  }
}

paymentsRouter.get(
  "/checkout/:checkoutId",
  requireAuth,
  requireRole("user"),
  async (req, res, next) => {
    try {
      const customerId = (req as AuthenticatedRequest).authUser?.id;
      const checkoutId = String(req.params.checkoutId ?? "");
      if (!customerId) throw new ApiError(401, "You need to sign in to continue.");
      if (!z.string().uuid().safeParse(checkoutId).success) {
        throw new ApiError(404, "Checkout not found.");
      }

      const payment = await PaymentTransaction.findOne({ checkoutId, customerId }).lean();
      if (!payment) throw new ApiError(404, "Checkout not found.");

      const orders = await Order.find({ checkoutId, customerId })
        .select("orderNumber storeName totalAmount status paymentStatus")
        .sort({ createdAt: 1 })
        .lean();

      res.setHeader("Cache-Control", "no-store");
      res.json({
        success: true,
        data: {
          checkoutId: payment.checkoutId,
          paymentMethod: payment.paymentMethod,
          paymentStatus: payment.paymentStatus,
          amount: payment.amount,
          deliveryFee: payment.deliveryFee,
          orders: orders.map((order) => ({
            orderNumber: order.orderNumber,
            storeName: order.storeName,
            totalAmount: order.totalAmount,
            status: order.status,
            paymentStatus: order.paymentStatus,
          })),
        },
      });
    } catch (error) {
      next(error);
    }
  },
);
