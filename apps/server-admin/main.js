"use strict";

const { app, BrowserWindow, Menu, ipcMain, session, shell } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL, fileURLToPath } = require("node:url");
const adminClient = require("./admin-client");

const APP_TITLE = "车间记账 · 服务器控制台";
const FIXED_SERVER_URL = adminClient.FIXED_SERVER_URL;
const PARTITION = "persist:workshop-server-admin";
const IS_SMOKE_TEST = process.argv.includes("--smoke-test") || process.env.WORKSHOP_ADMIN_SMOKE === "1";
const SMOKE_DIR = IS_SMOKE_TEST
  ? path.join(os.tmpdir(), `workshop-server-admin-smoke-${process.pid}`)
  : "";

if (SMOKE_DIR) app.setPath("userData", SMOKE_DIR);
app.disableHardwareAcceleration();

let mainWindow = null;
let adminSession = null;
let portalContents = null;
let preferencesPath = "";
let preferences = null;

const hasSingleInstanceLock = IS_SMOKE_TEST || app.requestSingleInstanceLock();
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
  app.setAppUserModelId("com.workshop.ledger.serveradmin");
  preferencesPath = path.join(app.getPath("userData"), "admin-preferences.json");
  preferences = readPreferences();
  adminSession = session.fromPartition(PARTITION, { cache: true });
  hardenSession(adminSession);
  registerIPC();
  configureDownloads();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  if (IS_SMOKE_TEST) {
    runSmokeTest().catch((error) => {
      console.error(`SMOKE_RESULT ${JSON.stringify({ ok: false, error: adminClient.friendlyError(error) })}`);
      app.exit(1);
    });
  }
}).catch((error) => {
  console.error("应用启动失败", error);
  app.exit(1);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" || IS_SMOKE_TEST) app.quit();
});

function defaultPreferences() {
  return {
    schemaVersion: 2,
    serverURL: FIXED_SERVER_URL,
    username: ""
  };
}

function normalizePreferences(value) {
  const source = value && typeof value === "object" ? value : {};
  return {
    schemaVersion: 2,
    serverURL: FIXED_SERVER_URL,
    username: String(source.username || "").trim().slice(0, 100)
  };
}

function readPreferences() {
  try {
    return normalizePreferences(JSON.parse(fs.readFileSync(preferencesPath, "utf8")));
  } catch {
    return defaultPreferences();
  }
}

