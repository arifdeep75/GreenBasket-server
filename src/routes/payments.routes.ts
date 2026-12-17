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

const stripeCallbackSchema = z.object({
  checkoutId: z.string().uuid("Enter a valid checkout reference."),
});

async function loadStripeCallbackContext(req: Request, checkoutId: string) {
  const customerId = (req as AuthenticatedRequest).authUser?.id;
  if (!customerId) throw new ApiError(401, "You need to sign in to continue.");

  const payment = await PaymentTransaction.findOne({ checkoutId, customerId });
  if (!payment) throw new ApiError(404, "Checkout not found.");
  if (payment.paymentMethod !== "stripe" || !payment.stripeSessionId) {
    throw new ApiError(409, "This checkout isn't waiting for a Stripe payment.");
  }
  return payment;
}

async function retrieveStripeSessionForPayment(
  payment: { checkoutId: string; stripeSessionId?: string | null },
): Promise<Stripe.Checkout.Session> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new ApiError(503, "Stripe payments are not configured.");
  }
  if (!payment.stripeSessionId) {
    throw new ApiError(409, "This checkout doesn't have a Stripe session yet.");
  }

  let session: Stripe.Checkout.Session;
  try {
    session = await getStripeClient().checkout.sessions.retrieve(payment.stripeSessionId);
  } catch (error) {
    console.error("[payments] Failed to retrieve Stripe checkout session:", error);
    throw new ApiError(
      502,
      "We couldn't verify this payment with Stripe right now. Please try again in a moment.",
    );
  }

  if (
    session.metadata?.checkoutId !== payment.checkoutId ||
    session.client_reference_id !== payment.checkoutId
  ) {
    throw new ApiError(400, "Stripe checkout details did not match this order.");
  }
  return session;
}

async function readPaymentStatus(paymentId: unknown, fallback: string) {
  const latest = await PaymentTransaction.findById(paymentId)
    .select("checkoutId paymentStatus transactionId paidAt")
    .lean();
  return {
    checkoutId: latest?.checkoutId ?? "",
    paymentStatus: latest?.paymentStatus ?? fallback,
    transactionId: latest?.transactionId ?? null,
    paidAt: latest?.paidAt ?? null,
  };
}

/**
 * Called by the /success (and /fail) callback page after Stripe redirects the
 * customer back. It verifies the Checkout Session directly with Stripe and
 * finalizes the payment idempotently, so orders are updated even if the
 * webhook is delayed or missing.
 */
paymentsRouter.post("/stripe/confirm", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const parsed = stripeCallbackSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, parsed.error.issues[0]?.message ?? "Enter a valid checkout reference.");
    }

    const payment = await loadStripeCallbackContext(req, parsed.data.checkoutId);
    const session = await retrieveStripeSessionForPayment(payment);

    if (session.payment_status === "paid") {
      await finalizeStripeSession("checkout.session.completed", session);
    } else if (session.status === "expired") {
      await finalizeStripeSession("checkout.session.expired", session);
    }

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: await readPaymentStatus(payment._id, payment.paymentStatus),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Called by the /cancel callback page when the customer leaves Stripe Checkout
 * without paying. An open session is expired with Stripe first, then the orders
 * and payment are marked cancelled and reserved stock is restored. If Stripe
 * reports the session was already paid, the payment is finalized as paid instead.
 */
paymentsRouter.post("/stripe/cancel", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const parsed = stripeCallbackSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, parsed.error.issues[0]?.message ?? "Enter a valid checkout reference.");
    }

    const payment = await loadStripeCallbackContext(req, parsed.data.checkoutId);

    if (
      payment.paymentStatus === "paid" ||
      payment.paymentStatus === "cancelled" ||
      payment.paymentStatus === "failed"
    ) {
      res.setHeader("Cache-Control", "no-store");
      res.json({
        success: true,
        data: await readPaymentStatus(payment._id, payment.paymentStatus),
      });
      return;
    }

    let session = await retrieveStripeSessionForPayment(payment);

    if (session.payment_status === "paid") {
      await finalizeStripeSession("checkout.session.completed", session);
    } else if (session.status === "open") {
      try {
        session = await getStripeClient().checkout.sessions.expire(session.id);
      } catch (error) {
        console.error("[payments] Failed to expire Stripe checkout session:", error);
        throw new ApiError(
          502,
          "We couldn't cancel the Stripe payment session right now. Please try again in a moment.",
        );
      }
      if (session.payment_status === "paid") {
        await finalizeStripeSession("checkout.session.completed", session);
      } else {
        await finalizeStripeSession("checkout.session.expired", session);
      }
    } else if (session.status === "expired") {
      await finalizeStripeSession("checkout.session.expired", session);
    }

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: await readPaymentStatus(payment._id, payment.paymentStatus),
    });
  } catch (error) {
    next(error);
  }
});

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
