import { randomBytes } from "node:crypto";
import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { auth } from "../config/auth.js";
import { mongoDb } from "../config/mongo.js";
import { Order } from "../models/order.js";
import { PaymentTransaction } from "../models/payment-transaction.js";
import { Product } from "../models/product.js";
import { Store } from "../models/store.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { ApiError } from "../utils/api-error.js";

export const adminRouter = Router();

const createManagerSchema = z.object({
  name: z.string().trim().min(2).max(60),
  email: z.email().trim().toLowerCase(),
  storeName: z.string().trim().min(2).max(100),
  storeAddress: z.string().trim().min(4).max(200),
});

const managerStatusSchema = z.object({
  isActive: z.boolean(),
});

const transactionQuerySchema = z.object({
  status: z.enum(["all", "paid", "unpaid", "failed", "cancelled"]).default("all"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

type RevenueTotal = { _id: null; amount: number };

type RecentUser = {
  _id: unknown;
  name?: string;
  email?: string;
  role?: string;
  image?: string | null;
  createdAt?: Date;
};

adminRouter.get("/overview", requireAuth, requireRole("admin"), async (_req, res, next) => {
  try {
    const users = mongoDb.collection("user");

    const [
      totalCustomers,
      totalStoreManagers,
      storeNames,
      productStats,
      productStoreNames,
      orderStats,
      revenue,
      recentUsers,
    ] = await Promise.all([
      users.countDocuments({ $or: [{ role: "user" }, { role: { $exists: false } }] }),
      users.countDocuments({ role: "manager" }),
      Store.distinct("name"),
      Product.aggregate<{ _id: null; total: number }>([{ $group: { _id: null, total: { $sum: 1 } } }]),
      Product.distinct("storeName", { isActive: true }),
      Order.aggregate<{ _id: string; count: number }>([
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      PaymentTransaction.aggregate<RevenueTotal>([
        { $match: { paymentStatus: "paid" } },
        { $group: { _id: null, amount: { $sum: "$amount" } } },
      ]),
      users
        .find({}, { projection: { name: 1, email: 1, role: 1, image: 1, createdAt: 1 } })
        .sort({ createdAt: -1 })
        .limit(6)
        .toArray(),
    ]);

    const totalProducts = productStats[0]?.total ?? 0;
    const ordersByStatus = new Map(orderStats.map((row) => [row._id, row.count]));
    const totalOrders = orderStats.reduce((sum, row) => sum + row.count, 0);
    const pendingOrders = ordersByStatus.get("pending") ?? 0;
    const deliveredOrders = ordersByStatus.get("delivered") ?? 0;

    const totalStores = new Set(
      [...storeNames, ...productStoreNames].filter(
        (name): name is string => typeof name === "string" && name.trim().length > 0,
      ),
    ).size;

    res.json({
      success: true,
      data: {
        stats: {
          totalCustomers,
          totalStoreManagers,
          totalStores,
          totalProducts,
          totalOrders,
          pendingOrders,
          deliveredOrders,
          totalRevenue: revenue[0]?.amount ?? 0,
        },
        recentUsers: (recentUsers as RecentUser[]).map((user) => ({
          id: String(user._id),
          name: user.name ?? "Unnamed user",
          email: user.email ?? "",
          role: user.role ?? "user",
          image: user.image ?? null,
          joinedAt: user.createdAt ?? null,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
});

adminRouter.get("/transactions", requireAuth, requireRole("admin"), async (req, res, next) => {
  try {
    const parsed = transactionQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new ApiError(400, "Choose a valid payment status and page.", parsed.error.flatten());
    }

    const { status, page, limit } = parsed.data;
    const filter = status === "all" ? {} : { paymentStatus: status };
    const [transactions, totalCount] = await Promise.all([
      PaymentTransaction.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      PaymentTransaction.countDocuments(filter),
    ]);

    const customerIds = [...new Set(transactions.map((transaction) => transaction.customerId))];
    const customerObjectIds = customerIds
      .filter((id) => /^[a-f\d]{24}$/i.test(id))
      .map((id) => new ObjectId(id));
    const checkoutIds = transactions.map((transaction) => transaction.checkoutId);
    const [users, orders] = await Promise.all([
      mongoDb
        .collection("user")
        .find(
          { _id: { $in: customerObjectIds } },
          { projection: { name: 1, email: 1 } },
        )
        .toArray(),
      Order.find({ checkoutId: { $in: checkoutIds } })
        .select("checkoutId orderNumber")
        .sort({ createdAt: 1 })
        .lean(),
    ]);

    const usersById = new Map(
      users.map((user) => [
        String(user._id),
        {
          name: typeof user.name === "string" ? user.name : "Unnamed customer",
          email: typeof user.email === "string" ? user.email : "",
        },
      ]),
    );
    const orderNumbersByCheckout = new Map<string, string[]>();
    for (const order of orders) {
      const orderNumbers = orderNumbersByCheckout.get(order.checkoutId) ?? [];
      orderNumbers.push(order.orderNumber);
      orderNumbersByCheckout.set(order.checkoutId, orderNumbers);
    }

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: {
        transactions: transactions.map((transaction) => ({
          checkoutId: transaction.checkoutId,
          transactionId: transaction.transactionId ?? null,
          orderNumbers: orderNumbersByCheckout.get(transaction.checkoutId) ?? [],
          customer: usersById.get(transaction.customerId) ?? {
            name: "Customer account unavailable",
            email: "",
          },
          amount: transaction.amount,
          currency: transaction.currency,
          paymentMethod: transaction.paymentMethod,
          paymentStatus: transaction.paymentStatus,
          createdAt: transaction.createdAt,
          paidAt: transaction.paidAt,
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

adminRouter.get("/managers", requireAuth, requireRole("admin"), async (_req, res, next) => {
  try {
    const users = mongoDb.collection("user");
    const managers = await users
      .find(
        { role: "manager" },
        { projection: { name: 1, email: 1, isActive: 1, createdAt: 1 } },
      )
      .sort({ createdAt: -1 })
      .toArray();
    const managerIds = managers.map((manager) => String(manager._id));
    const stores = managerIds.length
      ? await Store.find({ managerId: { $in: managerIds } })
          .select("managerId name address")
          .lean()
      : [];
    const storesByManager = new Map<string, { name: string; address: string }>();
    for (const store of stores) {
      if (store.managerId) {
        storesByManager.set(store.managerId, {
          name: store.name,
          address: store.address,
        });
      }
    }

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: managers.map((manager) => ({
        id: String(manager._id),
        name: typeof manager.name === "string" ? manager.name : "Unnamed manager",
        email: typeof manager.email === "string" ? manager.email : "",
        isActive: manager.isActive !== false,
        store: storesByManager.get(String(manager._id)) ?? null,
        createdAt: manager.createdAt ?? null,
      })),
    });
  } catch (error) {
    next(error);
  }
});

adminRouter.patch(
  "/managers/:managerId/status",
  requireAuth,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      const managerId = String(req.params.managerId ?? "");
      if (!/^[a-f\d]{24}$/i.test(managerId)) {
        throw new ApiError(404, "Store manager not found.");
      }

      const parsed = managerStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, "Choose whether this manager account should be active.");
      }

      const result = await mongoDb.collection("user").updateOne(
        { _id: new ObjectId(managerId), role: "manager" },
        { $set: { isActive: parsed.data.isActive, updatedAt: new Date() } },
      );
      if (result.matchedCount !== 1) {
        throw new ApiError(404, "Store manager not found.");
      }

      res.setHeader("Cache-Control", "no-store");
      res.json({
        success: true,
        data: { id: managerId, isActive: parsed.data.isActive },
      });
    } catch (error) {
      next(error);
    }
  },
);

adminRouter.post("/managers", requireAuth, requireRole("admin"), async (req, res, next) => {
  try {
    const parsed = createManagerSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(
        400,
        "Enter a valid manager name, email, store name, and store address.",
        parsed.error.flatten(),
      );
    }

    const users = mongoDb.collection("user");
    const existing = await users.findOne({ email: parsed.data.email }, { projection: { _id: 1 } });
    if (existing) {
      throw new ApiError(409, "An account with this email already exists.");
    }

    const existingStore = await Store.findOne({ name: parsed.data.storeName });
    if (existingStore?.managerId) {
      throw new ApiError(409, "This store is already assigned to a manager.");
    }

    const temporaryPassword = `Gb-${randomBytes(24).toString("base64url")}`;
    const created = await auth.api.signUpEmail({
      body: {
        name: parsed.data.name,
        email: parsed.data.email,
        password: temporaryPassword,
      },
    });

    const store = existingStore ?? new Store({ name: parsed.data.storeName });
    store.address = parsed.data.storeAddress;
    store.managerId = created.user.id;
    store.isActive = true;
    await store.save();
    await Product.updateMany(
      { storeName: store.name, storeId: { $exists: false } },
      { $set: { storeId: store._id, storeAddress: store.address } },
    );

    const promoted = await users.updateOne(
      { email: parsed.data.email, role: "user" },
      { $set: { role: "manager", updatedAt: new Date() } },
    );
    if (promoted.modifiedCount !== 1) {
      throw new Error("The new manager account could not be assigned its role.");
    }

    res.setHeader("Cache-Control", "no-store");
    res.status(201).json({
      success: true,
      data: {
        name: parsed.data.name,
        email: parsed.data.email,
        storeName: store.name,
        temporaryPassword,
      },
    });
  } catch (error) {
    next(error);
  }
});
