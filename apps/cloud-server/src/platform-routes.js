import fs from "node:fs";
import { accountAccess, normalizeLoginName, validateNewPassword } from "./accounts.js";
import { createSessionToken, parseCookies, verifyPassword } from "./security.js";
import { readForm, redirect, requestIp, sameOrigin, secureCookie, sendHtml } from "./http-utils.js";
import { filterRecords, recordsToCsv } from "./validate.js";
import { accountPage, accountsPage, loginPage } from "./platform.js";

const COOKIE_NAME = "ledger_platform";

function platformSession(request, db) {
  const token = parseCookies(request.headers.cookie)[COOKIE_NAME];
  if (!token) return null;
  const session = db.findSession(token);
  if (!session || session.subjectType !== "platform" || session.scope !== "admin") return null;
  return { ...session, token };
}

function routeAccountId(pathname, suffix = "") {
  const pattern = suffix
    ? new RegExp(`^/platform/accounts/(acct_[a-f0-9]+)/${suffix}$`)
    : /^\/platform\/accounts\/(acct_[a-f0-9]+)$/;
  return pathname.match(pattern)?.[1] ?? null;
}

function accountEffective(account, config) {
  const access = accountAccess(account, new Date(), config.accountReadGraceDays);
  return { ...account, effectiveStatus: access.effectiveStatus, access };
}

function expiryFromDate(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw Object.assign(new Error("到期日期格式不正确"), { statusCode: 400 });
  }
  const parsed = new Date(`${text}T23:59:59.999+08:00`);
  if (Number.isNaN(parsed.getTime())) {
    throw Object.assign(new Error("到期日期格式不正确"), { statusCode: 400 });
  }
  return parsed.toISOString();
}

function noticeFrom(url) {
  return String(url.searchParams.get("notice") ?? "").slice(0, 200);
}

function adminActor(session) {
  return String(session.platformAdminId);
}

function audit(db, session, accountId, action, detail, request) {
  db.addAuditLog({
    accountId,
    actorType: "platform",
    actorId: adminActor(session),
    action,
    detail,
    ipAddress: requestIp(request)
  });
}

function sendCsv(response, filename, csv) {
  const body = Buffer.from(csv, "utf8");
  response.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Length": body.length,
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "no-store"
  });
  response.end(body);
}

