import "dotenv/config";
import { z } from "zod";

const optionalString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().optional(),
);

// Origins are compared as exact strings for CORS and trusted redirects, so a
// trailing slash from a dashboard env value (e.g. "https://app.vercel.app/")
// must be removed before the value is used.
const originUrl = z.url().transform((value) => value.replace(/\/+$/, ""));
const deployedNodeEnv =
  process.env.VERCEL_ENV === "production" || process.env.VERCEL_ENV === "preview"
    ? "production"
    : undefined;

const envSchema = z.object({
  NODE_ENV: z.preprocess(
    (value) => deployedNodeEnv ?? value,
    z.enum(["development", "test", "production"]).default("development"),
  ),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  CLIENT_URL: originUrl.default("http://localhost:3000"),
  MONGODB_URI: z
    .string()
    .min(1, "MONGODB_URI is required")
    .refine(
      (value) => value.startsWith("mongodb://") || value.startsWith("mongodb+srv://"),
      "MONGODB_URI must start with mongodb:// or mongodb+srv://",
    ),
  MONGODB_DB_NAME: z.string().trim().min(1).default("greenbasket"),

  // Auth
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  BETTER_AUTH_URL: originUrl.default("http://localhost:3000"),
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,

  // Transactional email (optional in development — reset links are logged to the server console)
  RESEND_API_KEY: optionalString,
  MAIL_FROM: z.string().trim().default("GreenBasket <onboarding@resend.dev>"),
  SMTP_HOST: optionalString,
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z
    .preprocess((value) => (typeof value === "string" ? value.toLowerCase() : value), z.enum(["true", "false"]))
    .optional()
    .transform((value) => value === "true"),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,

  // Stripe Checkout (both values are required to enable online payments)
  STRIPE_SECRET_KEY: optionalString,
  STRIPE_WEBHOOK_SECRET: optionalString,

  // Google Gemini grocery assistant (optional; the assistant reports itself as
  // unavailable until a key is configured on the server)
  GEMINI_API_KEY: optionalString,
  GEMINI_MODEL: z.string().trim().min(1).default("gemini-flash-lite-latest"),
  GEMINI_API_BASE_URL: originUrl.default("https://generativelanguage.googleapis.com"),

  // Admin seed
  ADMIN_NAME: z.string().trim().min(2).default("GreenBasket Admin"),
  ADMIN_EMAIL: z.email().default("admin@greenbasket.com"),
  ADMIN_PASSWORD: optionalString,
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration:");
  for (const issue of parsed.error.issues) {
    console.error(`- ${issue.path.join(".") || "env"}: ${issue.message}`);
  }
  process.exit(1);
}

if (Boolean(parsed.data.STRIPE_SECRET_KEY) !== Boolean(parsed.data.STRIPE_WEBHOOK_SECRET)) {
  console.error("Invalid environment configuration:");
  console.error("- Set both STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET, or leave both empty.");
  process.exit(1);
}

export const env = parsed.data;
