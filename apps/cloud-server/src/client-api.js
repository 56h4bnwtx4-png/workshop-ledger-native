import fs from "node:fs";
import { accountAccess, normalizeDeviceId, normalizeDeviceName, slotForPlatform, validateNewPassword } from "./accounts.js";
import { bearerToken, createSessionToken, verifyPassword } from "./security.js";
import { readJson, requestIp, sendJson } from "./http-utils.js";
import { validateWorkshopData } from "./validate.js";

function snapshotView(snapshot) {
  if (!snapshot) return null;
  return {
    id: snapshot.id,
    localDate: snapshot.localDate,
    fileName: snapshot.fileName,
    sizeBytes: snapshot.sizeBytes,
    sha256: snapshot.sha256,
    revision: snapshot.revision,
    triggerType: snapshot.triggerType,
    createdAt: snapshot.createdAt
  };
}

function accountView(account) {
  return {
    id: account.id,
    loginName: account.loginName,
    displayName: account.displayName,
    status: account.status,
    expiresAt: account.expiresAt,
    mustChangePassword: Boolean(account.mustChangePassword),
    createdAt: account.createdAt,
    updatedAt: account.updatedAt
  };
}

function accessView(account, config, now = new Date()) {
  return accountAccess(account, now, config.accountReadGraceDays);
}

function deviceView(device) {
  if (!device) return null;
  return {
    id: device.id,
    slot: device.slot,
    platform: device.platform,
    displayName: device.displayName,
    active: Boolean(device.active),
    leaseGeneration: device.leaseGeneration,
    boundAt: device.boundAt,
    lastSeenAt: device.lastSeenAt,
    unboundAt: device.unboundAt
  };
}

