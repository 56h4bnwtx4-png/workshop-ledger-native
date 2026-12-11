"use strict";

const api = window.serverAdmin;
const state = {
  appInfo: null,
  serverURL: "",
  username: "",
  health: null,
  healthTimer: null,
  loginBusy: false,
  portalVisible: false
};

const el = {
  loginView: document.getElementById("loginView"),
  portalView: document.getElementById("portalView"),
  loginForm: document.getElementById("loginForm"),
  username: document.getElementById("username"),
  password: document.getElementById("password"),
  loginButton: document.getElementById("loginButton"),
  loginMessage: document.getElementById("loginMessage"),
  togglePasswordButton: document.getElementById("togglePasswordButton"),
  connectionServer: document.getElementById("connectionServer"),
  connectionStatus: document.getElementById("connectionStatus"),
  versionText: document.getElementById("versionText"),
  serverLabel: document.getElementById("serverLabel"),
  portalStatus: document.getElementById("portalStatus"),
  portalWebview: document.getElementById("portalWebview"),
  portalLoading: document.getElementById("portalLoading"),
  portalError: document.getElementById("portalError"),
  portalErrorText: document.getElementById("portalErrorText"),
  accountsButton: document.getElementById("accountsButton"),
  refreshButton: document.getElementById("refreshButton"),
  downloadsButton: document.getElementById("downloadsButton"),
  externalButton: document.getElementById("externalButton"),
  logoutButton: document.getElementById("logoutButton"),
  retryButton: document.getElementById("retryButton"),
  reloginButton: document.getElementById("reloginButton"),
  toast: document.getElementById("toast"),
  toastTitle: document.getElementById("toastTitle"),
  toastText: document.getElementById("toastText"),
  toastAction: document.getElementById("toastAction"),
  toastClose: document.getElementById("toastClose")
};

let toastTimer = null;

initialize().catch((error) => {
  showLoginMessage(cleanError(error), true);
});

async function initialize() {
  bindEvents();
  state.appInfo = await api.getAppInfo();
  const preferences = state.appInfo.preferences || {};
  state.serverURL = state.appInfo.defaultServerURL;
  state.username = preferences.username || "";
  el.username.value = state.username;
  el.versionText.textContent = `Windows 管理端 v${state.appInfo.version} · 下载目录：${state.appInfo.downloadsPath}`;
  updateServerCaptions();
  await checkHealth(state.serverURL, { quiet: true });

  try {
    const session = await api.checkSession();
    if (session?.authenticated) {
      showPortal({ skipNavigate: false });
      return;
    }
  } catch {}
  showLogin();
}

function bindEvents() {
  el.loginForm.addEventListener("submit", handleLogin);
  el.togglePasswordButton.addEventListener("click", togglePassword);
  el.accountsButton.addEventListener("click", () => loadPortalPage("/platform"));
  el.refreshButton.addEventListener("click", reloadPortal);
  el.downloadsButton.addEventListener("click", openDownloads);
  el.externalButton.addEventListener("click", openInBrowser);
  el.logoutButton.addEventListener("click", logout);
  el.retryButton.addEventListener("click", reloadPortal);
  el.reloginButton.addEventListener("click", forceRelogin);
  el.toastClose.addEventListener("click", hideToast);
  el.toastAction.addEventListener("click", openDownloads);

  el.portalWebview.addEventListener("did-start-loading", () => {
    el.portalError.hidden = true;
    el.portalLoading.hidden = false;
  });
  el.portalWebview.addEventListener("did-stop-loading", handlePortalStopped);
  el.portalWebview.addEventListener("did-fail-load", (event) => {
    if (!event.isMainFrame || event.errorCode === -3) return;
    showPortalError(`${event.errorDescription || "页面加载失败"}（${event.errorCode}）`);
  });
  el.portalWebview.addEventListener("dom-ready", () => {
    el.portalLoading.hidden = true;
  });

  api.onPortalFailed((payload) => {
    showPortalError(payload?.errorDescription || "服务器页面加载失败");
  });
  api.onPortalCrashed(() => {
    showPortalError("后台页面进程异常退出，请重新加载。");
  });
  api.onPortalNavigated(({ url }) => {
    if (!url) return;
    try {
      const parsed = new URL(url);
      el.serverLabel.textContent = `${parsed.hostname} · 安全连接`;
    } catch {}
  });
  api.onDownloadState(handleDownloadState);
}

