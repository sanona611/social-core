import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { AdminMonitoringApi, type AppId } from "@social-core/core";
import { createAdminAuthRateLimiter } from "./admin-auth-rate-limiter.js";

type SocialRuntime = {
  admin: { monitoring: ConstructorParameters<typeof AdminMonitoringApi>[0] };
  audit: ConstructorParameters<typeof AdminMonitoringApi>[1];
};

const equalSecret = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

const unauthorized = (response: ServerResponse): void => {
  response.writeHead(401, {
    "WWW-Authenticate": 'Basic realm="Social Core Admin", charset="UTF-8"',
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify({ error: "UNAUTHENTICATED" }));
};

const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  response.end(JSON.stringify(body));
};

export async function startAdminConsole(input: {
  social: SocialRuntime;
  appId: AppId;
}): Promise<Server | null> {
  if (process.env.ADMIN_CONSOLE_ENABLED !== "true") return null;

  const username = process.env.ADMIN_CONSOLE_USERNAME?.trim() ?? "";
  const password = process.env.ADMIN_CONSOLE_PASSWORD ?? "";
  if (!username || Buffer.byteLength(password, "utf8") < 32) {
    throw new Error("Admin console requires ADMIN_CONSOLE_USERNAME and a 32+ byte ADMIN_CONSOLE_PASSWORD.");
  }

  const host = process.env.ADMIN_CONSOLE_HOST?.trim() || "127.0.0.1";
  const port = Number(process.env.ADMIN_CONSOLE_PORT || "8787");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("ADMIN_CONSOLE_PORT must be an integer between 1 and 65535.");
  }

  const api = new AdminMonitoringApi(
    input.social.admin.monitoring,
    input.social.audit,
    async (request) => {
      const header = (request.hostRequest as IncomingMessage).headers.authorization;
      if (!header?.startsWith("Basic ")) return null;
      let decoded: string;
      try { decoded = Buffer.from(header.slice(6), "base64").toString("utf8"); }
      catch { return null; }
      const separator = decoded.indexOf(":");
      if (separator < 1) return null;
      const suppliedUser = decoded.slice(0, separator);
      const suppliedPassword = decoded.slice(separator + 1);
      if (!equalSecret(suppliedUser, username) || !equalSecret(suppliedPassword, password)) return null;
      return { id: "basic:" + username, appIds: [input.appId] };
    },
  );

  const staticRoot = resolve(process.env.ADMIN_CONSOLE_DIR || resolve(process.cwd(), "../../admin-console"));
  const assets: Record<string, { file: string; type: string }> = {
    "/": { file: "index.html", type: "text/html; charset=utf-8" },
    "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
    "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
    "/i18n.js": { file: "i18n.js", type: "text/javascript; charset=utf-8" },
    "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
  };

  const authLimiter = createAdminAuthRateLimiter();
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const clientKey = request.socket.remoteAddress || "unknown";
    if (authLimiter.isBlocked(clientKey)) {
      response.writeHead(429, { "Retry-After": "300", "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: "TOO_MANY_AUTH_ATTEMPTS" }));
      return;
    }
    const url = new URL(request.url || "/", "http://localhost");
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith("Basic ")) {
      authLimiter.recordFailure(clientKey);
      unauthorized(response);
      return;
    }

    // Let the same credential verifier protect both static assets and API routes.
    let credentials = "";
    try { credentials = Buffer.from(authHeader.slice(6), "base64").toString("utf8"); }
    catch { authLimiter.recordFailure(clientKey); unauthorized(response); return; }
    const split = credentials.indexOf(":");
    if (split < 1 || !equalSecret(credentials.slice(0, split), username) ||
        !equalSecret(credentials.slice(split + 1), password)) {
      authLimiter.recordFailure(clientKey);
      unauthorized(response);
      return;
    }

    authLimiter.reset(clientKey);

    if (url.pathname.startsWith("/admin/apps/")) {
      const query: Record<string, string> = {};
      url.searchParams.forEach((value, key) => { query[key] = value; });
      const result = await api.handle({
        method: request.method || "GET",
        path: url.pathname,
        query,
        correlationId: randomUUID(),
        hostRequest: request,
      });
      sendJson(response, result.status, result.body);
      return;
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      sendJson(response, 405, { error: "METHOD_NOT_ALLOWED" });
      return;
    }
    const asset = assets[url.pathname];
    if (!asset) {
      sendJson(response, 404, { error: "NOT_FOUND" });
      return;
    }
    try {
      const content = await readFile(resolve(staticRoot, asset.file));
      response.writeHead(200, {
        "Content-Type": asset.type,
        "Content-Length": content.byteLength,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
      response.end(request.method === "HEAD" ? undefined : content);
    } catch {
      sendJson(response, 503, { error: "ADMIN_CONSOLE_ASSETS_UNAVAILABLE" });
    }
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 100;

  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolveListen();
    });
  });
  console.log(`Social Core admin console listening on http://${host}:${port}`);
  return server;
}
