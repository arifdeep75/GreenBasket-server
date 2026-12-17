import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { ObjectId } from "mongodb";
import { Product } from "../models/product.js";
import { Store } from "../models/store.js";
import { env } from "./env.js";
import { sendPasswordResetEmail } from "./mailer.js";
import { mongoClient, mongoDb } from "./mongo.js";

export const USER_ROLES = ["user", "manager", "admin"] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** At least 6 characters, one uppercase letter and one lowercase letter. */
export const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z]).{6,}$/;
export const PASSWORD_RULE_MESSAGE =
  "Password must be at least 6 characters and include one uppercase and one lowercase letter.";

const googleConfigured = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
const activeByDefault: boolean = true;

// Keep production origins strict, but let a local Next.js dev server sign in
// even when the configured public URLs point at the deployed frontend.
const trustedOrigins = Array.from(
  new Set([
    env.CLIENT_URL,
    env.BETTER_AUTH_URL,
    ...(env.NODE_ENV === "production" ? [] : ["http://localhost:3000"]),
  ]),
);

function assertStrongPassword(password: unknown): void {
  if (typeof password !== "string" || !PASSWORD_PATTERN.test(password)) {
    throw new APIError("BAD_REQUEST", {
      message: PASSWORD_RULE_MESSAGE,
      code: "WEAK_PASSWORD",
    });
  }
}

type SignupContext = { path?: string; body?: unknown } | null;

function readManagerSignup(context: SignupContext) {
  const path = context?.path ?? "";
  const body =
    context?.body && typeof context.body === "object"
      ? (context.body as Record<string, unknown>)
      : {};
  const wantsManager = path === "/sign-up/email" && body.role === "manager";
  const storeName = typeof body.storeName === "string" ? body.storeName.trim() : "";
  const storeAddress = typeof body.storeAddress === "string" ? body.storeAddress.trim() : "";
  return { wantsManager, storeName, storeAddress };
}

async function createStoreForManager(userId: string, storeName: string, storeAddress: string) {
  let store = await Store.findOne({ name: storeName });
  if (store?.managerId && store.managerId !== userId) {
    throw new APIError("CONFLICT", {
      message: "A store with this name is already managed by another account.",
      code: "STORE_NAME_TAKEN",
    });
  }
  if (!store) {
    store = new Store({ name: storeName, managerId: userId });
  }
  store.address = storeAddress;
  store.managerId = userId;
  store.isActive = true;
  await store.save();

  await Product.updateMany(
    { storeName: store.name, storeId: { $exists: false } },
    { $set: { storeId: store._id, storeAddress: store.address } },
  );
}

