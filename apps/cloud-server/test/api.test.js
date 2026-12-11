import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { createApplication } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const PLATFORM_USERNAME = "platform-admin";
const PLATFORM_PASSWORD = "platform-test-password-2026";
const TEMP_PASSWORD = "temporary-password-2026";
const PASSWORD_A = "tenant-a-new-password-2026";
const PASSWORD_B = "tenant-b-new-password-2026";

function removeTestDirectory(directory) {
  const resolved = path.resolve(directory);
  const tempRoot = path.resolve(os.tmpdir()) + path.sep;
  if (!resolved.startsWith(tempRoot) || !path.basename(resolved).startsWith("workshop-cloud-test-")) {
    throw new Error(`拒绝清理非测试目录：${resolved}`);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

function workshopFixture({ customer, employee, model, date, quantity = 120, colorCount = 2 }) {
  return {
    schemaVersion: 3,
    customers: [
      {
        name: customer,
        unitPriceMilliYuan: 500,
        wageMilliYuan: null,
        settlementMode: "batch",
        createdAt: "2026-10-01T08:00:00.000Z",
        updatedAt: "2026-10-01T08:00:00.000Z"
      }
    ],
    employees: [
      {
        name: employee,
        unitPriceMilliYuan: null,
        wageMilliYuan: 200,
        settlementMode: null,
        createdAt: "2026-10-01T08:00:00.000Z",
        updatedAt: "2026-10-01T08:00:00.000Z"
      }
    ],
    bills: [
      {
        date,
        submittedAt: `${date}T10:30:00.000Z`,
        items: [{
          customer,
          employee,
          model,
          quantity,
          colorCount,
          unitPriceMilliYuan: 500,
          employeeWageMilliYuan: 200,
          settlementBatchNo: null
        }]
      }
    ],
    settlementBatches: [],
    customerReceipts: [],
    employeePayments: []
  };
}

test("多账号云端服务完整流程", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "workshop-cloud-test-"));
  const config = loadConfig({
    dataDir,
    port: 8080,
    platformAdminUsername: PLATFORM_USERNAME,
    platformAdminPassword: PLATFORM_PASSWORD,
    sessionDays: 30
  });
  const application = createApplication({ config });
  await new Promise((resolve, reject) => {
    application.httpServer.once("error", reject);
    application.httpServer.listen(0, "127.0.0.1", resolve);
  });
  const address = application.httpServer.address();
  const baseURL = `http://127.0.0.1:${address.port}`;

  t.after(async () => {
    await application.close();
    removeTestDirectory(dataDir);
  });

  async function jsonRequest(pathname, options = {}) {
    const response = await fetch(`${baseURL}${pathname}`, options);
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { response, body, text };
  }

  async function loginClient(username, password, clientType, deviceId, deviceName = "测试设备") {
    return jsonRequest("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password, clientType, deviceId, deviceName })
    });
  }

  async function platformForm(pathname, fields, cookie) {
    return fetch(`${baseURL}${pathname}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...(cookie ? { Cookie: cookie } : {})
      },
      body: new URLSearchParams(fields),
      redirect: "manual"
    });
  }

  let platformCookie = "";
  let accountA = null;
  let accountB = null;

  await t.test("健康检查不泄露任何账号数据或快照信息", async () => {
    const result = await jsonRequest("/health");
    assert.equal(result.response.status, 200);
    assert.equal(result.body.status, "ok");
    assert.equal(result.body.version, "0.5.0");
    assert.equal("revision" in result.body, false);
    assert.equal("latestSnapshot" in result.body, false);
  });

  await t.test("平台管理员可登录并邀请两个独立客户账号", async () => {
    const login = await platformForm("/platform/login", {
      username: PLATFORM_USERNAME,
      password: PLATFORM_PASSWORD
    });
    assert.equal(login.status, 303);
    platformCookie = String(login.headers.get("set-cookie") ?? "").split(";")[0];
    assert.match(platformCookie, /^ledger_platform=/);

    const dashboard = await fetch(`${baseURL}/platform`, {
      headers: { Cookie: platformCookie },
      redirect: "manual"
    });
    assert.equal(dashboard.status, 200);
    assert.match(await dashboard.text(), /客户账号/);

    const createdA = await platformForm("/platform/accounts/create", {
      loginName: "tenant-a",
      displayName: "甲车间",
      password: TEMP_PASSWORD,
      expiresAt: ""
    }, platformCookie);
    assert.equal(createdA.status, 303);

    const createdB = await platformForm("/platform/accounts/create", {
      loginName: "tenant-b",
      displayName: "乙车间",
      password: TEMP_PASSWORD,
      expiresAt: ""
    }, platformCookie);
    assert.equal(createdB.status, 303);

    accountA = application.db.findAccountByLogin("tenant-a");
    accountB = application.db.findAccountByLogin("tenant-b");
    assert.ok(accountA?.id.startsWith("acct_"));
    assert.ok(accountB?.id.startsWith("acct_"));
    assert.equal(accountA.mustChangePassword, 1);
    assert.equal(accountB.mustChangePassword, 1);

    const redirectedAdmin = await fetch(`${baseURL}/admin`, {
      headers: { Cookie: platformCookie },
      redirect: "manual"
    });
    assert.equal(redirectedAdmin.status, 303);
    assert.equal(redirectedAdmin.headers.get("location"), "/platform");
  });

  let tokenA = "";
  let tokenAOld = "";
  let windowsTokenA = "";
  let tokenB = "";

  await t.test("临时密码登录后必须先改密才能读取工作区", async () => {
    const login = await loginClient("tenant-a", TEMP_PASSWORD, "ios", "ios-device-tenant-a-01", "甲车间 iPad");
    assert.equal(login.response.status, 200, login.text);
    assert.equal(login.body.scope, "write");
    assert.equal(login.body.mustChangePassword, true);
    assert.equal(login.body.account.id, accountA.id);
    tokenAOld = login.body.token;

    const blocked = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${tokenAOld}` }
    });
    assert.equal(blocked.response.status, 428);
    assert.equal(blocked.body.code, "password_change_required");

    const changed = await jsonRequest("/api/v1/auth/change-password", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenAOld}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ currentPassword: TEMP_PASSWORD, newPassword: PASSWORD_A })
    });
    assert.equal(changed.response.status, 200, changed.text);
    assert.equal(changed.body.mustChangePassword, false);

    const workshop = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${tokenAOld}` }
    });
    assert.equal(workshop.response.status, 200, workshop.text);
    tokenA = tokenAOld;
  });
  await t.test("iPad 写入名额只允许一台设备，重复登录和冲突提示正确", async () => {
    const sameDevice = await loginClient("tenant-a", PASSWORD_A, "ios", "ios-device-tenant-a-01", "甲车间 iPad");
    assert.equal(sameDevice.response.status, 200, sameDevice.text);
    assert.equal(sameDevice.body.account.id, accountA.id);
    tokenA = sameDevice.body.token;

    const conflict = await loginClient("tenant-a", PASSWORD_A, "android", "android-device-tenant-a-01", "安卓平板");
    assert.equal(conflict.response.status, 409);
    assert.equal(conflict.body.code, "writer_device_bound");
    assert.match(conflict.body.error, /另一台写入终端/);
  });

  await t.test("Windows 可与 iPad 同时登录、占用独立名额且永远只读", async () => {
    const windowsLogin = await loginClient("tenant-a", PASSWORD_A, "windows", "windows-device-tenant-a-01", "家里电脑");
    assert.equal(windowsLogin.response.status, 200, windowsLogin.text);
    assert.equal(windowsLogin.body.scope, "read");
    assert.equal(windowsLogin.body.device.slot, "windows");
    windowsTokenA = windowsLogin.body.token;

    const secondWindows = await loginClient("tenant-a", PASSWORD_A, "windows", "windows-device-tenant-a-02", "第二台电脑");
    assert.equal(secondWindows.response.status, 409);
    assert.equal(secondWindows.body.code, "windows_device_bound");

    const write = await jsonRequest("/api/v1/workshop", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${windowsTokenA}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ data: workshopFixture({ customer: "错误写入", employee: "错误员工", model: "NO-WRITE", date: "2026-10-29" }) })
    });
    assert.equal(write.response.status, 403);
    assert.equal(write.body.code, "read_only");
  });

  await t.test("两个账号的账单、客户、员工和型号完全隔离", async () => {
    const savedA = await jsonRequest("/api/v1/workshop", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${tokenA}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ data: workshopFixture({ customer: "甲客户", employee: "甲员工", model: "AD-630-3", date: "2026-10-29" }) })
    });
    assert.equal(savedA.response.status, 200, savedA.text);
    assert.equal(savedA.body.revision, 1);

    const loginB = await loginClient("tenant-b", TEMP_PASSWORD, "ios", "ios-device-tenant-b-01", "乙车间 iPad");
    assert.equal(loginB.response.status, 200, loginB.text);
    const changedB = await jsonRequest("/api/v1/auth/change-password", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${loginB.body.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ currentPassword: TEMP_PASSWORD, newPassword: PASSWORD_B })
    });
    assert.equal(changedB.response.status, 200, changedB.text);
    tokenB = loginB.body.token;

    const emptyB = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${tokenB}` }
    });
    assert.equal(emptyB.response.status, 200);
    assert.deepEqual(emptyB.body.data.bills, []);
    assert.deepEqual(emptyB.body.data.customers, []);

    const savedB = await jsonRequest("/api/v1/workshop", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${tokenB}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ data: workshopFixture({ customer: "乙客户", employee: "乙员工", model: "B-ONLY-88", date: "2026-10-28", quantity: 55, colorCount: 4 }) })
    });
    assert.equal(savedB.response.status, 200, savedB.text);

    const readA = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    const readB = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${tokenB}` }
    });
    assert.equal(JSON.stringify(readA.body).includes("B-ONLY-88"), false);
    assert.equal(JSON.stringify(readB.body).includes("AD-630-3"), false);
    assert.equal(readA.body.data.customers[0].name, "甲客户");
    assert.equal(readB.body.data.customers[0].name, "乙客户");
  });
  await t.test("快照按账号隔离、只列最近10条且下载校验SHA-256", async () => {
    for (let index = 0; index < 12; index += 1) {
      application.snapshots.create({
        accountId: accountA.id,
        triggerType: "manual",
        now: new Date(`2026-10-30T10:${String(index).padStart(2, "0")}:00.123+08:00`)
      });
    }
    const snapshotA = application.snapshots.create({
      accountId: accountA.id,
      triggerType: "manual",
      now: new Date("2026-10-30T11:00:00.123+08:00")
    });
    const snapshotB = application.snapshots.create({
      accountId: accountB.id,
      triggerType: "manual",
      now: new Date("2026-10-30T11:01:00.123+08:00")
    });
    assert.match(snapshotA.relativePath, new RegExp(`^tenants/${accountA.id}/2026-10/`));
    assert.match(snapshotB.relativePath, new RegExp(`^tenants/${accountB.id}/2026-10/`));

    const listA = await jsonRequest("/api/v1/snapshots?limit=50", {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert.equal(listA.response.status, 200);
    assert.equal(listA.body.snapshots.length, 10);

    const crossA = await jsonRequest(`/api/v1/snapshots/${snapshotB.id}/json`, {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert.equal(crossA.response.status, 404);
    const crossB = await jsonRequest(`/api/v1/snapshots/${snapshotA.id}/json`, {
      headers: { Authorization: `Bearer ${tokenB}` }
    });
    assert.equal(crossB.response.status, 404);

    const download = await fetch(`${baseURL}/api/v1/snapshots/${snapshotA.id}/download`, {
      headers: { Authorization: `Bearer ${windowsTokenA}` }
    });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("x-snapshot-sha256"), snapshotA.sha256);
    const bytes = Buffer.from(await download.arrayBuffer());
    assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), snapshotA.sha256);

    const snapshotJson = await jsonRequest(`/api/v1/snapshots/${snapshotA.id}/json`, {
      headers: { Authorization: `Bearer ${windowsTokenA}` }
    });
    assert.equal(snapshotJson.response.status, 200);
    assert.equal(snapshotJson.body.accountId, accountA.id);
    assert.equal(snapshotJson.body.data.customers[0].name, "甲客户");
    assert.equal(JSON.stringify(snapshotJson.body.data).includes("B-ONLY-88"), false);
  });

  await t.test("每日02:00按账号各生成一次快照，单账号失败不阻断其他账号", async () => {
    const beforeTwo = application.snapshots.ensureScheduledSnapshots(new Date("2026-11-02T01:59:59+08:00"));
    assert.equal(beforeTwo.created.length, 0);

    const scheduled = application.snapshots.ensureScheduledSnapshots(new Date("2026-11-02T02:00:00+08:00"));
    assert.equal(scheduled.failures.length, 0);
    assert.deepEqual(new Set(scheduled.created.map((snapshot) => snapshot.accountId)), new Set([accountA.id, accountB.id]));

    const duplicate = application.snapshots.ensureScheduledSnapshots(new Date("2026-11-02T23:59:59+08:00"));
    assert.equal(duplicate.created.length, 0);
    assert.ok(duplicate.skipped.includes(accountA.id));
    assert.ok(duplicate.skipped.includes(accountB.id));
  });

  await t.test("平台后台CSV使用UTF-8 BOM、按账号导出且不含提交时间", async () => {
    const csvResponse = await fetch(`${baseURL}/platform/accounts/${accountA.id}/export.csv`, {
      headers: { Cookie: platformCookie },
      redirect: "manual"
    });
    assert.equal(csvResponse.status, 200);
    const csvBytes = Buffer.from(await csvResponse.arrayBuffer());
    assert.deepEqual([...csvBytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
    const csv = csvBytes.toString("utf8").replace(/^\uFEFF/, "");
    assert.ok(csv.startsWith("日期,员工,客户,产品型号,数量,色数,计酬工作量,客户应收(元),员工应发(元),结清批次\r\n"));
    assert.match(csv, /2026-10-29,甲员工,甲客户,AD-630-3,120,2,240/);
    assert.equal(csv.includes("B-ONLY-88"), false);
    assert.equal(csv.includes("提交时间"), false);
  });
  await t.test("主动解绑后旧令牌立即失效，新设备可占用同一写入名额", async () => {
    const devices = await jsonRequest("/api/v1/devices", {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert.equal(devices.response.status, 200);
    assert.ok(devices.body.devices.some((device) => device.slot === "writer" && device.current));

    const unbound = await jsonRequest("/api/v1/devices/unbind", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenA}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ deviceId: "ios-device-tenant-a-01" })
    });
    assert.equal(unbound.response.status, 200, unbound.text);

    const oldSession = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert.equal(oldSession.response.status, 401);

    const newDevice = await loginClient("tenant-a", PASSWORD_A, "ios", "ios-device-tenant-a-02", "替换后的 iPad");
    assert.equal(newDevice.response.status, 200, newDevice.text);
    tokenA = newDevice.body.token;

    const oldDeviceLease = application.db.getDevice("ios-device-tenant-a-01");
    assert.equal(oldDeviceLease.active, 0);
    assert.equal(oldDeviceLease.leaseGeneration, 2);
  });

  await t.test("账号停用后进入只读宽限期，禁止写入和新设备绑定", async () => {
    const disabled = await platformForm(`/platform/accounts/${accountA.id}/status`, {
      status: "disabled"
    }, platformCookie);
    assert.equal(disabled.status, 303);

    const read = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert.equal(read.response.status, 200, read.text);
    assert.equal(read.body.access.effectiveStatus, "disabled");
    assert.equal(read.body.access.canWrite, false);
    assert.ok(read.body.access.graceUntil);

    const write = await jsonRequest("/api/v1/workshop", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${tokenA}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ data: workshopFixture({ customer: "停用写入", employee: "甲员工", model: "BLOCKED", date: "2026-10-27" }) })
    });
    assert.equal(write.response.status, 403);
    assert.equal(write.body.code, "read_only");

    const otherDevice = await loginClient("tenant-a", PASSWORD_A, "android", "android-device-tenant-a-02", "另一台平板");
    assert.equal(otherDevice.response.status, 409);

    const forceUnbind = await platformForm(`/platform/accounts/${accountA.id}/devices/ios-device-tenant-a-02/unbind`, {}, platformCookie);
    assert.equal(forceUnbind.status, 303);

    const revoked = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert.equal(revoked.response.status, 401);

    const newDuringGrace = await loginClient("tenant-a", PASSWORD_A, "ios", "ios-device-tenant-a-03", "宽限期新 iPad");
    assert.equal(newDuringGrace.response.status, 403);
    assert.equal(newDuringGrace.body.code, "account_read_only");

    const restored = await platformForm(`/platform/accounts/${accountA.id}/status`, {
      status: "active"
    }, platformCookie);
    assert.equal(restored.status, 303);
  });

  await t.test("账号到期后已绑定设备只读，写入被拒绝且不能换新写入设备", async () => {
    const expiring = application.db.createAccount({
      loginName: "tenant-expiring",
      password: "expiring-account-password-2026",
      displayName: "到期测试车间",
      mustChangePassword: false
    });
    const login = await loginClient("tenant-expiring", "expiring-account-password-2026", "ios", "ios-device-expiring-01", "到期 iPad");
    assert.equal(login.response.status, 200, login.text);
    application.db.updateAccountProfile(expiring.id, {
      displayName: expiring.displayName,
      expiresAt: new Date(Date.now() - 60_000).toISOString()
    });

    const read = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${login.body.token}` }
    });
    assert.equal(read.response.status, 200);
    assert.equal(read.body.access.effectiveStatus, "expired");
    assert.equal(read.body.access.canWrite, false);

    const write = await jsonRequest("/api/v1/workshop", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${login.body.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ data: workshopFixture({ customer: "到期客户", employee: "到期员工", model: "EXPIRED", date: "2026-10-26" }) })
    });
    assert.equal(write.response.status, 403);
    assert.equal(write.body.code, "read_only");

    const another = await loginClient("tenant-expiring", "expiring-account-password-2026", "ios", "ios-device-expiring-02", "另一台到期 iPad");
    assert.equal(another.response.status, 409);
    assert.equal(another.body.code, "writer_device_bound");
  });
  await t.test("平台重置临时密码后旧密码和所有旧会话立即失效", async () => {
    const resetPassword = "reset-temporary-password-2026";
    const reset = await platformForm(`/platform/accounts/${accountA.id}/reset-password`, {
      password: resetPassword
    }, platformCookie);
    assert.equal(reset.status, 303);

    const invalidatedWindows = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${windowsTokenA}` }
    });
    assert.equal(invalidatedWindows.response.status, 401);

    const oldPassword = await loginClient("tenant-a", PASSWORD_A, "ios", "ios-device-tenant-a-04", "重置后 iPad");
    assert.equal(oldPassword.response.status, 401);

    const tempLogin = await loginClient("tenant-a", resetPassword, "ios", "ios-device-tenant-a-04", "重置后 iPad");
    assert.equal(tempLogin.response.status, 200, tempLogin.text);
    assert.equal(tempLogin.body.mustChangePassword, true);
    const mustChange = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${tempLogin.body.token}` }
    });
    assert.equal(mustChange.response.status, 428);

    const changed = await jsonRequest("/api/v1/auth/change-password", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tempLogin.body.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ currentPassword: resetPassword, newPassword: "tenant-a-password-final-2026" })
    });
    assert.equal(changed.response.status, 200, changed.text);

    const read = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${tempLogin.body.token}` }
    });
    assert.equal(read.response.status, 200);
  });

  await t.test("软删除会撤销会话，平台可恢复账号和原数据", async () => {
    const removed = await platformForm(`/platform/accounts/${accountB.id}/delete`, {}, platformCookie);
    assert.equal(removed.status, 303);

    const revoked = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${tokenB}` }
    });
    assert.equal(revoked.response.status, 401);

    const deletedLogin = await loginClient("tenant-b", PASSWORD_B, "ios", "ios-device-tenant-b-01", "乙车间 iPad");
    assert.equal(deletedLogin.response.status, 403);
    assert.equal(deletedLogin.body.code, "account_unavailable");

    const restore = await platformForm(`/platform/accounts/${accountB.id}/restore`, {}, platformCookie);
    assert.equal(restore.status, 303);

    const restoredLogin = await loginClient("tenant-b", PASSWORD_B, "ios", "ios-device-tenant-b-01", "乙车间 iPad");
    assert.equal(restoredLogin.response.status, 200, restoredLogin.text);
    const restoredData = await jsonRequest("/api/v1/workshop", {
      headers: { Authorization: `Bearer ${restoredLogin.body.token}` }
    });
    assert.equal(restoredData.response.status, 200);
    assert.equal(restoredData.body.data.customers[0].name, "乙客户");

    const detail = await fetch(`${baseURL}/platform/accounts/${accountA.id}`, {
      headers: { Cookie: platformCookie },
      redirect: "manual"
    });
    assert.equal(detail.status, 200);
    const detailHtml = await detail.text();
    assert.match(detailHtml, /设备名额/);
    assert.match(detailHtml, /最近审计日志/);
  });

  await t.test("平台可主动永久删除指定快照并保留审计记录", async () => {
    const snapshot = application.snapshots.create({
      accountId: accountA.id,
      triggerType: "scheduled",
      now: new Date("2026-10-31T06:30:00.000Z")
    });
    const absolutePath = application.snapshots.absolutePath(snapshot);
    assert.equal(fs.existsSync(absolutePath), true);

    const detail = await fetch(`${baseURL}/platform/accounts/${accountA.id}`, {
      headers: { Cookie: platformCookie },
      redirect: "manual"
    });
    assert.equal(detail.status, 200);
    const detailHtml = await detail.text();
    assert.match(detailHtml, new RegExp(`/snapshots/${snapshot.id}/delete`));
    assert.match(detailHtml, /删除快照/);

    const deleted = await platformForm(
      `/platform/accounts/${accountA.id}/snapshots/${snapshot.id}/delete`,
      {},
      platformCookie
    );
    assert.equal(deleted.status, 303);
    assert.equal(application.db.getSnapshot(accountA.id, snapshot.id), undefined);
    assert.equal(fs.existsSync(absolutePath), false);
    const audits = application.db.listAuditLogs(accountA.id, 50);
    assert.equal(audits.some((entry) => entry.action === "platform.snapshot_deleted"
      && entry.detail?.snapshotId === snapshot.id), true);
    assert.equal(
      application.snapshots.ensureScheduledSnapshot(accountA.id, new Date("2026-10-31T07:00:00.000Z")),
      null
    );
  });
});
test("每个账号只保留最近20份全量快照", async () => {
  const { LedgerDatabase } = await import("../src/db.js");
  const { SnapshotService, SNAPSHOT_RETENTION } = await import("../src/snapshot.js");

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "workshop-cloud-test-retention-"));
  const db = new LedgerDatabase(path.join(dataDir, "workshop-ledger.sqlite"));
  try {
    const accountA = db.createAccount({
      loginName: "retention-a",
      password: "retention-test-password-a",
      displayName: "保留测试甲",
      mustChangePassword: false
    });
    const accountB = db.createAccount({
      loginName: "retention-b",
      password: "retention-test-password-b",
      displayName: "保留测试乙",
      mustChangePassword: false
    });

    const dataA = workshopFixture({
      customer: "全量客户甲",
      employee: "全量员工甲",
      model: "FULL-A-001",
      date: "2026-09-01"
    });
    dataA.bills.push({
      date: "2026-10-01",
      submittedAt: "2026-10-01T10:30:00.000Z",
      items: [{ customer: "全量客户甲", employee: "全量员工甲", model: "FULL-A-002", quantity: 80, colorCount: 3 }]
    });
    db.replaceWorkshop(accountA.id, dataA);

    const dataB = workshopFixture({
      customer: "独立客户乙",
      employee: "独立员工乙",
      model: "FULL-B-001",
      date: "2026-09-15"
    });
    db.replaceWorkshop(accountB.id, dataB);

    const snapshotDir = path.join(dataDir, "snapshots");
    const snapshots = new SnapshotService({ db, snapshotDir });
    const snapshotsA = [];
    for (let index = 0; index < 25; index += 1) {
      snapshotsA.push(snapshots.create({
        accountId: accountA.id,
        triggerType: "manual",
        now: new Date(Date.UTC(2026, 10, 1, 2, index))
      }));
    }
    const snapshotB = snapshots.create({
      accountId: accountB.id,
      triggerType: "manual",
      now: new Date(Date.UTC(2026, 10, 1, 3, 0))
    });

    assert.equal(SNAPSHOT_RETENTION, 20);
    assert.equal(db.listSnapshots(accountA.id, 50).length, 20);
    assert.equal(db.listSnapshots(accountB.id, 50).length, 1);
    for (const expired of snapshotsA.slice(0, 5)) {
      assert.equal(snapshots.absolutePath(expired) && fs.existsSync(snapshots.absolutePath(expired)), false);
    }
    for (const retained of snapshotsA.slice(5)) {
      assert.equal(fs.existsSync(snapshots.absolutePath(retained)), true);
    }
    assert.equal(fs.existsSync(snapshots.absolutePath(snapshotB)), true);

    const latestPayload = snapshots.readJson(snapshotsA.at(-1));
    assert.deepEqual(latestPayload.data, dataA);
    assert.equal(latestPayload.data.bills.length, 2);
    assert.equal(latestPayload.data.bills[0].items[0].model, "FULL-A-001");
    assert.equal(latestPayload.data.bills[1].items[0].model, "FULL-A-002");
  } finally {
    db.close();
    removeTestDirectory(dataDir);
  }
});

