"use strict";

const { app, BrowserWindow, Menu, dialog, ipcMain, safeStorage, session } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fileURLToPath } = require("node:url");
const cloud = require("./cloud-client");

const APP_TITLE = "段誉的段 · Windows 只读版";
const LEGACY_USER_DATA_FOLDER = "车间计件";
const APP_BASE_URL = cloud.FIXED_BASE_URL;
const SYNC_RETRY_MS = 60_000;

let mainWindow = null;
let configPath = "";
let cachePath = "";
let config = null;
let cache = null;
let auth = null;
let syncPhase = "unconfigured";
let lastError = "";
let syncPromise = null;
let retryTimer = null;

if (process.env.NODE_ENV !== "test") {
  try {
    app.setPath("userData", path.join(app.getPath("appData"), LEGACY_USER_DATA_FOLDER));
  } catch (error) {
    console.error("固定旧版用户数据目录失败：", error);
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

app.whenReady().then(async () => {
  app.setAppUserModelId("com.workshop.ledger.windows");
  configPath = path.join(app.getPath("userData"), "config.json");
  cachePath = path.join(app.getPath("userData"), "readonly-cache.json");
  const storedConfig = readJSON(configPath, defaultConfig());
  const previousBaseURL = String(storedConfig?.baseURL || "").replace(/\/+$/, "");
  const serverChanged = Boolean(previousBaseURL && previousBaseURL !== APP_BASE_URL);
  config = normalizeConfig(storedConfig);
  cache = serverChanged ? null : readJSON(cachePath, null);
  if (serverChanged) clearCache();
  restoreStoredAuth();
  writeJSON(configPath, config);
  registerIPC();
  configureDownloads();
  createWindow();
  scheduleDailySync();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  if (retryTimer) clearInterval(retryTimer);
});

function defaultConfig() {
  return {
    schemaVersion: 3,
    baseURL: APP_BASE_URL,
    username: "",
    displayName: "",
    accountId: "",
    deviceId: createDeviceId(),
    deviceName: defaultDeviceName(),
    tokenEncrypted: "",
    tokenExpiresAt: "",
    mustChangePassword: false
  };
}

function normalizeConfig(value) {
  const source = value && typeof value === "object" ? value : {};
  const sourceBaseURL = String(source.baseURL || "").replace(/\/+$/, "");
  const usesFixedServer = !sourceBaseURL || sourceBaseURL === APP_BASE_URL;
  return {
    schemaVersion: 3,
    baseURL: APP_BASE_URL,
    username: String(source.username || "").trim(),
    displayName: usesFixedServer ? String(source.displayName || "").trim() : "",
    accountId: usesFixedServer ? String(source.accountId || "").trim() : "",
    deviceId: /^[A-Za-z0-9._:-]{12,128}$/.test(String(source.deviceId || ""))
      ? String(source.deviceId)
      : createDeviceId(),
    deviceName: String(source.deviceName || defaultDeviceName()).trim().slice(0, 80),
    tokenEncrypted: usesFixedServer ? String(source.tokenEncrypted || "") : "",
    tokenExpiresAt: usesFixedServer ? String(source.tokenExpiresAt || "") : "",
    mustChangePassword: usesFixedServer && Boolean(source.mustChangePassword)
  };
}

function createDeviceId() {
  return `windows-${crypto.randomUUID()}`;
}

function defaultDeviceName() {
  const host = String(os.hostname() || "Windows").trim().slice(0, 40);
  return `车间 Windows · ${host}`;
}

function createWindow() {
  Menu.setApplicationMenu(null);
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1024,
    minHeight: 720,
    title: APP_TITLE,
    backgroundColor: "#eef1f4",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false
    }
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, targetURL) => {
    if (!isAllowedRendererURL(targetURL)) event.preventDefault();
  });
  mainWindow.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  mainWindow.loadFile(path.join(__dirname, "renderer", "login.html"));
  mainWindow.on("closed", () => { mainWindow = null; });
}

