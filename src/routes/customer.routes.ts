import { Router, type Request } from "express";
import mongoose, { Types } from "mongoose";
import { z } from "zod";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { ORDER_STATUSES, Order } from "../models/order.js";
import { PaymentTransaction } from "../models/payment-transaction.js";
import { Product } from "../models/product.js";
import { ApiError } from "../utils/api-error.js";

export const customerRouter = Router();

const customerOrdersQuerySchema = z.object({
  status: z.enum(["all", ...ORDER_STATUSES]).default("all"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

const CUSTOMER_CANCELLABLE_STATUSES = new Set(["pending", "confirmed", "processing"]);

function getCustomerId(req: Request): string {
  const customerId = (req as AuthenticatedRequest).authUser?.id;
  if (!customerId) {
    throw new ApiError(401, "You need to sign in to continue.");
  }
  return customerId;
}

customerRouter.get("/overview", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const customerId = getCustomerId(req);

    const customerScope = { customerId };
    const [totalOrders, pendingOrders, completedOrders, cancelledOrders, recentOrders] =
      await Promise.all([
        Order.countDocuments(customerScope),
        Order.countDocuments({ ...customerScope, status: "pending" }),
        Order.countDocuments({ ...customerScope, status: "delivered" }),
        Order.countDocuments({ ...customerScope, status: "cancelled" }),
        Order.find(customerScope)
          .select("orderNumber storeName createdAt totalAmount paymentStatus status")
          .sort({ createdAt: -1, _id: -1 })
          .limit(5)
          .lean(),
      ]);

    res.json({
      success: true,
      data: {
        stats: { totalOrders, pendingOrders, completedOrders, cancelledOrders },
        recentOrders: recentOrders.map((order) => ({
          id: String(order._id),
          orderNumber: order.orderNumber,
          storeName: order.storeName,
          orderDate: order.createdAt,
          totalAmount: order.totalAmount,
          paymentStatus: order.paymentStatus,
          status: order.status,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
});

customerRouter.get("/orders", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const customerId = getCustomerId(req);
    const parsed = customerOrdersQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new ApiError(400, "Choose a valid order status and page.", parsed.error.flatten());
    }

    const { status, page, limit } = parsed.data;
    const filter = {
      customerId,
      ...(status === "all" ? {} : { status }),
    };
    const [orders, totalCount] = await Promise.all([
      Order.find(filter)
        .select(
          "orderNumber storeName createdAt subtotal deliveryFee totalAmount paymentMethod paymentStatus status transactionId paidAt items deliveryName deliveryPhone deliveryAddress",
        )
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Order.countDocuments(filter),
    ]);

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: {
        orders: orders.map((order) => ({
          id: String(order._id),
          orderNumber: order.orderNumber,
          storeName: order.storeName,
          orderDate: order.createdAt,
          subtotal: order.subtotal,
          deliveryFee: order.deliveryFee,
          totalAmount: order.totalAmount,
          paymentMethod: order.paymentMethod,
          paymentStatus: order.paymentStatus,
          status: order.status,
          transactionId: order.transactionId ?? null,
          paidAt: order.paidAt ?? null,
          items: order.items.map((item) => ({
            productId: String(item.productId),
            name: item.name,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
          })),
          delivery: {
            name: order.deliveryName,
            phone: order.deliveryPhone,
            address: order.deliveryAddress,
          },
          canCancel:
            CUSTOMER_CANCELLABLE_STATUSES.has(order.status) &&
            order.paymentStatus !== "paid" &&
            order.paymentStatus !== "cancelled",
        })),
        pagination: {
          page,
          limit,
          totalCount,
          totalPages: Math.ceil(totalCount / limit),
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

customerRouter.patch("/orders/:id/cancel", requireAuth, requireRole("user"), async (req, res, next) => {
  const session = await mongoose.startSession();

  try {
    const customerId = getCustomerId(req);
    const id = String(req.params.id ?? "");
    if (!Types.ObjectId.isValid(id)) {
      throw new ApiError(404, "Order not found.");
    }

    let cancelledOrder: {
      id: string;
      orderNumber: string;
      status: string;
      paymentStatus: string;
    } | null = null;

    try {
      await session.withTransaction(async () => {
        const order = await Order.findOne({ _id: id, customerId }).session(session);
        if (!order) {
          throw new ApiError(404, "Order not found.");
        }

        if (
          !CUSTOMER_CANCELLABLE_STATUSES.has(order.status) ||
          order.paymentStatus === "cancelled"
        ) {
          throw new ApiError(409, "This order can no longer be cancelled.");
        }
        if (order.paymentStatus === "paid") {
          throw new ApiError(
            409,
            "This order is already paid. Please contact support to cancel it and arrange a refund.",
          );
        }

        const updated = await Order.findOneAndUpdate(
          { _id: id, customerId, status: order.status, paymentStatus: { $ne: "paid" } },
          { $set: { status: "cancelled" } },
          { new: true, session },
        );
        if (!updated) {
          throw new ApiError(409, "The order changed. Refresh your orders and try again.");
        }
        cancelledOrder = {
          id: String(updated._id),
          orderNumber: updated.orderNumber,
          status: updated.status,
          paymentStatus: updated.paymentStatus,
        };

        for (const item of order.items) {
          await Product.updateOne(
            { _id: item.productId },
            { $inc: { stock: item.quantity } },
            { session },
          );
        }

        const checkoutOrders = await Order.find({ checkoutId: order.checkoutId, customerId })
          .select("status")
          .session(session)
          .lean();
        const allCancelled =
          checkoutOrders.length > 0 &&
          checkoutOrders.every((checkoutOrder) => checkoutOrder.status === "cancelled");

        if (allCancelled) {
          await PaymentTransaction.updateOne(
            { checkoutId: order.checkoutId, customerId, paymentStatus: "unpaid" },
            { $set: { paymentStatus: "cancelled" } },
            { session },
          );
        }
      });
    } finally {
      await session.endSession();
    }

    if (!cancelledOrder) {
      throw new ApiError(409, "The order could not be cancelled. Refresh your orders and try again.");
    }

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: cancelledOrder,
    });
  } catch (error) {
    next(error);
  }
});
