import { randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import mongoose, { Types } from "mongoose";
import { z } from "zod";
import { env } from "../config/env.js";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { Order, PAYMENT_METHODS } from "../models/order.js";
import { PaymentTransaction } from "../models/payment-transaction.js";
import { calculateDiscountedPrice, Product } from "../models/product.js";
import { Store } from "../models/store.js";
import { createSSLCommerzSession } from "../services/sslcommerz.js";
import { ApiError } from "../utils/api-error.js";
import { finalizeCheckout } from "../services/checkout-workflow.js";

export const ordersRouter = Router();

const FREE_DELIVERY_THRESHOLD = 1000;
const DELIVERY_FEE = 60;

const checkoutSchema = z.object({
  checkoutId: z.string().uuid(),
  paymentMethod: z.enum(PAYMENT_METHODS),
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

    if (input.paymentMethod === "sslcommerz" &&
        (!env.SSLCOMMERZ_STORE_ID || !env.SSLCOMMERZ_STORE_PASSWORD)) {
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
    let allocatedDeliveryFee = 0;
    const checkoutGroups = [...groups.values()];
    checkoutGroups.forEach((group, index) => {
      group.deliveryFee =
        index === checkoutGroups.length - 1
          ? roundMoney(deliveryFee - allocatedDeliveryFee)
          : roundMoney((deliveryFee * group.subtotal) / subtotal);
      allocatedDeliveryFee = roundMoney(allocatedDeliveryFee + group.deliveryFee);
    });
    const totalAmount = roundMoney(subtotal + deliveryFee);
    const transactionId =
      input.paymentMethod === "sslcommerz"
        ? `GB${randomBytes(9).toString("hex").toUpperCase()}`
        : undefined;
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
          totalAmount: roundMoney(group.subtotal + group.deliveryFee),
          paymentMethod: input.paymentMethod,
          status: "pending" as const,
          paymentStatus: "unpaid" as const,
          transactionId: transactionId ?? null,
          paidAt: null,
        }));
        const orders = await Order.insertMany(orderDocuments, { session });
        createdOrderNumbers = orders.map((order) => order.orderNumber);

        await PaymentTransaction.create(
          [
            {
              checkoutId: input.checkoutId,
              customerId: customer.id,
              orderIds: orders.map((order) => order._id),
              paymentMethod: input.paymentMethod,
              paymentStatus: "unpaid",
              ...(transactionId ? { transactionId } : {}),
              amount: totalAmount,
              deliveryFee,
              currency: "BDT",
            },
          ],
          { session },
        );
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
        },
      });
      return;
    }

    try {
      if (!transactionId) {
        throw new Error("SSLCommerz checkout was started without a transaction ID.");
      }
      const gatewayUrl = await createSSLCommerzSession({
        transactionId,
        amount: totalAmount,
        customer: {
          name: input.delivery.name,
          email: customer.email,
          phone: input.delivery.phone,
          address: input.delivery.address,
          city: input.delivery.city,
          postcode: input.delivery.postcode,
        },
        itemCount: totalQuantity,
      });

      res.status(201).json({
        success: true,
        data: {
          checkoutId: input.checkoutId,
          orderNumbers: createdOrderNumbers,
          paymentMethod: input.paymentMethod,
          paymentStatus: "unpaid",
          totalAmount,
          gatewayUrl,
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
