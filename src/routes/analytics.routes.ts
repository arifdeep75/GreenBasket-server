import { Router } from "express";
import { Types } from "mongoose";
import { Order, ORDER_STATUSES } from "../models/order.js";
import { PaymentTransaction } from "../models/payment-transaction.js";
import { Product } from "../models/product.js";
import { Store } from "../models/store.js";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { ApiError } from "../utils/api-error.js";

export const analyticsRouter = Router();

const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const STATUS_LABELS: Record<(typeof ORDER_STATUSES)[number], string> = {
  pending: "Pending",
  confirmed: "Confirmed",
  processing: "Processing",
  ready_for_delivery: "Ready for delivery",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  stripe: "Stripe card",
  cash_on_delivery: "Cash on delivery",
  sslcommerz: "Legacy online",
};

const LOW_STOCK_LIMIT = 5;
const TREND_MONTHS = 6;
const DHAKA_TIMEZONE = "Asia/Dhaka";

type MonthBucket = { key: string; label: string };

type TrendPoint = {
  key: string;
  label: string;
  revenue: number;
  orders: number;
};

function buildMonthBuckets(count = TREND_MONTHS): MonthBucket[] {
  const now = new Date();
  const buckets: MonthBucket[] = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const monthDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    const year = monthDate.getUTCFullYear();
    const monthIndex = monthDate.getUTCMonth();
    buckets.push({
      key: `${year}-${String(monthIndex + 1).padStart(2, "0")}`,
      label: MONTH_LABELS[monthIndex] ?? "",
    });
  }
  return buckets;
}

function startOfTrendWindow(count = TREND_MONTHS): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (count - 1), 1));
}

function fillTrend(
  buckets: MonthBucket[],
  rows: Array<{ _id: string; revenue?: number; orders?: number }>,
): TrendPoint[] {
  const byKey = new Map(rows.map((row) => [row._id, row]));
  return buckets
    .slice()
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((bucket) => ({
      key: bucket.key,
      label: bucket.label,
      revenue: Math.round(byKey.get(bucket.key)?.revenue ?? 0),
      orders: Math.round(byKey.get(bucket.key)?.orders ?? 0),
    }));
}

function orderStatusBreakdown(
  rows: Array<{ _id: string; count: number }>,
): Array<{ status: string; label: string; count: number }> {
  const counts = new Map(rows.map((row) => [row._id, row.count]));
  return ORDER_STATUSES.map((status) => ({
    status,
    label: STATUS_LABELS[status],
    count: counts.get(status) ?? 0,
  }));
}

const PAID_DATE_EXPRESSION = { $ifNull: ["$paidAt", "$createdAt"] };