export async function handlePlatformRoutes({ request, response, url, db, snapshots, config, limiter }) {
  if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
    redirect(response, url.pathname.replace(/^\/admin/, "/platform"));
    return true;
  }
  if (!url.pathname.startsWith("/platform")) return false;

  if (request.method === "GET" && url.pathname === "/platform/login") {
    if (platformSession(request, db)) {
      redirect(response, "/platform");
      return true;
    }
    sendHtml(response, 200, loginPage());
    return true;
  }

  if (request.method === "POST" && url.pathname === "/platform/login") {
    if (!sameOrigin(request)) {
      sendHtml(response, 403, loginPage("请求来源无效"));
      return true;
    }
    const form = await readForm(request, 64 * 1024);
    const username = String(form.get("username") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const rateKey = `platform:${requestIp(request)}:${username.toLocaleLowerCase("zh-CN")}`;
    if (!limiter.check(rateKey)) {
      sendHtml(response, 429, loginPage("登录尝试过多，请稍后再试"));
      return true;
    }
    const admin = db.findPlatformAdmin(username);
    if (!admin || !verifyPassword(password, admin.passwordHash)) {
      limiter.fail(rateKey);
      sendHtml(response, 401, loginPage("平台管理员账号或密码错误"));
      return true;
    }
    limiter.clear(rateKey);
    const token = createSessionToken();
    const expiresAt = new Date(Date.now() + config.sessionDays * 24 * 60 * 60 * 1000);
    db.createPlatformSession({ adminId: admin.id, token, expiresAt });
    db.addAuditLog({
      actorType: "platform",
      actorId: String(admin.id),
      action: "platform.login",
      detail: { username: admin.username },
      ipAddress: requestIp(request)
    });
    const cookie = `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Expires=${expiresAt.toUTCString()}${secureCookie(request)}`;
    redirect(response, "/platform", { "Set-Cookie": cookie });
    return true;
  }

  if (request.method === "GET" && url.pathname === "/platform/logout") {
    const session = platformSession(request, db);
    if (session) {
      audit(db, session, null, "platform.logout", {}, request);
      db.deleteSession(session.token);
    }
    redirect(response, "/platform/login", {
      "Set-Cookie": `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookie(request)}`
    });
    return true;
  }
  const session = platformSession(request, db);
  if (!session) {
    redirect(response, "/platform/login");
    return true;
  }

  if (request.method === "GET" && url.pathname === "/platform") {
    const accounts = db.listAccounts().map((account) => accountEffective(account, config));
    sendHtml(response, 200, accountsPage({
      username: session.platformUsername,
      accounts,
      notice: noticeFrom(url)
    }));
    return true;
  }

  if (request.method === "POST" && url.pathname === "/platform/accounts/create") {
    if (!sameOrigin(request)) {
      sendHtml(response, 403, loginPage("请求来源无效"));
      return true;
    }
    const form = await readForm(request, 64 * 1024);
    try {
      const loginName = normalizeLoginName(form.get("loginName"));
      const password = validateNewPassword(form.get("password"));
      const displayName = String(form.get("displayName") ?? "").trim();
      if (!displayName || displayName.length > 80) {
        throw Object.assign(new Error("车间名称需为 1-80 个字符"), { statusCode: 400 });
      }
      const account = db.createAccount({
        loginName,
        password,
        displayName,
        expiresAt: expiryFromDate(form.get("expiresAt")),
        mustChangePassword: true
      });
      audit(db, session, account.id, "platform.account_created", { loginName }, request);
      redirect(response, `/platform/accounts/${encodeURIComponent(account.id)}?notice=${encodeURIComponent("客户账号已创建，请将临时密码安全地交给客户。")}`);
      return true;
    } catch (error) {
      const accounts = db.listAccounts().map((account) => accountEffective(account, config));
      sendHtml(response, Number(error?.statusCode) || 400, accountsPage({
        username: session.platformUsername,
        accounts,
        error: String(error?.message ?? "创建失败")
      }));
      return true;
    }
  }

  const accountId = routeAccountId(url.pathname);
  if (request.method === "GET" && accountId) {
    const account = db.getAccount(accountId);
    if (!account) {
      sendHtml(response, 404, accountsPage({ username: session.platformUsername, accounts: [], error: "客户账号不存在" }));
      return true;
    }
    const access = accountAccess(account, new Date(), config.accountReadGraceDays);
    sendHtml(response, 200, accountPage({
      username: session.platformUsername,
      account,
      access,
      devices: db.listDevices(account.id),
      snapshots: db.listSnapshots(account.id, 10),
      audits: db.listAuditLogs(account.id, 50),
      workshop: db.getWorkshop(account.id),
      notice: noticeFrom(url)
    }));
    return true;
  }
  function sendAccountError(accountIdValue, error) {
    const account = db.getAccount(accountIdValue);
    if (!account) {
      sendHtml(response, 404, accountsPage({ username: session.platformUsername, accounts: [], error: "客户账号不存在" }));
      return;
    }
    sendHtml(response, Number(error?.statusCode) || 400, accountPage({
      username: session.platformUsername,
      account,
      access: accountAccess(account, new Date(), config.accountReadGraceDays),
      devices: db.listDevices(account.id),
      snapshots: db.listSnapshots(account.id, 10),
      audits: db.listAuditLogs(account.id, 50),
      workshop: db.getWorkshop(account.id),
      error: String(error?.message ?? "操作失败")
    }));
  }

  if (request.method === "POST" && !sameOrigin(request)) {
    sendHtml(response, 403, accountsPage({
      username: session.platformUsername,
      accounts: db.listAccounts().map((account) => accountEffective(account, config)),
      error: "请求来源无效"
    }));
    return true;
  }

  let actionAccountId = routeAccountId(url.pathname, "profile");
  if (request.method === "POST" && actionAccountId) {
    const form = await readForm(request, 64 * 1024);
    try {
      const account = db.getAccount(actionAccountId);
      if (!account) throw Object.assign(new Error("客户账号不存在"), { statusCode: 404 });
      const displayName = String(form.get("displayName") ?? "").trim();
      if (!displayName || displayName.length > 80) {
        throw Object.assign(new Error("车间名称需为 1-80 个字符"), { statusCode: 400 });
      }
      db.updateAccountProfile(account.id, {
        displayName,
        expiresAt: expiryFromDate(form.get("expiresAt"))
      });
      audit(db, session, account.id, "platform.account_profile_updated", { displayName }, request);
      redirect(response, `/platform/accounts/${encodeURIComponent(account.id)}?notice=${encodeURIComponent("账号资料已保存。")}`);
      return true;
    } catch (error) {
      sendAccountError(actionAccountId, error);
      return true;
    }
  }

  actionAccountId = routeAccountId(url.pathname, "status");
  if (request.method === "POST" && actionAccountId) {
    const form = await readForm(request, 64 * 1024);
    try {
      const status = String(form.get("status") ?? "");
      if (!["active", "disabled"].includes(status)) {
        throw Object.assign(new Error("账号状态不正确"), { statusCode: 400 });
      }
      const account = db.updateAccountStatus(actionAccountId, status);
      if (!account) throw Object.assign(new Error("客户账号不存在"), { statusCode: 404 });
      audit(db, session, account.id, "platform.account_status_changed", { status }, request);
      redirect(response, `/platform/accounts/${encodeURIComponent(account.id)}?notice=${encodeURIComponent(status === "disabled" ? "账号已停用，进入只读宽限期。" : "账号已启用。")}`);
      return true;
    } catch (error) {
      sendAccountError(actionAccountId, error);
      return true;
    }
  }

  actionAccountId = routeAccountId(url.pathname, "reset-password");
  if (request.method === "POST" && actionAccountId) {
    const form = await readForm(request, 64 * 1024);
    try {
      const password = validateNewPassword(form.get("password"));
      const account = db.getAccount(actionAccountId);
      if (!account) throw Object.assign(new Error("客户账号不存在"), { statusCode: 404 });
      db.resetAccountPassword({ accountId: account.id, password });
      audit(db, session, account.id, "platform.password_reset", {}, request);
      redirect(response, `/platform/accounts/${encodeURIComponent(account.id)}?notice=${encodeURIComponent("临时密码已重置，所有旧会话已失效，客户下次登录必须修改密码。")}`);
      return true;
    } catch (error) {
      sendAccountError(actionAccountId, error);
      return true;
    }
  }

  actionAccountId = routeAccountId(url.pathname, "delete");
  if (request.method === "POST" && actionAccountId) {
    await readForm(request, 64 * 1024);
    try {
      const account = db.softDeleteAccount(actionAccountId);
      audit(db, session, account.id, "platform.account_soft_deleted", {}, request);
      redirect(response, `/platform/accounts/${encodeURIComponent(account.id)}?notice=${encodeURIComponent("账号已软删除，30 天内可由平台恢复。")}`);
      return true;
    } catch (error) {
      sendAccountError(actionAccountId, error);
      return true;
    }
  }

  actionAccountId = routeAccountId(url.pathname, "restore");
  if (request.method === "POST" && actionAccountId) {
    await readForm(request, 64 * 1024);
    try {
      const account = db.restoreAccount(actionAccountId);
      if (!account) throw Object.assign(new Error("客户账号不存在"), { statusCode: 404 });
      audit(db, session, account.id, "platform.account_restored", {}, request);
      redirect(response, `/platform/accounts/${encodeURIComponent(account.id)}?notice=${encodeURIComponent("账号已恢复，原设备绑定仍保持不变。")}`);
      return true;
    } catch (error) {
      sendAccountError(actionAccountId, error);
      return true;
    }
  }
  const deviceMatch = url.pathname.match(/^\/platform\/accounts\/(acct_[a-f0-9]+)\/devices\/([^/]+)\/unbind$/);
  if (request.method === "POST" && deviceMatch) {
    await readForm(request, 64 * 1024);
    try {
      const accountIdValue = deviceMatch[1];
      const deviceId = decodeURIComponent(deviceMatch[2]);
      const device = db.unbindDevice({ accountId: accountIdValue, deviceId });
      audit(db, session, accountIdValue, "platform.device_force_unbound", {
        deviceId,
        slot: device.slot,
        platform: device.platform
      }, request);
      redirect(response, `/platform/accounts/${encodeURIComponent(accountIdValue)}?notice=${encodeURIComponent("设备已紧急解绑，旧设备令牌已立即失效。")}`);
      return true;
    } catch (error) {
      sendAccountError(deviceMatch[1], error);
      return true;
    }
  }

  actionAccountId = routeAccountId(url.pathname, "snapshots/create");
  if (request.method === "POST" && actionAccountId) {
    await readForm(request, 64 * 1024);
    try {
      const account = db.getAccount(actionAccountId);
      if (!account) throw Object.assign(new Error("客户账号不存在"), { statusCode: 404 });
      const snapshot = snapshots.create({ accountId: account.id, triggerType: "manual" });
      audit(db, session, account.id, "platform.snapshot_created", {
        snapshotId: snapshot.id,
        fileName: snapshot.fileName
      }, request);
      redirect(response, `/platform/accounts/${encodeURIComponent(account.id)}?notice=${encodeURIComponent("快照已生成。")}`);
      return true;
    } catch (error) {
      sendAccountError(actionAccountId, error);
      return true;
    }
  }

  const snapshotDeleteMatch = url.pathname.match(/^\/platform\/accounts\/(acct_[a-f0-9]+)\/snapshots\/(\d+)\/delete$/);
  if (request.method === "POST" && snapshotDeleteMatch) {
    await readForm(request, 64 * 1024);
    const accountIdValue = snapshotDeleteMatch[1];
    try {
      const account = db.getAccount(accountIdValue);
      if (!account) throw Object.assign(new Error("客户账号不存在"), { statusCode: 404 });
      const snapshot = snapshots.deleteSnapshot({
        accountId: account.id,
        id: Number(snapshotDeleteMatch[2])
      });
      audit(db, session, account.id, "platform.snapshot_deleted", {
        snapshotId: snapshot.id,
        localDate: snapshot.localDate,
        fileName: snapshot.fileName,
        sizeBytes: snapshot.sizeBytes
      }, request);
      redirect(response, `/platform/accounts/${encodeURIComponent(account.id)}?notice=${encodeURIComponent(`快照 ${snapshot.localDate} 已永久删除。`)}`);
      return true;
    } catch (error) {
      sendAccountError(accountIdValue, error);
      return true;
    }
  }

  const snapshotDownloadMatch = url.pathname.match(/^\/platform\/accounts\/(acct_[a-f0-9]+)\/snapshots\/(\d+)\/download$/);
  if (request.method === "GET" && snapshotDownloadMatch) {
    const accountIdValue = snapshotDownloadMatch[1];
    const snapshot = db.getSnapshot(accountIdValue, Number(snapshotDownloadMatch[2]));
    if (!snapshot) {
      sendHtml(response, 404, accountsPage({ username: session.platformUsername, accounts: [], error: "快照不存在" }));
      return true;
    }
    const absolutePath = snapshots.absolutePath(snapshot);
    if (!fs.existsSync(absolutePath)) {
      sendHtml(response, 410, accountsPage({ username: session.platformUsername, accounts: [], error: "快照文件已丢失" }));
      return true;
    }
    const stat = fs.statSync(absolutePath);
    response.writeHead(200, {
      "Content-Type": "application/gzip",
      "Content-Length": stat.size,
      "Content-Disposition": `attachment; filename="${snapshot.fileName}"`,
      "X-Snapshot-SHA256": snapshot.sha256,
      "Cache-Control": "no-store"
    });
    fs.createReadStream(absolutePath).pipe(response);
    return true;
  }

  actionAccountId = routeAccountId(url.pathname, "export.csv");
  if (request.method === "GET" && actionAccountId) {
    const account = db.getAccount(actionAccountId);
    if (!account) {
      sendHtml(response, 404, accountsPage({ username: session.platformUsername, accounts: [], error: "客户账号不存在" }));
      return true;
    }
    const workshop = db.getWorkshop(account.id);
    const records = filterRecords(workshop.data, {
      startDate: url.searchParams.get("startDate") ?? "",
      endDate: url.searchParams.get("endDate") ?? "",
      employee: url.searchParams.get("employee") ?? "",
      customer: url.searchParams.get("customer") ?? "",
      color: url.searchParams.get("color") ?? "",
      model: url.searchParams.get("model") ?? ""
    });
    const safeName = account.loginName.replace(/[^A-Za-z0-9._-]/g, "_");
    sendCsv(response, `workshop-ledger-${safeName}.csv`, recordsToCsv(records));
    return true;
  }

  sendHtml(response, 404, accountsPage({
    username: session.platformUsername,
    accounts: db.listAccounts().map((account) => accountEffective(account, config)),
    error: "页面不存在"
  }));
  return true;
}