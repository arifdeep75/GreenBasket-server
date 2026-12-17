import { Router, type Request } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { Cart, MAX_CART_ITEM_QUANTITY, type CartItemLean } from "../models/cart.js";
import { Product, serializeProduct } from "../models/product.js";
import { getActiveStoreProductScope } from "../utils/active-store-product-scope.js";
import { ApiError } from "../utils/api-error.js";

export const cartRouter = Router();

cartRouter.use(requireAuth, requireRole("user"));

const addItemSchema = z.object({
  productId: z.string().refine((value) => Types.ObjectId.isValid(value), "Invalid product."),
  quantity: z.coerce.number().int().min(1).max(MAX_CART_ITEM_QUANTITY).default(1),
});

const updateItemSchema = z.object({
  quantity: z.coerce.number().int().min(1).max(MAX_CART_ITEM_QUANTITY),
});

const mergeCartSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().refine((value) => Types.ObjectId.isValid(value), "Invalid product."),
        quantity: z.coerce.number().int().min(1).max(MAX_CART_ITEM_QUANTITY),
      }),
    )
    .max(50),
});

function getCustomerId(req: Request): string {
  const customerId = (req as AuthenticatedRequest).authUser?.id;
  if (!customerId) {
    throw new ApiError(401, "You need to sign in to continue.");
  }
  return customerId;
}

function getParamProductId(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

async function hydrateCustomerCart(customerId: string, rawItems: CartItemLean[]) {
  if (!rawItems.length) {
    return [];
  }

  const productIds = rawItems.map((item) => item.productId);
  const activeProducts = await Product.find({
    _id: { $in: productIds },
    isActive: true,
    stock: { $gt: 0 },
    ...(await getActiveStoreProductScope()),
  }).lean();

  const byId = new Map(activeProducts.map((product) => [String(product._id), serializeProduct(product)]));
  const sanitizedDbItems: CartItemLean[] = [];
  const hydratedItems = [];
  let needsSync = false;

  for (const entry of rawItems) {
    const id = String(entry.productId);
    const product = byId.get(id);
    if (!product || !product.inStock || product.stock <= 0) {
      needsSync = true;
      continue;
    }

    const maxAllowed = Math.max(1, Math.min(product.stock, MAX_CART_ITEM_QUANTITY));
    const safeQuantity = Math.max(1, Math.min(entry.quantity, maxAllowed));
    if (safeQuantity !== entry.quantity) {
      needsSync = true;
    }

    sanitizedDbItems.push({ productId: entry.productId, quantity: safeQuantity });
    hydratedItems.push({
      productId: product.id,
      name: product.name,
      image: product.image,
      unit: product.unit,
      category: product.category,
      storeName: product.storeName,
      regularPrice: product.regularPrice,
      discountedPrice: product.discountedPrice,
      discountPercent: product.discountPercent,
      hasDiscount: product.hasDiscount,
      stock: product.stock,
      quantity: safeQuantity,
    });
  }

  if (needsSync) {
    await Cart.updateOne({ customerId }, { $set: { items: sanitizedDbItems } });
  }

  return hydratedItems;
}

cartRouter.get("/", async (req, res, next) => {
  try {
    const customerId = getCustomerId(req);
    const cart = await Cart.findOne({ customerId }).lean();
    const items = await hydrateCustomerCart(customerId, cart?.items ?? []);

    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data: { items } });
  } catch (error) {
    next(error);
  }
});

cartRouter.post("/items", async (req, res, next) => {
  try {
    const customerId = getCustomerId(req);
    const parsed = addItemSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, "Check the product and quantity, then try again.", parsed.error.flatten());
    }

    const { productId, quantity } = parsed.data;
    const product = await Product.findOne({
      _id: productId,
      isActive: true,
      ...(await getActiveStoreProductScope()),
    }).lean();

    if (!product) {
      throw new ApiError(404, "Product not found.");
    }
    if (product.stock <= 0) {
      throw new ApiError(409, `${product.name} is out of stock right now.`);
    }

    const maxAllowed = Math.max(1, Math.min(product.stock, MAX_CART_ITEM_QUANTITY));
    const cart = await Cart.findOne({ customerId });
    const currentItems: CartItemLean[] = cart?.items ? [...cart.items] : [];
    const existingIndex = currentItems.findIndex((item) => String(item.productId) === productId);

    if (existingIndex >= 0) {
      const existing = currentItems[existingIndex]!;
      if (existing.quantity >= maxAllowed) {
        throw new ApiError(
          409,
          `You already have the maximum available stock of ${product.name} in your basket.`,
        );
      }
      currentItems[existingIndex] = {
        productId: existing.productId,
        quantity: Math.min(existing.quantity + quantity, maxAllowed),
      };
    } else {
      currentItems.push({
        productId: new Types.ObjectId(productId),
        quantity: Math.min(quantity, maxAllowed),
      });
    }

    await Cart.updateOne(
      { customerId },
      { $set: { items: currentItems } },
      { upsert: true },
    );

    const items = await hydrateCustomerCart(customerId, currentItems);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ success: true, data: { items } });
  } catch (error) {
    next(error);
  }
});

