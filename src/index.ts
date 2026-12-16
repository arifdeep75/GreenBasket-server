import { app } from "./app.js";
import { connectToDatabase, disconnectFromDatabase } from "./config/db.js";
import { env } from "./config/env.js";
import { closeMongoClient, connectMongoClient } from "./config/mongo.js";

const server = app.listen(env.PORT, () => {
  console.log(`[server] GreenBasket API listening on http://localhost:${env.PORT}`);
  console.log(`[server] Health check: http://localhost:${env.PORT}/api/health`);
  void connectToDatabase();
  void connectMongoClient();
});

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[server] ${signal} received. Shutting down...`);

  server.close(() => {
    void Promise.allSettled([disconnectFromDatabase(), closeMongoClient()])
      .catch((error) => console.error("[server] Error while disconnecting database:", error))
      .finally(() => process.exit(0));
  });

  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
