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

function parsePrice(value: unknown): number | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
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
    const requestedPage = parsePositiveInt(req.query.page, 1);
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

    const storeParam = typeof req.query.store === "string" ? req.query.store.trim() : "";
    const selectedStoreFilter =
      storeParam && storeParam.toLowerCase() !== "all" ? storeParam : "";
    if (selectedStoreFilter) {
      const selectedStore = Types.ObjectId.isValid(selectedStoreFilter)
        ? await Store.findOne({ _id: selectedStoreFilter, isActive: true })
            .select("_id name")
            .lean()
        : await Store.findOne({
            name: new RegExp(`^${escapeRegex(selectedStoreFilter)}$`, "i"),
            isActive: true,
          })
            .select("_id name")
            .lean();

      filter.$and = [
        ...(filter.$and ?? []),
        selectedStore
          ? {
              $or: [
                { storeId: selectedStore._id },
                { storeId: { $exists: false }, storeName: selectedStore.name },
              ],
            }
          : { _id: { $in: [] } },
      ];
    }

    const minPrice = parsePrice(req.query.minPrice);
    const maxPrice = parsePrice(req.query.maxPrice);
    if (minPrice !== undefined || maxPrice !== undefined) {
      const effectivePrice = {
        $floor: {
          $add: [
            {
              $multiply: [
                "$regularPrice",
                {
                  $divide: [
                    { $subtract: [100, { $ifNull: ["$discountPercent", 0] }] },
                    100,
                  ],
                },
              ],
            },
            0.5,
          ],
        },
      };
      const priceBounds: Record<string, unknown>[] = [];
      if (minPrice !== undefined) {
        priceBounds.push({ $gte: [effectivePrice, minPrice] });
      }
      if (maxPrice !== undefined) {
        priceBounds.push({ $lte: [effectivePrice, maxPrice] });
      }
      filter.$and = [
        ...(filter.$and ?? []),
        { $expr: priceBounds.length === 1 ? priceBounds[0] : { $and: priceBounds } },
      ];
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

    const total = await Product.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(requestedPage, totalPages);
    const items = await Product.find(filter)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    res.json({
      success: true,
      data: {
        products: items.map(serializeProduct),
        pagination: {
          page,
          limit,
          total,
          totalPages,
          hasNextPage: page * limit < total,
          hasPrevPage: page > 1,
        },
        filters: {
          category: category && category.toLowerCase() !== "all" ? category : null,
          search: search || null,
          featured: req.query.featured === "true",
          offers: req.query.offers === "true",
          store: selectedStoreFilter || null,
          minPrice: minPrice ?? null,
          maxPrice: maxPrice ?? null,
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
