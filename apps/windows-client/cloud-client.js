"use strict";

const crypto = require("node:crypto");

const DEFAULT_BASE_URL = "https://47-101-39-110.sslip.io";
const FIXED_BASE_URL = resolveFixedBaseURL();
const CLIENT_TYPE = "windows";

class CloudClientError extends Error {
  constructor(message, status = 0, code = "cloud_error", details = null) {
    super(message);
    this.name = "CloudClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function normalizeBaseURL(value) {
  const text = String(value || "").trim().replace(/\/+$/, "");
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new CloudClientError("服务器地址格式不正确。", 0, "invalid_url");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new CloudClientError("服务器地址必须使用 http 或 https。", 0, "invalid_url");
  }
  return url.toString().replace(/\/+$/, "");
}

function resolveFixedBaseURL() {
  const testBaseURL = process.env.NODE_ENV === "test"
    ? String(process.env.WORKSHOP_LEDGER_TEST_BASE_URL || "").trim()
    : "";
  return testBaseURL ? normalizeBaseURL(testBaseURL) : DEFAULT_BASE_URL;
}

async function requestJSON(baseURL, pathname, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 20000);
  try {
    const response = await fetch(`${baseURL}${pathname}`, {
      method: options.method || "GET",
      headers: {
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json; charset=utf-8" } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal
    });
    const text = await response.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      const message = payload?.error || payload?.message || `服务器返回 HTTP ${response.status}`;
      throw new CloudClientError(
        message,
        response.status,
        payload?.code || "http_error",
        payload?.details || null
      );
    }
    return payload;
  } catch (error) {
    if (error instanceof CloudClientError) throw error;
    if (error?.name === "AbortError") {
      throw new CloudClientError("连接服务器超时，请检查网络。", 0, "timeout");
    }
    throw new CloudClientError(`无法连接云端服务器：${error?.message || "网络错误"}`, 0, "network_error");
  } finally {
    clearTimeout(timer);
  }
}

async function login({ baseURL, username, password, deviceId, deviceName }) {
  const normalizedURL = normalizeBaseURL(baseURL);
  const normalizedUsername = String(username || "").trim();
  const normalizedDeviceId = String(deviceId || "").trim();
  if (!normalizedUsername) throw new CloudClientError("请输入云端账号。", 400, "missing_username");
  if (!String(password || "")) throw new CloudClientError("请输入云端密码。", 400, "missing_password");
  if (!normalizedDeviceId) throw new CloudClientError("本机设备标识缺失。", 500, "missing_device_id");

  const result = await requestJSON(normalizedURL, "/api/v1/auth/login", {
    method: "POST",
    body: {
      username: normalizedUsername,
      password: String(password),
      clientType: CLIENT_TYPE,
      deviceId: normalizedDeviceId,
      deviceName: String(deviceName || "Windows 电脑")
    }
  });
  if (!result?.token || !result?.account?.id || !result?.device?.id) {
    throw new CloudClientError("服务器未返回完整登录信息。", 0, "invalid_response");
  }
  return { ...result, baseURL: normalizedURL };
}

async function changePassword({ baseURL, token, currentPassword, newPassword }) {
  const result = await requestJSON(normalizeBaseURL(baseURL), "/api/v1/auth/change-password", {
    method: "POST",
    token,
    body: {
      currentPassword: String(currentPassword || ""),
      newPassword: String(newPassword || "")
    }
  });
  if (!result?.account || !result?.access) {
    throw new CloudClientError("修改密码后服务器返回格式不正确。", 0, "invalid_response");
  }
  return result;
}

async function fetchAccount({ baseURL, token }) {
  const result = await requestJSON(normalizeBaseURL(baseURL), "/api/v1/account", { token });
  if (!result?.account || !result?.device || !result?.access) {
    throw new CloudClientError("服务器未返回完整账号信息。", 0, "invalid_response");
  }
  return result;
}

