"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "renderer", "index.html"), "utf8");
const main = fs.readFileSync(path.join(root, "main.js"), "utf8");

test("管理界面包含登录、状态、客户和快照管理入口", () => {
  assert.match(html, /登录服务器后台/);
  assert.match(html, /固定服务器/);
  assert.match(html, /客户账号/);
  assert.match(html, /下载目录/);
  assert.match(html, /退出登录/);
});

test("管理界面不包含默认密码、SSH 私钥或服务器 root 凭据", () => {
  assert.doesNotMatch(html, /root@|BEGIN OPENSSH PRIVATE KEY|PLATFORM_ADMIN_PASSWORD\s*=\s*[^\s<]/i);
  assert.doesNotMatch(main, /BEGIN OPENSSH PRIVATE KEY|PLATFORM_ADMIN_PASSWORD\s*=\s*[^\s<]/i);
  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /nodeIntegration:\s*false/);
  assert.match(main, /sandbox:\s*true/);
});

test("远程页面只能加载当前服务器的平台路径", () => {
  assert.match(main, /const FIXED_SERVER_URL = adminClient\.FIXED_SERVER_URL/);
  assert.match(main, /isAllowedPlatformURL/);
  assert.match(main, /target\.pathname === "\/platform"/);
  assert.match(main, /target\.pathname\.startsWith\("\/platform\/"\)/);
});

