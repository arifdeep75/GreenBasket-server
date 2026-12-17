import { randomBytes } from "node:crypto";
import { Router } from "express";
import { ObjectId } from "mongodb";
import mongoose from "mongoose";
import { z } from "zod";
import { auth } from "../config/auth.js";
import { mongoDb } from "../config/mongo.js";
import { Order } from "../models/order.js";
import { PaymentTransaction } from "../models/payment-transaction.js";
import { Product } from "../models/product.js";
import { Category, categoryKey, ensureDefaultCategories } from "../models/category.js";
import { Store } from "../models/store.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { ApiError } from "../utils/api-error.js";
import { getActiveStoreProductScope } from "../utils/active-store-product-scope.js";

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

const customerQuerySchema = z.object({
  search: z.string().trim().max(100).default(""),
  status: z.enum(["all", "active", "inactive"]).default("all"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const storeUpdateSchema = z.object({
  name: z.string().trim().min(2).max(100),
  address: z.string().trim().max(200),
  isActive: z.boolean(),
});

const categoryNameSchema = z.object({
  name: z.string().trim().min(2).max(80),
});

const categoryUpdateSchema = categoryNameSchema.extend({
  isActive: z.boolean(),
});

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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

adminRouter.get("/customers", requireAuth, requireRole("admin"), async (req, res, next) => {
  try {
    const parsed = customerQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new ApiError(400, "Choose a valid customer search, status, and page.");
    }

    const { search, status, page, limit } = parsed.data;
    const clauses: Record<string, unknown>[] = [
      { $or: [{ role: "user" }, { role: { $exists: false } }] },
    ];
    if (status === "active") clauses.push({ isActive: { $ne: false } });
    if (status === "inactive") clauses.push({ isActive: false });
    if (search) {
      const pattern = new RegExp(escapeRegex(search), "i");
      clauses.push({ $or: [{ name: pattern }, { email: pattern }] });
    }
    const filter = { $and: clauses };
    const users = mongoDb.collection("user");
    const [customers, totalCount] = await Promise.all([
      users
        .find(filter, {
          projection: { name: 1, email: 1, image: 1, isActive: 1, createdAt: 1 },
        })
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      users.countDocuments(filter),
    ]);

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: {
        customers: customers.map((customer) => ({
          id: String(customer._id),
          name: typeof customer.name === "string" ? customer.name : "Unnamed customer",
          email: typeof customer.email === "string" ? customer.email : "",
          image: typeof customer.image === "string" ? customer.image : null,
          isActive: customer.isActive !== false,
          createdAt: customer.createdAt ?? null,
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

adminRouter.patch(
  "/customers/:customerId/status",
  requireAuth,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      const customerId = String(req.params.customerId ?? "");
      if (!/^[a-f\d]{24}$/i.test(customerId)) {
        throw new ApiError(404, "Customer not found.");
      }

      const parsed = managerStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, "Choose whether this customer account should be active.");
      }

      const userId = new ObjectId(customerId);
      const result = await mongoDb.collection("user").updateOne(
        {
          _id: userId,
          $or: [{ role: "user" }, { role: { $exists: false } }],
        },
        { $set: { isActive: parsed.data.isActive, updatedAt: new Date() } },
      );
      if (result.matchedCount !== 1) {
        throw new ApiError(404, "Customer not found.");
      }

      if (!parsed.data.isActive) {
        await mongoDb.collection("session").deleteMany({
          $or: [{ userId: customerId }, { userId }],
        });
      }

      res.setHeader("Cache-Control", "no-store");
      res.json({
        success: true,
        data: { id: customerId, isActive: parsed.data.isActive },
      });
    } catch (error) {
      next(error);
    }
  },
);

adminRouter.get("/stores", requireAuth, requireRole("admin"), async (_req, res, next) => {
  try {
    const [stores, managers] = await Promise.all([
      Store.find().sort({ name: 1 }).lean(),
      mongoDb
        .collection("user")
        .find(
          { role: "manager" },
          { projection: { name: 1, email: 1 } },
        )
        .toArray(),
    ]);
    const managersById = new Map(managers.map((manager) => [String(manager._id), manager]));

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: await Promise.all(
        stores.map(async (store) => {
          const [productCount, orderCount] = await Promise.all([
            Product.countDocuments({
              $or: [
                { storeId: store._id },
                { storeId: { $exists: false }, storeName: store.name },
              ],
            }),
            Order.countDocuments({ storeId: store._id }),
          ]);
          const manager = store.managerId ? managersById.get(store.managerId) : undefined;

          return {
            id: String(store._id),
            name: store.name,
            address: store.address,
            isActive: store.isActive,
            manager: manager
              ? {
                  id: String(manager._id),
                  name: typeof manager.name === "string" ? manager.name : "Unnamed manager",
                  email: typeof manager.email === "string" ? manager.email : "",
                }
              : null,
            productCount,
            orderCount,
            createdAt: store.createdAt ?? null,
          };
        }),
      ),
    });
  } catch (error) {
    next(error);
  }
});

adminRouter.patch(
  "/stores/:storeId",
  requireAuth,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      const storeId = String(req.params.storeId ?? "");
      if (!ObjectId.isValid(storeId)) {
        throw new ApiError(404, "Store not found.");
      }

      const parsed = storeUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, "Enter a valid store name, address, and status.", parsed.error.flatten());
      }

      const current = await Store.findById(storeId).lean();
      if (!current) {
        throw new ApiError(404, "Store not found.");
      }

      const duplicate = await Store.findOne({
        _id: { $ne: current._id },
        name: parsed.data.name,
      })
        .select("_id")
        .lean();
      if (duplicate) {
        throw new ApiError(409, "A store with this name already exists.");
      }

      if (current.isActive && !parsed.data.isActive) {
        const unfinishedOrder = await Order.exists({
          storeId: current._id,
          status: { $nin: ["delivered", "cancelled"] },
        });
        if (unfinishedOrder) {
          throw new ApiError(409, "Complete or cancel this store's open orders before deactivating it.");
        }
      }

      const session = await mongoose.startSession();
      let updated: { id: string; name: string; address: string; isActive: boolean } | null = null;
      try {
        updated = await session.withTransaction(async () => {
          const store = await Store.findOneAndUpdate(
            { _id: current._id },
            { $set: parsed.data },
            { new: true, runValidators: true, session },
          );
          if (!store) {
            throw new ApiError(404, "Store not found.");
          }

          if (current.name !== store.name || current.address !== store.address) {
            await Product.updateMany(
              {
                $or: [
                  { storeId: current._id },
                  { storeId: { $exists: false }, storeName: current.name },
                ],
              },
              { $set: { storeName: store.name, storeAddress: store.address } },
              { session },
            );
          }

          return {
            id: String(store._id),
            name: store.name,
            address: store.address,
            isActive: store.isActive,
          };
        });
      } finally {
        await session.endSession();
      }

      if (!updated) {
        throw new ApiError(409, "The store could not be updated. Refresh and try again.");
      }

      res.setHeader("Cache-Control", "no-store");
      res.json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  },
);

