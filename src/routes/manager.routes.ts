import { randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import mongoose, { Types } from "mongoose";
import { z } from "zod";
import { ORDER_STATUSES, Order } from "../models/order.js";
import { PaymentTransaction } from "../models/payment-transaction.js";
import { Category, categoryKey, ensureDefaultCategories } from "../models/category.js";
import { Product, serializeProduct } from "../models/product.js";
import { Store } from "../models/store.js";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { ApiError } from "../utils/api-error.js";
import {
  createImageUploadMiddleware,
  getImageContentType,
  saveProductImage,
} from "../services/product-images.js";

export const managerRouter = Router();

const LOW_STOCK_THRESHOLD = 5;
const uploadProductImage = createImageUploadMiddleware("product image");
type RevenueTotal = { _id: null; amount: number };
type OrderStatus = (typeof ORDER_STATUSES)[number];

const managerOrderTransitions: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ["confirmed", "processing", "cancelled"],
  confirmed: ["processing", "cancelled"],
  processing: ["ready_for_delivery", "cancelled"],
  ready_for_delivery: ["out_for_delivery", "cancelled"],
  out_for_delivery: ["delivered"],
  delivered: [],
  cancelled: [],
};
const managerOrderQuerySchema = z.object({
  status: z.enum(["all", ...ORDER_STATUSES]).default("all"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const managerOrderStatusSchema = z.object({
  status: z.enum([
    "confirmed",
    "processing",
    "ready_for_delivery",
    "out_for_delivery",
    "delivered",
    "cancelled",
  ]),
});

const productInputSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().min(10).max(2_000),
  category: z.string().trim().min(2).max(80),
  unit: z.string().trim().min(1).max(40),
  regularPrice: z.coerce.number().finite().positive().max(1_000_000),
  discountPercent: z.coerce.number().int().min(0).max(90).default(0),
  stock: z.coerce.number().int().min(0).max(1_000_000),
});

function createProductSlug(name: string): string {
  const base = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `${base || "product"}-${randomUUID().slice(0, 8)}`;
}

async function getAssignedStore(req: Request) {
  const managerId = (req as AuthenticatedRequest).authUser?.id;
  if (!managerId) {
    throw new ApiError(401, "You need to sign in to continue.");
  }

  const store = await Store.findOne({ managerId, isActive: true }).lean();
  if (!store) {
    throw new ApiError(409, "This manager account does not have an active assigned store.");
  }
  return store;
}

async function assertActiveCategory(categoryName: string): Promise<string> {
  await ensureDefaultCategories();
  const category = await Category.findOne({
    key: categoryKey(categoryName),
    isActive: true,
  })
    .select("name")
    .lean();
  if (!category) {
    throw new ApiError(400, "Choose an active product category.");
  }
  return category.name;
}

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

    const [productStats, orderStats, sales] = await Promise.all([
      Product.aggregate<{
        _id: null;
        total: number;
        available: number;
        lowStock: number;
        outOfStock: number;
      }>([
        { $match: activeProducts },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            available: { $sum: { $cond: [{ $gt: ["$stock", 0] }, 1, 0] } },
            lowStock: {
              $sum: {
                $cond: [
                  { $and: [{ $gt: ["$stock", 0] }, { $lte: ["$stock", LOW_STOCK_THRESHOLD] }] },
                  1,
                  0,
                ],
              },
            },
            outOfStock: { $sum: { $cond: [{ $lte: ["$stock", 0] }, 1, 0] } },
          },
        },
      ]),
      Order.aggregate<{
        _id: null;
        total: number;
        pending: number;
        completed: number;
      }>([
        { $match: orderScope },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            pending: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
            completed: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } },
          },
        },
      ]),
      Order.aggregate<RevenueTotal>([
        { $match: { ...orderScope, paymentStatus: "paid" } },
        { $group: { _id: null, amount: { $sum: "$totalAmount" } } },
      ]),
    ]);

    const products = productStats[0];
    const orders = orderStats[0];
    const totalProducts = products?.total ?? 0;
    const availableProducts = products?.available ?? 0;
    const lowStockProducts = products?.lowStock ?? 0;
    const outOfStockProducts = products?.outOfStock ?? 0;
    const totalOrders = orders?.total ?? 0;
    const pendingOrders = orders?.pending ?? 0;
    const completedOrders = orders?.completed ?? 0;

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

