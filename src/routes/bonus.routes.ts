import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { Coupon, Review, Wishlist } from "../models/bonus.js";
import { Order } from "../models/order.js";
import { Product, serializeProduct } from "../models/product.js";
import { getActiveStoreProductScope } from "../utils/active-store-product-scope.js";
import { ApiError } from "../utils/api-error.js";

export const bonusRouter = Router();

function getParamId(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

bonusRouter.get("/wishlist", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const customerId = (req as AuthenticatedRequest).authUser!.id;
    const entries = await Wishlist.find({ customerId }).sort({ createdAt: -1 }).lean();
    const ids = entries.map((entry) => entry.productId);
    const products = ids.length
      ? await Product.find({
          _id: { $in: ids },
          isActive: true,
          ...(await getActiveStoreProductScope()),
        }).lean()
      : [];
    const byId = new Map(products.map((product) => [String(product._id), serializeProduct(product)]));
    const ordered = ids.map((id) => byId.get(String(id))).filter((item) => item !== undefined);
    res.json({ success: true, data: { products: ordered } });
  } catch (error) { next(error); }
});

bonusRouter.put("/wishlist/:productId", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const customerId = (req as AuthenticatedRequest).authUser!.id;
    const productId = getParamId(req.params.productId);
    if (!Types.ObjectId.isValid(productId)) throw new ApiError(400, "Invalid product.");
    if (!(await Product.exists({ _id: productId, isActive: true, ...(await getActiveStoreProductScope()) }))) {
      throw new ApiError(404, "Product not found.");
    }
    await Wishlist.updateOne({ customerId, productId }, { $setOnInsert: { customerId, productId } }, { upsert: true });
    res.json({ success: true, data: { saved: true } });
  } catch (error) { next(error); }
});

bonusRouter.delete("/wishlist/:productId", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const productId = getParamId(req.params.productId);
    if (!Types.ObjectId.isValid(productId)) throw new ApiError(400, "Invalid product.");
    await Wishlist.deleteOne({ customerId: (req as AuthenticatedRequest).authUser!.id, productId });
    res.json({ success: true, data: { saved: false } });
  } catch (error) { next(error); }
});

bonusRouter.get("/coupons", requireAuth, requireRole("admin"), async (_req, res, next) => {
  try { res.json({ success: true, data: await Coupon.find().sort({ createdAt: -1 }).lean() }); } catch (error) { next(error); }
});

const couponSchema = z.object({
  code: z.string().trim().min(3).max(30),
  type: z.enum(["percentage", "fixed"]),
  value: z.coerce.number().positive(),
  minSubtotal: z.coerce.number().nonnegative().default(0),
  expiresAt: z.string().datetime().nullable().optional(),
  usageLimit: z.coerce.number().int().positive().nullable().optional(),
  isActive: z.boolean().default(true),
});

bonusRouter.post("/coupons", requireAuth, requireRole("admin"), async (req, res, next) => {
  try {
    const parsed = couponSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(400, "Check coupon details.", parsed.error.flatten());
    const input = parsed.data;
    if (input.type === "percentage" && input.value > 90) throw new ApiError(400, "Percentage coupons cannot exceed 90.");
    const coupon = await Coupon.create({ ...input, code: input.code.toUpperCase(), expiresAt: input.expiresAt ? new Date(input.expiresAt) : null });
    res.status(201).json({ success: true, data: coupon });
  } catch (error: any) {
    if (error?.code === 11000) next(new ApiError(409, "That coupon code already exists."));
    else next(error);
  }
});

const couponStatusSchema = z.object({ isActive: z.boolean() });

bonusRouter.patch("/coupons/:id", requireAuth, requireRole("admin"), async (req, res, next) => {
  try {
    const id = getParamId(req.params.id);
    if (!Types.ObjectId.isValid(id)) throw new ApiError(404, "Coupon not found.");
    const parsed = couponStatusSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(400, "Choose whether the coupon is active.");
    const updated = await Coupon.findByIdAndUpdate(
      id,
      { $set: { isActive: parsed.data.isActive } },
      { new: true },
    ).lean();
    if (!updated) throw new ApiError(404, "Coupon not found.");
    res.json({ success: true, data: updated });
  } catch (error) { next(error); }
});

bonusRouter.delete("/coupons/:id", requireAuth, requireRole("admin"), async (req, res, next) => {
  try {
    const id = getParamId(req.params.id);
    if (!Types.ObjectId.isValid(id)) throw new ApiError(404, "Coupon not found.");
    const deleted = await Coupon.findByIdAndDelete(id).lean();
    if (!deleted) throw new ApiError(404, "Coupon not found.");
    res.json({ success: true, data: { id } });
  } catch (error) { next(error); }
});

bonusRouter.post("/coupons/validate", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const code = String(req.body.code ?? "").trim().toUpperCase();
    const subtotal = Number(req.body.subtotal ?? 0);
    const coupon = await Coupon.findOne({ code, isActive: true }).lean();
    if (!coupon) throw new ApiError(404, "Coupon not found.");
    if (coupon.expiresAt && new Date(coupon.expiresAt) <= new Date()) throw new ApiError(400, "Coupon has expired.");
    if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) throw new ApiError(400, "Coupon usage limit reached.");
    if (subtotal < coupon.minSubtotal) throw new ApiError(400, `Minimum subtotal is ৳${coupon.minSubtotal}.`);
    const discount = coupon.type === "percentage" ? subtotal * coupon.value / 100 : coupon.value;
    res.json({ success: true, data: { code: coupon.code, discount: Math.min(roundMoney(discount), subtotal) } });
  } catch (error) { next(error); }
});

const reviewSchema = z.object({
  productId: z.string().refine((value) => Types.ObjectId.isValid(value), "Invalid product."),
  orderId: z.string().refine((value) => Types.ObjectId.isValid(value), "Invalid order."),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(3).max(1000),
});
bonusRouter.get("/reviews/:productId", async (req, res, next) => {
  try {
    const productId = getParamId(req.params.productId);
    if (!Types.ObjectId.isValid(productId)) throw new ApiError(400, "Invalid product.");
    const reviews = await Review.find({ productId }).sort({ createdAt: -1 }).lean();
    const average = reviews.length ? reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length : 0;
    res.json({ success: true, data: { average: roundMoney(average), count: reviews.length, reviews } });
  } catch (error) { next(error); }
});

bonusRouter.post("/reviews", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const parsed = reviewSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(400, "Check your review.", parsed.error.flatten());
    const customer = (req as AuthenticatedRequest).authUser!;
    const order = await Order.findOne({ _id: parsed.data.orderId, customerId: customer.id, status: "delivered" }).lean();
    if (!order || !order.items.some((item) => String(item.productId) === parsed.data.productId)) throw new ApiError(403, "Only delivered purchased products can be reviewed.");
    const review = await Review.create({ ...parsed.data, customerId: customer.id, customerName: customer.name });
    res.status(201).json({ success: true, data: review });
  } catch (error: any) {
    if (error?.code === 11000) next(new ApiError(409, "You have already reviewed this product for this order."));
    else next(error);
  }
});

function roundMoney(value: number) { return Math.round((value + Number.EPSILON) * 100) / 100; }
