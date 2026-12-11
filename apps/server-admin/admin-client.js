"use strict";

const FIXED_SERVER_URL = "https://47-101-39-110.sslip.io";
const DEFAULT_SERVER_URL = FIXED_SERVER_URL;
const PLATFORM_LOGIN_PATH = "/platform/login";
const PLATFORM_PATH = "/platform";

class AdminClientError extends Error {
  constructor(message, status = 0, code = "admin_client_error") {
    super(message);
    this.name = "AdminClientError";
    this.status = status;
    this.code = code;
  }
}

function normalizeServerURL(value) {
  const text = String(value || "").trim();
  if (!text) {
    throw new AdminClientError("请输入服务器地址。", 0, "missing_server_url");
  }

  let url;
  try {
    url = new URL(text);
  } catch {
    throw new AdminClientError("服务器地址格式不正确，请填写完整网址。", 0, "invalid_server_url");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new AdminClientError("服务器地址必须使用 http 或 https。", 0, "invalid_server_url");
  }
  if (url.username || url.password) {
    throw new AdminClientError("服务器地址中不能包含账号或密码。", 0, "invalid_server_url");
  }
  if (url.search || url.hash) {
    throw new AdminClientError("服务器地址不能包含查询参数或锚点。", 0, "invalid_server_url");
  }

  const cleanPath = url.pathname.replace(/\/+$/, "");
  if (cleanPath && cleanPath !== PLATFORM_PATH) {
    throw new AdminClientError("请只填写服务器首页地址，例如 https://ledger.example.com。", 0, "invalid_server_url");
  }
  return url.origin;
}

function decodeHtml(value) {
  return String(value || "")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'");
}

function extractHtmlError(html) {
  const match = String(html || "").match(/<div class="error">([\s\S]*?)<\/div>/i);
  if (!match) return "";
  return decodeHtml(match[1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()).slice(0, 300);
}

function withTimeout(fetchImpl, timeoutMs = 15_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1_000, Number(timeoutMs) || 15_000));
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer)
  };
}

async function request(fetchImpl, url, init = {}, timeoutMs = 15_000) {
  if (typeof fetchImpl !== "function") {
    throw new AdminClientError("当前运行环境缺少网络组件。", 0, "fetch_unavailable");
  }
  const timeout = withTimeout(fetchImpl, timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: timeout.signal });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new AdminClientError("连接服务器超时，请检查网络或服务器状态。", 0, "timeout");
    }
    throw new AdminClientError(`无法连接服务器：${error?.message || "网络错误"}`, 0, "network_error");
  } finally {
    timeout.clear();
  }
}

async function checkHealth({ serverURL, fetchImpl, timeoutMs = 10_000 }) {
  const baseURL = normalizeServerURL(serverURL);
  const response = await request(fetchImpl, `${baseURL}/health`, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
    credentials: "include"
  }, timeoutMs);

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || payload?.status !== "ok") {
    throw new AdminClientError(
      payload?.error || `服务器健康检查失败（HTTP ${response.status}）。`,
      response.status,
      "health_failed"
    );
  }
  return {
    serverURL: baseURL,
    status: payload.status,
    service: String(payload.service || "workshop-cloud-server"),
    version: String(payload.version || "未知"),
    serverTime: String(payload.serverTime || ""),
    checkedAt: new Date().toISOString()
  };
}

