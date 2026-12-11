import http from "node:http";
import { loadConfig, validateProductionConfig } from "./config.js";
import { LedgerDatabase } from "./db.js";
import { SnapshotService } from "./snapshot.js";
import { LoginRateLimiter } from "./security.js";
import { handleClientApi } from "./client-api.js";
import { handlePlatformRoutes } from "./platform-routes.js";
import { sendJson } from "./http-utils.js";

const API_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Client-Type",
  "Access-Control-Expose-Headers": "Content-Disposition, X-Snapshot-SHA256",
  "Access-Control-Max-Age": "86400"
};

function applyApiCors(response) {
  for (const [name, value] of Object.entries(API_CORS_HEADERS)) {
    response.setHeader(name, value);
  }
}

export function createApplication({ config = loadConfig(), validateConfig = true } = {}) {
  if (validateConfig) validateProductionConfig(config);

  const db = new LedgerDatabase(config.dbPath);
  try {
    db.migrateLegacySnapshotFiles(config.snapshotDir);
    db.upsertPlatformAdminPassword({
      username: config.platformAdminUsername,
      password: config.platformAdminPassword
    });
    if (config.bootstrapAccountUsername && config.bootstrapAccountPassword) {
      db.bootstrapAccount({
        loginName: config.bootstrapAccountUsername,
        password: config.bootstrapAccountPassword,
        displayName: config.bootstrapAccountDisplayName
      });
    }
  } catch (error) {
    db.close();
    throw error;
  }

  const snapshots = new SnapshotService({
    db,
    snapshotDir: config.snapshotDir,
    timezone: config.timezone
  });
  const limiter = new LoginRateLimiter();

  const handler = async (request, response) => {
    let apiRequest = false;
    try {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
      apiRequest = url.pathname.startsWith("/api/");
      if (apiRequest) applyApiCors(response);

      if (apiRequest && request.method === "OPTIONS") {
        response.writeHead(204, { "Cache-Control": "no-store" });
        response.end();
        return;
      }

      if (request.method === "GET" && url.pathname === "/health") {
        sendJson(response, 200, {
          status: "ok",
          service: "workshop-cloud-server",
          version: "0.5.0",
          serverTime: new Date().toISOString()
        });
        return;
      }

      if (await handleClientApi({ request, response, url, db, snapshots, config, limiter })) {
        return;
      }
      if (await handlePlatformRoutes({ request, response, url, db, snapshots, config, limiter })) {
        return;
      }

      if (apiRequest) {
        sendJson(response, 404, { error: "接口不存在", code: "api_not_found" });
      } else {
        sendJson(response, 404, { error: "页面不存在", code: "page_not_found" });
      }
    } catch (error) {
      if (response.headersSent || response.writableEnded) {
        response.destroy();
        return;
      }
      const status = Number(error?.statusCode) || 500;
      if (status >= 500) {
        console.error("[workshop-cloud] request failed", error);
      }
      const payload = {
        error: status >= 500 ? "服务器内部错误" : String(error?.message ?? "请求失败"),
        code: error?.code || (status >= 500 ? "internal_error" : "request_failed")
      };
      if (error?.details !== undefined && status < 500) payload.details = error.details;
      sendJson(response, status, payload);
    }
  };

  const httpServer = http.createServer((request, response) => {
    handler(request, response).catch((error) => {
      console.error("[workshop-cloud] unhandled request error", error);
      if (!response.headersSent) {
        sendJson(response, 500, { error: "服务器内部错误", code: "internal_error" });
      } else {
        response.destroy();
      }
    });
  });

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    if (httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    db.close();
  }

  return { config, db, snapshots, limiter, handler, httpServer, close };
}
