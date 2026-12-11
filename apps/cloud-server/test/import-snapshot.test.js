import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { LedgerDatabase } from "../src/db.js";
import { SnapshotService } from "../src/snapshot.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function cleanup(directory) {
  const resolved = path.resolve(directory);
  const tempRoot = path.resolve(os.tmpdir()) + path.sep;
  if (!resolved.startsWith(tempRoot) || !path.basename(resolved).startsWith("workshop-import-test-")) {
    throw new Error(`拒绝清理非测试目录：${resolved}`);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

test("快照导入工具支持预览、账号ID灾备覆盖和全量恢复", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "workshop-import-test-"));
  const db = new LedgerDatabase(path.join(dataDir, "workshop-ledger.sqlite"));
  try {
    const sourceAccount = db.createAccount({
      loginName: "source-account",
      password: "source-account-password",
      displayName: "源账号",
      mustChangePassword: false
    });
    const targetAccount = db.createAccount({
      loginName: "target-account",
      password: "target-account-password",
      displayName: "目标账号",
      mustChangePassword: false
    });
    const data = {
      schemaVersion: 2,
      customers: [{ name: "客户甲", unitPriceCents: null, createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z" }],
      employees: [{ name: "员工甲", unitPriceCents: null, createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z" }],
      bills: [
        { date: "2026-10-01", submittedAt: "2026-10-01T10:00:00.000Z", items: [{ customer: "客户甲", employee: "员工甲", model: "RESTORE-002", quantity: 20, colorCount: 2, unitPriceCents: null, settlementBatchNo: null }] },
        { date: "2026-09-01", submittedAt: "2026-09-01T10:00:00.000Z", items: [{ customer: "客户甲", employee: "员工甲", model: "RESTORE-001", quantity: 10, colorCount: 1, unitPriceCents: null, settlementBatchNo: null }] }
      ],
      settlementBatches: []
    };
    db.replaceWorkshop(sourceAccount.id, data);
    const snapshots = new SnapshotService({
      db,
      snapshotDir: path.join(dataDir, "snapshots")
    });
    const snapshot = snapshots.create({
      accountId: sourceAccount.id,
      triggerType: "manual",
      now: new Date("2026-10-31T12:00:00.000Z")
    });

    const env = { ...process.env, DATA_DIR: dataDir };
    const commonArgs = [
      path.join(projectRoot, "src", "import-snapshot.js"),
      `--file=${snapshots.absolutePath(snapshot)}`,
      `--login=${targetAccount.loginName}`,
      "--allow-account-id-mismatch"
    ];
    const dryRun = spawnSync(process.execPath, [...commonArgs, "--dry-run"], {
      cwd: projectRoot,
      env,
      encoding: "utf8"
    });
    assert.equal(dryRun.status, 0, dryRun.stderr);
    const dryRunResult = JSON.parse(dryRun.stdout);
    assert.equal(dryRunResult.dryRun, true);
    assert.equal(dryRunResult.targetRevisionAfter, 0);
    assert.equal(dryRunResult.bills, 2);
    assert.equal(db.getWorkshop(targetAccount.id).revision, 0);

    const confirmed = spawnSync(process.execPath, [...commonArgs, "--confirm"], {
      cwd: projectRoot,
      env,
      encoding: "utf8"
    });
    assert.equal(confirmed.status, 0, confirmed.stderr);
    const result = JSON.parse(confirmed.stdout);
    assert.equal(result.dryRun, false);
    assert.equal(result.targetRevisionAfter, 1);
    assert.equal(result.accountIdMismatchAccepted, true);
    const restored = db.getWorkshop(targetAccount.id);
    assert.equal(restored.revision, 1);
    assert.equal(restored.data.schemaVersion, 3);
    assert.equal(restored.data.bills.length, 2);
    assert.equal(restored.data.customers[0].name, "客户甲");
    assert.equal(restored.data.customers[0].unitPriceMilliYuan, null);
    assert.equal(restored.data.customers[0].settlementMode, "batch");
    assert.equal(restored.data.employees[0].name, "员工甲");
    assert.equal(restored.data.employees[0].wageMilliYuan, null);
    assert.equal(restored.data.bills[0].items[0].unitPriceMilliYuan, null);
    assert.equal(restored.data.bills[0].items[0].employeeWageMilliYuan, null);
    assert.deepEqual(restored.data.customerReceipts, []);
    assert.deepEqual(restored.data.employeePayments, []);
  } finally {
    db.close();
    cleanup(dataDir);
  }
});
