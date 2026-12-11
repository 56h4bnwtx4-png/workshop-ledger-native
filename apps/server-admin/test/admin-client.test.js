"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_SERVER_URL,
  AdminClientError,
  normalizeServerURL,
  checkHealth,
  loginPlatform,
  checkPlatformSession,
  extractHtmlError
} = require("../admin-client");

function response({ status = 200, url = "", body = "", json = null, ok, headers = {} } = {}) {
  const normalizedHeaders = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])
  );
  return {
    status,
    ok: ok ?? (status >= 200 && status < 300),
    url,
    headers: {
      get(name) { return normalizedHeaders[String(name).toLowerCase()] ?? null; }
    },
    async text() { return body; },
    async json() {
      if (json === null) throw new Error("not json");
      return json;
    }
  };
}

test("默认服务器地址为正式测试地址", () => {
  assert.equal(DEFAULT_SERVER_URL, "https://47-101-39-110.sslip.io");
  assert.equal(normalizeServerURL("https://47-101-39-110.sslip.io/platform/"), DEFAULT_SERVER_URL);
});

test("服务器地址会去掉末尾斜杠并拒绝异常地址", () => {
  assert.equal(normalizeServerURL(" https://example.com/// "), "https://example.com");
  assert.throws(() => normalizeServerURL("ftp://example.com"), AdminClientError);
  assert.throws(() => normalizeServerURL("https://example.com/other"), AdminClientError);
  assert.throws(() => normalizeServerURL("https://user:pass@example.com"), AdminClientError);
  assert.throws(() => normalizeServerURL(""), AdminClientError);
});

test("健康检查返回服务版本", async () => {
  let requestedURL = "";
  const health = await checkHealth({
    serverURL: "https://example.com",
    fetchImpl: async (url) => {
      requestedURL = url;
      return response({
        url,
        json: {
          status: "ok",
          service: "workshop-cloud-server",
          version: "0.2.0",
          serverTime: "2026-10-31T10:00:00.000Z"
        }
      });
    }
  });
  assert.equal(requestedURL, "https://example.com/health");
  assert.equal(health.version, "0.2.0");
  assert.equal(health.status, "ok");
});

test("平台管理员登录会提交表单并确认进入后台", async () => {
  let request = null;
  const result = await loginPlatform({
    serverURL: "https://example.com",
    username: " platform-admin ",
    password: "test-password-123",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response({ url: "https://example.com/platform", body: "<html>platform</html>" });
    }
  });
  assert.equal(result.username, "platform-admin");
  assert.equal(request.url, "https://example.com/platform/login");
  assert.equal(request.options.method, "POST");
  assert.match(request.options.body, /username=platform-admin/);
  assert.equal(request.options.headers.Origin, "https://example.com");
});

test("平台登录 303 跳转时会提取 HttpOnly 管理会话", async () => {
  const result = await loginPlatform({
    serverURL: "https://example.com",
    username: "admin",
    password: "test-password-123",
    fetchImpl: async () => response({
      status: 303,
      url: "https://example.com/platform/login",
      headers: {
        location: "/platform",
        "set-cookie": "ledger_platform=test-token; Path=/; HttpOnly; SameSite=Strict; Secure"
      }
    })
  });
  assert.equal(result.setCookie.includes("ledger_platform=test-token"), true);
});

test("错误密码会返回可读的登录错误", async () => {
  await assert.rejects(
    loginPlatform({
      serverURL: "https://example.com",
      username: "admin",
      password: "wrong",
      fetchImpl: async () => response({
        status: 401,
        url: "https://example.com/platform/login",
        body: '<div class="error">平台管理员账号或密码错误</div>'
      })
    }),
    (error) => error instanceof AdminClientError
      && error.code === "login_failed"
      && /账号或密码错误/.test(error.message)
  );
});

test("登录失效会通过最终跳转地址识别", async () => {
  const result = await checkPlatformSession({
    serverURL: "https://example.com",
    fetchImpl: async () => response({
      url: "https://example.com/platform/login",
      body: '<form action="/platform/login"></form>'
    })
  });
  assert.equal(result.authenticated, false);
});

test("只有包含客户管理内容的后台页才视为有效会话", async () => {
  const result = await checkPlatformSession({
    serverURL: "https://example.com",
    fetchImpl: async () => response({
      url: "https://example.com/platform",
      body: "<h1>客户账号</h1><h2>邀请新客户</h2><h2>全部客户账号</h2>"
    })
  });
  assert.equal(result.authenticated, true);
});

test("HTML 错误内容会被转义并清理", () => {
  assert.equal(
    extractHtmlError('<div class="error"><strong>错误</strong> &amp; 重试</div>'),
    "错误 & 重试"
  );
});


