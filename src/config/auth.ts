import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { APIError, createAuthMiddleware } from "better-auth/api";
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
        defaultValue: true,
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
  },

  databaseHooks: {
    user: {
      create: {
        // Elevated roles are assigned only by trusted server-side admin flows.
        before: async (user) => ({
          data: {
            ...user,
            role: "user",
            isActive: user.isActive ?? true,
          },
        }),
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

      // Roles only change through trusted server-side admin flows, never the public profile endpoint.
      if (ctx.path === "/update-user" && ctx.body && typeof ctx.body === "object" && "role" in ctx.body) {
        throw new APIError("BAD_REQUEST", {
          message: "Role cannot be changed from this endpoint.",
          code: "ROLE_UPDATE_NOT_ALLOWED",
        });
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