async function loginPlatform({ serverURL, username, password, fetchImpl, timeoutMs = 20_000 }) {
  const baseURL = normalizeServerURL(serverURL);
  const loginName = String(username || "").trim();
  const loginPassword = String(password || "");
  if (!loginName) throw new AdminClientError("请输入平台管理员账号。", 0, "missing_username");
  if (!loginPassword) throw new AdminClientError("请输入平台管理员密码。", 0, "missing_password");

  const response = await request(fetchImpl, `${baseURL}${PLATFORM_LOGIN_PATH}`, {
    method: "POST",
    headers: {
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      Origin: baseURL,
      Referer: `${baseURL}${PLATFORM_LOGIN_PATH}`
    },
    body: new URLSearchParams({ username: loginName, password: loginPassword }).toString(),
    redirect: "manual",
    cache: "no-store",
    credentials: "include"
  }, timeoutMs);

  const html = await response.text();
  const finalURL = safeResponseURL(response, `${baseURL}${PLATFORM_LOGIN_PATH}`);
  const finalPath = new URL(finalURL).pathname.replace(/\/+$/, "") || "/";
  const location = safeResponseLocation(response, baseURL);
  const redirectedToPlatform = [301, 302, 303, 307, 308].includes(response.status)
    && location.pathname.replace(/\/+$/, "") === PLATFORM_PATH;
  if (!response.ok && !redirectedToPlatform) {
    const message = extractHtmlError(html)
      || (response.status === 429 ? "登录尝试过多，请稍后再试。" : "平台管理员账号或密码错误。");
    throw new AdminClientError(message, response.status || 401, "login_failed");
  }
  if (!redirectedToPlatform && finalPath !== PLATFORM_PATH) {
    throw new AdminClientError("登录后没有进入平台管理页，请检查服务器地址。", 0, "unexpected_login_response");
  }
  const setCookie = redirectedToPlatform ? firstSetCookie(response.headers) : "";
  if (redirectedToPlatform && !setCookie) {
    throw new AdminClientError("服务器登录成功，但没有返回管理会话。", 0, "missing_session_cookie");
  }
  return { serverURL: baseURL, username: loginName, setCookie };
}

async function checkPlatformSession({ serverURL, fetchImpl, timeoutMs = 10_000 }) {
  const baseURL = normalizeServerURL(serverURL);
  const response = await request(fetchImpl, `${baseURL}${PLATFORM_PATH}`, {
    method: "GET",
    headers: { Accept: "text/html" },
    redirect: "follow",
    cache: "no-store",
    credentials: "include"
  }, timeoutMs);
  const finalURL = safeResponseURL(response, `${baseURL}${PLATFORM_PATH}`);
  const finalPath = new URL(finalURL).pathname.replace(/\/+$/, "") || "/";
  const html = await response.text();
  const loginForm = /<form[^>]+action=["']\/platform\/login["']/i.test(html);
  const accountsPage = /邀请新客户|全部客户账号/.test(html);
  return {
    authenticated: response.ok && finalPath === PLATFORM_PATH && accountsPage && !loginForm,
    finalURL,
    status: response.status
  };
}

async function logoutPlatform({ serverURL, fetchImpl, timeoutMs = 10_000 }) {
  const baseURL = normalizeServerURL(serverURL);
  try {
    await request(fetchImpl, `${baseURL}/platform/logout`, {
      method: "GET",
      headers: { Accept: "text/html" },
      redirect: "follow",
      cache: "no-store",
      credentials: "include"
    }, timeoutMs);
  } catch (error) {
    if (!(error instanceof AdminClientError) || error.code !== "network_error") throw error;
  }
  return { ok: true };
}

function safeResponseURL(response, fallback) {
  try {
    return String(response?.url || fallback);
  } catch {
    return fallback;
  }
}

function safeResponseLocation(response, baseURL) {
  try {
    const location = response?.headers?.get?.("location");
    return new URL(location || "/", baseURL);
  } catch {
    return new URL("/", baseURL);
  }
}

function firstSetCookie(headers) {
  try {
    if (typeof headers.getSetCookie === "function") {
      return String(headers.getSetCookie()[0] || "");
    }
    return String(headers.get("set-cookie") || "").split(/,(?=[^;,]+=)/)[0].trim();
  } catch {
    return "";
  }
}

function friendlyError(error) {
  if (error instanceof AdminClientError) return error.message;
  return String(error?.message || "操作失败，请稍后重试。");
}

module.exports = {
  FIXED_SERVER_URL,
  DEFAULT_SERVER_URL,
  AdminClientError,
  normalizeServerURL,
  checkHealth,
  loginPlatform,
  checkPlatformSession,
  logoutPlatform,
  extractHtmlError,
  friendlyError
};