test("旧版单车间数据库和旧快照目录可自动迁移到默认账号", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { LedgerDatabase } = await import("../src/db.js");
  const { hashPassword } = await import("../src/security.js");
  const zlib = await import("node:zlib");

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "workshop-cloud-test-legacy-"));
  const dbPath = path.join(dataDir, "workshop-ledger.sqlite");
  const snapshotDir = path.join(dataDir, "snapshots");
  const oldRelativePath = "2026-10/legacy-snapshot.json.gz";
  const oldAbsolutePath = path.join(snapshotDir, oldRelativePath);
  fs.mkdirSync(path.dirname(oldAbsolutePath), { recursive: true });
  const workshopData = workshopFixture({
    customer: "旧客户",
    employee: "旧员工",
    model: "LEGACY-001",
    date: "2026-10-20"
  });
  const legacyBytes = zlib.gzipSync(Buffer.from(JSON.stringify({
    schemaVersion: 1,
    generatedAt: "2026-10-20T02:00:00.000Z",
    localDate: "2026-10-20",
    revision: 7,
    data: workshopData
  })));
  fs.writeFileSync(oldAbsolutePath, legacyBytes);

  const oldDb = new DatabaseSync(dbPath);
  try {
    oldDb.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        role TEXT NOT NULL,
        client_type TEXT NOT NULL,
        scope TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE workshop_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE TABLE snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trigger_type TEXT NOT NULL,
        local_date TEXT NOT NULL,
        month_folder TEXT NOT NULL,
        file_name TEXT NOT NULL UNIQUE,
        relative_path TEXT NOT NULL UNIQUE,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        revision INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    const now = "2026-10-20T02:00:00.000Z";
    oldDb.prepare("INSERT INTO users(username,password_hash,role,created_at) VALUES (?,?,?,?)")
      .run("legacy-client", hashPassword("legacy-password-2026"), "client", now);
    oldDb.prepare("INSERT INTO users(username,password_hash,role,created_at) VALUES (?,?,?,?)")
      .run("legacy-admin", hashPassword("legacy-admin-password-2026"), "admin", now);
    oldDb.prepare("INSERT INTO workshop_state(id,revision,updated_at,payload_json) VALUES (1,?,?,?)")
      .run(7, now, JSON.stringify(workshopData));
    oldDb.prepare(`INSERT INTO snapshots(
      trigger_type,local_date,month_folder,file_name,relative_path,size_bytes,sha256,revision,created_at
    ) VALUES (?,?,?,?,?,?,?,?,?)`).run(
      "scheduled", "2026-10-20", "2026-10", "legacy-snapshot.json.gz", oldRelativePath,
      legacyBytes.length, crypto.createHash("sha256").update(legacyBytes).digest("hex"), 7, now
    );
  } finally {
    oldDb.close();
  }

  const migrated = new LedgerDatabase(dbPath);
  try {
    const account = migrated.findAccountByLogin("legacy-client");
    assert.ok(account?.id.startsWith("acct_"));
    assert.equal(account.displayName, "legacy-client");
    assert.equal(account.mustChangePassword, 0);
    assert.equal(migrated.findPlatformAdmin("legacy-admin")?.username, "legacy-admin");

    const workshop = migrated.getWorkshop(account.id);
    assert.equal(workshop.revision, 7);
    assert.equal(workshop.data.customers[0].name, "旧客户");

    const snapshots = migrated.listSnapshots(account.id, 10);
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0].relativePath, `tenants/${account.id}/${oldRelativePath}`);

    const migration = migrated.migrateLegacySnapshotFiles(snapshotDir);
    assert.equal(migration.copied, 1);
    const copiedPath = path.join(snapshotDir, snapshots[0].relativePath);
    assert.equal(fs.existsSync(copiedPath), true);
    assert.deepEqual(fs.readFileSync(copiedPath), legacyBytes);
    assert.equal(migrated.migrateLegacySnapshotFiles(snapshotDir).copied, 0);
  } finally {
    migrated.close();
    removeTestDirectory(dataDir);
  }
});