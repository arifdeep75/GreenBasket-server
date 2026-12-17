import cors from "cors";
import express from "express";
import type { Request, Response } from "express";
import helmet from "helmet";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./config/auth.js";
import { connectToDatabase } from "./config/db.js";
import { env } from "./config/env.js";
import { connectMongoClient } from "./config/mongo.js";
import { errorHandler } from "./middleware/error-handler.js";
import { notFoundHandler } from "./middleware/not-found.js";
import { adminRouter } from "./routes/admin.routes.js";
import { aiRouter } from "./routes/ai.routes.js";
import { analyticsRouter } from "./routes/analytics.routes.js";
import { customerRouter } from "./routes/customer.routes.js";
import { healthRouter } from "./routes/health.routes.js";
import { managerRouter } from "./routes/manager.routes.js";
import { ordersRouter } from "./routes/orders.routes.js";
import { paymentsRouter, stripeWebhookHandler } from "./routes/payments.routes.js";
import { productRouter } from "./routes/product.routes.js";
import { uploadRouter } from "./routes/upload.routes.js";
import { bonusRouter } from "./routes/bonus.routes.js";
import { cartRouter } from "./routes/cart.routes.js";

export function createApp() {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use(helmet());
  app.use(
    cors({
      origin: env.CLIENT_URL,
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    }),
  );

  // Make sure Better Auth can always resolve a client IP for rate limiting, even when
  // a local proxy (such as the Next.js rewrite) does not forward x-forwarded-for.
  app.use((req, _res, next) => {
    if (!req.headers["x-forwarded-for"]) {
      const address = req.socket.remoteAddress?.replace(/^::ffff:/, "");
      if (address) req.headers["x-forwarded-for"] = address;
    }
    next();
  });

  // Better Auth must receive the raw request stream before any body parser runs.
  app.all("/api/auth/*splat", toNodeHandler(auth));

  app.post(
    "/api/payments/stripe/webhook",
    express.raw({ type: "application/json" }),
    stripeWebhookHandler,
  );

  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));

  app.get("/", (_req, res) => {
    res.json({
      success: true,
      service: "GreenBasket API",
      message: "Smart Grocery Marketplace & Delivery System API",
      health: "/api/health",
    });
  });

  app.use("/api/health", healthRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/manager", managerRouter);
  app.use("/api/customer", customerRouter);
  app.use("/api/ai", aiRouter);
  app.use("/api/analytics", analyticsRouter);
  app.use("/api/orders", ordersRouter);
  app.use("/api/payments", paymentsRouter);
  app.use("/api/uploads", uploadRouter);
  app.use("/api/products", productRouter);
  app.use("/api/bonus", bonusRouter);
  app.use("/api/cart", cartRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export const app = createApp();

export default async function vercelHandler(
  req: Request,
  res: Response,
): Promise<void> {
  await Promise.all([connectToDatabase(), connectMongoClient()]);
  app(req, res);
}
