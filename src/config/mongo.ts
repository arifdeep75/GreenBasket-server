import { MongoClient, type Db } from "mongodb";
import { env } from "./env.js";

/**
 * Shared native MongoDB client for Better Auth.
 * Mongoose keeps its own pool for application models; both point at the same Atlas cluster.
 */
export const mongoClient = new MongoClient(env.MONGODB_URI, {
  serverSelectionTimeoutMS: 5_000,
  maxPoolSize: 10,
});

export const mongoDb: Db = mongoClient.db(env.MONGODB_DB_NAME);

let connectionPromise: Promise<void> | null = null;

export function connectMongoClient(): Promise<void> {
  if (!connectionPromise) {
    connectionPromise = mongoClient
      .connect()
      .then(() => {
        console.log("[db] Better Auth MongoDB client connected");
      })
      .catch((error: unknown) => {
        connectionPromise = null;
        const message = error instanceof Error ? error.message : "Unknown connection error";
        console.error(`[db] Better Auth MongoDB client failed to connect: ${message}`);
      });
  }
  return connectionPromise;
}

export async function closeMongoClient(): Promise<void> {
  await mongoClient.close();
  connectionPromise = null;
}
