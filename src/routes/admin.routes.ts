import { randomBytes } from "node:crypto";
import { Router } from "express";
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
      productStoreNames,
      totalProducts,
      totalOrders,
      pendingOrders,
      deliveredOrders,
      revenue,
      recentUsers,
    ] = await Promise.all([
      users.countDocuments({ $or: [{ role: "user" }, { role: { $exists: false } }] }),
      users.countDocuments({ role: "manager" }),
      Store.distinct("name"),
      Product.distinct("storeName", { isActive: true }),
      Product.countDocuments(),
      Order.countDocuments(),
      Order.countDocuments({ status: "pending" }),
      Order.countDocuments({ status: "delivered" }),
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
