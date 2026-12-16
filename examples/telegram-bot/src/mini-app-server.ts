import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { TelegramMiniAppVerifier, type AppId, type TelegramInitDataReplayStore } from "@social-core/core";

type MiniSocial = {
  authentication: { authenticateTelegram(input: { appId: AppId; initData: string; verifier: TelegramMiniAppVerifier; replayStore: TelegramInitDataReplayStore }): Promise<{ appUserId: string; session: { accessToken: string; accessExpiresAt: Date } }> };
  persistence: TelegramInitDataReplayStore;
  client: {
    profiles: { get(input: { appId: AppId; authorizationHeader: string }): Promise<any> };
    friendships: { listFriends(input: { appId: AppId; authorizationHeader: string; limit?: number }): Promise<any> };
    messaging: { listConversations(input: { appId: AppId; authorizationHeader: string; limit?: number }): Promise<any> };
  };
};
type Session = { token: string; expiresAt: number };
const json = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
  res.end(JSON.stringify(data));
};
async function body(req: IncomingMessage): Promise<any> {
  let raw = ""; for await (const chunk of req) { raw += chunk; if (raw.length > 20_000) throw new Error("BODY_TOO_LARGE"); }
  return JSON.parse(raw || "{}");
}
export async function startTelegramMiniApp(input: { social: MiniSocial; appId: AppId; botToken: string }): Promise<Server | null> {
  if (process.env.MINI_APP_ENABLED !== "true") return null;
  const host = process.env.MINI_APP_HOST?.trim() || "127.0.0.1";
  const port = Number(process.env.MINI_APP_PORT || "8790");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("MINI_APP_PORT is invalid.");
  const root = resolve(process.env.MINI_APP_DIR || resolve(process.cwd(), "../../telegram-mini-app"));
  const verifier = new TelegramMiniAppVerifier({ botToken: input.botToken, maxAuthAgeSeconds: 300 });
  const sessions = new Map<string, Session>();
  const files: Record<string, { file: string; type: string }> = {
    "/": { file: "index.html", type: "text/html; charset=utf-8" },
    "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
    "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
    "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
  };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      if (url.pathname === "/api/auth/telegram" && req.method === "POST") {
        const origin = req.headers.origin;
        const hostHeader = req.headers.host;
        if (!origin || !hostHeader || new URL(origin).host !== hostHeader) return json(res, 403, { error: "ORIGIN_REJECTED" });
        const payload = await body(req);
        if (typeof payload.initData !== "string") return json(res, 400, { error: "INIT_DATA_REQUIRED" });
        const auth = await input.social.authentication.authenticateTelegram({
          appId: input.appId,
          initData: payload.initData,
          verifier,
          replayStore: input.social.persistence,
        });
        const sid = randomBytes(32).toString("base64url");
        sessions.set(sid, { token: auth.session.accessToken, expiresAt: auth.session.accessExpiresAt.getTime() });
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Set-Cookie": `sc_mini_session=${sid}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${Math.max(0, Math.floor((auth.session.accessExpiresAt.getTime() - Date.now()) / 1000))}`,
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(JSON.stringify({ authenticated: true }));
      }
      if (url.pathname.startsWith("/api/")) {
        const cookie = req.headers.cookie || "";
        const sid = cookie.split(";").map(v => v.trim()).find(v => v.startsWith("sc_mini_session="))?.slice("sc_mini_session=".length);
        const session = sid ? sessions.get(sid) : undefined;
        if (!session || session.expiresAt <= Date.now()) {
          if (sid) sessions.delete(sid);
          return json(res, 401, { error: "UNAUTHENTICATED" });
        }
        const auth = { appId: input.appId, authorizationHeader: `Bearer ${session.token}` };
        for (const [key, value] of sessions) if (value.expiresAt <= Date.now()) sessions.delete(key);
        if (req.method !== "GET") return json(res, 405, { error: "METHOD_NOT_ALLOWED" });
        if (url.pathname === "/api/me") {
          const result = await input.social.client.profiles.get(auth);
          return json(res, result.status === "success" ? 200 : 403, result.status === "success" ? result.value : { error: "PROFILE_UNAVAILABLE" });
        }
        if (url.pathname === "/api/friends") {
          const result = await input.social.client.friendships.listFriends({ ...auth, limit: 50 });
          return json(res, result.status === "success" ? 200 : 403, result.status === "success" ? result.value : { error: "FRIENDS_UNAVAILABLE" });
        }
        if (url.pathname === "/api/conversations") {
          const result = await input.social.client.messaging.listConversations({ ...auth, limit: 30 });
          return json(res, result.status === "success" ? 200 : 403, result.status === "success" ? result.value : { error: "CONVERSATIONS_UNAVAILABLE" });
        }
        return json(res, 404, { error: "NOT_FOUND" });
      }
      if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "METHOD_NOT_ALLOWED" });
      const file = files[url.pathname];
      if (!file) return json(res, 404, { error: "NOT_FOUND" });
      const content = await readFile(resolve(root, file.file));
      res.writeHead(200, {
        "Content-Type": file.type,
        "Content-Length": content.byteLength,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self'; connect-src 'self'; img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'none'",
      });
      res.end(req.method === "HEAD" ? undefined : content);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      json(res, message === "BODY_TOO_LARGE" ? 413 : 400, { error: "REQUEST_FAILED" });
    }
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => { server.off("error", reject); resolveListen(); });
  });
  console.log(`Telegram Mini App server listening on http://${host}:${port}`);
  return server;
}