managerRouter.get("/orders", requireAuth, requireRole("manager"), async (req, res, next) => {
  try {
    const store = await getAssignedStore(req);
    const parsed = managerOrderQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new ApiError(400, "Choose a valid order status and page.", parsed.error.flatten());
    }

    const { status, page, limit } = parsed.data;
    const filter = {
      storeId: store._id,
      ...(status === "all" ? {} : { status }),
    };
    const [orders, totalCount] = await Promise.all([
      Order.find(filter)
        .select("orderNumber deliveryName createdAt totalAmount paymentStatus status items")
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
          customerName: order.deliveryName,
          orderDate: order.createdAt,
          totalAmount: order.totalAmount,
          paymentStatus: order.paymentStatus,
          status: order.status,
          items: order.items.map((item) => ({
            name: item.name,
            quantity: item.quantity,
          })),
          availableStatuses: managerOrderTransitions[order.status],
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

managerRouter.patch(
  "/orders/:id/status",
  requireAuth,
  requireRole("manager"),
  async (req, res, next) => {
    try {
      const store = await getAssignedStore(req);
      const id = String(req.params.id ?? "");
      if (!Types.ObjectId.isValid(id)) {
        throw new ApiError(404, "Order not found.");
      }

      const parsed = managerOrderStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, "Choose a valid order status.", parsed.error.flatten());
      }

      const session = await mongoose.startSession();
      try {
        const updatedOrder = await session.withTransaction(async () => {
          const current = await Order.findOne({ _id: id, storeId: store._id }).session(session);
          if (!current) {
            throw new ApiError(404, "Order not found in your assigned store.");
          }

          if (!managerOrderTransitions[current.status].includes(parsed.data.status)) {
            throw new ApiError(409, "This order cannot move to the selected status.");
          }

          const markCodPaid =
            parsed.data.status === "delivered" &&
            current.paymentMethod === "cash_on_delivery" &&
            current.paymentStatus === "unpaid";
          const paidAt = markCodPaid ? new Date() : undefined;

          const updated = await Order.findOneAndUpdate(
            { _id: id, storeId: store._id, status: current.status },
            {
              $set: {
                status: parsed.data.status,
                ...(markCodPaid ? { paymentStatus: "paid", paidAt } : {}),
              },
            },
            { new: true, session },
          );
          if (!updated) {
            throw new ApiError(409, "The order changed. Refresh the list and try again.");
          }

          if (parsed.data.status === "cancelled") {
            for (const item of current.items) {
              await Product.updateOne(
                { _id: item.productId, storeId: store._id },
                { $inc: { stock: item.quantity } },
                { session },
              );
            }

            const checkoutOrders = await Order.find({ checkoutId: current.checkoutId })
              .select("status")
              .session(session)
              .lean();
            const allCancelled =
              checkoutOrders.length > 0 &&
              checkoutOrders.every((checkoutOrder) => checkoutOrder.status === "cancelled");

            if (allCancelled) {
              await PaymentTransaction.updateOne(
                { checkoutId: current.checkoutId, paymentStatus: "unpaid" },
                { $set: { paymentStatus: "cancelled" } },
                { session },
              );
            }
          }

          if (
            current.paymentMethod === "cash_on_delivery" &&
            (markCodPaid || parsed.data.status === "cancelled")
          ) {
            const [hasActivePaid, hasActiveUnpaid] = await Promise.all([
              Order.exists({
                checkoutId: current.checkoutId,
                status: { $ne: "cancelled" },
                paymentStatus: "paid",
              }).session(session),
              Order.exists({
                checkoutId: current.checkoutId,
                status: { $ne: "cancelled" },
                paymentStatus: { $ne: "paid" },
              }).session(session),
            ]);

            if (hasActivePaid && !hasActiveUnpaid) {
              await PaymentTransaction.updateOne(
                {
                  checkoutId: current.checkoutId,
                  paymentMethod: "cash_on_delivery",
                  paymentStatus: "unpaid",
                },
                { $set: { paymentStatus: "paid", paidAt: paidAt ?? new Date() } },
                { session },
              );
            }
          }

          return updated;
        });

        if (!updatedOrder) {
          throw new ApiError(409, "The order could not be updated. Refresh the list and try again.");
        }

        res.setHeader("Cache-Control", "no-store");
        res.json({
          success: true,
          data: {
            id: String(updatedOrder._id),
            status: updatedOrder.status,
            paymentStatus: updatedOrder.paymentStatus,
            paidAt: updatedOrder.paidAt ?? null,
          },
        });
      } finally {
        await session.endSession();
      }
    } catch (error) {
      next(error);
    }
  },
);

managerRouter.get("/products", requireAuth, requireRole("manager"), async (req, res, next) => {
  try {
    const store = await getAssignedStore(req);
    const products = await Product.find({ storeId: store._id, isActive: true })
      .sort({ createdAt: -1, _id: -1 })
      .lean();

    res.json({
      success: true,
      data: {
        store: { id: String(store._id), name: store.name, address: store.address },
        products: products.map(serializeProduct),
      },
    });
  } catch (error) {
    next(error);
  }
});

managerRouter.post(
  "/products",
  requireAuth,
  requireRole("manager"),
  uploadProductImage,
  async (req, res, next) => {
    try {
      const store = await getAssignedStore(req);
      const parsed = productInputSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, "Check the product details and try again.", parsed.error.flatten());
      }
      const category = await assertActiveCategory(parsed.data.category);

      const file = req.file;
      if (!file) {
        throw new ApiError(400, "Choose a product image to upload.");
      }
      const contentType = getImageContentType(file.buffer);
      if (!contentType || contentType !== file.mimetype) {
        throw new ApiError(400, "The uploaded file is not a supported image.");
      }

      const image = await saveProductImage(file.buffer, contentType, String(store._id));
      const product = await Product.create({
        ...parsed.data,
        category,
        slug: createProductSlug(parsed.data.name),
        storeId: store._id,
        storeName: store.name,
        storeAddress: store.address,
        image,
        isFeatured: false,
        isActive: true,
      });

      res.status(201).json({ success: true, data: serializeProduct(product.toObject()) });
    } catch (error) {
      next(error);
    }
  },
);

