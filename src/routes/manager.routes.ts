import { Router } from "express";
import { Order } from "../models/order.js";
import { Product } from "../models/product.js";
import { Store } from "../models/store.js";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { ApiError } from "../utils/api-error.js";

export const managerRouter = Router();

const LOW_STOCK_THRESHOLD = 5;
type RevenueTotal = { _id: null; amount: number };

managerRouter.get("/overview", requireAuth, requireRole("manager"), async (req, res, next) => {
  try {
    const managerId = (req as AuthenticatedRequest).authUser?.id;
    if (!managerId) {
      throw new ApiError(401, "You need to sign in to continue.");
    }

    const store = await Store.findOne({ managerId, isActive: true })
      .select("_id name")
      .lean();

    if (!store) {
      res.json({ success: true, data: { store: null } });
      return;
    }

    const productScope = {
      $or: [
        { storeId: store._id },
        { storeId: { $exists: false }, storeName: store.name },
      ],
    };
    const activeProducts = { ...productScope, isActive: true };
    const orderScope = { storeId: store._id };

    const [
      totalProducts,
      availableProducts,
      lowStockProducts,
      outOfStockProducts,
      totalOrders,
      pendingOrders,
      completedOrders,
      sales,
    ] = await Promise.all([
      Product.countDocuments(activeProducts),
      Product.countDocuments({ ...activeProducts, stock: { $gt: 0 } }),
      Product.countDocuments({
        ...activeProducts,
        stock: { $gt: 0, $lte: LOW_STOCK_THRESHOLD },
      }),
      Product.countDocuments({ ...activeProducts, stock: { $lte: 0 } }),
      Order.countDocuments(orderScope),
      Order.countDocuments({ ...orderScope, status: "pending" }),
      Order.countDocuments({ ...orderScope, status: "delivered" }),
      Order.aggregate<RevenueTotal>([
        { $match: { ...orderScope, paymentStatus: "paid" } },
        { $group: { _id: null, amount: { $sum: "$totalAmount" } } },
      ]),
    ]);

    res.json({
      success: true,
      data: {
        store: { id: String(store._id), name: store.name },
        stats: {
          totalProducts,
          availableProducts,
          lowStockProducts,
          outOfStockProducts,
          totalOrders,
          pendingOrders,
          completedOrders,
          totalSales: sales[0]?.amount ?? 0,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});