cartRouter.patch("/items/:productId", async (req, res, next) => {
  try {
    const customerId = getCustomerId(req);
    const productId = getParamProductId(req.params.productId);
    if (!Types.ObjectId.isValid(productId)) {
      throw new ApiError(400, "Invalid product.");
    }

    const parsed = updateItemSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, "Choose a valid quantity.", parsed.error.flatten());
    }

    const product = await Product.findOne({
      _id: productId,
      isActive: true,
      ...(await getActiveStoreProductScope()),
    }).lean();
    if (!product || product.stock <= 0) {
      throw new ApiError(409, "This product is no longer available.");
    }

    const maxAllowed = Math.max(1, Math.min(product.stock, MAX_CART_ITEM_QUANTITY));
    const safeQuantity = Math.max(1, Math.min(parsed.data.quantity, maxAllowed));

    const cart = await Cart.findOne({ customerId });
    const currentItems: CartItemLean[] = cart?.items ? [...cart.items] : [];
    const existingIndex = currentItems.findIndex((item) => String(item.productId) === productId);

    if (existingIndex >= 0) {
      currentItems[existingIndex] = {
        productId: currentItems[existingIndex]!.productId,
        quantity: safeQuantity,
      };
    } else {
      currentItems.push({
        productId: new Types.ObjectId(productId),
        quantity: safeQuantity,
      });
    }

    await Cart.updateOne(
      { customerId },
      { $set: { items: currentItems } },
      { upsert: true },
    );

    const items = await hydrateCustomerCart(customerId, currentItems);
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data: { items } });
  } catch (error) {
    next(error);
  }
});

cartRouter.delete("/items/:productId", async (req, res, next) => {
  try {
    const customerId = getCustomerId(req);
    const productId = getParamProductId(req.params.productId);
    if (!Types.ObjectId.isValid(productId)) {
      throw new ApiError(400, "Invalid product.");
    }

    const updated = await Cart.findOneAndUpdate(
      { customerId },
      { $pull: { items: { productId: new Types.ObjectId(productId) } } },
      { new: true },
    ).lean();

    const items = await hydrateCustomerCart(customerId, updated?.items ?? []);
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data: { items } });
  } catch (error) {
    next(error);
  }
});

cartRouter.delete("/", async (req, res, next) => {
  try {
    const customerId = getCustomerId(req);
    await Cart.updateOne(
      { customerId },
      { $set: { items: [] } },
      { upsert: true },
    );

    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data: { items: [] } });
  } catch (error) {
    next(error);
  }
});

cartRouter.post("/merge", async (req, res, next) => {
  try {
    const customerId = getCustomerId(req);
    const parsed = mergeCartSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, "Invalid cart items.", parsed.error.flatten());
    }

    const cart = await Cart.findOne({ customerId }).lean();
    const mergedMap = new Map<string, number>();

    for (const item of cart?.items ?? []) {
      const id = String(item.productId);
      mergedMap.set(id, item.quantity);
    }

    if (parsed.data.items.length > 0) {
      const requestedIds = parsed.data.items.map((item) => new Types.ObjectId(item.productId));
      const activeProducts = await Product.find({
        _id: { $in: requestedIds },
        isActive: true,
        stock: { $gt: 0 },
        ...(await getActiveStoreProductScope()),
      })
        .select("_id stock")
        .lean();
      const stockById = new Map(activeProducts.map((p) => [String(p._id), p.stock]));

      for (const incoming of parsed.data.items) {
        const stock = stockById.get(incoming.productId);
        if (!stock || stock <= 0) continue;
        const maxAllowed = Math.max(1, Math.min(stock, MAX_CART_ITEM_QUANTITY));
        const currentQty = mergedMap.get(incoming.productId) ?? 0;
        mergedMap.set(incoming.productId, Math.min(currentQty + incoming.quantity, maxAllowed));
      }

      const nextItems: CartItemLean[] = Array.from(mergedMap.entries()).map(([id, qty]) => ({
        productId: new Types.ObjectId(id),
        quantity: qty,
      }));

      await Cart.updateOne(
        { customerId },
        { $set: { items: nextItems } },
        { upsert: true },
      );

      const items = await hydrateCustomerCart(customerId, nextItems);
      res.setHeader("Cache-Control", "no-store");
      res.json({ success: true, data: { items } });
      return;
    }

    const items = await hydrateCustomerCart(customerId, cart?.items ?? []);
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data: { items } });
  } catch (error) {
    next(error);
  }
});