function isAllowedRendererURL(targetURL) {
  try {
    const url = new URL(targetURL);
    if (url.protocol !== "file:") return false;
    const targetPath = path.resolve(fileURLToPath(url));
    const rendererRoot = path.resolve(__dirname, "renderer") + path.sep;
    return targetPath.toLowerCase().startsWith(rendererRoot.toLowerCase());
  } catch {
    return false;
  }
}

function registerIPC() {
  ipcMain.on("cache:get-sync", (event) => {
    const canUseCache = hasUsableCacheForAuth() && !auth?.mustChangePassword;
    event.returnValue = canUseCache ? JSON.parse(JSON.stringify(cache)) : null;
  });

  ipcMain.handle("status:get", () => publicStatus());
  ipcMain.handle("auth:initialize", async () => initializeAuth());
  ipcMain.handle("auth:login", async (_event, payload) => loginAccount(payload));
  ipcMain.handle("auth:change-password", async (_event, payload) => changeAccountPassword(payload));
  ipcMain.handle("auth:logout", async () => logoutAccount());
  ipcMain.handle("auth:unbind", async () => unbindCurrentDevice());
  ipcMain.handle("snapshots:list", async () => snapshotsList());
  ipcMain.handle("snapshot:download", async (event, snapshot) => downloadSnapshot(event, snapshot));
  ipcMain.handle("app:version", () => app.getVersion());
}

async function initializeAuth() {
  if (auth && String(auth.baseURL || "").replace(/\/+$/, "") !== APP_BASE_URL) {
    clearSession({ deleteCache: true });
    syncPhase = "unconfigured";
    lastError = "服务器地址已更新，请重新登录。";
    broadcastStatus({ authenticated: false });
    return publicStatus();
  }
  const token = auth?.token || decryptSecret(config?.tokenEncrypted || "");
  if (!token) {
    auth = null;
    syncPhase = "unconfigured";
    lastError = "";
    broadcastStatus({ authenticated: false });
    return publicStatus();
  }

  if (!auth) {
    if (tokenExpired(config?.tokenExpiresAt)) {
      clearSession({ deleteCache: true });
      syncPhase = "unconfigured";
      lastError = "登录已过期，请重新登录。";
      broadcastStatus({ authenticated: false });
      return publicStatus();
    }
    auth = sessionFromConfig(token);
  }

  try {
    const account = await cloud.fetchAccount({ baseURL: auth.baseURL, token: auth.token });
    applyAccountResponse(account);
    persistAuth();
    if (auth.mustChangePassword) {
      syncPhase = "passwordChangeRequired";
      lastError = "";
      broadcastStatus();
      return publicStatus();
    }
    await runDailySync({ force: false });
    return publicStatus();
  } catch (error) {
    if (isAuthFailure(error)) {
      clearSession({ deleteCache: true });
      syncPhase = "unconfigured";
      lastError = friendlyError(error);
      broadcastStatus({ authenticated: false });
      return publicStatus();
    }
    lastError = friendlyError(error);
    syncPhase = hasUsableCacheForAuth() ? "offline" : "error";
    broadcastStatus();
    return publicStatus();
  }
}

async function loginAccount(payload) {
  try {
    const baseURL = APP_BASE_URL;
    const username = String(payload?.username || "").trim();
    const password = String(payload?.password || "");
    if (!username) throw new Error("请输入登录账号。");
    if (!password) throw new Error("请输入登录密码。");

    const response = await cloud.login({
      baseURL,
      username,
      password,
      deviceId: config.deviceId,
      deviceName: config.deviceName
    });

    if (cache?.accountId && cache.accountId !== response.account.id) {
      clearCache();
    }
    cache = cache?.accountId === response.account.id ? cache : null;

    auth = {
      token: response.token,
      tokenExpiresAt: String(response.expiresAt || ""),
      baseURL: response.baseURL,
      accountId: response.account.id,
      username: response.account.loginName,
      displayName: response.account.displayName,
      accountStatus: response.account.status,
      mustChangePassword: Boolean(response.mustChangePassword),
      access: response.access,
      device: response.device
    };
    persistAuth();
    lastError = "";

    if (auth.mustChangePassword) {
      syncPhase = "passwordChangeRequired";
      broadcastStatus();
      return publicStatus();
    }

    await runDailySync({ force: false });
    return publicStatus();
  } catch (error) {
    lastError = friendlyError(error);
    syncPhase = auth ? "error" : "unconfigured";
    broadcastStatus();
    return publicStatus();
  }
}

