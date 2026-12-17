import { Router } from "express";
import { Types, type QueryFilter, type SortOrder } from "mongoose";
import {
  Product,
  serializeProduct,
  type ProductLean,
} from "../models/product.js";
import { Category, ensureDefaultCategories } from "../models/category.js";
import { Store } from "../models/store.js";
import { getActiveStoreProductScope } from "../utils/active-store-product-scope.js";
import { ApiError } from "../utils/api-error.js";

export const productRouter = Router();

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 24;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parsePositiveInt(value: unknown, fallback: number): number {
  if (typeof value !== "string") return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

productRouter.get("/categories", async (_req, res, next) => {
  try {
    await ensureDefaultCategories();
    const [categories, counts] = await Promise.all([
      Category.find({ isActive: true }).sort({ name: 1 }).lean(),
      Product.aggregate<{ _id: string; count: number }>([
        { $match: { isActive: true, ...(await getActiveStoreProductScope()) } },
        { $group: { _id: "$category", count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
    ]);

    res.json({
      success: true,
      data: categories.map((category) => ({
        id: String(category._id),
        name: category.name,
        count: counts.find((item) => item._id === category.name)?.count ?? 0,
      })),
    });
  } catch (error) {
    next(error);
  }
});

productRouter.get("/stores", async (_req, res, next) => {
  try {
    const stores = await Store.find({ isActive: true }).sort({ name: 1 }).lean();
    const storeIds = stores.map((store) => store._id);
    const counts = await Product.aggregate<{ _id: Types.ObjectId; count: number }>([
      { $match: { isActive: true, storeId: { $in: storeIds } } },
      { $group: { _id: "$storeId", count: { $sum: 1 } } },
    ]);
    res.json({
      success: true,
      data: stores.map((store) => ({
        id: String(store._id),
        name: store.name,
        address: store.address,
        productCount: counts.find((item) => String(item._id) === String(store._id))?.count ?? 0,
      })),
    });
  } catch (error) {
    next(error);
  }
});

productRouter.get("/", async (req, res, next) => {
  try {
    const page = parsePositiveInt(req.query.page, 1);
    const limit = Math.min(parsePositiveInt(req.query.limit, DEFAULT_LIMIT), MAX_LIMIT);

    const filter: QueryFilter<ProductLean> = {
      isActive: true,
      $and: [await getActiveStoreProductScope()],
    };

    const category = typeof req.query.category === "string" ? req.query.category.trim() : "";
    if (category && category.toLowerCase() !== "all") {
      filter.category = category;
    }

    if (req.query.featured === "true") {
      filter.isFeatured = true;
    }

    if (req.query.offers === "true") {
      filter.discountPercent = { $gt: 0 };
    }

    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    if (search) {
      const pattern = new RegExp(escapeRegex(search), "i");
      filter.$and = [
        ...(filter.$and ?? []),
        {
          $or: [
            { name: pattern },
            { category: pattern },
            { storeName: pattern },
            { description: pattern },
          ],
        },
      ];
    }

    const sort: Record<string, SortOrder> =
      req.query.sort === "price-asc"
        ? { regularPrice: 1 }
        : req.query.sort === "price-desc"
          ? { regularPrice: -1 }
          : req.query.sort === "discount"
            ? { discountPercent: -1 }
            : { createdAt: -1, _id: -1 };

    const [items, total] = await Promise.all([
      Product.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).lean(),
      Product.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: {
        products: items.map(serializeProduct),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
          hasNextPage: page * limit < total,
          hasPrevPage: page > 1,
        },
        filters: {
          category: category && category.toLowerCase() !== "all" ? category : null,
          search: search || null,
          featured: req.query.featured === "true",
          offers: req.query.offers === "true",
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

productRouter.get("/:id", async (req, res, next) => {
  try {
    const id = String(req.params.id ?? "");

    if (!Types.ObjectId.isValid(id)) {
      throw new ApiError(404, "Product not found.");
    }

    const product = await Product.findOne({
      _id: id,
      isActive: true,
      ...(await getActiveStoreProductScope()),
    }).lean();

    if (!product) {
      throw new ApiError(404, "Product not found.");
    }

    res.json({
      success: true,
      data: serializeProduct(product),
    });
  } catch (error) {
    next(error);
  }
});