adminRouter.get("/categories", requireAuth, requireRole("admin"), async (_req, res, next) => {
  try {
    await ensureDefaultCategories();
    const [categories, counts] = await Promise.all([
      Category.find().sort({ isActive: -1, name: 1 }).lean(),
      Product.aggregate<{ _id: string; count: number }>([
        { $match: { isActive: true, ...(await getActiveStoreProductScope()) } },
        { $group: { _id: "$category", count: { $sum: 1 } } },
      ]),
    ]);
    const countsByName = new Map(counts.map((row) => [row._id, row.count]));

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: categories.map((category) => ({
        id: String(category._id),
        name: category.name,
        isActive: category.isActive,
        productCount: countsByName.get(category.name) ?? 0,
      })),
    });
  } catch (error) {
    next(error);
  }
});

adminRouter.post("/categories", requireAuth, requireRole("admin"), async (req, res, next) => {
  try {
    await ensureDefaultCategories();
    const parsed = categoryNameSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, "Enter a category name between 2 and 80 characters.");
    }

    const key = categoryKey(parsed.data.name);
    const existing = await Category.findOne({ key }).select("_id").lean();
    if (existing) {
      throw new ApiError(409, "A category with this name already exists.");
    }

    const category = await Category.create({
      name: parsed.data.name,
      key,
      isActive: true,
    });
    res.status(201).json({
      success: true,
      data: {
        id: String(category._id),
        name: category.name,
        isActive: category.isActive,
        productCount: 0,
      },
    });
  } catch (error) {
    next(error);
  }
});

adminRouter.patch(
  "/categories/:categoryId",
  requireAuth,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      await ensureDefaultCategories();
      const categoryId = String(req.params.categoryId ?? "");
      if (!ObjectId.isValid(categoryId)) {
        throw new ApiError(404, "Category not found.");
      }

      const parsed = categoryUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, "Enter a valid category name and status.");
      }

      const current = await Category.findById(categoryId).lean();
      if (!current) {
        throw new ApiError(404, "Category not found.");
      }

      const key = categoryKey(parsed.data.name);
      const duplicate = await Category.findOne({
        _id: { $ne: current._id },
        key,
      })
        .select("_id")
        .lean();
      if (duplicate) {
        throw new ApiError(409, "A category with this name already exists.");
      }

      if (current.isActive && !parsed.data.isActive) {
        const activeProduct = await Product.exists({
          category: current.name,
          isActive: true,
        });
        if (activeProduct) {
          throw new ApiError(409, "Move this category's active products before deactivating it.");
        }
      }

      const session = await mongoose.startSession();
      let updated: { id: string; name: string; isActive: boolean } | null = null;
      try {
        updated = await session.withTransaction(async () => {
          const category = await Category.findOneAndUpdate(
            { _id: current._id },
            { $set: { name: parsed.data.name, key, isActive: parsed.data.isActive } },
            { new: true, runValidators: true, session },
          );
          if (!category) {
            throw new ApiError(404, "Category not found.");
          }

          if (current.name !== category.name) {
            await Product.updateMany(
              { category: current.name },
              { $set: { category: category.name } },
              { session },
            );
          }

          return {
            id: String(category._id),
            name: category.name,
            isActive: category.isActive,
          };
        });
      } finally {
        await session.endSession();
      }

      if (!updated) {
        throw new ApiError(409, "The category could not be updated. Refresh and try again.");
      }

      res.setHeader("Cache-Control", "no-store");
      res.json({ success: true, data: updated });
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
