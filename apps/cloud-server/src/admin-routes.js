import fs from "node:fs";
import { createSessionToken, parseCookies, verifyPassword } from "./security.js";
import { readForm, redirect, requestIp, sameOrigin, secureCookie, sendHtml } from "./http-utils.js";
import { filterRecords, recordsToCsv } from "./validate.js";
import { dashboardPage, loginPage, recordsPage } from "./admin.js";

const COOKIE_NAME = "ledger_admin";

function adminSession(request, db) {
  const token = parseCookies(request.headers.cookie)[COOKIE_NAME];
  if (!token) return null;
  const session = db.findSession(token);
  if (!session || session.role !== "admin" || session.scope !== "admin") return null;
  return { ...session, token };
}

function filtersFrom(url) {
  return {
    startDate: url.searchParams.get("startDate") ?? "",
    endDate: url.searchParams.get("endDate") ?? "",
    employee: url.searchParams.get("employee") ?? "",
    customer: url.searchParams.get("customer") ?? "",
    color: url.searchParams.get("color") ?? "",
    model: url.searchParams.get("model") ?? ""
  };
}

export async function handleAdminRoutes({ request, response, url, db, snapshots, config, limiter }) {
  if (!url.pathname.startsWith("/admin")) return false;

  if (request.method === "GET" && url.pathname === "/admin/login") {
    if (adminSession(request, db)) {
      redirect(response, "/admin");
      return true;
    }
    sendHtml(response, 200, loginPage());
    return true;
  }

  if (request.method === "POST" && url.pathname === "/admin/login") {
    if (!sameOrigin(request)) {
      sendHtml(response, 403, loginPage("请求来源无效"));
      return true;
    }
    const form = await readForm(request, 64 * 1024);
    const username = String(form.get("username") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const rateKey = `admin:${requestIp(request)}:${username.toLocaleLowerCase("zh-CN")}`;
    if (!limiter.check(rateKey)) {
      sendHtml(response, 429, loginPage("登录尝试过多，请稍后再试"));
      return true;
    }
    const user = db.findUser(username);
    if (!user || user.role !== "admin" || !verifyPassword(password, user.passwordHash)) {
      limiter.fail(rateKey);
      sendHtml(response, 401, loginPage("管理员账号或密码错误"));
      return true;
    }
    limiter.clear(rateKey);
    const token = createSessionToken();
    const expiresAt = new Date(Date.now() + config.sessionDays * 24 * 60 * 60 * 1000);
    db.createSession({ userId: user.id, role: user.role, clientType: "admin-web", scope: "admin", token, expiresAt });
    const cookie = `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Expires=${expiresAt.toUTCString()}${secureCookie(request)}`;
    redirect(response, "/admin", { "Set-Cookie": cookie });
    return true;
  }

  if (request.method === "GET" && url.pathname === "/admin/logout") {
    const session = adminSession(request, db);
    if (session) db.deleteSession(session.token);
    redirect(response, "/admin/login", {
      "Set-Cookie": `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookie(request)}`
    });
    return true;
  }

  const session = adminSession(request, db);
  if (!session) {
    redirect(response, "/admin/login");
    return true;
  }

  if (request.method === "GET" && url.pathname === "/admin") {
    sendHtml(response, 200, dashboardPage({
      username: session.username,
      workshop: db.getWorkshop(),
      snapshots: db.listSnapshots(10)
    }));
    return true;
  }

  if (request.method === "POST" && url.pathname === "/admin/snapshots/create") {
    if (!sameOrigin(request)) {
      sendHtml(response, 403, loginPage("请求来源无效"));
      return true;
    }
    await readForm(request, 64 * 1024);
    snapshots.create({ triggerType: "manual" });
    redirect(response, "/admin");
    return true;
  }

  const downloadMatch = url.pathname.match(/^\/admin\/snapshots\/(\d+)\/download$/);
  if (request.method === "GET" && downloadMatch) {
    const snapshot = db.getSnapshot(Number(downloadMatch[1]));
    if (!snapshot) {
      sendHtml(response, 404, loginPage("快照不存在"));
      return true;
    }
    const absolutePath = snapshots.absolutePath(snapshot);
    if (!fs.existsSync(absolutePath)) {
      sendHtml(response, 410, loginPage("快照文件已丢失"));
      return true;
    }
    const stat = fs.statSync(absolutePath);
    response.writeHead(200, {
      "Content-Type": "application/gzip",
      "Content-Length": stat.size,
      "Content-Disposition": `attachment; filename="${snapshot.fileName}"`,
      "X-Snapshot-SHA256": snapshot.sha256,
      "Cache-Control": "no-store"
    });
    fs.createReadStream(absolutePath).pipe(response);
    return true;
  }

  if (request.method === "GET" && (url.pathname === "/admin/records" || url.pathname === "/admin/export.csv")) {
    const filters = filtersFrom(url);
    const workshop = db.getWorkshop();
    let records;
    try {
      records = filterRecords(workshop.data, filters);
    } catch (error) {
      sendHtml(response, 400, loginPage(error.message));
      return true;
    }
    if (url.pathname === "/admin/export.csv") {
      const csv = Buffer.from(recordsToCsv(records), "utf8");
      response.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Length": csv.length,
        "Content-Disposition": `attachment; filename="workshop-ledger-${new Date().toISOString().slice(0, 10)}.csv"`,
        "Cache-Control": "no-store"
      });
      response.end(csv);
      return true;
    }
    sendHtml(response, 200, recordsPage({
      username: session.username,
      records,
      filters,
      customers: (workshop.data.customers ?? []).map((entry) => entry.name),
      employees: (workshop.data.employees ?? []).map((entry) => entry.name),
      totalWorkload: records.reduce((sum, row) => sum + row.workload, 0)
    }));
    return true;
  }

  sendHtml(response, 404, loginPage("页面不存在"));
  return true;
}