async function handleLogin(event) {
  event.preventDefault();
  if (state.loginBusy) return;
  hideLoginMessage();
  const username = el.username.value.trim();
  const password = el.password.value;
  if (!username || !password) {
    showLoginMessage("请填写管理员账号和密码。", true);
    return;
  }

  setLoginBusy(true);
  try {
    await checkHealth(state.serverURL, { quiet: true, throwOnError: true });
    showLoginMessage("服务器在线，正在验证管理员账号…", false);
    const result = await api.login({ username, password });
    state.serverURL = result.serverURL;
    state.username = result.username;
    el.password.value = "";
    await checkHealth(state.serverURL, { quiet: true });
    showPortal({ skipNavigate: false });
    showToast("登录成功", "已进入服务器后台，可直接管理客户账号与快照。");
  } catch (error) {
    showLoginMessage(cleanError(error), true);
  } finally {
    setLoginBusy(false);
  }
}

async function checkHealth(serverURL, { quiet = false, throwOnError = false } = {}) {
  if (!quiet) setStatus("checking");
  try {
    const health = await api.checkHealth(serverURL);
    state.health = health;
    state.serverURL = health.serverURL;
    setStatus("online");
    if (quiet) {
      el.connectionServer.textContent = `${new URL(health.serverURL).hostname} · v${health.version}`;
    }
    return health;
  } catch (error) {
    state.health = null;
    setStatus("offline");
    if (throwOnError) throw error;
    if (!quiet) showLoginMessage(cleanError(error), true);
    return null;
  }
}

function setStatus(mode) {
  for (const node of [el.connectionStatus, el.portalStatus]) {
    node.className = `status-pill ${mode}`;
    const label = mode === "online" ? "服务器在线" : mode === "offline" ? "连接异常" : "检查中";
    node.querySelector("span").textContent = label;
    node.title = state.health?.checkedAt ? `最后检查：${formatServerTime(state.health.checkedAt)}` : "";
  }
}

function updateServerCaptions() {
  try {
    el.connectionServer.textContent = new URL(state.serverURL).hostname;
  } catch {
    el.connectionServer.textContent = state.serverURL || "固定服务器";
  }
}

function showLogin(message = "", isError = false) {
  state.portalVisible = false;
  el.portalView.hidden = true;
  el.loginView.hidden = false;
  el.password.value = "";
  if (message) showLoginMessage(message, isError);
  setTimeout(() => el.username.focus(), 0);
}

function showPortal({ skipNavigate = false } = {}) {
  state.portalVisible = true;
  el.loginView.hidden = true;
  el.portalView.hidden = false;
  const url = new URL(state.serverURL);
  el.serverLabel.textContent = `${url.hostname} · 安全连接`;
  if (!skipNavigate) loadPortalPage("/platform");
  checkHealth(state.serverURL, { quiet: true });
  window.clearInterval(state.healthTimer);
  state.healthTimer = window.setInterval(() => {
    if (state.portalVisible) checkHealth(state.serverURL, { quiet: true });
  }, 30_000);
}

function loadPortalPage(pathname) {
  if (!state.portalVisible) return;
  el.portalError.hidden = true;
  el.portalLoading.hidden = false;
  el.portalWebview.loadURL(`${state.serverURL}${pathname}`).catch((error) => {
    showPortalError(cleanError(error));
  });
}

function reloadPortal() {
  el.portalError.hidden = true;
  el.portalLoading.hidden = false;
  el.portalWebview.reload();
}

