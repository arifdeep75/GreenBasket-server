import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { Order } from "../models/order.js";
import { PaymentTransaction } from "../models/payment-transaction.js";
import { finalizeCheckout } from "../services/checkout-workflow.js";
import { validateSSLCommerzTransaction } from "../services/sslcommerz.js";
import { ApiError } from "../utils/api-error.js";

export const paymentsRouter = Router();

const callbackSchema = z.object({
  tran_id: z.string().trim().min(1).max(64).optional(),
  val_id: z.string().trim().min(1).max(128).optional(),
});

function resultUrl(state: string, checkoutId?: string): string {
  const url = new URL("/checkout/result", env.CLIENT_URL);
  url.searchParams.set("state", state);
  if (checkoutId) url.searchParams.set("checkout", checkoutId);
  return url.toString();
}

function amountMatches(actual: unknown, expected: number): boolean {
  if (typeof actual !== "string" && typeof actual !== "number") return false;
  const amount = Number(actual);
  return Number.isFinite(amount) && amount.toFixed(2) === expected.toFixed(2);
}

paymentsRouter.get("/options", (_req, res) => {
  res.json({
    success: true,
    data: {
      sslCommerzAvailable: Boolean(
        env.SSLCOMMERZ_STORE_ID && env.SSLCOMMERZ_STORE_PASSWORD,
      ),
      cashOnDeliveryAvailable: true,
    },
  });
});

async function validateAndFinalize(transactionId: string, validationId: string) {
  const payment = await PaymentTransaction.findOne({ transactionId }).lean();
  if (!payment) {
    throw new ApiError(404, "SSLCommerz transaction was not found.");
  }

  if (payment.paymentStatus === "paid") {
    return finalizeCheckout(payment.checkoutId, "paid", payment.validationId ?? undefined);
  }
  if (payment.paymentStatus !== "unpaid") {
    return payment;
  }

  const validation = await validateSSLCommerzTransaction(validationId);
  const validStatus =
    validation.status === "VALID" || validation.status === "VALIDATED";
  const validPayment =
    validStatus &&
    validation.tran_id === payment.transactionId &&
    String(validation.currency).toUpperCase() === payment.currency &&
    amountMatches(validation.amount, payment.amount);

  if (!validPayment) {
    return finalizeCheckout(payment.checkoutId, "failed");
  }

  return finalizeCheckout(payment.checkoutId, "paid", validationId);
}

async function handleSuccessCallback(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = callbackSchema.safeParse(req.method === "GET" ? req.query : req.body);
    if (!parsed.success || !parsed.data.tran_id || !parsed.data.val_id) {
      res.redirect(303, resultUrl("failed"));
      return;
    }

    const payment = await validateAndFinalize(parsed.data.tran_id, parsed.data.val_id);
    const state =
      payment.paymentStatus === "paid"
        ? "success"
        : payment.paymentStatus === "cancelled"
          ? "cancelled"
          : "failed";
    res.redirect(303, resultUrl(state, payment.checkoutId));
  } catch (error) {
    next(error);
  }
}

async function handleFailureCallback(
  req: Request,
  res: Response,
  next: NextFunction,
  status: "failed" | "cancelled",
): Promise<void> {
  try {
    const parsed = callbackSchema.safeParse(req.method === "GET" ? req.query : req.body);
    if (!parsed.success || !parsed.data.tran_id) {
      res.redirect(303, resultUrl(status));
      return;
    }

    const payment = await PaymentTransaction.findOne({
      transactionId: parsed.data.tran_id,
    }).lean();
    if (!payment) {
      res.redirect(303, resultUrl(status));
      return;
    }

    const finalPayment =
      payment.paymentStatus === "paid"
        ? payment
        : await finalizeCheckout(payment.checkoutId, status);
    const state =
      finalPayment.paymentStatus === "paid"
        ? "success"
        : finalPayment.paymentStatus === "cancelled"
          ? "cancelled"
          : "failed";
    res.redirect(303, resultUrl(state, payment.checkoutId));
  } catch (error) {
    next(error);
  }
}

paymentsRouter.get("/success", handleSuccessCallback);
paymentsRouter.post("/success", handleSuccessCallback);
paymentsRouter.get("/fail", (req, res, next) => handleFailureCallback(req, res, next, "failed"));
paymentsRouter.post("/fail", (req, res, next) => handleFailureCallback(req, res, next, "failed"));
paymentsRouter.get("/cancel", (req, res, next) => handleFailureCallback(req, res, next, "cancelled"));
paymentsRouter.post("/cancel", (req, res, next) => handleFailureCallback(req, res, next, "cancelled"));

paymentsRouter.post("/ipn", async (req, res, next) => {
  try {
    const parsed = callbackSchema.safeParse(req.body);
    if (!parsed.success || !parsed.data.tran_id || !parsed.data.val_id) {
      throw new ApiError(400, "Invalid SSLCommerz IPN payload.");
    }
    const payment = await validateAndFinalize(parsed.data.tran_id, parsed.data.val_id);
    res.status(200).json({
      success: true,
      data: { checkoutId: payment.checkoutId, paymentStatus: payment.paymentStatus },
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