async function changeAccountPassword(payload) {
  if (!auth) throw new Error("登录已失效，请重新登录。");
  try {
    const currentPassword = String(payload?.currentPassword || "");
    const newPassword = String(payload?.newPassword || "");
    if (!currentPassword) throw new Error("请输入当前密码。");
    if (newPassword.length < 10) throw new Error("新密码至少需要 10 位。");
    if (currentPassword === newPassword) throw new Error("新密码不能与当前密码相同。");

    const result = await cloud.changePassword({
      baseURL: auth.baseURL,
      token: auth.token,
      currentPassword,
      newPassword
    });
    auth.accountId = result.account.id;
    auth.username = result.account.loginName;
    auth.displayName = result.account.displayName;
    auth.accountStatus = result.account.status;
    auth.mustChangePassword = Boolean(result.mustChangePassword);
    auth.access = result.access;
    persistAuth();
    lastError = "";

    if (auth.mustChangePassword) {
      syncPhase = "passwordChangeRequired";
      broadcastStatus();
      return publicStatus();
    }

    await runDailySync({ force: false });
    return publicStatus();
  } catch (error) {
    lastError = friendlyError(error);
    if (isAuthFailure(error)) {
      clearSession({ deleteCache: true });
      syncPhase = "unconfigured";
    }
    broadcastStatus();
    return publicStatus();
  }
}

async function logoutAccount() {
  const current = auth;
  if (current) {
    try {
      await cloud.logout({ baseURL: current.baseURL, token: current.token });
    } catch {
      // Local logout must still work when the server is offline.
    }
  }
  clearSession({ deleteCache: true });
  syncPhase = "unconfigured";
  lastError = "";
  broadcastStatus({ authenticated: false });
  return publicStatus();
}

async function unbindCurrentDevice() {
  if (!auth?.device?.id) throw new Error("当前设备尚未绑定账号。");
  try {
    await cloud.unbindDevice({
      baseURL: auth.baseURL,
      token: auth.token,
      deviceId: auth.device.id
    });
    clearSession({ deleteCache: true });
    syncPhase = "unconfigured";
    lastError = "";
    broadcastStatus({ authenticated: false });
    return publicStatus();
  } catch (error) {
    lastError = friendlyError(error);
    if (isAuthFailure(error)) {
      clearSession({ deleteCache: true });
      syncPhase = "unconfigured";
    }
    broadcastStatus();
    return publicStatus();
  }
}

function scheduleDailySync() {
  setTimeout(() => { runDailySync({ force: false }); }, 600);
  retryTimer = setInterval(() => {
    runDailySync({ force: false });
  }, SYNC_RETRY_MS);
}

