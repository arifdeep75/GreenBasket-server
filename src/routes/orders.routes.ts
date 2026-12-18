import { randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import mongoose, { Types } from "mongoose";
import { z } from "zod";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { Cart } from "../models/cart.js";
import { Order } from "../models/order.js";
import { PaymentTransaction } from "../models/payment-transaction.js";
import { calculateDiscountedPrice, Product } from "../models/product.js";
import { Store } from "../models/store.js";
import { createStripeCheckoutSession, isStripeConfigured } from "../services/stripe.js";
import { ApiError } from "../utils/api-error.js";
import { finalizeCheckout } from "../services/checkout-workflow.js";
import { Coupon } from "../models/bonus.js";

export const ordersRouter = Router();

const FREE_DELIVERY_THRESHOLD = 1000;
const DELIVERY_FEE = 60;
const CHECKOUT_PAYMENT_METHODS = ["stripe", "cash_on_delivery"] as const;

const checkoutSchema = z.object({
  checkoutId: z.string().uuid(),
  paymentMethod: z.enum(CHECKOUT_PAYMENT_METHODS),
  couponCode: z.string().trim().max(30).optional(),
  items: z
    .array(
      z.object({
        productId: z.string().regex(/^[a-f\d]{24}$/i),
        quantity: z.number().int().min(1).max(20),
      }),
    )
    .min(1)
    .max(50),
  delivery: z.object({
    name: z.string().trim().min(2).max(100),
    phone: z.string().trim().min(7).max(20),
    address: z.string().trim().min(8).max(300),
    city: z.string().trim().min(2).max(60),
    postcode: z.string().trim().min(3).max(20),
  }),
});

type CheckoutGroup = {
  store: { _id: Types.ObjectId; name: string };
  subtotal: number;
  deliveryFee: number;
  discountAmount: number;
  items: {
    productId: Types.ObjectId;
    name: string;
    quantity: number;
    unitPrice: number;
  }[];
};

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function makeOrderNumber(): string {
  return `GB-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString("hex").toUpperCase()}`;
}

ordersRouter.post("/checkout", requireAuth, requireRole("user"), async (req, res, next) => {
  try {
    const customer = (req as AuthenticatedRequest).authUser;
    if (!customer) {
      throw new ApiError(401, "You need to sign in to continue.");
    }

    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, "Check your delivery details and basket, then try again.", parsed.error.flatten());
    }
    const input = parsed.data;

    if (input.paymentMethod === "stripe" && !isStripeConfigured()) {
      throw new ApiError(503, "Online payment is not configured. Choose cash on delivery or contact the administrator.");
    }

    if (new Set(input.items.map((item) => item.productId)).size !== input.items.length) {
      throw new ApiError(400, "The basket contains duplicate products. Refresh it and try again.");
    }

    const existingCheckout = await PaymentTransaction.exists({
      checkoutId: input.checkoutId,
    });
    if (existingCheckout) {
      throw new ApiError(409, "This checkout has already been submitted. Refresh the cart before retrying.");
    }

    const requestedIds = input.items.map((item) => new Types.ObjectId(item.productId));
    const products = await Product.find({
      _id: { $in: requestedIds },
      isActive: true,
    }).lean();
    if (products.length !== input.items.length) {
      throw new ApiError(409, "One or more basket products are no longer available.");
    }

    const productById = new Map(products.map((product) => [String(product._id), product]));
    const storeIds = products.flatMap((product) =>
      product.storeId ? [product.storeId] : [],
    );
    if (storeIds.length !== products.length) {
      throw new ApiError(409, "Some products are not linked to an active store. Contact the administrator.");
    }
    const stores = await Store.find({ _id: { $in: storeIds }, isActive: true })
      .select("_id name")
      .lean();
    const storeById = new Map(stores.map((store) => [String(store._id), store]));
    const groups = new Map<string, CheckoutGroup>();
    const quantities = new Map<string, number>();
    let subtotal = 0;
    let totalQuantity = 0;

    for (const item of input.items) {
      const product = productById.get(item.productId);
      if (!product || !product.storeId) {
        throw new ApiError(409, "One or more basket products are no longer available.");
      }
      if (product.stock < item.quantity) {
        throw new ApiError(409, `${product.name} no longer has enough stock.`);
      }

      const store = storeById.get(String(product.storeId));
      if (!store) {
        throw new ApiError(409, `The store for ${product.name} is not active.`);
      }

      const unitPrice = roundMoney(
        calculateDiscountedPrice(product.regularPrice, product.discountPercent),
      );
      const lineTotal = roundMoney(unitPrice * item.quantity);
      const group = groups.get(String(store._id)) ?? {
        store,
        subtotal: 0,
        deliveryFee: 0,
        discountAmount: 0,
        items: [],
      };
      group.subtotal = roundMoney(group.subtotal + lineTotal);
      group.items.push({
        productId: product._id,
        name: product.name,
        quantity: item.quantity,
        unitPrice,
      });
      groups.set(String(store._id), group);
      quantities.set(item.productId, item.quantity);
      subtotal = roundMoney(subtotal + lineTotal);
      totalQuantity += item.quantity;
    }

    const deliveryFee = subtotal >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_FEE;
    let couponDiscount = 0;
    let couponCode: string | undefined;
    if (input.couponCode) {
      const coupon = await Coupon.findOne({ code: input.couponCode.toUpperCase(), isActive: true }).lean();
      if (!coupon) throw new ApiError(404, "Coupon not found.");
      if (coupon.expiresAt && new Date(coupon.expiresAt) <= new Date()) throw new ApiError(400, "Coupon has expired.");
      if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) throw new ApiError(400, "Coupon usage limit reached.");
      if (subtotal < coupon.minSubtotal) throw new ApiError(400, `Minimum subtotal is ৳${coupon.minSubtotal}.`);
      couponDiscount = roundMoney(Math.min(coupon.type === "percentage" ? subtotal * coupon.value / 100 : coupon.value, subtotal));
      couponCode = coupon.code;
    }
    let allocatedDeliveryFee = 0;
    let allocatedDiscount = 0;
    const checkoutGroups = [...groups.values()];
    checkoutGroups.forEach((group, index) => {
      const isLast = index === checkoutGroups.length - 1;
      group.deliveryFee = isLast
        ? roundMoney(deliveryFee - allocatedDeliveryFee)
        : roundMoney((deliveryFee * group.subtotal) / subtotal);
      allocatedDeliveryFee = roundMoney(allocatedDeliveryFee + group.deliveryFee);

      group.discountAmount = isLast
        ? roundMoney(couponDiscount - allocatedDiscount)
        : roundMoney((couponDiscount * group.subtotal) / subtotal);
      allocatedDiscount = roundMoney(allocatedDiscount + group.discountAmount);
    });
    const totalAmount = roundMoney(subtotal + deliveryFee - couponDiscount);
    const session = await mongoose.startSession();
    let createdOrderNumbers: string[] = [];

    try {
      await session.withTransaction(async () => {
        for (const [productId, quantity] of quantities) {
          const product = productById.get(productId);
          if (!product?.storeId) {
            throw new ApiError(409, "A basket product changed. Refresh your cart and try again.");
          }
          const reserved = await Product.findOneAndUpdate(
            {
              _id: product._id,
              storeId: product.storeId,
              isActive: true,
              stock: { $gte: quantity },
              regularPrice: product.regularPrice,
              discountPercent: product.discountPercent,
            },
            { $inc: { stock: -quantity } },
            { new: true, session },
          );
          if (!reserved) {
            throw new ApiError(409, `${product.name} stock or price changed. Refresh your cart and try again.`);
          }
        }

        const orderDocuments = checkoutGroups.map((group) => ({
          orderNumber: makeOrderNumber(),
          checkoutId: input.checkoutId,
          customerId: customer.id,
          storeId: group.store._id,
          storeName: group.store.name,
          deliveryName: input.delivery.name,
          deliveryPhone: input.delivery.phone,
          deliveryAddress: `${input.delivery.address}, ${input.delivery.city} ${input.delivery.postcode}`,
          items: group.items,
          subtotal: group.subtotal,
          deliveryFee: group.deliveryFee,
          discountAmount: group.discountAmount,
          totalAmount: roundMoney(Math.max(0, group.subtotal + group.deliveryFee - group.discountAmount)),
          paymentMethod: input.paymentMethod,
          status: "pending" as const,
          paymentStatus: "unpaid" as const,
          transactionId: null,
          paidAt: null,
        }));
        const orders = await Order.insertMany(orderDocuments, { session });
        createdOrderNumbers = orders.map((order) => order.orderNumber);

        if (couponCode) {
          const couponUpdated = await Coupon.updateOne(
            { code: couponCode, isActive: true, $expr: { $or: [{ $eq: ["$usageLimit", null] }, { $lt: ["$usedCount", "$usageLimit"] }] } },
            { $inc: { usedCount: 1 } },
            { session },
          );
          if (couponUpdated.modifiedCount !== 1) throw new ApiError(409, "Coupon could not be applied. Try again.");
        }
        await PaymentTransaction.create(
          [
            {
              checkoutId: input.checkoutId,
              customerId: customer.id,
              orderIds: orders.map((order) => order._id),
              paymentMethod: input.paymentMethod,
              paymentStatus: "unpaid",
              amount: totalAmount,
              deliveryFee,
              currency: "BDT",
              couponCode: couponCode ?? null,
            },
          ],
          { session },
        );

        if (input.paymentMethod === "cash_on_delivery") {
          await Cart.updateOne(
            { customerId: customer.id },
            { $set: { items: [] } },
            { session },
          );
        }
      });
    } finally {
      await session.endSession();
    }

    if (input.paymentMethod === "cash_on_delivery") {
      res.status(201).json({
        success: true,
        data: {
          checkoutId: input.checkoutId,
          orderNumbers: createdOrderNumbers,
          paymentMethod: input.paymentMethod,
          paymentStatus: "unpaid",
          totalAmount,
          couponCode,
          couponDiscount,
        },
      });
      return;
    }

    try {
      const stripeSession = await createStripeCheckoutSession({
        checkoutId: input.checkoutId,
        amount: totalAmount,
        itemCount: totalQuantity,
        storeCount: checkoutGroups.length,
        customerEmail: customer.email,
      });

      const linkedSession = await PaymentTransaction.updateOne(
        { checkoutId: input.checkoutId, paymentStatus: "unpaid" },
        { $set: { stripeSessionId: stripeSession.id } },
      );
      if (linkedSession.modifiedCount !== 1) {
        throw new Error("The Stripe checkout session couldn't be linked to its payment record.");
      }

      res.status(201).json({
        success: true,
        data: {
          checkoutId: input.checkoutId,
          orderNumbers: createdOrderNumbers,
          paymentMethod: input.paymentMethod,
          paymentStatus: "unpaid",
          totalAmount,
          gatewayUrl: stripeSession.url,
        },
      });
    } catch (error) {
      await finalizeCheckout(input.checkoutId, "failed");
      next(error);
    }
  } catch (error) {
    next(error);
  }
});