async function handlePortalStopped() {
  el.portalLoading.hidden = true;
  let currentURL = "";
  try {
    currentURL = el.portalWebview.getURL();
  } catch {}
  if (currentURL && /\/platform\/login\/?$/.test(new URL(currentURL).pathname)) {
    try {
      const session = await api.checkSession();
      if (!session?.authenticated) {
        showLogin("登录会话已失效，请重新登录服务器后台。", true);
        return;
      }
    } catch {}
  }
  if (state.portalVisible) checkHealth(state.serverURL, { quiet: true });
}

function showPortalError(message) {
  el.portalLoading.hidden = true;
  el.portalError.hidden = false;
  el.portalErrorText.textContent = String(message || "请检查网络或服务器状态。");
  setStatus("offline");
}

async function openInBrowser() {
  try {
    const currentURL = el.portalWebview.getURL() || `${state.serverURL}/platform`;
    await api.openExternal(currentURL);
  } catch (error) {
    showToast("无法打开浏览器", cleanError(error));
  }
}

async function openDownloads() {
  try {
    await api.openDownloads();
  } catch (error) {
    showToast("无法打开下载目录", cleanError(error));
  }
}

async function logout() {
  el.logoutButton.disabled = true;
  try {
    const result = await api.logout();
    window.clearInterval(state.healthTimer);
    state.portalVisible = false;
    try { el.portalWebview.loadURL("about:blank"); } catch {}
    el.portalView.hidden = true;
    el.loginView.hidden = false;
    el.password.value = "";
    showLoginMessage(result?.warning ? `已退出，但服务器通知失败：${result.warning}` : "已安全退出服务器后台。", Boolean(result?.warning));
  } catch (error) {
    showToast("退出失败", cleanError(error));
  } finally {
    el.logoutButton.disabled = false;
  }
}

async function forceRelogin() {
  await api.logout().catch(() => {});
  showLogin("请重新登录服务器后台。");
}

function togglePassword() {
  const visible = el.password.type === "text";
  el.password.type = visible ? "password" : "text";
  el.togglePasswordButton.textContent = visible ? "显示" : "隐藏";
  el.togglePasswordButton.setAttribute("aria-label", visible ? "显示密码" : "隐藏密码");
  el.password.focus();
}

function setLoginBusy(busy) {
  state.loginBusy = busy;
  el.loginButton.disabled = busy;
  el.loginButton.textContent = busy ? "正在登录…" : "登录控制台";
}

function showLoginMessage(message, isError) {
  el.loginMessage.textContent = String(message || "");
  el.loginMessage.className = `message ${isError ? "error" : "info"}`;
}

function hideLoginMessage() {
  el.loginMessage.textContent = "";
  el.loginMessage.className = "message";
}

function handleDownloadState(payload) {
  if (!payload) return;
  if (payload.phase === "started") {
    showToast("正在下载", payload.fileName || "服务器文件");
    return;
  }
  if (payload.phase === "completed" && payload.success) {
    showToast("下载完成", `${payload.fileName} · ${state.appInfo.downloadsPath}`, true);
  } else if (payload.phase === "completed") {
    showToast("下载未完成", `${payload.fileName || "文件"}：${payload.state || "未知状态"}`);
  }
}

function showToast(title, text, showAction = false) {
  window.clearTimeout(toastTimer);
  el.toastTitle.textContent = title;
  el.toastText.textContent = text;
  el.toastAction.hidden = !showAction;
  el.toast.hidden = false;
  toastTimer = window.setTimeout(hideToast, showAction ? 12_000 : 7_000);
}

function hideToast() {
  window.clearTimeout(toastTimer);
  el.toast.hidden = true;
}

function cleanError(error) {
  return String(error?.message || error || "操作失败，请稍后重试。")
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    .replace(/^(AdminClientError|Error):\s*/i, "")
    .slice(0, 600);
}

function formatServerTime(value) {
  if (!value) return "时间未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("zh-CN", { hour12: false });
}