async function logout({ baseURL, token }) {
  if (!baseURL || !token) return { ok: true };
  return requestJSON(normalizeBaseURL(baseURL), "/api/v1/auth/logout", {
    method: "POST",
    token
  });
}

async function unbindDevice({ baseURL, token, deviceId }) {
  const result = await requestJSON(normalizeBaseURL(baseURL), "/api/v1/devices/unbind", {
    method: "POST",
    token,
    body: { deviceId: String(deviceId || "") }
  });
  if (!result?.ok) {
    throw new CloudClientError("服务器没有确认设备解绑。", 0, "invalid_response");
  }
  return result;
}

async function fetchWorkspace({ baseURL, token }) {
  const result = await requestJSON(normalizeBaseURL(baseURL), "/api/v1/workshop", { token });
  if (!result?.data || !Array.isArray(result.data.bills)
    || !Array.isArray(result.data.customers) || !Array.isArray(result.data.employees)) {
    throw new CloudClientError("云端返回的账本数据格式不正确。", 0, "invalid_response");
  }
  return result;
}

async function listSnapshots({ baseURL, token, limit = 10 }) {
  const safeLimit = Math.max(1, Math.min(10, Number.parseInt(limit, 10) || 10));
  const result = await requestJSON(
    normalizeBaseURL(baseURL),
    `/api/v1/snapshots?limit=${safeLimit}`,
    { token }
  );
  return Array.isArray(result?.snapshots) ? result.snapshots : [];
}

async function downloadSnapshot({ baseURL, token, snapshot }) {
  const normalizedURL = normalizeBaseURL(baseURL);
  const id = Number.parseInt(snapshot?.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    throw new CloudClientError("快照编号无效。", 0, "invalid_snapshot");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(`${normalizedURL}/api/v1/snapshots/${id}/download`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal
    });
    if (!response.ok) {
      let message = `快照下载失败，HTTP ${response.status}`;
      let code = "http_error";
      try {
        const payload = await response.json();
        message = payload?.error || payload?.message || message;
        code = payload?.code || code;
      } catch {}
      throw new CloudClientError(message, response.status, code);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const expectedSHA256 = String(
      response.headers.get("x-snapshot-sha256") || snapshot?.sha256 || ""
    ).trim().toLowerCase();
    const actualSHA256 = crypto.createHash("sha256").update(buffer).digest("hex");
    if (!/^[a-f0-9]{64}$/.test(expectedSHA256)) {
      throw new CloudClientError("服务器未提供有效的快照校验值，已拒绝保存。", 0, "snapshot_checksum_missing");
    }
    if (actualSHA256 !== expectedSHA256) {
      throw new CloudClientError("快照完整性校验失败，文件可能已损坏，已拒绝保存。", 0, "snapshot_checksum_mismatch");
    }
    return {
      buffer,
      fileName: safeSnapshotFileName(snapshot?.fileName || `workshop-ledger-snapshot-${id}.json.gz`),
      contentType: response.headers.get("content-type") || "application/octet-stream",
      sha256: actualSHA256
    };
  } catch (error) {
    if (error instanceof CloudClientError) throw error;
    if (error?.name === "AbortError") {
      throw new CloudClientError("快照下载超时，请稍后重试。", 0, "timeout");
    }
    throw new CloudClientError(`快照下载失败：${error?.message || "网络错误"}`, 0, "network_error");
  } finally {
    clearTimeout(timer);
  }
}

function safeSnapshotFileName(value) {
  const name = String(value || "workshop-ledger-snapshot.json.gz").split(/[\\/]/).pop();
  return name.replace(/[<>:"|?*\u0000-\u001f]/g, "-").slice(0, 180)
    || "workshop-ledger-snapshot.json.gz";
}

module.exports = {
  DEFAULT_BASE_URL,
  FIXED_BASE_URL,
  CLIENT_TYPE,
  CloudClientError,
  normalizeBaseURL,
  login,
  changePassword,
  fetchAccount,
  logout,
  unbindDevice,
  fetchWorkspace,
  listSnapshots,
  downloadSnapshot
};