async function runDailySync({ force = false } = {}) {
  if (syncPromise) return syncPromise;

  syncPromise = (async () => {
    if (!auth?.token) {
      syncPhase = "unconfigured";
      lastError = "";
      broadcastStatus({ authenticated: false });
      return publicStatus();
    }
    if (auth.mustChangePassword) {
      syncPhase = "passwordChangeRequired";
      lastError = "";
      broadcastStatus();
      return publicStatus();
    }
    if (tokenExpired(auth.tokenExpiresAt)) {
      clearSession({ deleteCache: true });
      syncPhase = "unconfigured";
      lastError = "登录已过期，请重新登录。";
      broadcastStatus({ authenticated: false });
      return publicStatus();
    }

    const today = localDateKey(new Date());
    if (!force && hasUsableCacheForAuth() && cache.syncedOn === today) {
      syncPhase = "synced";
      lastError = "";
      broadcastStatus();
      return publicStatus();
    }

    syncPhase = "syncing";
    lastError = "";
    broadcastStatus();

    try {
      const workspace = await cloud.fetchWorkspace({ baseURL: auth.baseURL, token: auth.token });
      if (workspace.account && workspace.access) {
        applyAccountResponse({
          account: workspace.account,
          device: workspace.device || auth.device,
          access: workspace.access
        });
      }
      if (auth.mustChangePassword) {
        persistAuth();
        syncPhase = "passwordChangeRequired";
        broadcastStatus();
        return publicStatus();
      }

      const nextCache = {
        schemaVersion: 3,
        accountId: auth.accountId,
        accountName: auth.displayName,
        syncedAt: new Date().toISOString(),
        syncedOn: today,
        revision: workspace.revision,
        snapshot: workspace.latestSnapshot?.fileName || "",
        serverUpdatedAt: workspace.updatedAt || "",
        customers: workspace.data.customers || [],
        employees: workspace.data.employees || [],
        bills: workspace.data.bills || [],
        settlementBatches: workspace.data.settlementBatches || [],
        customerReceipts: workspace.data.customerReceipts || [],
        employeePayments: workspace.data.employeePayments || []
      };
      const changed = !sameWorkspace(cache, nextCache);
      cache = nextCache;
      writeJSON(cachePath, cache);
      persistAuth();
      syncPhase = "synced";
      lastError = "";
      broadcastStatus({ cacheUpdated: changed });
    } catch (error) {
      if (isAuthFailure(error)) {
        clearSession({ deleteCache: true });
        syncPhase = "unconfigured";
        lastError = friendlyError(error);
        broadcastStatus({ authenticated: false });
      } else {
        lastError = friendlyError(error);
        syncPhase = hasUsableCacheForAuth() ? "offline" : "error";
        broadcastStatus();
      }
    }

    return publicStatus();
  })();

  try {
    return await syncPromise;
  } finally {
    syncPromise = null;
  }
}

async function snapshotsList() {
  if (!auth?.token) throw new Error("请先登录账号。");
  try {
    return await cloud.listSnapshots({ baseURL: auth.baseURL, token: auth.token, limit: 10 });
  } catch (error) {
    if (isAuthFailure(error)) {
      clearSession({ deleteCache: true });
      syncPhase = "unconfigured";
      broadcastStatus({ authenticated: false });
    }
    throw new Error(friendlyError(error));
  }
}

