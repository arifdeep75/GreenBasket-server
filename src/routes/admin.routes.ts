import { randomBytes } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { auth } from "../config/auth.js";
import { mongoDb } from "../config/mongo.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { ApiError } from "../utils/api-error.js";

export const adminRouter = Router();

const createManagerSchema = z.object({
  name: z.string().trim().min(2).max(60),
  email: z.email().trim().toLowerCase(),
});

type RoleCount = { _id: string | null; count: number };

type RecentUser = {
  _id: unknown;
  name?: string;
  email?: string;
  role?: string;
  image?: string | null;
  createdAt?: Date;
};

adminRouter.get("/overview", requireAuth, requireRole("admin"), async (_req, res, next) => {
  try {
    const users = mongoDb.collection("user");

    const [totalUsers, grouped, recentUsers] = await Promise.all([
      users.countDocuments(),
      users
        .aggregate<RoleCount>([
          { $group: { _id: { $ifNull: ["$role", "user"] }, count: { $sum: 1 } } },
        ])
        .toArray(),
      users
        .find({}, { projection: { name: 1, email: 1, role: 1, image: 1, createdAt: 1 } })
        .sort({ createdAt: -1 })
        .limit(6)
        .toArray(),
    ]);

    const byRole: Record<"user" | "manager" | "admin", number> = {
      user: 0,
      manager: 0,
      admin: 0,
    };

    for (const item of grouped) {
      if (item._id === "user" || item._id === "manager" || item._id === "admin") {
        byRole[item._id] = item.count;
      }
    }

    res.json({
      success: true,
      data: {
        totalUsers,
        byRole,
        recentUsers: (recentUsers as RecentUser[]).map((user) => ({
          id: String(user._id),
          name: user.name ?? "Unnamed user",
          email: user.email ?? "",
          role: user.role ?? "user",
          image: user.image ?? null,
          joinedAt: user.createdAt ?? null,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
});

adminRouter.post("/managers", requireAuth, requireRole("admin"), async (req, res, next) => {
  try {
    const parsed = createManagerSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, "Enter a valid manager name and email address.", parsed.error.flatten());
    }

    const users = mongoDb.collection("user");
    const existing = await users.findOne({ email: parsed.data.email }, { projection: { _id: 1 } });
    if (existing) {
      throw new ApiError(409, "An account with this email already exists.");
    }

    const temporaryPassword = `Gb-${randomBytes(24).toString("base64url")}`;
    await auth.api.signUpEmail({
      body: {
        name: parsed.data.name,
        email: parsed.data.email,
        password: temporaryPassword,
      },
    });

    const promoted = await users.updateOne(
      { email: parsed.data.email, role: "user" },
      { $set: { role: "manager", updatedAt: new Date() } },
    );
    if (promoted.modifiedCount !== 1) {
      throw new Error("The new manager account could not be assigned its role.");
    }

    res.status(201).json({
      success: true,
      data: {
        name: parsed.data.name,
        email: parsed.data.email,
        temporaryPassword,
      },
    });
  } catch (error) {
    next(error);
  }
});