function savePreferences(next) {
  preferences = normalizePreferences({ ...preferences, ...next });
  fs.mkdirSync(path.dirname(preferencesPath), { recursive: true });
  const temporaryPath = `${preferencesPath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(preferences, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temporaryPath, preferencesPath);
  return preferences;
}

function hardenSession(targetSession) {
  targetSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  targetSession.setPermissionCheckHandler(() => false);
  targetSession.webRequest.onBeforeSendHeaders((details, callback) => {
    try {
      const target = new URL(details.url);
      if (details.method === "POST" && target.pathname === "/platform/login"
          && ["http:", "https:"].includes(target.protocol)) {
        details.requestHeaders.Origin = target.origin;
        details.requestHeaders.Referer = `${target.origin}/platform/login`;
      }
    } catch {}
    callback({ requestHeaders: details.requestHeaders });
  });
}

function createWindow() {
  Menu.setApplicationMenu(null);
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1040,
    minHeight: 700,
    title: APP_TITLE,
    backgroundColor: "#eef1f4",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      devTools: IS_SMOKE_TEST
    }
  });

  if (!IS_SMOKE_TEST) mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, targetURL) => {
    if (!isAllowedLocalURL(targetURL)) event.preventDefault();
  });

  mainWindow.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    const initialBlank = params.src === "about:blank";
    if ((!initialBlank && !isAllowedPlatformURL(params.src, FIXED_SERVER_URL)) || params.partition !== PARTITION) {
      event.preventDefault();
      return;
    }
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.allowRunningInsecureContent = false;
  });

  mainWindow.webContents.on("did-attach-webview", (_event, contents) => {
    portalContents = contents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event, targetURL) => {
      if (!isAllowedPlatformURL(targetURL, FIXED_SERVER_URL)) event.preventDefault();
    });
    contents.on("will-redirect", (event, targetURL) => {
      if (!isAllowedPlatformURL(targetURL, FIXED_SERVER_URL)) event.preventDefault();
    });
    contents.on("did-navigate", (_navigationEvent, targetURL) => {
      sendToRenderer("portal:navigated", { url: targetURL });
    });
    contents.on("did-navigate-in-page", (_navigationEvent, targetURL) => {
      sendToRenderer("portal:navigated", { url: targetURL });
    });
    contents.on("did-finish-load", () => {
      contents.insertCSS(`
        body > header { display:none !important; }
        main { padding-top: 24px !important; }
      `).catch(() => {});
    });
    contents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      sendToRenderer("portal:failed", {
        errorCode,
        errorDescription: String(errorDescription || "页面加载失败"),
        url: validatedURL
      });
    });
    contents.on("render-process-gone", (_event, details) => {
      sendToRenderer("portal:crashed", { reason: String(details?.reason || "unknown") });
    });
  });

  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));
  mainWindow.on("closed", () => {
    mainWindow = null;
    portalContents = null;
  });
}

function isAllowedLocalURL(targetURL) {
  try {
    const url = new URL(targetURL);
    if (url.protocol !== "file:") return false;
    const rendererRoot = path.resolve(__dirname, "renderer") + path.sep;
    const targetPath = path.resolve(fileURLToPath(url));
    return targetPath.toLowerCase().startsWith(rendererRoot.toLowerCase());
  } catch {
    return false;
  }
}

function isAllowedPlatformURL(targetURL, serverURL) {
  try {
    const target = new URL(targetURL);
    const base = new URL(adminClient.normalizeServerURL(serverURL));
    if (target.origin !== base.origin) return false;
    return target.pathname === "/platform" || target.pathname.startsWith("/platform/");
  } catch {
    return false;
  }
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function registerIPC() {
  ipcMain.handle("app:info", () => ({
    version: app.getVersion(),
    defaultServerURL: FIXED_SERVER_URL,
    preferences,
    downloadsPath: downloadDirectory()
  }));

  ipcMain.handle("preferences:save", (_event, next) => savePreferences(next || {}));

  ipcMain.handle("server:health", async () => adminClient.checkHealth({
    serverURL: FIXED_SERVER_URL,
    fetchImpl: adminSession.fetch.bind(adminSession)
  }));

  ipcMain.handle("admin:login", async (_event, payload) => {
    await adminSession.clearStorageData({
      storages: ["cookies", "localstorage", "serviceworkers", "cachestorage"]
    }).catch(() => {});
    await removePlatformCookie(FIXED_SERVER_URL);
    const result = await loginAdminSession({
      serverURL: FIXED_SERVER_URL,
      username: payload?.username,
      password: payload?.password
    });
    if (!IS_SMOKE_TEST) savePreferences({ username: result.username });
    return { serverURL: FIXED_SERVER_URL, username: result.username };
  });

  ipcMain.handle("admin:check-session", async () => adminClient.checkPlatformSession({
    serverURL: FIXED_SERVER_URL,
    fetchImpl: adminSession.fetch.bind(adminSession)
  }));

  ipcMain.handle("admin:logout", async () => {
    const serverURL = FIXED_SERVER_URL;
    let error = "";
    try {
      await logoutAdminSession(serverURL);
    } catch (logoutError) {
      error = adminClient.friendlyError(logoutError);
    }
    await removePlatformCookie(serverURL);
    await adminSession.clearStorageData({
      origin: serverURL,
      storages: ["cookies", "localstorage", "serviceworkers", "cachestorage"]
    }).catch(() => {});
    return { ok: true, warning: error };
  });

  ipcMain.handle("portal:open-external", async (_event, targetURL) => {
    const current = String(targetURL || portalContents?.getURL?.() || `${FIXED_SERVER_URL}/platform`);
    if (!isAllowedPlatformURL(current, FIXED_SERVER_URL)) {
      throw new Error("只能打开当前服务器平台页面。");
    }
    await shell.openExternal(current);
    return { ok: true };
  });

  ipcMain.handle("downloads:open-folder", async () => {
    const folder = downloadDirectory();
    fs.mkdirSync(folder, { recursive: true });
    const error = await shell.openPath(folder);
    if (error) throw new Error(error);
    return { ok: true, folder };
  });
}

async function removePlatformCookie(serverURL) {
  try {
    await adminSession.cookies.remove(serverURL, "ledger_platform");
  } catch {}
}

async function loginAdminSession({ serverURL, username, password }) {
  const loginName = String(username || "").trim();
  const loginPassword = String(password || "");
  if (!loginName) throw new Error("请输入平台管理员账号。");
  if (!loginPassword) throw new Error("请输入平台管理员密码。");

  const loginWindow = new BrowserWindow({
    width: 920,
    height: 760,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      session: adminSession,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      devTools: false
    }
  });
  loginWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  try {
    await loginWindow.loadURL(`${serverURL}/platform/login`);
    const loginWait = waitForPortalLogin(loginWindow, serverURL, 30_000);
    try {
      await loginWindow.webContents.executeJavaScript(`
        (() => {
          const form = document.querySelector('form[action="/platform/login"]');
          if (!form) throw new Error("服务器登录页面格式不正确。");
          form.querySelector('input[name="username"]').value = ${JSON.stringify(loginName)};
          form.querySelector('input[name="password"]').value = ${JSON.stringify(loginPassword)};
          form.requestSubmit();
        })();
      `, true);
    } catch (error) {
      loginWait.catch(() => {});
      throw error;
    }
    await loginWait;
    return { serverURL, username: loginName };
  } finally {
    if (!loginWindow.isDestroyed()) loginWindow.destroy();
  }
}

async function logoutAdminSession(serverURL) {
  const logoutWindow = new BrowserWindow({
    width: 800,
    height: 620,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      session: adminSession,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      devTools: false
    }
  });
  logoutWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  try {
    await logoutWindow.loadURL(`${serverURL}/platform/logout`);
    const pathname = new URL(logoutWindow.webContents.getURL()).pathname.replace(/\/+$/, "");
    if (pathname !== "/platform/login") {
      throw new Error("服务器没有确认退出登录。");
    }
  } finally {
    if (!logoutWindow.isDestroyed()) logoutWindow.destroy();
  }
}

function waitForPortalLogin(loginWindow, serverURL, timeoutMs) {
  return new Promise((resolve, reject) => {
    let finished = false;
    let checking = false;
    const timer = setTimeout(() => finish(new Error("登录服务器超时，请检查网络后重试。")), timeoutMs);

    function finish(error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    }

    async function check() {
      if (finished || checking || loginWindow.isDestroyed()) return;
      checking = true;
      try {
        const currentURL = loginWindow.webContents.getURL();
        const pathname = new URL(currentURL).pathname.replace(/\/+$/, "");
        if (pathname === "/platform") {
          finish();
          return;
        }
        const message = await loginWindow.webContents.executeJavaScript(
          "document.querySelector('.error')?.textContent?.trim() || ''",
          true
        ).catch(() => "");
        if (message) finish(new Error(String(message).slice(0, 300)));
      } catch (error) {
        finish(error);
      } finally {
        checking = false;
      }
    }

    loginWindow.webContents.on("did-finish-load", () => setTimeout(check, 150));
    loginWindow.webContents.on("did-navigate", () => setTimeout(check, 150));
    loginWindow.webContents.on("did-fail-load", (_event, code, description, validatedURL, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      finish(new Error(`服务器登录页加载失败：${description}（${code}）`));
    });
  });
}

function configureDownloads() {
  adminSession.on("will-download", (_event, item) => {
    const requested = safeFileName(item.getFilename() || "车间记账导出.csv");
    const target = uniqueDownloadPath(requested);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    item.setSavePath(target);

    sendToRenderer("download:state", {
      phase: "started",
      fileName: path.basename(target)
    });
    item.once("done", (_downloadEvent, state) => {
      sendToRenderer("download:state", {
        phase: "completed",
        state,
        fileName: path.basename(target),
        filePath: target,
        success: state === "completed"
      });
    });
  });
}

function downloadDirectory() {
  return path.join(app.getPath("downloads"), "车间记账服务器下载");
}

function safeFileName(value) {
  const base = String(value || "下载文件").split(/[\\/]/).pop();
  return base.replace(/[<>:"|?*\u0000-\u001f]/g, "-").slice(0, 180) || "下载文件";
}

function uniqueDownloadPath(fileName) {
  const folder = downloadDirectory();
  const parsed = path.parse(safeFileName(fileName));
  let candidate = path.join(folder, `${parsed.name}${parsed.ext}`);
  let index = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(folder, `${parsed.name}-${index}${parsed.ext}`);
    index += 1;
  }
  return candidate;
}

async function runSmokeTest() {
  const result = {
    windowLoaded: false,
    bridgeAvailable: false,
    health: null,
    authenticated: false
  };

  await waitForWindowLoad(mainWindow);
  result.windowLoaded = true;
  result.bridgeAvailable = await mainWindow.webContents.executeJavaScript(
    "Boolean(window.serverAdmin && document.querySelector('#loginView'))",
    true
  );

  const serverURL = FIXED_SERVER_URL;
  result.health = await adminClient.checkHealth({
    serverURL,
    fetchImpl: adminSession.fetch.bind(adminSession)
  });

  if (process.env.WORKSHOP_ADMIN_SMOKE_LOGIN === "1") {
    const username = process.env.WORKSHOP_ADMIN_SMOKE_USERNAME || "";
    const password = process.env.WORKSHOP_ADMIN_SMOKE_PASSWORD || "";
    await adminSession.clearStorageData({ storages: ["cookies", "localstorage", "serviceworkers", "cachestorage"] });
    await mainWindow.webContents.executeJavaScript(`
      document.getElementById("username").value = ${JSON.stringify(username)};
      document.getElementById("password").value = ${JSON.stringify(password)};
      document.getElementById("loginForm").requestSubmit();
    `, true);

    await waitFor(async () => mainWindow.webContents.executeJavaScript(
      "document.getElementById('portalView').hidden === false",
      true
    ), 30_000, "管理界面没有进入后台页面。");

    await waitFor(() => {
      if (!portalContents || portalContents.isLoading()) return false;
      try {
        const pathname = new URL(portalContents.getURL()).pathname.replace(/\/+$/, "");
        return pathname === "/platform";
      } catch {
        return false;
      }
    }, 30_000, "后台管理网页没有加载完成。");

    const portalURL = portalContents.getURL();
    const portalPath = new URL(portalURL).pathname.replace(/\/+$/, "");
    result.authenticated = portalPath === "/platform";
    result.portalFeatures = await portalContents.executeJavaScript(`
      ({
        accountsPage: document.body.innerText.includes("邀请新客户")
          && document.body.innerText.includes("全部客户账号"),
        accountLinks: Array.from(document.querySelectorAll('a[href^="/platform/accounts/"]'))
          .map((link) => link.getAttribute("href")),
        hasManagementButtons: document.querySelectorAll("button, .button").length > 0
      })
    `, true);

    const firstAccountPath = result.portalFeatures.accountLinks?.[0];
    if (firstAccountPath) {
      await portalContents.loadURL(`${serverURL}${firstAccountPath}`);
      await waitFor(() => !portalContents.isLoading(), 15_000, "客户详情页没有加载完成。");
      result.accountDetailFeatures = await portalContents.executeJavaScript(`
        ({
          deviceManagement: document.body.innerText.includes("设备名额"),
          resetPassword: document.body.innerText.includes("重置临时密码"),
          csvExport: document.body.innerText.includes("导出全部 CSV"),
          manualSnapshot: document.body.innerText.includes("立即生成快照"),
          deleteSnapshot: document.body.innerText.includes("删除快照")
        })
      `, true);
    }

    if (process.env.WORKSHOP_ADMIN_SMOKE_SCREENSHOT) {
      mainWindow.showInactive();
      await new Promise((resolve) => setTimeout(resolve, 1200));
      result.portalLoadingHidden = await mainWindow.webContents.executeJavaScript(
        "document.getElementById('portalLoading').hidden",
        true
      );
      const image = await mainWindow.capturePage();
      await fs.promises.writeFile(process.env.WORKSHOP_ADMIN_SMOKE_SCREENSHOT, image.toPNG());
      result.screenshot = process.env.WORKSHOP_ADMIN_SMOKE_SCREENSHOT;
    }

    await logoutAdminSession(serverURL);
    await removePlatformCookie(serverURL);
    await adminSession.clearStorageData({ storages: ["cookies", "localstorage", "serviceworkers", "cachestorage"] });
    if (!result.authenticated) {
      const message = await mainWindow.webContents.executeJavaScript(
        "document.getElementById('loginMessage').textContent",
        true
      );
      throw new Error(message || "管理员登录成功后，后台管理网页未打开。");
    }
    const expiredSession = await adminClient.checkPlatformSession({
      serverURL,
      fetchImpl: adminSession.fetch.bind(adminSession)
    });
    result.logoutVerified = expiredSession.authenticated === false;
    if (!result.logoutVerified) throw new Error("退出登录后管理会话仍然有效。");
  }

  if (process.env.WORKSHOP_ADMIN_SMOKE_SCREENSHOT && !result.screenshot) {
    mainWindow.showInactive();
    await new Promise((resolve) => setTimeout(resolve, 800));
    const image = await mainWindow.capturePage();
    await fs.promises.writeFile(process.env.WORKSHOP_ADMIN_SMOKE_SCREENSHOT, image.toPNG());
    result.screenshot = process.env.WORKSHOP_ADMIN_SMOKE_SCREENSHOT;
  }
  if (!result.bridgeAvailable) throw new Error("本地界面桥接未加载。");
  console.log(`SMOKE_RESULT ${JSON.stringify({ ok: true, ...result })}`);
  if (SMOKE_DIR) await fs.promises.rm(SMOKE_DIR, { recursive: true, force: true }).catch(() => {});
  app.exit(0);
}

function waitForWindowLoad(win) {
  return new Promise((resolve, reject) => {
    if (win.webContents.isLoadingMainFrame()) {
      win.webContents.once("did-finish-load", resolve);
      win.webContents.once("did-fail-load", (_event, code, description) => {
        reject(new Error(`界面加载失败：${description} (${code})`));
      });
      return;
    }
    resolve();
  });
}


async function waitFor(predicate, timeoutMs, errorMessage) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await predicate()) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(errorMessage);
}












