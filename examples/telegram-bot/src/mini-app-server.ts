import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { TelegramMiniAppVerifier, type AppId, type TelegramInitDataReplayStore } from "@social-core/core";

type MiniSocial = {
  authentication: { authenticateTelegram(input: { appId: AppId; initData: string; verifier: TelegramMiniAppVerifier; replayStore: TelegramInitDataReplayStore }): Promise<{ appUserId: string; session: { accessToken: string; accessExpiresAt: Date } }> };
  persistence: TelegramInitDataReplayStore;
  client: {
    profiles: { get(input: { appId: AppId; authorizationHeader: string }): Promise<any>; getById(input: { appId: AppId; authorizationHeader: string; appUserId: string }): Promise<any>; getByUsername(input: { appId: AppId; authorizationHeader: string; username: string }): Promise<any> };
    friendships: { listFriends(input: { appId: AppId; authorizationHeader: string; limit?: number }): Promise<any>; listRequests(input: { appId: AppId; authorizationHeader: string; direction: "incoming"; limit?: number }): Promise<any>; sendRequest(input: { appId: AppId; authorizationHeader: string; addresseeId: string }): Promise<any>; acceptRequest(input: { appId: AppId; authorizationHeader: string; requestId: string }): Promise<any>; removeFriend(input: { appId: AppId; authorizationHeader: string; friendId: string }): Promise<any>; block(input: { appId: AppId; authorizationHeader: string; blockedId: string }): Promise<any> };
    messaging: { listConversations(input: { appId: AppId; authorizationHeader: string; limit?: number }): Promise<any>; listMessages(input: { appId: AppId; authorizationHeader: string; conversationId: string; limit?: number }): Promise<any>; sendMessage(input: { appId: AppId; authorizationHeader: string; recipientId: string; clientMessageId: string; body: string }): Promise<any> };
    presence: { heartbeat(input: { appId: AppId; authorizationHeader: string }): Promise<any>; friends(input: { appId: AppId; authorizationHeader: string; limit?: number }): Promise<any> };
    notifications: { unreadCount(input: { appId: AppId; authorizationHeader: string }): Promise<any>; list(input: { appId: AppId; authorizationHeader: string; limit?: number }): Promise<any>; markConversationRead(input: { appId: AppId; authorizationHeader: string; conversationId: string }): Promise<any> };
  };
};
type Session = { token: string; expiresAt: number; userId: string; sessionId: string };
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
        sessions.set(sid, { token: auth.session.accessToken, expiresAt: auth.session.accessExpiresAt.getTime(), userId: auth.appUserId, sessionId: sid });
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
        await input.social.client.presence.heartbeat(auth).catch(() => undefined);
        for (const [key, value] of sessions) if (value.expiresAt <= Date.now()) sessions.delete(key);
        if (req.method === "POST" && url.pathname === "/api/messages") {
          const payload = await body(req);
          if (typeof payload.recipientId !== "string" || typeof payload.body !== "string" || !payload.body.trim() || payload.body.length > 4000) return json(res, 400, { error: "INVALID_MESSAGE" });
          const result = await input.social.client.messaging.sendMessage({ ...auth, recipientId: payload.recipientId, clientMessageId: typeof payload.clientMessageId === "string" && /^[a-z0-9-]{16,64}$/i.test(payload.clientMessageId) ? payload.clientMessageId : randomUUID(), body: payload.body.trim() });
          return json(res, result.status === "success" ? 201 : 403, result.status === "success" ? result.value : { error: "MESSAGE_NOT_SENT" });
        }
        if (req.method === "POST" && url.pathname === "/api/friend-requests") {
          const payload = await body(req);
          const username = typeof payload.username === "string" ? payload.username.trim().replace(/^@/, "") : "";
          if (!/^[a-z0-9_]{3,24}$/i.test(username)) return json(res, 400, { error: "INVALID_USERNAME" });
          const target = await input.social.client.profiles.getByUsername({ ...auth, username });
          if (target.status !== "success" || !target.value) return json(res, 404, { error: "USER_NOT_FOUND" });
          const result = await input.social.client.friendships.sendRequest({ ...auth, addresseeId: target.value.appUserId });
          return json(res, result.status === "success" ? 201 : 403, result.status === "success" ? result.value : { error: "REQUEST_NOT_SENT" });
        }
        if (req.method === "POST" && url.pathname.startsWith("/api/requests/") && url.pathname.endsWith("/accept")) {
          const requestId = decodeURIComponent(url.pathname.split("/")[3] || "");
          if (!requestId) return json(res, 400, { error: "REQUEST_ID_REQUIRED" });
          const result = await input.social.client.friendships.acceptRequest({ ...auth, requestId });
          return json(res, result.status === "success" ? 200 : 403, result.status === "success" ? { accepted: true } : { error: "REQUEST_NOT_ACCEPTED" });
        }
        if (req.method === "POST" && url.pathname.startsWith("/api/friends/") && (url.pathname.endsWith("/remove") || url.pathname.endsWith("/block"))) {
          const parts = url.pathname.split("/"); const friendId = decodeURIComponent(parts[3] || "");
          if (!friendId) return json(res, 400, { error: "FRIEND_ID_REQUIRED" });
          const blocked = url.pathname.endsWith("/block");
          const result = blocked ? await input.social.client.friendships.block({ ...auth, blockedId: friendId }) : await input.social.client.friendships.removeFriend({ ...auth, friendId });
          return json(res, result.status === "success" ? 200 : 403, result.status === "success" ? { success: true } : { error: blocked ? "BLOCK_FAILED" : "REMOVE_FAILED" });
        }
        if (req.method !== "GET") return json(res, 405, { error: "METHOD_NOT_ALLOWED" });
        if (url.pathname === "/api/me") {
          const result = await input.social.client.profiles.get(auth);
          return json(res, result.status === "success" ? 200 : 403, result.status === "success" ? result.value : { error: "PROFILE_UNAVAILABLE" });
        }
        if (url.pathname === "/api/friends") {
          const result = await input.social.client.friendships.listFriends({ ...auth, limit: 50 });
          if (result.status !== "success") return json(res, 403, { error: "FRIENDS_UNAVAILABLE" });
          const friends = await Promise.all(result.value.map(async userId => {
            const profile = await input.social.client.profiles.getById({ ...auth, appUserId: userId });
            return { userId, profile: profile.status === "success" ? profile.value : null };
          }));
          return json(res, 200, friends);
        }
        if (url.pathname === "/api/conversations") {
          const result = await input.social.client.messaging.listConversations({ ...auth, limit: 30 });
          if (result.status !== "success") return json(res, 403, { error: "CONVERSATIONS_UNAVAILABLE" });
          const conversations = await Promise.all(result.value.map(async conversation => {
            const profile = await input.social.client.profiles.getById({ ...auth, appUserId: conversation.otherUserId });
            return { ...conversation, profile: profile.status === "success" ? profile.value : null };
          }));
          return json(res, 200, conversations);
        }
        if (url.pathname === "/api/messages") {
          const conversationId = url.searchParams.get("conversationId");
          if (!conversationId) return json(res, 400, { error: "CONVERSATION_REQUIRED" });
          const result = await input.social.client.messaging.listMessages({ ...auth, conversationId, limit: 50 });
          if (result.status !== "success") return json(res, 403, { error: "MESSAGES_UNAVAILABLE" });
          await input.social.client.notifications.markConversationRead({ ...auth, conversationId });
          return json(res, 200, result.value);
        }
        if (url.pathname === "/api/presence") { const result = await input.social.client.presence.friends({ ...auth, limit: 50 }); return json(res, result.status === "success" ? 200 : 403, result.status === "success" ? result.value : { error: "PRESENCE_UNAVAILABLE" }); }
        if (url.pathname === "/api/requests") {
          const result = await input.social.client.friendships.listRequests({ ...auth, direction: "incoming", limit: 30 });
          if (result.status !== "success") return json(res, 403, { error: "REQUESTS_UNAVAILABLE" });
          const requests = await Promise.all(result.value.map(async request => {
            const profile = await input.social.client.profiles.getById({ ...auth, appUserId: request.requesterId });
            return { ...request, requesterProfile: profile.status === "success" ? profile.value : null };
          }));
          return json(res, 200, { requests });
        }
        if (url.pathname === "/api/notifications") {
          const [list, unread] = await Promise.all([input.social.client.notifications.list({ ...auth, limit: 30 }), input.social.client.notifications.unreadCount(auth)]);
          return json(res, list.status === "success" && unread.status === "success" ? 200 : 403, list.status === "success" && unread.status === "success" ? { ...list.value, unreadCount: unread.value } : { error: "NOTIFICATIONS_UNAVAILABLE" });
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
