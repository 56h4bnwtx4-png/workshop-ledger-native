"use strict";

const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

test("登录页使用内置服务器地址且不提供服务器地址输入框", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "renderer", "index.html"), "utf8");
  assert.doesNotMatch(html, /id=["']serverURL["']/);
  assert.doesNotMatch(html, /name=["']serverURL["']/);
  assert.match(html, /固定服务器/);
});
