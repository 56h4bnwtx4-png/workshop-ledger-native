import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hashPassword, hashToken, verifyPassword } from "./security.js";

const EMPTY_WORKSHOP = {
  schemaVersion: 3,
  customers: [],
  employees: [],
  bills: [],
  settlementBatches: [],
  customerReceipts: [],
  employeePayments: []
};

const SCHEMA_VERSION = 3;

function nowIso() {
  return new Date().toISOString();
}

function databaseError(message, { statusCode = 400, code = "database_error", details } = {}) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function randomAccountId() {
  return `acct_${crypto.randomBytes(10).toString("hex")}`;
}

export class LedgerDatabase {
  constructor(dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  tableExists(name) {
    return Boolean(this.db.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?
    `).get(name));
  }

  columnExists(tableName, columnName) {
    if (!this.tableExists(tableName)) return false;
    return this.db.prepare(`PRAGMA table_info(${tableName})`).all()
      .some((column) => column.name === columnName);
  }

  migrate() {
    const legacySchema = this.tableExists("users") && !this.tableExists("accounts");
    if (legacySchema) {
      this.migrateLegacySchema();
    } else {
      this.createSchema();
    }
  }

  createSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS platform_admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        login_name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        display_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted')),
        expires_at TEXT,
        must_change_password INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0, 1)),
        disabled_at TEXT,
        deleted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_accounts_status ON accounts(status, expires_at);

      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        slot TEXT NOT NULL CHECK (slot IN ('writer', 'windows')),
        platform TEXT NOT NULL CHECK (platform IN ('ios', 'android', 'windows')),
        display_name TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        lease_generation INTEGER NOT NULL DEFAULT 1,
        bound_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        unbound_at TEXT,
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_devices_account ON devices(account_id, active, slot);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_devices_active_slot
        ON devices(account_id, slot) WHERE active = 1;

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        subject_type TEXT NOT NULL CHECK (subject_type IN ('platform', 'account')),
        platform_admin_id INTEGER,
        account_id TEXT,
        device_id TEXT,
        platform TEXT,
        scope TEXT NOT NULL CHECK (scope IN ('read', 'write', 'admin')),
        lease_generation INTEGER,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        FOREIGN KEY (platform_admin_id) REFERENCES platform_admins(id) ON DELETE CASCADE,
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
        FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE,
        CHECK (
          (subject_type = 'platform' AND platform_admin_id IS NOT NULL AND account_id IS NULL)
          OR
          (subject_type = 'account' AND platform_admin_id IS NULL AND account_id IS NOT NULL)
        )
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
      CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id, device_id);

      CREATE TABLE IF NOT EXISTS workshop_state (
        account_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL,
        trigger_type TEXT NOT NULL,
        local_date TEXT NOT NULL,
        month_folder TEXT NOT NULL,
        file_name TEXT NOT NULL,
        relative_path TEXT NOT NULL UNIQUE,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        revision INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
        UNIQUE(account_id, file_name)
      );
      CREATE INDEX IF NOT EXISTS idx_snapshots_account_created
        ON snapshots(account_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_snapshots_account_schedule
        ON snapshots(account_id, trigger_type, local_date);

      CREATE TABLE IF NOT EXISTS snapshot_suppressions (
        account_id TEXT NOT NULL,
        local_date TEXT NOT NULL,
        deleted_at TEXT NOT NULL,
        PRIMARY KEY (account_id, local_date),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT,
        actor_type TEXT NOT NULL,
        actor_id TEXT,
        action TEXT NOT NULL,
        detail_json TEXT,
        ip_address TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_account_created
        ON audit_logs(account_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS _legacy_snapshot_files (
        old_relative_path TEXT PRIMARY KEY,
        new_relative_path TEXT NOT NULL UNIQUE,
        account_id TEXT NOT NULL
      );

      PRAGMA user_version = ${SCHEMA_VERSION};
    `);
  }

  migrateLegacySchema() {
    this.db.exec("PRAGMA foreign_keys = OFF;");
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const tables = ["users", "sessions", "workshop_state", "snapshots"];
      for (const table of tables) {
        if (this.tableExists(table)) {
          this.db.exec(`ALTER TABLE ${table} RENAME TO legacy_${table}_v1;`);
        }
      }

      this.createSchema();

      const client = this.db.prepare(`
        SELECT username, password_hash AS passwordHash
        FROM legacy_users_v1 WHERE role = 'client' ORDER BY id LIMIT 1
      `).get();
      const admin = this.db.prepare(`
        SELECT username, password_hash AS passwordHash
        FROM legacy_users_v1 WHERE role = 'admin' ORDER BY id LIMIT 1
      `).get();

      let accountId = null;
      const createdAt = nowIso();
      if (client) {
        accountId = randomAccountId();
        this.db.prepare(`
          INSERT INTO accounts(
            id, login_name, password_hash, display_name, status,
            expires_at, must_change_password, disabled_at, deleted_at,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'active', NULL, 0, NULL, NULL, ?, ?)
        `).run(accountId, client.username, client.passwordHash, client.username, createdAt, createdAt);

        const legacyWorkshop = this.db.prepare(`
          SELECT revision, updated_at AS updatedAt, payload_json AS payloadJson
          FROM legacy_workshop_state_v1 WHERE id = 1
        `).get();
        this.db.prepare(`
          INSERT INTO workshop_state(account_id, revision, updated_at, payload_json)
          VALUES (?, ?, ?, ?)
        `).run(
          accountId,
          Number(legacyWorkshop?.revision ?? 0),
          legacyWorkshop?.updatedAt ?? createdAt,
          legacyWorkshop?.payloadJson ?? JSON.stringify(EMPTY_WORKSHOP)
        );

        const legacySnapshots = this.db.prepare(`
          SELECT id, trigger_type AS triggerType, local_date AS localDate,
                 month_folder AS monthFolder, file_name AS fileName,
                 relative_path AS relativePath, size_bytes AS sizeBytes,
                 sha256, revision, created_at AS createdAt
          FROM legacy_snapshots_v1 ORDER BY id
        `).all();
        const insertSnapshot = this.db.prepare(`
          INSERT INTO snapshots(
            id, account_id, trigger_type, local_date, month_folder, file_name,
            relative_path, size_bytes, sha256, revision, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const insertMigration = this.db.prepare(`
          INSERT INTO _legacy_snapshot_files(old_relative_path, new_relative_path, account_id)
          VALUES (?, ?, ?)
        `);
        for (const snapshot of legacySnapshots) {
          const newRelativePath = path.posix.join("tenants", accountId, snapshot.relativePath);
          insertSnapshot.run(
            snapshot.id,
            accountId,
            snapshot.triggerType,
            snapshot.localDate,
            snapshot.monthFolder,
            snapshot.fileName,
            newRelativePath,
            snapshot.sizeBytes,
            snapshot.sha256,
            snapshot.revision,
            snapshot.createdAt
          );
          insertMigration.run(snapshot.relativePath, newRelativePath, accountId);
        }
      }

      if (admin) {
        this.db.prepare(`
          INSERT INTO platform_admins(username, password_hash, created_at, updated_at)
          VALUES (?, ?, ?, ?)
        `).run(admin.username, admin.passwordHash, createdAt, createdAt);
      }

      this.db.exec("PRAGMA user_version = 2;");
      this.db.exec("COMMIT;");
    } catch (error) {
      this.db.exec("ROLLBACK;");
      throw error;
    } finally {
      this.db.exec("PRAGMA foreign_keys = ON;");
    }
  }

  migrateLegacySnapshotFiles(snapshotDir) {
    const root = path.resolve(snapshotDir);
    const rows = this.db.prepare(`
      SELECT old_relative_path AS oldRelativePath, new_relative_path AS newRelativePath
      FROM _legacy_snapshot_files
    `).all();
    const result = { copied: 0, alreadyPresent: 0, missing: 0 };
    for (const row of rows) {
      const oldPath = path.resolve(root, row.oldRelativePath);
      const newPath = path.resolve(root, row.newRelativePath);
      const rootPrefix = root + path.sep;
      if (!oldPath.startsWith(rootPrefix) || !newPath.startsWith(rootPrefix)) {
        throw new Error("非法旧快照迁移路径");
      }
      if (fs.existsSync(newPath)) {
        result.alreadyPresent += 1;
      } else if (fs.existsSync(oldPath)) {
        fs.mkdirSync(path.dirname(newPath), { recursive: true });
        fs.copyFileSync(oldPath, newPath);
        result.copied += 1;
      } else {
        result.missing += 1;
        continue;
      }
      this.db.prepare("DELETE FROM _legacy_snapshot_files WHERE old_relative_path = ?")
        .run(row.oldRelativePath);
    }
    return result;
  }

  bootstrapPlatformAdmin({ username, password }) {
    const existing = this.findPlatformAdmin(username);
    if (existing) return false;
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO platform_admins(username, password_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?)
    `).run(String(username).trim(), hashPassword(password), now, now);
    return true;
  }

  upsertPlatformAdminPassword({ username, password }) {
    const existing = this.findPlatformAdmin(username);
    if (!existing) {
      this.bootstrapPlatformAdmin({ username, password });
      return "created";
    }
    this.db.prepare(`
      UPDATE platform_admins SET password_hash = ?, updated_at = ? WHERE id = ?
    `).run(hashPassword(password), nowIso(), existing.id);
    this.db.prepare("DELETE FROM sessions WHERE platform_admin_id = ?").run(existing.id);
    return "updated";
  }

  findPlatformAdmin(username) {
    return this.db.prepare(`
      SELECT id, username, password_hash AS passwordHash
      FROM platform_admins WHERE username = ? COLLATE NOCASE
    `).get(String(username ?? "").trim());
  }

  createAccount({
    loginName,
    password,
    passwordHash,
    displayName,
    status = "active",
    expiresAt = null,
    mustChangePassword = true
  }) {
    const normalizedLogin = String(loginName ?? "").trim();
    const normalizedDisplayName = String(displayName ?? normalizedLogin).trim() || normalizedLogin;
    const now = nowIso();
    const accountId = randomAccountId();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db.prepare(`
        INSERT INTO accounts(
          id, login_name, password_hash, display_name, status, expires_at,
          must_change_password, disabled_at, deleted_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
      `).run(
        accountId,
        normalizedLogin,
        passwordHash || hashPassword(password),
        normalizedDisplayName,
        status,
        expiresAt,
        mustChangePassword ? 1 : 0,
        now,
        now
      );
      this.db.prepare(`
        INSERT INTO workshop_state(account_id, revision, updated_at, payload_json)
        VALUES (?, 0, ?, ?)
      `).run(accountId, now, JSON.stringify(EMPTY_WORKSHOP));
      this.db.exec("COMMIT;");
    } catch (error) {
      this.db.exec("ROLLBACK;");
      if (String(error?.message).includes("UNIQUE")) {
        throw databaseError("登录账号已存在", { code: "account_exists" });
      }
      throw error;
    }
    return this.getAccount(accountId);
  }

  bootstrapAccount({ loginName, password, displayName = "默认车间" }) {
    if (this.findAccountByLogin(loginName)) return null;
    return this.createAccount({
      loginName,
      password,
      displayName,
      mustChangePassword: false
    });
  }

  getAccount(accountId) {
    return this.db.prepare(`
      SELECT id, login_name AS loginName, password_hash AS passwordHash,
             display_name AS displayName, status, expires_at AS expiresAt,
             must_change_password AS mustChangePassword,
             disabled_at AS disabledAt, deleted_at AS deletedAt,
             created_at AS createdAt, updated_at AS updatedAt
      FROM accounts WHERE id = ?
    `).get(accountId);
  }

  findAccountByLogin(loginName) {
    return this.db.prepare(`
      SELECT id, login_name AS loginName, password_hash AS passwordHash,
             display_name AS displayName, status, expires_at AS expiresAt,
             must_change_password AS mustChangePassword,
             disabled_at AS disabledAt, deleted_at AS deletedAt,
             created_at AS createdAt, updated_at AS updatedAt
      FROM accounts WHERE login_name = ? COLLATE NOCASE
    `).get(String(loginName ?? "").trim());
  }

  listAccounts() {
    return this.db.prepare(`
      SELECT a.id, a.login_name AS loginName, a.display_name AS displayName,
             a.status, a.expires_at AS expiresAt,
             a.must_change_password AS mustChangePassword,
             a.disabled_at AS disabledAt, a.deleted_at AS deletedAt,
             a.created_at AS createdAt, a.updated_at AS updatedAt,
             COALESCE(w.revision, 0) AS revision,
             COALESCE(w.updated_at, a.updated_at) AS dataUpdatedAt,
             (SELECT COUNT(*) FROM devices d WHERE d.account_id = a.id AND d.active = 1) AS activeDeviceCount,
             (SELECT COUNT(*) FROM snapshots s WHERE s.account_id = a.id) AS snapshotCount,
             COALESCE((SELECT SUM(s.size_bytes) FROM snapshots s WHERE s.account_id = a.id), 0) AS storageBytes
      FROM accounts a
      LEFT JOIN workshop_state w ON w.account_id = a.id
      ORDER BY a.created_at DESC
    `).all();
  }

  updateAccountProfile(accountId, { displayName, expiresAt }) {
    this.db.prepare(`
      UPDATE accounts SET display_name = ?, expires_at = ?, updated_at = ? WHERE id = ?
    `).run(String(displayName).trim(), expiresAt || null, nowIso(), accountId);
    return this.getAccount(accountId);
  }

  updateAccountStatus(accountId, status) {
    if (!["active", "disabled"].includes(status)) {
      throw databaseError("账号状态只能是 active 或 disabled");
    }
    const now = nowIso();
    this.db.prepare(`
      UPDATE accounts
      SET status = ?, disabled_at = ?, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL
    `).run(status, status === "disabled" ? now : null, now, accountId);
    return this.getAccount(accountId);
  }

  softDeleteAccount(accountId) {
    const now = nowIso();
    this.db.prepare(`
      UPDATE accounts
      SET status = 'deleted', deleted_at = ?, updated_at = ?
      WHERE id = ?
    `).run(now, now, accountId);
    this.deleteSessionsForAccount(accountId);
    return this.getAccount(accountId);
  }

  restoreAccount(accountId) {
    const now = nowIso();
    this.db.prepare(`
      UPDATE accounts
      SET status = 'active', disabled_at = NULL, deleted_at = NULL, updated_at = ?
      WHERE id = ?
    `).run(now, accountId);
    return this.getAccount(accountId);
  }

  resetAccountPassword({ accountId, password }) {
    const now = nowIso();
    this.db.prepare(`
      UPDATE accounts
      SET password_hash = ?, must_change_password = 1, updated_at = ?
      WHERE id = ?
    `).run(hashPassword(password), now, accountId);
    this.deleteSessionsForAccount(accountId);
    return this.getAccount(accountId);
  }

  changeAccountPassword({ accountId, currentPassword, newPassword }) {
    const account = this.getAccount(accountId);
    if (!account || !verifyPassword(currentPassword, account.passwordHash)) {
      throw databaseError("当前密码错误", { statusCode: 400, code: "current_password_invalid" });
    }
    const now = nowIso();
    this.db.prepare(`
      UPDATE accounts
      SET password_hash = ?, must_change_password = 0, updated_at = ?
      WHERE id = ?
    `).run(hashPassword(newPassword), now, accountId);
    return this.getAccount(accountId);
  }

  getDevice(deviceId) {
    return this.db.prepare(`
      SELECT id, account_id AS accountId, slot, platform,
             display_name AS displayName, active, lease_generation AS leaseGeneration,
             bound_at AS boundAt, last_seen_at AS lastSeenAt, unbound_at AS unboundAt
      FROM devices WHERE id = ?
    `).get(deviceId);
  }

  getActiveDeviceForSlot(accountId, slot) {
    return this.db.prepare(`
      SELECT id, account_id AS accountId, slot, platform,
             display_name AS displayName, active, lease_generation AS leaseGeneration,
             bound_at AS boundAt, last_seen_at AS lastSeenAt, unbound_at AS unboundAt
      FROM devices
      WHERE account_id = ? AND slot = ? AND active = 1
      LIMIT 1
    `).get(accountId, slot);
  }

  bindDevice({ accountId, deviceId, slot, platform, displayName, allowNew }) {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const now = nowIso();
      const existing = this.getDevice(deviceId);
      if (existing && existing.accountId !== accountId) {
        throw databaseError("设备标识已被其他账号使用", {
          statusCode: 409,
          code: "device_identity_conflict"
        });
      }
      const active = this.getActiveDeviceForSlot(accountId, slot);
      if (active && active.id !== deviceId) {
        throw databaseError(
          slot === "writer"
            ? "此账号已绑定另一台写入终端，请先解除原设备绑定"
            : "此账号已绑定另一台 Windows 只读终端，请先解除原设备绑定",
          {
            statusCode: 409,
            code: slot === "writer" ? "writer_device_bound" : "windows_device_bound",
            details: {
              deviceName: active.displayName,
              platform: active.platform,
              boundAt: active.boundAt
            }
          }
        );
      }
      if (!active && !allowNew) {
        throw databaseError("账号已到期或被禁用，当前仅允许已绑定设备使用只读宽限期", {
          statusCode: 403,
          code: "account_read_only"
        });
      }
      if (existing) {
        const leaseGeneration = active?.id === deviceId
          ? existing.leaseGeneration
          : existing.leaseGeneration + 1;
        this.db.prepare(`
          UPDATE devices
          SET slot = ?, platform = ?, display_name = ?, active = 1,
              lease_generation = ?, bound_at = ?, last_seen_at = ?, unbound_at = NULL
          WHERE id = ?
        `).run(slot, platform, displayName, leaseGeneration, existing.boundAt, now, deviceId);
      } else {
        this.db.prepare(`
          INSERT INTO devices(
            id, account_id, slot, platform, display_name, active,
            lease_generation, bound_at, last_seen_at, unbound_at
          ) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, NULL)
        `).run(deviceId, accountId, slot, platform, displayName, now, now);
      }
      this.db.exec("COMMIT;");
      return this.getDevice(deviceId);
    } catch (error) {
      this.db.exec("ROLLBACK;");
      if (error?.code) throw error;
      if (String(error?.message).includes("UNIQUE")) {
        throw databaseError("该终端名额刚刚已被其他设备占用，请重新登录", {
          statusCode: 409,
          code: slot === "writer" ? "writer_device_bound" : "windows_device_bound"
        });
      }
      throw error;
    }
  }