async function downloadSnapshot(event, snapshot) {
  if (!auth?.token) throw new Error("请先登录账号。");
  try {
    const downloaded = await cloud.downloadSnapshot({
      baseURL: auth.baseURL,
      token: auth.token,
      snapshot
    });
    const owner = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const defaultPath = path.join(app.getPath("downloads"), downloaded.fileName);
    const result = await dialog.showSaveDialog(owner, {
      title: "保存云端快照",
      defaultPath,
      filters: [
        { name: "云端快照", extensions: ["gz", "json"] },
        { name: "所有文件", extensions: ["*"] }
      ]
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    await fs.promises.writeFile(result.filePath, downloaded.buffer);
    return { canceled: false, filePath: result.filePath };
  } catch (error) {
    if (isAuthFailure(error)) {
      clearSession({ deleteCache: true });
      syncPhase = "unconfigured";
      broadcastStatus({ authenticated: false });
    }
    throw new Error(friendlyError(error));
  }
}

function configureDownloads() {
  session.defaultSession.on("will-download", (_event, item) => {
    const requested = item.getFilename() || "段誉的段导出.csv";
    item.setSavePath(uniqueDownloadPath(requested));
  });
}

function uniqueDownloadPath(fileName) {
  const safeName = String(fileName || "导出.csv").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-");
  const extension = path.extname(safeName);
  const stem = path.basename(safeName, extension);
  let candidate = path.join(app.getPath("downloads"), safeName);
  let index = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(app.getPath("downloads"), `${stem} (${index})${extension}`);
    index += 1;
  }
  return candidate;
}

function publicStatus(extra = {}) {
  const visibleCache = hasUsableCacheForAuth() && !auth?.mustChangePassword ? cache : null;
  return {
    phase: syncPhase,
    lastError,
    authenticated: Boolean(auth?.token),
    mustChangePassword: Boolean(auth?.mustChangePassword),
    readOnly: true,
    savedLogin: {
      baseURL: APP_BASE_URL,
      username: auth?.username || config?.username || ""
    },
    account: auth ? {
      id: auth.accountId,
      username: auth.username,
      displayName: auth.displayName,
      status: auth.accountStatus,
      canRead: Boolean(auth.access?.canRead),
      canWrite: false
    } : null,
    device: auth?.device ? {
      id: auth.device.id,
      slot: auth.device.slot,
      platform: auth.device.platform,
      displayName: auth.device.displayName,
      leaseGeneration: auth.device.leaseGeneration
    } : null,
    cache: visibleCache ? {
      accountId: visibleCache.accountId || "",
      syncedAt: visibleCache.syncedAt || "",
      syncedOn: visibleCache.syncedOn || "",
      revision: visibleCache.revision,
      snapshot: visibleCache.snapshot || "",
      customerCount: Array.isArray(visibleCache.customers) ? visibleCache.customers.length : 0,
      employeeCount: Array.isArray(visibleCache.employees) ? visibleCache.employees.length : 0,
      billCount: Array.isArray(visibleCache.bills) ? visibleCache.bills.length : 0,
      settlementBatchCount: Array.isArray(visibleCache.settlementBatches) ? visibleCache.settlementBatches.length : 0,
      customerReceiptCount: Array.isArray(visibleCache.customerReceipts) ? visibleCache.customerReceipts.length : 0,
      employeePaymentCount: Array.isArray(visibleCache.employeePayments) ? visibleCache.employeePayments.length : 0
    } : null,
    appVersion: app.getVersion(),
    ...extra
  };
}

function broadcastStatus(extra = {}) {
  const status = publicStatus(extra);
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send("cloud:status", status);
  }
}

function restoreStoredAuth() {
  if (String(config?.baseURL || "").replace(/\/+$/, "") !== APP_BASE_URL) {
    auth = null;
    return;
  }
  const token = decryptSecret(config?.tokenEncrypted || "");
  const expired = tokenExpired(config?.tokenExpiresAt);
  if (!token || expired) {
    if (config) {
      config.tokenEncrypted = "";
      config.tokenExpiresAt = "";
      config.mustChangePassword = false;
    }
    if (expired) clearCache();
    return;
  }
  auth = sessionFromConfig(token);
}

function sessionFromConfig(token) {
  return {
    token,
    tokenExpiresAt: String(config.tokenExpiresAt || ""),
    baseURL: APP_BASE_URL,
    accountId: String(config.accountId || ""),
    username: String(config.username || ""),
    displayName: String(config.displayName || config.username || "车间账本"),
    accountStatus: "active",
    mustChangePassword: Boolean(config.mustChangePassword),
    access: { canRead: true, canWrite: false, effectiveStatus: "active", graceUntil: null },
    device: {
      id: String(config.deviceId || ""),
      slot: "windows",
      platform: "windows",
      displayName: String(config.deviceName || defaultDeviceName()),
      leaseGeneration: 0
    }
  };
}

function applyAccountResponse(response) {
  const account = response.account;
  const access = response.access;
  const device = response.device;
  auth.accountId = account.id;
  auth.username = account.loginName;
  auth.displayName = account.displayName;
  auth.accountStatus = account.status;
  auth.mustChangePassword = Boolean(account.mustChangePassword);
  auth.access = access;
  if (device) {
    auth.device = device;
    config.deviceId = device.id;
    config.deviceName = device.displayName;
  }
}

