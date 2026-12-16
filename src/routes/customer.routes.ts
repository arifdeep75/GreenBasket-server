import { Router } from "express";
import { Order } from "../models/order.js";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";

export const customerRouter = Router();

customerRouter.get("/overview", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const customerId = (req as AuthenticatedRequest).authUser?.id;
    if (!customerId) {
      res.status(401).json({ success: false, message: "You need to sign in to continue." });
      return;
    }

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