async function getAdminAnalytics() {
  const buckets = buildMonthBuckets();
  const since = startOfTrendWindow();
  const nonCancelled = { status: { $ne: "cancelled" } };

  const [paidTrend, orderTrend, statusRows, storeRows, categoryRows, topProductRows, methodRows] =
    await Promise.all([
      PaymentTransaction.aggregate<{ _id: string; revenue: number }>([
        {
          $match: {
            paymentStatus: "paid",
            $or: [{ paidAt: { $gte: since } }, { paidAt: null, createdAt: { $gte: since } }],
          },
        },
        {
          $group: {
            _id: {
              $dateToString: {
                format: "%Y-%m",
                date: PAID_DATE_EXPRESSION,
                timezone: DHAKA_TIMEZONE,
              },
            },
            revenue: { $sum: "$amount" },
          },
        },
      ]),
      Order.aggregate<{ _id: string; orders: number }>([
        { $match: { createdAt: { $gte: since } } },
        {
          $group: {
            _id: {
              $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: DHAKA_TIMEZONE },
            },
            orders: { $sum: 1 },
          },
        },
      ]),
      Order.aggregate<{ _id: string; count: number }>([
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Order.aggregate<{
        _id: { storeId: Types.ObjectId; storeName: string };
        orders: number;
        orderValue: number;
        paidRevenue: number;
      }>([
        { $match: nonCancelled },
        {
          $group: {
            _id: { storeId: "$storeId", storeName: "$storeName" },
            orders: { $sum: 1 },
            orderValue: { $sum: "$totalAmount" },
            paidRevenue: {
              $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$totalAmount", 0] },
            },
          },
        },
        { $sort: { orderValue: -1 } },
        { $limit: 5 },
      ]),
      Order.aggregate<{ _id: string; units: number; revenue: number }>([
        { $match: nonCancelled },
        { $unwind: "$items" },
        {
          $lookup: {
            from: "products",
            localField: "items.productId",
            foreignField: "_id",
            as: "product",
          },
        },
        {
          $group: {
            _id: {
              $ifNull: [{ $arrayElemAt: ["$product.category", 0] }, "Other"],
            },
            units: { $sum: "$items.quantity" },
            revenue: { $sum: { $multiply: ["$items.quantity", "$items.unitPrice"] } },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 6 },
      ]),
      Order.aggregate<{ _id: string; units: number; revenue: number }>([
        { $match: nonCancelled },
        { $unwind: "$items" },
        {
          $group: {
            _id: "$items.name",
            units: { $sum: "$items.quantity" },
            revenue: { $sum: { $multiply: ["$items.quantity", "$items.unitPrice"] } },
          },
        },
        { $sort: { units: -1, revenue: -1 } },
        { $limit: 5 },
      ]),
      PaymentTransaction.aggregate<{ _id: string; transactions: number; amount: number }>([
        { $match: { paymentStatus: "paid" } },
        {
          $group: {
            _id: "$paymentMethod",
            transactions: { $sum: 1 },
            amount: { $sum: "$amount" },
          },
        },
        { $sort: { amount: -1 } },
      ]),
    ]);

  const ordersByKey = new Map(orderTrend.map((row) => [row._id, row.orders]));
  const trend = fillTrend(buckets, paidTrend).map((point) => ({
    ...point,
    orders: ordersByKey.get(point.key) ?? 0,
  }));

  return {
    trend,
    orderStatus: orderStatusBreakdown(statusRows),
    storePerformance: storeRows.map((row) => ({
      storeId: String(row._id.storeId),
      storeName: row._id.storeName,
      orders: row.orders,
      orderValue: Math.round(row.orderValue),
      paidRevenue: Math.round(row.paidRevenue),
    })),
    categorySales: categoryRows.map((row) => ({
      category: row._id,
      units: row.units,
      revenue: Math.round(row.revenue),
    })),
    topProducts: topProductRows.map((row) => ({
      name: row._id,
      units: row.units,
      revenue: Math.round(row.revenue),
    })),
    paymentMethods: methodRows.map((row) => ({
      method: row._id,
      label: PAYMENT_METHOD_LABELS[row._id] ?? row._id,
      transactions: row.transactions,
      amount: Math.round(row.amount),
    })),
  };
}

analyticsRouter.get("/admin", requireAuth, requireRole("admin"), async (_req, res, next) => {
  try {
    const data = await getAdminAnalytics();
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

analyticsRouter.get("/manager", requireAuth, requireRole("manager"), async (req, res, next) => {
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

    const buckets = buildMonthBuckets();
    const since = startOfTrendWindow();
    const orderScope = { storeId: store._id };
    const nonCancelled = { ...orderScope, status: { $ne: "cancelled" } };
    const productScope = {
      $or: [{ storeId: store._id }, { storeId: { $exists: false }, storeName: store.name }],
    };

    const [trendRows, statusRows, topProductRows, lowStockProducts, availabilityRows] =
      await Promise.all([
        Order.aggregate<{ _id: string; revenue: number; orders: number }>([
          { $match: { ...orderScope, createdAt: { $gte: since } } },
          {
            $group: {
              _id: {
                $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: DHAKA_TIMEZONE },
              },
              revenue: {
                $sum: {
                  $cond: [
                    { $and: [{ $eq: ["$paymentStatus", "paid"] }, { $ne: ["$status", "cancelled"] }] },
                    "$totalAmount",
                    0,
                  ],
                },
              },
              orders: { $sum: 1 },
            },
          },
        ]),
        Order.aggregate<{ _id: string; count: number }>([
          { $match: orderScope },
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ]),
        Order.aggregate<{ _id: string; units: number; revenue: number }>([
          { $match: nonCancelled },
          { $unwind: "$items" },
          {
            $group: {
              _id: "$items.name",
              units: { $sum: "$items.quantity" },
              revenue: { $sum: { $multiply: ["$items.quantity", "$items.unitPrice"] } },
            },
          },
          { $sort: { units: -1, revenue: -1 } },
          { $limit: 5 },
        ]),
        Product.find({ ...productScope, isActive: true, stock: { $gt: 0, $lte: LOW_STOCK_LIMIT } })
          .select("name stock unit")
          .sort({ stock: 1, name: 1 })
          .limit(5)
          .lean(),
        Product.aggregate<{ _id: string; count: number }>([
          { $match: { ...productScope, isActive: true } },
          {
            $group: {
              _id: {
                $switch: {
                  branches: [
                    { case: { $lte: ["$stock", 0] }, then: "out_of_stock" },
                    { case: { $lte: ["$stock", LOW_STOCK_LIMIT] }, then: "low_stock" },
                  ],
                  default: "available",
                },
              },
              count: { $sum: 1 },
            },
          },
        ]),
      ]);

    const availability = new Map(availabilityRows.map((row) => [row._id, row.count]));

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: {
        store: { id: String(store._id), name: store.name },
        trend: fillTrend(buckets, trendRows),
        orderStatus: orderStatusBreakdown(statusRows),
        topProducts: topProductRows.map((row) => ({
          name: row._id,
          units: row.units,
          revenue: Math.round(row.revenue),
        })),
        lowStock: lowStockProducts.map((product) => ({
          id: String(product._id),
          name: product.name,
          stock: product.stock,
          unit: product.unit,
        })),
        availability: {
          available: availability.get("available") ?? 0,
          lowStock: availability.get("low_stock") ?? 0,
          outOfStock: availability.get("out_of_stock") ?? 0,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

analyticsRouter.get("/customer", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const customerId = (req as AuthenticatedRequest).authUser?.id;
    if (!customerId) {
      throw new ApiError(401, "You need to sign in to continue.");
    }

    const buckets = buildMonthBuckets();
    const since = startOfTrendWindow();
    const scope = { customerId };
    const nonCancelled = { ...scope, status: { $ne: "cancelled" } };

    const [trendRows, statusRows, totalsRows] = await Promise.all([
      Order.aggregate<{ _id: string; revenue: number; orders: number }>([
        { $match: nonCancelled },
        {
          $group: {
            _id: {
              $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: DHAKA_TIMEZONE },
            },
            revenue: { $sum: "$totalAmount" },
            orders: { $sum: 1 },
          },
        },
      ]),
      Order.aggregate<{ _id: string; count: number }>([
        { $match: scope },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Order.aggregate<{
        _id: null;
        totalOrders: number;
        totalSpent: number;
        totalItems: number;
        storeCount: number;
      }>([
        { $match: nonCancelled },
        { $unwind: { path: "$items", preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: "$_id",
            totalAmount: { $first: "$totalAmount" },
            items: { $sum: { $ifNull: ["$items.quantity", 0] } },
            storeName: { $first: "$storeName" },
          },
        },
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            totalSpent: { $sum: "$totalAmount" },
            totalItems: { $sum: "$items" },
            stores: { $addToSet: "$storeName" },
          },
        },
        {
          $project: {
            _id: 0,
            totalOrders: 1,
            totalSpent: 1,
            totalItems: 1,
            storeCount: { $size: "$stores" },
          },
        },
      ]),
    ]);

    const fullTrend = fillTrend(buckets, trendRows);
    const windowStartKey = buckets[0]?.key ?? "";
    const inWindow = fullTrend.filter((point) => point.key >= windowStartKey);
    const totals = totalsRows[0];

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: {
        trend: inWindow,
        orderStatus: orderStatusBreakdown(statusRows),
        summary: {
          totalOrders: totals?.totalOrders ?? 0,
          totalSpent: Math.round(totals?.totalSpent ?? 0),
          totalItems: totals?.totalItems ?? 0,
          storesOrderedFrom: totals?.storeCount ?? 0,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});
