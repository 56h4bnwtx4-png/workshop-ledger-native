import fs from "node:fs";
import { createApplication } from "./app.js";
import { loadConfig } from "./config.js";

if (fs.existsSync(".env")) {
  process.loadEnvFile(".env");
}

const config = loadConfig();
const application = createApplication({ config });

function checkScheduledSnapshots() {
  try {
    const result = application.snapshots.ensureScheduledSnapshots();
    for (const snapshot of result.created) {
      console.log(`[workshop-cloud] scheduled snapshot created for ${snapshot.accountId}: ${snapshot.relativePath}`);
    }
    for (const failure of result.failures) {
      console.error(`[workshop-cloud] scheduled snapshot failed for ${failure.accountId}: ${failure.message}`);
    }
  } catch (error) {
    console.error("[workshop-cloud] scheduled snapshot check failed", error);
  }
}

application.httpServer.listen(config.port, "0.0.0.0", () => {
  console.log(`[workshop-cloud] listening on :${config.port}`);
  console.log(`[workshop-cloud] data directory: ${config.dataDir}`);
  checkScheduledSnapshots();
});

const scheduleTimer = setInterval(() => {
  application.db.deleteExpiredSessions();
  checkScheduledSnapshots();
}, 30_000);
scheduleTimer.unref();

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[workshop-cloud] received ${signal}, shutting down`);
  clearInterval(scheduleTimer);
  try {
    await application.close();
    process.exitCode = 0;
  } catch (error) {
    console.error("[workshop-cloud] shutdown failed", error);
    process.exitCode = 1;
  }
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("uncaughtException", (error) => {
  console.error("[workshop-cloud] uncaught exception", error);
  void shutdown("uncaughtException");
});
process.on("unhandledRejection", (error) => {
  console.error("[workshop-cloud] unhandled rejection", error);
  void shutdown("unhandledRejection");
});