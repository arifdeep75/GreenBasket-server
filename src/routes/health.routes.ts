import { Router } from "express";
import { getDatabaseStatus } from "../config/db.js";
import { env } from "../config/env.js";

export const healthRouter = Router();

healthRouter.get("/", (_req, res) => {
  const database = getDatabaseStatus();
  const healthy = database.connected;

  res.status(healthy ? 200 : 503).json({
    success: healthy,
    service: "GreenBasket API",
    status: healthy ? "ok" : "degraded",
    environment: env.NODE_ENV,
    database,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});