export const auth = betterAuth({
  appName: "GreenBasket",
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins,

  database: mongodbAdapter(mongoDb, {
    client: mongoClient,
    transaction: false,
  }),

  emailAndPassword: {
    enabled: true,
    minPasswordLength: 6,
    maxPasswordLength: 128,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      try {
        await sendPasswordResetEmail({ to: user.email, name: user.name, url });
      } catch (error) {
        console.error("[auth] Failed to send password reset email:", error);
      }
    },
  },

  socialProviders: googleConfigured
    ? {
        google: {
          clientId: env.GOOGLE_CLIENT_ID as string,
          clientSecret: env.GOOGLE_CLIENT_SECRET as string,
        },
      }
    : {},

  account: {
    accountLinking: {
      enabled: true,
      trustedProviders: ["google"],
    },
  },

  user: {
    additionalFields: {
      role: {
        type: ["user", "manager", "admin"],
        required: false,
        defaultValue: "user",
        input: true,
      },
      isActive: {
        type: "boolean",
        required: false,
        defaultValue: activeByDefault,
        input: false,
      },
      phone: {
        type: "string",
        required: false,
        input: true,
      },
      address: {
        type: "string",
        required: false,
        input: true,
      },
    },
    session: {
      create: {
        before: async (session: { userId: string }) => {
          if (!ObjectId.isValid(session.userId)) {
            throw new APIError("BAD_REQUEST", {
              message: "The account session could not be verified.",
              code: "INVALID_SESSION_USER",
            });
          }
          const user = await mongoDb
            .collection("user")
            .findOne(
              { _id: new ObjectId(session.userId) },
              { projection: { isActive: 1 } },
            );
          if (user?.isActive === false) {
            throw new APIError("FORBIDDEN", {
              message: "This account has been deactivated.",
              code: "ACCOUNT_DEACTIVATED",
            });
          }
        },
      },
    },
  },

  databaseHooks: {
    user: {
      create: {
        before: async (user, context) => {
          const { wantsManager, storeName, storeAddress } = readManagerSignup(context);

          if (wantsManager) {
            if (storeName.length < 2 || storeName.length > 100) {
              throw new APIError("BAD_REQUEST", {
                message: "Enter your store name (2 to 100 characters).",
                code: "INVALID_STORE_NAME",
              });
            }
            if (storeAddress.length < 4 || storeAddress.length > 200) {
              throw new APIError("BAD_REQUEST", {
                message: "Enter your store address (4 to 200 characters).",
                code: "INVALID_STORE_ADDRESS",
              });
            }
            const existingStore = await Store.findOne({ name: storeName })
              .select("managerId")
              .lean();
            if (existingStore?.managerId) {
              throw new APIError("CONFLICT", {
                message: "A store with this name is already managed by another account.",
                code: "STORE_NAME_TAKEN",
              });
            }
          }

          return {
            data: {
              ...user,
              role: wantsManager ? "manager" : "user",
              isActive: user.isActive ?? true,
            },
          };
        },
        after: async (user, context) => {
          const { wantsManager, storeName, storeAddress } = readManagerSignup(context);
          if (!wantsManager || user.role !== "manager") return;
          await createStoreForManager(user.id, storeName, storeAddress);
        },
      },
    },
  },

  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-up/email") {
        assertStrongPassword(ctx.body?.password);
      }

      if (ctx.path === "/reset-password") {
        assertStrongPassword(ctx.body?.newPassword);
      }

      if (ctx.path === "/change-password") {
        assertStrongPassword(ctx.body?.newPassword);
      }

      // Roles and account status only change through trusted server-side admin flows.
      if (ctx.path === "/update-user" && ctx.body && typeof ctx.body === "object") {
        const body = ctx.body as Record<string, unknown>;
        if ("role" in body) {
          throw new APIError("BAD_REQUEST", {
            message: "Role cannot be changed from this endpoint.",
            code: "ROLE_UPDATE_NOT_ALLOWED",
          });
        }
        if ("isActive" in body) {
          throw new APIError("BAD_REQUEST", {
            message: "Account status cannot be changed from this endpoint.",
            code: "STATUS_UPDATE_NOT_ALLOWED",
          });
        }
        if (body.name !== undefined) {
          if (typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 80) {
            throw new APIError("BAD_REQUEST", {
              message: "Enter your full name (2 to 80 characters).",
              code: "INVALID_NAME",
            });
          }
          body.name = body.name.trim();
        }
        if (body.image !== undefined && body.image !== null) {
          if (typeof body.image !== "string") {
            throw new APIError("BAD_REQUEST", {
              message: "Enter a valid photo URL.",
              code: "INVALID_IMAGE",
            });
          }
          const trimmedImage = body.image.trim();
          if (trimmedImage.length > 0) {
            const isUploadPath = /^\/api\/uploads\/[a-f\d]{24}$/i.test(trimmedImage);
            let isHttpUrl = false;
            try {
              const parsedUrl = new URL(trimmedImage);
              isHttpUrl = parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:";
            } catch {
              isHttpUrl = false;
            }
            if (!isUploadPath && !isHttpUrl) {
              throw new APIError("BAD_REQUEST", {
                message: "Photo URL must start with http://, https://, or be an uploaded photo.",
                code: "INVALID_IMAGE",
              });
            }
          }
          body.image = trimmedImage || null;
        }
        if (body.phone !== undefined && body.phone !== null) {
          if (typeof body.phone !== "string") {
            throw new APIError("BAD_REQUEST", {
              message: "Enter a valid phone number.",
              code: "INVALID_PHONE",
            });
          }
          const trimmedPhone = body.phone.trim();
          if (trimmedPhone.length > 0 && !/^[0-9+\-\s()]{6,20}$/.test(trimmedPhone)) {
            throw new APIError("BAD_REQUEST", {
              message: "Enter a valid phone number (6–20 digits).",
              code: "INVALID_PHONE",
            });
          }
          body.phone = trimmedPhone;
        }
        if (body.address !== undefined && body.address !== null) {
          if (typeof body.address !== "string" || body.address.trim().length > 300) {
            throw new APIError("BAD_REQUEST", {
              message: "Address must be 300 characters or fewer.",
              code: "INVALID_ADDRESS",
            });
          }
          body.address = body.address.trim();
        }
      }
    }),
  },

  advanced: {
    cookiePrefix: "greenbasket",
    defaultCookieAttributes: {
      httpOnly: true,
      sameSite: "lax",
      secure: env.NODE_ENV === "production",
    },
  },

  rateLimit: {
    enabled: true,
    window: 60,
    max: 100,
  },
});

export type AuthSession = typeof auth.$Infer.Session;
export type AuthUser = AuthSession["user"];
