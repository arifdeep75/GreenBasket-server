import { Router } from "express";
import { mongoDb } from "../config/mongo.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

export const adminRouter = Router();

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
