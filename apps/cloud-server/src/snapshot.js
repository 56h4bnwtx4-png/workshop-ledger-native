import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const SNAPSHOT_RETENTION = 20;

export function zonedParts(date, timeZone = "Asia/Shanghai") {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? "00";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}${get("minute")}${get("second")}`,
    hour: Number(get("hour")) % 24
  };
}

export class SnapshotService {
  constructor({ db, snapshotDir, timezone = "Asia/Shanghai" }) {
    this.db = db;
    this.snapshotDir = snapshotDir;
    this.timezone = timezone;
    fs.mkdirSync(snapshotDir, { recursive: true });
  }

  create({ accountId, triggerType = "manual", now = new Date() } = {}) {
    if (!accountId) throw new Error("生成快照必须指定 accountId");
    const workshop = this.db.getWorkshop(accountId);
    const local = zonedParts(now, this.timezone);
    const monthFolder = local.date.slice(0, 7);
    const milliseconds = String(now.getMilliseconds()).padStart(3, "0");
    const uniqueSuffix = crypto.randomBytes(3).toString("hex");
    const fileName = `workshop-ledger-${local.date}_${local.time}-${milliseconds}-${uniqueSuffix}.json.gz`;
    const relativePath = path.posix.join("tenants", accountId, monthFolder, fileName);
    const absoluteDir = path.join(this.snapshotDir, "tenants", accountId, monthFolder);
    const absolutePath = path.join(absoluteDir, fileName);
    fs.mkdirSync(absoluteDir, { recursive: true });

    const payload = {
      schemaVersion: 1,
      accountId,
      generatedAt: now.toISOString(),
      localDate: local.date,
      revision: workshop.revision,
      data: workshop.data
    };
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"), { level: 9 });
    const temporaryPath = `${absolutePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, compressed, { mode: 0o600 });
      fs.renameSync(temporaryPath, absolutePath);
    } catch (error) {
      try {
        fs.unlinkSync(temporaryPath);
      } catch {
        // Preserve the original filesystem error.
      }
      throw error;
    }
    const sha256 = crypto.createHash("sha256").update(compressed).digest("hex");

    const record = {
      triggerType,
      localDate: local.date,
      monthFolder,
      fileName,
      relativePath,
      sizeBytes: compressed.length,
      sha256,
      revision: workshop.revision,
      createdAt: now.toISOString()
    };
    let id;
    try {
      id = this.db.insertSnapshot(accountId, record);
    } catch (error) {
      try {
        fs.unlinkSync(absolutePath);
      } catch {
        // The original database error is more useful.
      }
      throw error;
    }
    this.enforceRetention(accountId);
    return { id, accountId, ...record, absolutePath };
  }

  deleteSnapshot({ accountId, id } = {}) {
    if (!accountId) {
      const error = new Error("删除快照必须指定 accountId");
      error.statusCode = 400;
      throw error;
    }
    const snapshotId = Number(id);
    if (!Number.isSafeInteger(snapshotId) || snapshotId < 1) {
      const error = new Error("快照编号不正确");
      error.statusCode = 400;
      throw error;
    }
    const snapshot = this.db.getSnapshot(accountId, snapshotId);
    if (!snapshot) {
      const error = new Error("快照不存在");
      error.statusCode = 404;
      error.code = "snapshot_not_found";
      throw error;
    }

    const absolutePath = this.absolutePath(snapshot);
    try {
      fs.unlinkSync(absolutePath);
    } catch (error) {
      if (error?.code !== "ENOENT") {
        error.statusCode = 500;
        error.message = "无法删除快照文件，请稍后重试";
        throw error;
      }
    }
    if (!this.db.deleteSnapshot(accountId, snapshotId)) {
      const error = new Error("快照记录删除失败");
      error.statusCode = 409;
      throw error;
    }
    if (snapshot.triggerType === "scheduled") {
      this.db.suppressScheduledSnapshot(accountId, snapshot.localDate);
    }
    return snapshot;
  }

  enforceRetention(accountId, keepCount = SNAPSHOT_RETENTION) {
    const safeKeep = Math.max(1, Math.floor(Number(keepCount) || SNAPSHOT_RETENTION));
    const oldSnapshots = this.db.listSnapshotsBeyondRetention(accountId, safeKeep);
    let removed = 0;
    for (const snapshot of oldSnapshots) {
      try {
        if (!this.db.deleteSnapshot(accountId, snapshot.id)) continue;
        removed += 1;
        try {
          fs.unlinkSync(this.absolutePath(snapshot));
        } catch (error) {
          if (error?.code !== "ENOENT") {
            console.error("[workshop-cloud] failed to delete expired snapshot file", {
              accountId,
              snapshotId: snapshot.id,
              message: String(error?.message ?? error)
            });
          }
        }
      } catch (error) {
        console.error("[workshop-cloud] failed to remove expired snapshot", {
          accountId,
          snapshotId: snapshot.id,
          message: String(error?.message ?? error)
        });
      }
    }
    return removed;
  }

  ensureScheduledSnapshot(accountId, now = new Date()) {
    const local = zonedParts(now, this.timezone);
    if (local.hour < 2) return null;
    if (this.db.hasScheduledSnapshot(accountId, local.date)) return null;
    if (this.db.isScheduledSnapshotSuppressed(accountId, local.date)) return null;
    return this.create({ accountId, triggerType: "scheduled", now });
  }

  ensureScheduledSnapshots(now = new Date()) {
    const local = zonedParts(now, this.timezone);
    if (local.hour < 2) {
      return { created: [], skipped: [], failures: [], date: local.date };
    }

    const created = [];
    const skipped = [];
    const failures = [];
    for (const account of this.db.listSnapshotAccountIds()) {
      try {
        if (this.db.hasScheduledSnapshot(account.id, local.date)
            || this.db.isScheduledSnapshotSuppressed(account.id, local.date)) {
          skipped.push(account.id);
          continue;
        }
        created.push(this.create({
          accountId: account.id,
          triggerType: "scheduled",
          now
        }));
      } catch (error) {
        failures.push({
          accountId: account.id,
          message: String(error?.message ?? error)
        });
      }
    }
    return { created, skipped, failures, date: local.date };
  }

  readJson(record) {
    const absolutePath = this.absolutePath(record);
    if (!fs.existsSync(absolutePath)) {
      const error = new Error("快照文件已丢失");
      error.statusCode = 410;
      error.code = "snapshot_file_missing";
      throw error;
    }
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(absolutePath)).toString("utf8"));
  }

  absolutePath(record) {
    const candidate = path.resolve(this.snapshotDir, record.relativePath);
    const root = path.resolve(this.snapshotDir) + path.sep;
    if (!candidate.startsWith(root)) throw new Error("非法快照路径");
    return candidate;
  }
}