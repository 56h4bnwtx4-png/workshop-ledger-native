"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const test = require("node:test");
const cloud = require("../cloud-client");

const SNAPSHOT_BODY = Buffer.from("snapshot-content");
const SNAPSHOT_SHA256 = crypto.createHash("sha256").update(SNAPSHOT_BODY).digest("hex");

test("windows client ships with the fixed HTTPS server address", () => {
  assert.equal(cloud.DEFAULT_BASE_URL, "https://47-101-39-110.sslip.io");
  assert.equal(cloud.FIXED_BASE_URL, cloud.DEFAULT_BASE_URL);
});

test("windows login sends a stable device identity and preserves server error codes", async () => {
  let received = null;
  const server = await startServer(async (request, response, body) => {
    received = body;
    sendJSON(response, 409, {
      error: "该账号已绑定另一台 Windows 终端",
      code: "windows_device_bound"
    });
  });

  try {
    await assert.rejects(
      cloud.login({
        baseURL: server.baseURL,
        username: "workshop-a",
        password: "temporary-password",
        deviceId: "windows-12345678-1234-1234-1234-123456789012",
        deviceName: "车间 Windows · PC01"
      }),
      (error) => {
        assert.equal(error.code, "windows_device_bound");
        assert.equal(error.status, 409);
        return true;
      }
    );
    assert.deepEqual(received, {
      username: "workshop-a",
      password: "temporary-password",
      clientType: "windows",
      deviceId: "windows-12345678-1234-1234-1234-123456789012",
      deviceName: "车间 Windows · PC01"
    });
  } finally {
    await server.close();
  }
});

test("windows client can change password, read account/workspace, list and download snapshots", async () => {
  const requests = [];
  const server = await startServer(async (request, response, body) => {
    requests.push({ method: request.method, url: request.url, body, auth: request.headers.authorization });
    if (request.url === "/api/v1/auth/change-password") {
      sendJSON(response, 200, {
        ok: true,
        mustChangePassword: false,
        account: accountRecord(),
        access: accessRecord()
      });
      return;
    }
    if (request.url === "/api/v1/account") {
      sendJSON(response, 200, {
        account: accountRecord(),
        device: deviceRecord(),
        scope: "read",
        mustChangePassword: false,
        access: accessRecord()
      });
      return;
    }
    if (request.url === "/api/v1/workshop") {
      sendJSON(response, 200, {
        revision: 12,
        updatedAt: "2026-10-31T01:00:00.000Z",
        serverTime: "2026-10-31T01:00:01.000Z",
        latestSnapshot: snapshotRecord(),
        account: accountRecord(),
        device: deviceRecord(),
        access: accessRecord(),
        data: { schemaVersion: 1, customers: [], employees: [], bills: [] }
      });
      return;
    }
    if (request.url === "/api/v1/snapshots?limit=10") {
      sendJSON(response, 200, { snapshots: [snapshotRecord()] });
      return;
    }
    if (request.url === "/api/v1/snapshots/7/download") {
      response.writeHead(200, {
        "Content-Type": "application/gzip",
        "Content-Disposition": "attachment; filename=\"ledger.json.gz\"",
        "X-Snapshot-SHA256": SNAPSHOT_SHA256
      });
      response.end(SNAPSHOT_BODY);
      return;
    }
    sendJSON(response, 404, { error: "not found", code: "not_found" });
  });

  const token = "test-token";
  try {
    const changed = await cloud.changePassword({
      baseURL: server.baseURL,
      token,
      currentPassword: "temporary-password",
      newPassword: "new-password-123"
    });
    assert.equal(changed.mustChangePassword, false);

    const account = await cloud.fetchAccount({ baseURL: server.baseURL, token });
    assert.equal(account.account.loginName, "workshop-a");

    const workspace = await cloud.fetchWorkspace({ baseURL: server.baseURL, token });
    assert.equal(workspace.revision, 12);
    assert.equal(workspace.access.canWrite, true);
    assert.equal(workspace.data.bills.length, 0);

    const snapshots = await cloud.listSnapshots({ baseURL: server.baseURL, token });
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0].id, 7);

    const downloaded = await cloud.downloadSnapshot({
      baseURL: server.baseURL,
      token,
      snapshot: snapshots[0]
    });
    assert.equal(downloaded.fileName, "ledger.json.gz");
    assert.equal(downloaded.buffer.toString("utf8"), "snapshot-content");
    assert.equal(downloaded.sha256, SNAPSHOT_SHA256);

    assert.ok(requests.every((item) => item.auth === `Bearer ${token}`));
    const passwordRequest = requests.find((item) => item.url === "/api/v1/auth/change-password");
    assert.deepEqual(passwordRequest.body, {
      currentPassword: "temporary-password",
      newPassword: "new-password-123"
    });
  } finally {
    await server.close();
  }
});

test("windows client rejects a snapshot that fails SHA-256 verification", async () => {
  const server = await startServer(async (request, response) => {
    if (request.url === "/api/v1/snapshots/7/download") {
      response.writeHead(200, {
        "Content-Type": "application/gzip",
        "X-Snapshot-SHA256": "0".repeat(64)
      });
      response.end(SNAPSHOT_BODY);
      return;
    }
    sendJSON(response, 404, { error: "not found", code: "not_found" });
  });

  try {
    await assert.rejects(
      cloud.downloadSnapshot({
        baseURL: server.baseURL,
        token: "test-token",
        snapshot: { id: 7, fileName: "ledger.json.gz", sha256: SNAPSHOT_SHA256 }
      }),
      (error) => {
        assert.equal(error.code, "snapshot_checksum_mismatch");
        assert.equal(error.status, 0);
        return true;
      }
    );
  } finally {
    await server.close();
  }
});

function accountRecord() {
  return {
    id: "account-1",
    loginName: "workshop-a",
    displayName: "一号车间",
    status: "active",
    expiresAt: null,
    mustChangePassword: false,
    createdAt: "2026-10-30T00:00:00.000Z",
    updatedAt: "2026-10-30T00:00:00.000Z"
  };
}

function deviceRecord() {
  return {
    id: "windows-12345678-1234-1234-1234-123456789012",
    slot: "windows",
    platform: "windows",
    displayName: "车间 Windows · PC01",
    active: true,
    leaseGeneration: 3,
    boundAt: "2026-10-30T00:00:00.000Z",
    lastSeenAt: "2026-10-31T00:00:00.000Z",
    unboundAt: null
  };
}

function accessRecord() {
  return {
    effectiveStatus: "active",
    canRead: true,
    canWrite: true,
    graceUntil: null
  };
}

function snapshotRecord() {
  return {
    id: 7,
    localDate: "2026-10-31",
    fileName: "ledger.json.gz",
    sizeBytes: 16,
    sha256: SNAPSHOT_SHA256,
    revision: 12,
    triggerType: "scheduled",
    createdAt: "2026-10-31T02:00:00.000Z"
  };
}

function startServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (request, response) => {
      try {
        const body = await readBody(request);
        await handler(request, response, body);
      } catch (error) {
        response.writeHead(500, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: error.message, code: "mock_error" }));
      }
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        baseURL: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(done))
      });
    });
  });
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve(null);
      try {
        resolve(JSON.parse(text));
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

function sendJSON(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}