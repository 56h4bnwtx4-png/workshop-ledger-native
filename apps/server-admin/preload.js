"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("serverAdmin", {
  getAppInfo: () => ipcRenderer.invoke("app:info"),
  savePreferences: (preferences) => ipcRenderer.invoke("preferences:save", preferences),
  checkHealth: (serverURL) => ipcRenderer.invoke("server:health", { serverURL }),
  login: (payload) => ipcRenderer.invoke("admin:login", payload),
  checkSession: () => ipcRenderer.invoke("admin:check-session"),
  logout: () => ipcRenderer.invoke("admin:logout"),
  openExternal: (url) => ipcRenderer.invoke("portal:open-external", url),
  openDownloads: () => ipcRenderer.invoke("downloads:open-folder"),
  onPortalNavigated: (callback) => subscribe("portal:navigated", callback),
  onPortalFailed: (callback) => subscribe("portal:failed", callback),
  onPortalCrashed: (callback) => subscribe("portal:crashed", callback),
  onDownloadState: (callback) => subscribe("download:state", callback)
});

function subscribe(channel, callback) {
  if (typeof callback !== "function") return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}
