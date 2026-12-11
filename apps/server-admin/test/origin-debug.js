"use strict";
const http = require("node:http");
const { app, BrowserWindow } = require("electron");
app.disableHardwareAcceleration();
const server = http.createServer((req, res) => {
  if (req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end('<!doctype html><form method="post" action="/platform/login"><input name="username"><input name="password"><button>Login</button></form>');
    return;
  }
  let body = "";
  req.on("data", (chunk) => body += chunk);
  req.on("end", () => {
    console.log("HEADERS", JSON.stringify({ host: req.headers.host, origin: req.headers.origin, referer: req.headers.referer, body }));
    res.writeHead(303, { Location: "/platform" });
    res.end();
  });
});
app.whenReady().then(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const win = new BrowserWindow({ show: false, webPreferences: { partition: `persist:origin-debug-${process.pid}`, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  await win.loadURL(`${base}/platform/login`);
  await win.webContents.executeJavaScript(`document.querySelector('[name=username]').value='u';document.querySelector('[name=password]').value='p';document.querySelector('form').requestSubmit();`);
  setTimeout(() => { win.destroy(); server.close(); app.exit(0); }, 1500);
});
