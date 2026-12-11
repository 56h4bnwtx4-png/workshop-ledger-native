export function sendJson(response, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  response.end(body);
}

export function sendHtml(response, status, html) {
  const body = Buffer.from(html, "utf8");
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store"
  });
  response.end(body);
}

export function redirect(response, location, headers = {}) {
  response.writeHead(303, { Location: location, "Cache-Control": "no-store", ...headers });
  response.end();
}

export function readBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    request.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error("请求内容过大"), { statusCode: 413 }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

export async function readJson(request, maxBytes) {
  const buffer = await readBody(request, maxBytes);
  if (buffer.length === 0) return {};
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch {
    throw Object.assign(new Error("JSON 格式不正确"), { statusCode: 400 });
  }
}

export async function readForm(request, maxBytes) {
  const buffer = await readBody(request, maxBytes);
  return new URLSearchParams(buffer.toString("utf8"));
}

export function requestIp(request) {
  return String(request.headers["x-forwarded-for"] ?? request.socket.remoteAddress ?? "unknown").split(",")[0].trim();
}

export function secureCookie(request) {
  return String(request.headers["x-forwarded-proto"] ?? "") === "https" ? "; Secure" : "";
}

export function sameOrigin(request) {
  const origin = String(request.headers.origin ?? "");
  if (!origin) return true;
  try {
    return new URL(origin).host === String(request.headers.host ?? "");
  } catch {
    return false;
  }
}