function apiError(status, message, code, details) {
  const error = new Error(message);
  error.statusCode = status;
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function authenticate({ request, db, config, requireWrite = false, allowPasswordChange = false }) {
  const token = bearerToken(request);
  if (!token) throw apiError(401, "未登录或登录已失效", "authentication_required");
  const session = db.findSession(token);
  if (!session || session.subjectType !== "account" || !session.accountId || !session.deviceId) {
    throw apiError(401, "未登录或登录已失效", "session_invalid");
  }
  const account = db.getAccount(session.accountId);
  if (!account) throw apiError(401, "账号不存在", "account_missing");
  const access = accessView(account, config);
  if (!access.canRead) {
    throw apiError(
      403,
      access.effectiveStatus === "deleted" ? "账号已删除" : "账号已到期或停用，且只读宽限期已结束",
      "account_read_only_required"
    );
  }
  if (account.mustChangePassword && !allowPasswordChange) {
    throw apiError(428, "首次登录必须先修改临时密码", "password_change_required");
  }
  if (requireWrite) {
    const canWrite = session.scope === "write" && session.platform !== "windows" && access.canWrite;
    if (!canWrite) {
      throw apiError(403, "当前终端只有读取权限，不能上传数据", "read_only");
    }
  }
  db.touchDevice(session.deviceId);
  return { token, session, account, access };
}

export async function handleClientApi({ request, response, url, db, snapshots, config, limiter }) {
  if (!url.pathname.startsWith("/api/v1/")) return false;

  if (request.method === "POST" && url.pathname === "/api/v1/auth/login") {
    const body = await readJson(request, config.maxBodyBytes);
    const username = String(body.username ?? "").trim();
    const password = String(body.password ?? "");
    const clientType = String(body.clientType ?? "").trim().toLowerCase();
    const rateKey = `client:${requestIp(request)}:${username.toLocaleLowerCase("zh-CN")}`;
    if (!limiter.check(rateKey)) {
      throw apiError(429, "登录尝试过多，请稍后再试", "login_rate_limited");
    }
    const slot = slotForPlatform(clientType);
    if (!slot) throw apiError(400, "clientType 只支持 ios、android 或 windows", "client_type_invalid");
    const deviceId = normalizeDeviceId(body.deviceId);
    const deviceName = normalizeDeviceName(body.deviceName, clientType);
    const account = db.findAccountByLogin(username);
    if (!account || !verifyPassword(password, account.passwordHash)) {
      limiter.fail(rateKey);
      throw apiError(401, "账号或密码错误", "credentials_invalid");
    }
    limiter.clear(rateKey);
    const access = accessView(account, config);
    if (!access.canRead) {
      throw apiError(
        403,
        access.effectiveStatus === "deleted" ? "账号已删除" : "账号已到期或停用，且只读宽限期已结束",
        "account_unavailable"
      );
    }

    const device = db.bindDevice({
      accountId: account.id,
      deviceId,
      slot,
      platform: clientType,
      displayName: deviceName,
      allowNew: access.canWrite
    });
    const scope = slot === "writer" && access.canWrite ? "write" : "read";
    const token = createSessionToken();
    const expiresAt = new Date(Date.now() + config.sessionDays * 24 * 60 * 60 * 1000);
    db.createAccountSession({
      accountId: account.id,
      deviceId: device.id,
      platform: clientType,
      scope,
      token,
      expiresAt,
      leaseGeneration: device.leaseGeneration
    });
    db.addAuditLog({
      accountId: account.id,
      actorType: "account",
      actorId: account.id,
      action: "auth.login",
      detail: { platform: clientType, deviceId: device.id, deviceName: device.displayName },
      ipAddress: requestIp(request)
    });
    sendJson(response, 200, {
      token,
      tokenType: "Bearer",
      expiresAt: expiresAt.toISOString(),
      username: account.loginName,
      clientType,
      scope,
      mustChangePassword: Boolean(account.mustChangePassword),
      account: accountView(account),
      device: deviceView(device),
      access
    });
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/v1/auth/logout") {
    const token = bearerToken(request);
    const session = token ? db.findSession(token) : null;
    if (token) db.deleteSession(token);
    if (session?.accountId) {
      db.addAuditLog({
        accountId: session.accountId,
        actorType: "account",
        actorId: session.accountId,
        action: "auth.logout",
        detail: { deviceId: session.deviceId },
        ipAddress: requestIp(request)
      });
    }
    sendJson(response, 200, { ok: true });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/v1/auth/change-password") {
    const auth = authenticate({ request, db, config, allowPasswordChange: true });
    const body = await readJson(request, config.maxBodyBytes);
    const newPassword = validateNewPassword(body.newPassword);
    if (String(body.currentPassword ?? "") === newPassword) {
      throw apiError(400, "新密码不能与当前密码相同", "password_unchanged");
    }
    db.changeAccountPassword({
      accountId: auth.account.id,
      currentPassword: String(body.currentPassword ?? ""),
      newPassword
    });
    db.deleteSessionsForAccount(auth.account.id, { exceptToken: auth.token });
    db.addAuditLog({
      accountId: auth.account.id,
      actorType: "account",
      actorId: auth.account.id,
      action: "account.password_changed",
      detail: { deviceId: auth.session.deviceId },
      ipAddress: requestIp(request)
    });
    const updated = db.getAccount(auth.account.id);
    sendJson(response, 200, {
      ok: true,
      mustChangePassword: false,
      account: accountView(updated),
      access: accessView(updated, config)
    });
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/v1/account") {
    const auth = authenticate({ request, db, config, allowPasswordChange: true });
    const device = db.getDevice(auth.session.deviceId);
    sendJson(response, 200, {
      account: accountView(auth.account),
      device: deviceView(device),
      scope: auth.session.scope,
      mustChangePassword: Boolean(auth.account.mustChangePassword),
      access: auth.access
    });
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/v1/devices") {
    const auth = authenticate({ request, db, config, allowPasswordChange: true });
    const devices = db.listDevices(auth.account.id, { activeOnly: true }).map((device) => ({
      ...deviceView(device),
      current: device.id === auth.session.deviceId
    }));
    sendJson(response, 200, { devices });
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/v1/devices/unbind") {
    const auth = authenticate({ request, db, config, allowPasswordChange: true });
    const body = await readJson(request, config.maxBodyBytes);
    const deviceId = normalizeDeviceId(body.deviceId);
    const device = db.unbindDevice({ accountId: auth.account.id, deviceId });
    db.addAuditLog({
      accountId: auth.account.id,
      actorType: "account",
      actorId: auth.account.id,
      action: "device.unbound",
      detail: { deviceId, slot: device.slot, platform: device.platform },
      ipAddress: requestIp(request)
    });
    sendJson(response, 200, { ok: true, device: deviceView(device) });
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/v1/workshop") {
    const auth = authenticate({ request, db, config });
    const workshop = db.getWorkshop(auth.account.id);
    sendJson(response, 200, {
      revision: workshop.revision,
      updatedAt: workshop.updatedAt,
      serverTime: new Date().toISOString(),
      latestSnapshot: snapshotView(db.latestSnapshot(auth.account.id)),
      data: workshop.data,
      account: accountView(auth.account),
      device: deviceView(db.getDevice(auth.session.deviceId)),
      session: { clientType: auth.session.platform, scope: auth.session.scope },
      access: auth.access
    });
    return true;
  }

  if (request.method === "PUT" && url.pathname === "/api/v1/workshop") {
    const auth = authenticate({ request, db, config, requireWrite: true });
    const body = await readJson(request, config.maxBodyBytes);
    let data;
    try {
      data = validateWorkshopData(body.data);
    } catch (error) {
      throw apiError(400, error.message, "workshop_data_invalid");
    }
    const saved = db.replaceWorkshop(auth.account.id, data);
    db.addAuditLog({
      accountId: auth.account.id,
      actorType: "account",
      actorId: auth.account.id,
      action: "workshop.uploaded",
      detail: { revision: saved.revision, deviceId: auth.session.deviceId },
      ipAddress: requestIp(request)
    });
    sendJson(response, 200, {
      ok: true,
      revision: saved.revision,
      updatedAt: saved.updatedAt,
      latestSnapshot: snapshotView(db.latestSnapshot(auth.account.id))
    });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/api/v1/snapshots") {
    const auth = authenticate({ request, db, config });
    const limit = Math.max(1, Math.min(10, Number(url.searchParams.get("limit") ?? 10) || 10));
    sendJson(response, 200, {
      snapshots: db.listSnapshots(auth.account.id, limit).map(snapshotView)
    });
    return true;
  }

  const jsonMatch = url.pathname.match(/^\/api\/v1\/snapshots\/(\d+)\/json$/);
  if (request.method === "GET" && jsonMatch) {
    const auth = authenticate({ request, db, config });
    const snapshot = db.getSnapshot(auth.account.id, Number(jsonMatch[1]));
    if (!snapshot) throw apiError(404, "快照不存在", "snapshot_not_found");
    const payload = snapshots.readJson(snapshot);
    sendJson(response, 200, payload, { "X-Snapshot-SHA256": snapshot.sha256 });
    return true;
  }

  const downloadMatch = url.pathname.match(/^\/api\/v1\/snapshots\/(\d+)\/download$/);
  if (request.method === "GET" && downloadMatch) {
    const auth = authenticate({ request, db, config });
    const snapshot = db.getSnapshot(auth.account.id, Number(downloadMatch[1]));
    if (!snapshot) throw apiError(404, "快照不存在", "snapshot_not_found");
    const absolutePath = snapshots.absolutePath(snapshot);
    if (!fs.existsSync(absolutePath)) {
      throw apiError(410, "快照文件已丢失", "snapshot_file_missing");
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

  throw apiError(404, "接口不存在", "api_not_found");
}