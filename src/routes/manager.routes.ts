import { randomUUID } from "node:crypto";
import { Router, type Request, type RequestHandler } from "express";
import multer from "multer";
import { Types } from "mongoose";
import { z } from "zod";
import { Order } from "../models/order.js";
import { PRODUCT_CATEGORIES, Product, serializeProduct } from "../models/product.js";
import { Store } from "../models/store.js";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { ApiError } from "../utils/api-error.js";
import { saveProductImage } from "../services/product-images.js";

export const managerRouter = Router();

const LOW_STOCK_THRESHOLD = 5;
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const allowedImageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
type RevenueTotal = { _id: null; amount: number };

const productInputSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().min(10).max(2_000),
  category: z.enum(PRODUCT_CATEGORIES),
  unit: z.string().trim().min(1).max(40),
  regularPrice: z.coerce.number().finite().positive().max(1_000_000),
  discountPercent: z.coerce.number().int().min(0).max(90).default(0),
  stock: z.coerce.number().int().min(0).max(1_000_000),
});

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_SIZE },
  fileFilter: (_req, file, callback) => {
    if (!allowedImageTypes.has(file.mimetype)) {
      callback(new ApiError(400, "Upload a JPEG, PNG, or WebP product image."));
      return;
    }
    callback(null, true);
  },
});

const uploadProductImage: RequestHandler = (req, res, next) => {
  imageUpload.single("image")(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      next(
        new ApiError(
          400,
          error.code === "LIMIT_FILE_SIZE"
            ? "Product images must be 5 MB or smaller."
            : "The product image could not be processed.",
        ),
      );
      return;
    }
    next(error);
  });
};

function getImageContentType(buffer: Buffer): string | null {
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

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