function persistAuth() {
  if (!auth) return;
  auth.baseURL = APP_BASE_URL;
  config.baseURL = APP_BASE_URL;
  config.username = auth.username;
  config.displayName = auth.displayName;
  config.accountId = auth.accountId;
  config.deviceId = auth.device?.id || config.deviceId;
  config.deviceName = auth.device?.displayName || config.deviceName;
  config.tokenExpiresAt = auth.tokenExpiresAt;
  config.mustChangePassword = Boolean(auth.mustChangePassword);
  config.tokenEncrypted = safeStorage.isEncryptionAvailable() ? encryptSecret(auth.token) : "";
  writeJSON(configPath, config);
}

function clearSession({ deleteCache = false } = {}) {
  auth = null;
  config.baseURL = APP_BASE_URL;
  config.tokenEncrypted = "";
  config.tokenExpiresAt = "";
  config.mustChangePassword = false;
  config.accountId = "";
  config.displayName = "";
  writeJSON(configPath, config);
  if (deleteCache) clearCache();
}

function clearCache() {
  cache = null;
  try { fs.unlinkSync(cachePath); } catch {}
}

function hasUsableCacheForAuth() {
  return Boolean(cache && auth?.accountId && cache.accountId === auth.accountId);
}

function tokenExpired(value) {
  if (!value) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp <= Date.now();
}

function isAuthFailure(error) {
  if (!error) return false;
  if (Number(error.status) === 401) return true;
  return [
    "authentication_required",
    "session_invalid",
    "account_missing",
    "account_unavailable",
    "account_read_only_required",
    "device_unbound",
    "device_lease_changed"
  ].includes(String(error.code || ""));
}

function encryptSecret(value) {
  if (!value) return "";
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Windows 凭据加密不可用，无法安全保存登录令牌。");
  }
  return safeStorage.encryptString(value).toString("base64");
}

function decryptSecret(value) {
  if (!value) return "";
  try {
    if (!safeStorage.isEncryptionAvailable()) return "";
    return safeStorage.decryptString(Buffer.from(value, "base64"));
  } catch {
    return "";
  }
}

function friendlyError(error) {
  const code = String(error?.code || "");
  const messages = {
    windows_device_bound: "该账号已绑定另一台 Windows 终端。请先在原电脑退出并解绑，或联系平台管理员紧急解绑。",
    writer_device_bound: "该账号已绑定另一台写入终端，请联系平台管理员处理。",
    credentials_invalid: "账号或密码错误。",
    account_unavailable: "账号已停用或到期，且只读宽限期已结束。",
    account_read_only_required: "账号已停用或到期，当前不能读取数据。",
    password_change_required: "首次登录必须先修改临时密码。",
    password_unchanged: "新密码不能与当前密码相同。",
    login_rate_limited: "登录尝试过多，请稍后再试。",
    https_required: "公网服务器必须使用 HTTPS 地址。",
    timeout: "连接服务器超时，请检查网络。",
    network_error: "无法连接云端服务器，请检查网络。"
  };
  if (messages[code]) return messages[code];
  return String(error?.message || "未知错误")
    .replace(/^Error invoking remote method '[^']+': Error: /, "")
    .trim() || "未知错误";
}

function readJSON(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJSON(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(temporary, filePath);
}

function sameWorkspace(left, right) {
  if (!left || !right) return false;
  return left.accountId === right.accountId
    && left.revision === right.revision
    && JSON.stringify(left.customers) === JSON.stringify(right.customers)
    && JSON.stringify(left.employees) === JSON.stringify(right.employees)
    && JSON.stringify(left.bills) === JSON.stringify(right.bills)
    && JSON.stringify(left.settlementBatches) === JSON.stringify(right.settlementBatches)
    && JSON.stringify(left.customerReceipts) === JSON.stringify(right.customerReceipts)
    && JSON.stringify(left.employeePayments) === JSON.stringify(right.employeePayments);
}

function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