  touchDevice(deviceId) {
    this.db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ? AND active = 1")
      .run(nowIso(), deviceId);
  }

  unbindDevice({ accountId, deviceId }) {
    const device = this.getDevice(deviceId);
    if (!device || device.accountId !== accountId || !device.active) {
      throw databaseError("设备未绑定或已经解绑", { statusCode: 404, code: "device_not_bound" });
    }
    const now = nowIso();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db.prepare(`
        UPDATE devices
        SET active = 0, lease_generation = lease_generation + 1,
            unbound_at = ?, last_seen_at = ?
        WHERE id = ? AND account_id = ?
      `).run(now, now, deviceId, accountId);
      this.db.prepare("DELETE FROM sessions WHERE device_id = ?").run(deviceId);
      this.db.exec("COMMIT;");
    } catch (error) {
      this.db.exec("ROLLBACK;");
      throw error;
    }
    return this.getDevice(deviceId);
  }

  listDevices(accountId, { activeOnly = false } = {}) {
    const where = activeOnly ? "AND active = 1" : "";
    return this.db.prepare(`
      SELECT id, account_id AS accountId, slot, platform,
             display_name AS displayName, active, lease_generation AS leaseGeneration,
             bound_at AS boundAt, last_seen_at AS lastSeenAt, unbound_at AS unboundAt
      FROM devices WHERE account_id = ? ${where}
      ORDER BY active DESC, last_seen_at DESC
    `).all(accountId);
  }

  createAccountSession({ accountId, deviceId, platform, scope, token, expiresAt, leaseGeneration }) {
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO sessions(
        token_hash, subject_type, platform_admin_id, account_id, device_id,
        platform, scope, lease_generation, expires_at, created_at, last_seen_at
      ) VALUES (?, 'account', NULL, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      hashToken(token), accountId, deviceId, platform, scope, leaseGeneration,
      expiresAt.toISOString(), now, now
    );
  }

  createPlatformSession({ adminId, token, expiresAt }) {
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO sessions(
        token_hash, subject_type, platform_admin_id, account_id, device_id,
        platform, scope, lease_generation, expires_at, created_at, last_seen_at
      ) VALUES (?, 'platform', ?, NULL, NULL, 'platform-web', 'admin', NULL, ?, ?, ?)
    `).run(hashToken(token), adminId, expiresAt.toISOString(), now, now);
  }

  findSession(token) {
    if (!token) return null;
    const row = this.db.prepare(`
      SELECT s.token_hash AS tokenHash, s.subject_type AS subjectType,
             s.platform_admin_id AS platformAdminId, s.account_id AS accountId,
             s.device_id AS deviceId, s.platform, s.scope,
             s.lease_generation AS leaseGeneration, s.expires_at AS expiresAt,
             s.last_seen_at AS lastSeenAt,
             p.username AS platformUsername,
             a.login_name AS accountLoginName, a.display_name AS accountDisplayName,
             a.status AS accountStatus, a.expires_at AS accountExpiresAt,
             a.must_change_password AS mustChangePassword,
             a.disabled_at AS accountDisabledAt, a.deleted_at AS accountDeletedAt,
             d.active AS deviceActive, d.lease_generation AS deviceLeaseGeneration
      FROM sessions s
      LEFT JOIN platform_admins p ON p.id = s.platform_admin_id
      LEFT JOIN accounts a ON a.id = s.account_id
      LEFT JOIN devices d ON d.id = s.device_id
      WHERE s.token_hash = ?
    `).get(hashToken(token));
    if (!row) return null;
    if (Date.parse(row.expiresAt) <= Date.now()) {
      this.deleteSession(token);
      return null;
    }
    if (row.subjectType === "account") {
      if (!row.deviceActive || row.deviceLeaseGeneration !== row.leaseGeneration) {
        this.deleteSession(token);
        return null;
      }
    }
    this.db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?")
      .run(nowIso(), row.tokenHash);
    return row;
  }

  deleteSession(token) {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  }

  deleteSessionsForAccount(accountId, { exceptToken } = {}) {
    if (exceptToken) {
      this.db.prepare("DELETE FROM sessions WHERE account_id = ? AND token_hash <> ?")
        .run(accountId, hashToken(exceptToken));
    } else {
      this.db.prepare("DELETE FROM sessions WHERE account_id = ?").run(accountId);
    }
  }

  deleteSessionsForDevice(deviceId) {
    this.db.prepare("DELETE FROM sessions WHERE device_id = ?").run(deviceId);
  }

  deleteExpiredSessions() {
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(nowIso());
  }

  getWorkshop(accountId) {
    const row = this.db.prepare(`
      SELECT revision, updated_at AS updatedAt, payload_json AS payloadJson
      FROM workshop_state WHERE account_id = ?
    `).get(accountId);
    if (!row) {
      throw databaseError("账号工作区不存在", { statusCode: 404, code: "workshop_not_found" });
    }
    return {
      revision: Number(row.revision),
      updatedAt: row.updatedAt,
      data: JSON.parse(row.payloadJson)
    };
  }

  replaceWorkshop(accountId, data) {
    const now = nowIso();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const current = this.db.prepare(`
        SELECT revision FROM workshop_state WHERE account_id = ?
      `).get(accountId);
      if (!current) {
        throw databaseError("账号工作区不存在", { statusCode: 404, code: "workshop_not_found" });
      }
      const revision = Number(current.revision) + 1;
      this.db.prepare(`
        UPDATE workshop_state
        SET revision = ?, updated_at = ?, payload_json = ?
        WHERE account_id = ?
      `).run(revision, now, JSON.stringify(data), accountId);
      this.db.exec("COMMIT;");
      return { revision, updatedAt: now, data };
    } catch (error) {
      this.db.exec("ROLLBACK;");
      throw error;
    }
  }

  listSnapshotsBeyondRetention(accountId, keepCount = 20) {
    const safeKeep = Math.max(1, Math.floor(Number(keepCount) || 20));
    return this.db.prepare(`
      SELECT id, account_id AS accountId, trigger_type AS triggerType,
             local_date AS localDate, month_folder AS monthFolder,
             file_name AS fileName, relative_path AS relativePath,
             size_bytes AS sizeBytes, sha256, revision, created_at AS createdAt
      FROM snapshots WHERE account_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT -1 OFFSET ?
    `).all(accountId, safeKeep);
  }

  deleteSnapshot(accountId, id) {
    const result = this.db.prepare(`
      DELETE FROM snapshots WHERE id = ? AND account_id = ?
    `).run(id, accountId);
    return Number(result.changes) > 0;
  }

  suppressScheduledSnapshot(accountId, localDate, deletedAt = nowIso()) {
    this.db.prepare(`
      INSERT INTO snapshot_suppressions(account_id, local_date, deleted_at)
      VALUES (?, ?, ?)
      ON CONFLICT(account_id, local_date) DO UPDATE SET deleted_at = excluded.deleted_at
    `).run(accountId, localDate, deletedAt);
  }

  isScheduledSnapshotSuppressed(accountId, localDate) {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM snapshot_suppressions
      WHERE account_id = ? AND local_date = ?
      LIMIT 1
    `).get(accountId, localDate));
  }

  insertSnapshot(accountId, record) {
    const result = this.db.prepare(`
      INSERT INTO snapshots(
        account_id, trigger_type, local_date, month_folder, file_name,
        relative_path, size_bytes, sha256, revision, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      accountId,
      record.triggerType,
      record.localDate,
      record.monthFolder,
      record.fileName,
      record.relativePath,
      record.sizeBytes,
      record.sha256,
      record.revision,
      record.createdAt
    );
    return Number(result.lastInsertRowid);
  }

  getSnapshot(accountId, id) {
    return this.db.prepare(`
      SELECT id, account_id AS accountId, trigger_type AS triggerType,
             local_date AS localDate, month_folder AS monthFolder,
             file_name AS fileName, relative_path AS relativePath,
             size_bytes AS sizeBytes, sha256, revision, created_at AS createdAt
      FROM snapshots WHERE id = ? AND account_id = ?
    `).get(id, accountId);
  }

  listSnapshots(accountId, limit = 10) {
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 10));
    return this.db.prepare(`
      SELECT id, account_id AS accountId, trigger_type AS triggerType,
             local_date AS localDate, month_folder AS monthFolder,
             file_name AS fileName, relative_path AS relativePath,
             size_bytes AS sizeBytes, sha256, revision, created_at AS createdAt
      FROM snapshots WHERE account_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(accountId, safeLimit);
  }

  latestSnapshot(accountId) {
    return this.listSnapshots(accountId, 1)[0] ?? null;
  }

  hasScheduledSnapshot(accountId, localDate) {
    return Boolean(this.db.prepare(`
      SELECT id FROM snapshots
      WHERE account_id = ? AND trigger_type = 'scheduled' AND local_date = ?
      LIMIT 1
    `).get(accountId, localDate));
  }

  listSnapshotAccountIds() {
    return this.db.prepare(`
      SELECT a.id, a.login_name AS loginName, a.display_name AS displayName
      FROM accounts a
      JOIN workshop_state w ON w.account_id = a.id
      WHERE a.status = 'active' AND a.deleted_at IS NULL AND w.revision > 0
      ORDER BY a.created_at
    `).all();
  }

  accountStorageBytes(accountId) {
    const row = this.db.prepare(`
      SELECT COALESCE(SUM(size_bytes), 0) AS bytes FROM snapshots WHERE account_id = ?
    `).get(accountId);
    return Number(row.bytes);
  }

  addAuditLog({ accountId = null, actorType, actorId = null, action, detail = null, ipAddress = null }) {
    try {
      this.db.prepare(`
        INSERT INTO audit_logs(
          account_id, actor_type, actor_id, action, detail_json, ip_address, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        accountId,
        actorType,
        actorId,
        action,
        detail === null ? null : JSON.stringify(detail),
        ipAddress,
        nowIso()
      );
    } catch (error) {
      console.error("[workshop-cloud] audit log failed", error);
    }
  }

  listAuditLogs(accountId, limit = 50) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    return this.db.prepare(`
      SELECT id, account_id AS accountId, actor_type AS actorType,
             actor_id AS actorId, action, detail_json AS detailJson,
             ip_address AS ipAddress, created_at AS createdAt
      FROM audit_logs
      WHERE account_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(accountId, safeLimit).map((row) => ({
      ...row,
      detail: row.detailJson ? JSON.parse(row.detailJson) : null
    }));
  }

  close() {
    this.db.close();
  }
}