managerRouter.patch(
  "/products/:id",
  requireAuth,
  requireRole("manager"),
  uploadProductImage,
  async (req, res, next) => {
    try {
      const store = await getAssignedStore(req);
      const id = String(req.params.id ?? "");
      if (!Types.ObjectId.isValid(id)) {
        throw new ApiError(404, "Product not found.");
      }

      const parsed = productInputSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, "Check the product details and try again.", parsed.error.flatten());
      }
      const category = await assertActiveCategory(parsed.data.category);

      const current = await Product.findOne({
        _id: id,
        storeId: store._id,
        isActive: true,
      }).lean();
      if (!current) {
        throw new ApiError(404, "Product not found in your assigned store.");
      }

      let image = current.image;
      if (req.file) {
        const contentType = getImageContentType(req.file.buffer);
        if (!contentType || contentType !== req.file.mimetype) {
          throw new ApiError(400, "The uploaded file is not a supported image.");
        }
        image = await saveProductImage(req.file.buffer, contentType, String(store._id));
      }

      const updated = await Product.findOneAndUpdate(
        { _id: id, storeId: store._id, isActive: true },
        {
          $set: {
            ...parsed.data,
            category,
            slug: createProductSlug(parsed.data.name),
            storeName: store.name,
            storeAddress: store.address,
            image,
          },
        },
        { new: true, runValidators: true },
      ).lean();

      if (!updated) {
        throw new ApiError(404, "Product not found in your assigned store.");
      }
      res.json({ success: true, data: serializeProduct(updated) });
    } catch (error) {
      next(error);
    }
  },
);

managerRouter.delete(
  "/products/:id",
  requireAuth,
  requireRole("manager"),
  async (req, res, next) => {
    try {
      const store = await getAssignedStore(req);
      const id = String(req.params.id ?? "");
      if (!Types.ObjectId.isValid(id)) {
        throw new ApiError(404, "Product not found.");
      }

      const deleted = await Product.findOneAndUpdate(
        { _id: id, storeId: store._id, isActive: true },
        { $set: { isActive: false, isFeatured: false } },
        { new: false },
      ).lean();
      if (!deleted) {
        throw new ApiError(404, "Product not found in your assigned store.");
      }
      res.json({ success: true, data: { id: String(deleted._id) } });
    } catch (error) {
      next(error);
    }
  },
);
