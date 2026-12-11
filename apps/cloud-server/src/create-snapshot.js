import fs from "node:fs";
import { loadConfig } from "./config.js";
import { LedgerDatabase } from "./db.js";
import { SnapshotService } from "./snapshot.js";

if (fs.existsSync(".env")) {
  process.loadEnvFile(".env");
}

const config = loadConfig();
const db = new LedgerDatabase(config.dbPath);
try {
  db.migrateLegacySnapshotFiles(config.snapshotDir);
  const snapshots = new SnapshotService({
    db,
    snapshotDir: config.snapshotDir,
    timezone: config.timezone
  });
  const triggerType = process.argv.includes("--scheduled") ? "scheduled" : "manual";
  const accountArgument = process.argv.find((value) => value.startsWith("--account="));
  const accountIds = accountArgument
    ? [accountArgument.slice("--account=".length)]
    : db.listSnapshotAccountIds().map((account) => account.id);
  const results = accountIds.map((accountId) => {
    const snapshot = snapshots.create({ accountId, triggerType });
    return {
      id: snapshot.id,
      accountId: snapshot.accountId,
      triggerType: snapshot.triggerType,
      localDate: snapshot.localDate,
      relativePath: snapshot.relativePath,
      sizeBytes: snapshot.sizeBytes,
      sha256: snapshot.sha256,
      revision: snapshot.revision
    };
  });
  console.log(JSON.stringify(results, null, 2));
} finally {
  db.close();
}