import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { mapMiniAppRequestError, parseMiniAppMessageInput } from "./mini-app-validation.js";
import { createSocialCoreFromConnectionString, TelegramMiniAppVerifier, type AppId, type AppUserId, type TelegramInitDataReplayStore } from "@social-core/core";

const toAppUserId = (value: string): AppUserId | null =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value as AppUserId
    : null;
const decodePathSegment = (value: string): string | null => {
  try { return decodeURIComponent(value); } catch { return null; }
};
const json = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin", "X-Frame-Options": "DENY" });
  res.end(JSON.stringify(data));
};
const isTrustedPost = (req: IncomingMessage): boolean => {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "https:" && parsed.host === host;
  } catch {
    return false;
  }
};
async function body(req: IncomingMessage): Promise<any> {
  const declaredLength = Number(req.headers["content-length"]);
  if (Number.isFinite(declaredLength) && declaredLength > 20_000) {
    throw new Error("BODY_TOO_LARGE");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += value.length;
    if (size > 20_000) throw new Error("BODY_TOO_LARGE");
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}
export async function startTelegramMiniApp(input: { social: ReturnType<typeof createSocialCoreFromConnectionString>; appId: AppId; botToken: string }): Promise<Server | null> {
  if (process.env.MINI_APP_ENABLED !== "true") return null;
  const host = process.env.MINI_APP_HOST?.trim() || "127.0.0.1";
  const port = Number(process.env.MINI_APP_PORT || "8790");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("MINI_APP_PORT is invalid.");
  const root = resolve(process.env.MINI_APP_DIR || resolve(process.cwd(), "../../telegram-mini-app"));
  const verifier = new TelegramMiniAppVerifier({ botToken: input.botToken, maxAuthAgeSeconds: 300 });
  const consumeActionLimit = (key: string, subject: string, capacity: number, refillPerSecond: number) =>
    input.social.rateLimits.consume({ appId: input.appId, policy: { key, capacity, refillPerSecond }, subject });
  const files: Record<string, { file: string; type: string }> = {
    "/": { file: "index.html", type: "text/html; charset=utf-8" },
    "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
    "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
    "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
  };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      if (req.method === "POST") {
        if (!isTrustedPost(req)) return json(res, 403, { error: "ORIGIN_REJECTED" });
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
          return json(res, 415, { error: "JSON_REQUIRED" });
        }
      }
      if (url.pathname === "/api/auth/telegram" && req.method === "POST") {
        const remoteAddress = req.socket.remoteAddress || "unknown";
        const limit = await input.social.rateLimits.consume({
          appId: input.appId,
          policy: { key: "mini-app.telegram-auth", capacity: 15, refillPerSecond: 0.25 },
          subject: remoteAddress,
        });
        if (!limit.allowed) return json(res, 429, { error: "AUTH_RATE_LIMITED", retryAfterSeconds: limit.retryAfterSeconds });
        const payload = await body(req);
        if (typeof payload !== "object" || payload === null || Array.isArray(payload) ||
            typeof (payload as Record<string, unknown>).initData !== "string") {
          return json(res, 400, { error: "INIT_DATA_REQUIRED" });
        }
        const auth = await input.social.authentication.authenticateTelegram({
          appId: input.appId,
          initData: payload.initData,
          verifier,
          replayStore: input.social.persistence,
        });
        const authorization = { appId: input.appId, authorizationHeader: `Bearer ${auth.session.accessToken}` };
        const profile = await input.social.client.profiles.get(authorization);
        if (profile.status !== "success") throw new Error("MINI_APP_PROFILE_UNAVAILABLE");
        if (!profile.value) {
          const telegramUser = verifier.verify(payload.initData).user;
          const displayName = [telegramUser.first_name, telegramUser.last_name]
            .filter((value): value is string => typeof value === "string")
            .join(" ").trim() || "Telegram user";
          const saved = await input.social.client.profiles.save({
            ...authorization, displayName, username: null, bio: null, avatarUrl: null,
          });
          if (saved.status !== "success") throw new Error("MINI_APP_PROFILE_CREATION_FAILED");
        }
        // The signed-by-possession access token is already persisted and revocable in Social Core.
        // Include its session id so logout can revoke the exact session without a process-local map.
        const cookieValue = `${auth.session.accessToken}.${auth.session.sessionId}`;
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Set-Cookie": `sc_mini_session=${cookieValue}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${Math.max(0, Math.floor((auth.session.accessExpiresAt.getTime() - Date.now()) / 1000))}`,
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(JSON.stringify({ authenticated: true }));
      }
      if (url.pathname.startsWith("/api/")) {
        const cookie = req.headers.cookie || "";
        const sessionCookies = cookie.split(";").map(v => v.trim())
          .filter(v => v.startsWith("sc_mini_session="));
        const cookieValue = sessionCookies.length === 1
          ? sessionCookies[0].slice("sc_mini_session=".length)
          : undefined;
        const separator = cookieValue?.lastIndexOf(".") ?? -1;
        const token = separator > 0 ? cookieValue!.slice(0, separator) : "";
        const socialSessionId = separator > 0 ? cookieValue!.slice(separator + 1) : "";
        if (!token || !socialSessionId || token.length > 512 || socialSessionId.length > 128 ||
            !/^[A-Za-z0-9_-]+$/.test(token) || !/^[A-Za-z0-9_-]+$/.test(socialSessionId)) {
          return json(res, 401, { error: "UNAUTHENTICATED" });
        }
        const session = { token, socialSessionId };
        if (req.method === "POST" && url.pathname === "/api/auth/logout") {
          const authorization = { appId: input.appId, authorizationHeader: `Bearer ${session.token}` };
          await input.social.client.presence.disconnect(authorization).catch(() => false);
          const revoked = await input.social.client.sessions.revoke({ ...authorization, sessionId: session.socialSessionId })
            .catch(() => ({ status: "error" as const }));
          res.writeHead(revoked.status === "success" ? 200 : 503, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Set-Cookie": "sc_mini_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0",
            "X-Content-Type-Options": "nosniff",
          });
          return res.end(JSON.stringify(revoked.status === "success"
            ? { authenticated: false }
            : { error: "SESSION_REVOCATION_FAILED" }));
        }
        const auth = { appId: input.appId, authorizationHeader: `Bearer ${session.token}` };
        await input.social.client.presence.heartbeat(auth).catch(() => undefined);
        if (req.method === "POST" && url.pathname === "/api/messages") {
          const payload = parseMiniAppMessageInput(await body(req));
          if (!payload) return json(res, 400, { error: "INVALID_MESSAGE" });
          const limit = await consumeActionLimit("mini-app.message-send", session.socialSessionId, 30, 0.5);
          if (!limit.allowed) return json(res, 429, { error: "MESSAGE_RATE_LIMITED", retryAfterSeconds: limit.retryAfterSeconds });
          const result = await input.social.client.messaging.sendMessage({ ...auth, recipientId: payload.recipientId, clientMessageId: payload.clientMessageId ?? randomUUID(), body: payload.body });
          return json(res, result.status === "success" ? 201 : 403, result.status === "success" ? result.value : { error: "MESSAGE_NOT_SENT" });
        }
        if (req.method === "POST" && url.pathname === "/api/friend-requests") {
          const payload = await body(req);
          const username = typeof payload === "object" && payload !== null && !Array.isArray(payload) &&
            typeof (payload as Record<string, unknown>).username === "string"
            ? ((payload as Record<string, string>).username).trim().replace(/^@/, "")
            : "";
          if (!/^[a-z0-9_]{3,24}$/i.test(username)) return json(res, 400, { error: "INVALID_USERNAME" });
          const limit = await consumeActionLimit("mini-app.friend-request", session.socialSessionId, 10, 1 / 360);
          if (!limit.allowed) return json(res, 429, { error: "FRIEND_REQUEST_RATE_LIMITED", retryAfterSeconds: limit.retryAfterSeconds });
          const target = await input.social.client.profiles.getByUsername({ ...auth, username });
          if (target.status !== "success" || !target.value) return json(res, 404, { error: "USER_NOT_FOUND" });
          const result = await input.social.client.friendships.sendRequest({ ...auth, addresseeId: target.value.appUserId });
          return json(res, result.status === "success" ? 201 : 403, result.status === "success" ? result.value : { error: "REQUEST_NOT_SENT" });
        }
        const rejectRequestMatch = req.method === "POST"
          ? /^\/api\/requests\/([^/]+)\/reject$/.exec(url.pathname)
          : null;
        if (rejectRequestMatch) {
          const requestId = decodePathSegment(rejectRequestMatch[1]) || "";
          if (!requestId || requestId.length > 128) return json(res, 400, { error: "REQUEST_ID_REQUIRED" });
          const result = await input.social.client.friendships.rejectRequest({ ...auth, requestId });
          return json(res, result.status === "success" ? 200 : 403, result.status === "success" ? { rejected: true } : { error: "REQUEST_NOT_REJECTED" });
        }
        const acceptRequestMatch = req.method === "POST"
          ? /^\/api\/requests\/([^/]+)\/accept$/.exec(url.pathname)
          : null;
        if (acceptRequestMatch) {
          const requestId = decodePathSegment(acceptRequestMatch[1]) || "";
          if (!requestId || requestId.length > 128) return json(res, 400, { error: "REQUEST_ID_REQUIRED" });
          const result = await input.social.client.friendships.acceptRequest({ ...auth, requestId });
          return json(res, result.status === "success" ? 200 : 403, result.status === "success" ? { accepted: true } : { error: "REQUEST_NOT_ACCEPTED" });
        }
        const friendActionMatch = req.method === "POST"
          ? /^\/api\/friends\/([^/]+)\/(remove|block)$/.exec(url.pathname)
          : null;
        if (friendActionMatch) {
          const friendId = toAppUserId(decodePathSegment(friendActionMatch[1]) || "");
          if (!friendId) return json(res, 400, { error: "INVALID_FRIEND_ID" });
          const blocked = friendActionMatch[2] === "block";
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
          if (!conversationId || conversationId.length > 128) return json(res, 400, { error: "CONVERSATION_REQUIRED" });
          const result = await input.social.client.messaging.listMessages({ ...auth, conversationId, limit: 50 });
          if (result.status !== "success") return json(res, 403, { error: "MESSAGES_UNAVAILABLE" });
          await input.social.client.notifications.markConversationRead({ ...auth, conversationId });
          return json(res, 200, result.value);
        }
        if (url.pathname === "/api/read-receipts") {
          const conversationId = url.searchParams.get("conversationId");
          if (!conversationId || conversationId.length > 128) return json(res, 400, { error: "CONVERSATION_REQUIRED" });
          const result = await input.social.client.notifications.conversationReadState({ ...auth, conversationId });
          return json(res, result.status === "success" ? 200 : 403, result.status === "success" ? { readStates: result.value } : { error: "READ_RECEIPTS_UNAVAILABLE" });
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
      const mapped = mapMiniAppRequestError(error);
      json(res, mapped.status, { error: mapped.error });
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 100;
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => { server.off("error", reject); resolveListen(); });
  });
  console.log(`Telegram Mini App server listening on http://${host}:${port}`);
  return server;
}
