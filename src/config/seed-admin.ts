import { auth } from "./auth.js";
import { connectToDatabase, disconnectFromDatabase } from "./db.js";
import { env } from "./env.js";
import { mongoClient, mongoDb } from "./mongo.js";

/**
 * Creates (or promotes) the GreenBasket platform admin.
 * Usage: npm run seed:admin
 * Reads ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD from the server .env.
 */
async function seedAdmin(): Promise<void> {
  const email = env.ADMIN_EMAIL.toLowerCase();

  if (!env.ADMIN_PASSWORD) {
    throw new Error("ADMIN_PASSWORD is missing in .env");
  }

  await mongoClient.connect();
  await connectToDatabase();

  const existing = await mongoDb.collection("user").findOne({ email });
  const existingCredential = existing
    ? await mongoDb.collection("account").findOne({
        userId: existing._id,
        providerId: "credential",
      })
    : null;

  if (existing && existingCredential) {
    await mongoDb.collection("user").updateOne(
      { _id: existing._id },
      { $set: { role: "admin", updatedAt: new Date() } },
    );
    console.log(`[seed] Admin ready (existing account promoted): ${email}`);
    return;
  }

  if (existing && !existingCredential) {
    // Account was created through Google only — add a credential login so admin can use email/password too.
    const ctx = await auth.$context;
    const hashedPassword = await ctx.password.hash(env.ADMIN_PASSWORD);
    await mongoDb.collection("account").insertOne({
      userId: existing._id,
      accountId: existing._id,
      providerId: "credential",
      password: hashedPassword,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await mongoDb.collection("user").updateOne(
      { _id: existing._id },
      { $set: { role: "admin", updatedAt: new Date() } },
    );
    console.log(`[seed] Admin ready (password login added): ${email}`);
    return;
  }

  await auth.api.signUpEmail({
    body: {
      name: env.ADMIN_NAME,
      email,
      password: env.ADMIN_PASSWORD,
    },
  });

  const created = await mongoDb.collection("user").findOne({ email });
  if (!created) {
    throw new Error("Admin user was created but could not be found afterwards.");
  }

  await mongoDb.collection("user").updateOne(
    { _id: created._id },
    { $set: { role: "admin", updatedAt: new Date() } },
  );

  console.log(`[seed] Admin created: ${email}`);
}

seedAdmin()
  .catch((error: unknown) => {
    console.error("[seed] Failed to seed admin:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([mongoClient.close(), disconnectFromDatabase()]);
  });
