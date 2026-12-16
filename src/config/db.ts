import mongoose from "mongoose";
import { env } from "./env.js";

const RETRY_DELAY_MS = 5_000;

let retryTimer: NodeJS.Timeout | null = null;
let isConnecting = false;

const connectionStates: Record<number, string> = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

function scheduleReconnect(): void {
  if (env.NODE_ENV === "test" || retryTimer) return;

  retryTimer = setTimeout(() => {
    retryTimer = null;
    void connectToDatabase();
  }, RETRY_DELAY_MS);

  retryTimer.unref();
}

export async function connectToDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 1 || isConnecting) return;

  isConnecting = true;

  try {
    await mongoose.connect(env.MONGODB_URI, {
      dbName: env.MONGODB_DB_NAME,
      serverSelectionTimeoutMS: 5_000,
      maxPoolSize: 10,
    });
    console.log(`[db] MongoDB connected (${mongoose.connection.name})`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown connection error";
    console.error(`[db] MongoDB connection failed: ${message}. Retrying in ${RETRY_DELAY_MS / 1000}s.`);
    scheduleReconnect();
  } finally {
    isConnecting = false;
  }
}

export function getDatabaseStatus(): { connected: boolean; state: string } {
  const stateCode = mongoose.connection.readyState;
  return {
    connected: stateCode === 1,
    state: connectionStates[stateCode] ?? "unknown",
  };
}

export async function disconnectFromDatabase(): Promise<void> {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}
