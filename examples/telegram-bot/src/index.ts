import "dotenv/config";
import { randomUUID } from "node:crypto";
import { createSocialCoreFromConnectionString } from "@social-core/core";
import { Pool } from "pg";
import { startAdminConsole } from "./admin-server.js";
import { startTelegramMiniApp } from "./mini-app-server.js";
import { AppNotFoundError, type AppId, type AppUserId } from "@social-core/core";
import { Bot, type Context } from "grammy";
import { SocksProxyAgent } from "socks-proxy-agent";
import { TelegramBotCredentialVerifier, signTelegramBotAssertion } from "./telegram-bot-credential-verifier.js";
import { createSingleFlight } from "./single-flight.js";
import { createBoundedExpiringMap } from "./bounded-expiring-map.js";
import { handleTelegramUpdateError } from "./telegram-update-error.js";

const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};

const botToken = required("TELEGRAM_BOT_TOKEN");
const connectionString = required("SOCIAL_CORE_DATABASE_URL");
const telegramProfilePool = new Pool({ connectionString, max: 3 });
const assertionSecret = required("BOT_ASSERTION_SECRET");
const telegramProxyUrl = process.env.TELEGRAM_PROXY_URL?.trim() || "socks5h://127.0.0.1:1821";
const proxyUrl = new URL(telegramProxyUrl);
if (proxyUrl.protocol !== "socks5:" && proxyUrl.protocol !== "socks5h:") {
  throw new Error("TELEGRAM_PROXY_URL must use socks5:// or socks5h://");
}
const telegramProxyAgent = new SocksProxyAgent(proxyUrl, { timeout: 60_000 });
const appId = "social-playground" as AppId;
const roleId = "user";

const permissions = [
  "sessions.revoke",
  "profiles.read", "profiles.manage", "profiles.search",
  "friendships.read", "friendships.request", "friendships.respond",
  "friendships.manage", "friendships.block",
  "messaging.create", "messaging.read", "messaging.send",
  "notifications.read", "notifications.manage",
  "notifications.preferences.read", "notifications.preferences.manage",
  "notifications.readReceipts.update", "notifications.readReceipts.read",
  "presence.read", "presence.update", "presence.manage",
];

const bot = new Bot(botToken, {
  client: {
    baseFetchConfig: {
      agent: telegramProxyAgent,
      compress: true,
    },
  },
});

let social: ReturnType<typeof createSocialCoreFromConnectionString>;
async function sendTelegramNotification(recipientId: AppUserId, text: string): Promise<void> {
  const result = await telegramProfilePool.query<{ telegram_user_id: string }>(
    "SELECT telegram_user_id FROM social_telegram_account_routes WHERE app_id = $1 AND app_user_id = $2",
    [appId, recipientId],
  );
  const chatId = Number(result.rows[0]?.telegram_user_id);
  if (!Number.isSafeInteger(chatId) || chatId <= 0) throw new Error("TELEGRAM_ACCOUNT_ROUTE_NOT_FOUND");
  await bot.api.sendMessage(chatId, text);
}

social = createSocialCoreFromConnectionString({
  notificationDeliveryHandler: async (event) => {
    if (event.appId !== appId) throw new Error("Notification belongs to an unsupported app.");
    if (event.eventType === "message.received") {
      await sendTelegramNotification(
        event.recipientId,
        "پیام جدیدی دریافت کردی. برای مشاهده گفت‌وگو، دستور /inbox را بزن.",
      );
      return;
    }
    if (event.eventType === "moderation.action.created") {
      await sendTelegramNotification(
        event.recipientId,
        "یک اقدام مدیریتی درباره حساب شما ثبت شده است. برای اطلاعات بیشتر با پشتیبانی برنامه تماس بگیرید.",
      );
    }
    // Unknown event types are intentionally acknowledged to avoid retry loops.
  },

  connectionString,
  defaultUserRoleId: roleId,
  credentialProviders: [{
    appId,
    provider: "telegram",
    issuer: "https://telegram.org",
    audiences: ["social-playground"],
    verifier: new TelegramBotCredentialVerifier(assertionSecret),
  }],
});

const sessions = createBoundedExpiringMap<number, { accessToken: string; expiresAt: number }>({ maxEntries: 10_000, ttlMs: 24 * 60 * 60 * 1000 });
const conversationAliases = createBoundedExpiringMap<string, string>({ maxEntries: 20_000, ttlMs: 30 * 60 * 1000 });

async function bootstrap(): Promise<void> {
  await telegramProfilePool.query(`
    CREATE TABLE IF NOT EXISTS social_telegram_account_routes (
      app_id varchar(128) NOT NULL,
      app_user_id varchar(128) NOT NULL,
      telegram_user_id bigint NOT NULL CHECK (telegram_user_id > 0),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (app_id, app_user_id),
      UNIQUE (app_id, telegram_user_id),
      FOREIGN KEY (app_id, app_user_id)
        REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE CASCADE
    )
  `);
  let appExists = true;
  try {
    await social.appRegistry.getById(appId);
  } catch (error) {
    if (!(error instanceof AppNotFoundError)) throw error;
    appExists = false;
  }
  if (appExists) {
    // Keep permissions in sync when the sample adds capabilities after first setup.
    await telegramProfilePool.query(
      `INSERT INTO social_role_permissions(app_id,role_id,permission)
       SELECT $1,$2,p.permission FROM unnest($3::text[]) AS p(permission)
       ON CONFLICT(app_id,role_id,permission) DO NOTHING`,
      [appId, roleId, permissions],
    );
    return;
  }

  await social.appRegistry.register({
    appId,
    slug: "social-playground",
    displayName: "Social Playground",
  });
  await social.authorization.defineRole({
    appId,
    roleId,
    name: "User",
    permissions,
  });
}

const authenticateUser = createSingleFlight(async (telegramUserId: number): Promise<string> => {
  const issued = await social.createCredentialNonce(appId);
  const assertion = signTelegramBotAssertion({
    telegramUserId,
    nonce: issued.nonce,
    secret: assertionSecret,
  });
  const result = await social.authenticate({
    appId,
    provider: "telegram",
    token: assertion,
    expectedNonce: issued.nonce,
  });

  await telegramProfilePool.query(
    `INSERT INTO social_telegram_account_routes (app_id, app_user_id, telegram_user_id, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (app_id, app_user_id) DO UPDATE
     SET telegram_user_id = EXCLUDED.telegram_user_id, updated_at = now()`,
    [appId, result.appUserId, telegramUserId],
  );
  sessions.set(telegramUserId, {
    accessToken: result.session.accessToken,
    expiresAt: Math.floor(result.session.accessExpiresAt.getTime() / 1000),
  });
  return result.session.accessToken;
});

async function authFor(telegramUserId: number): Promise<string> {
  const cached = sessions.get(telegramUserId);
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.expiresAt > now + 60) return cached.accessToken;
  return authenticateUser(telegramUserId);
}

async function saveTelegramProfile(ctx: Context): Promise<void> {
 if(!ctx.from)return;const auth=await requestContext(ctx),profile=await social.client.profiles.get(auth);
 if(profile.status!=="success"||!profile.value)return;
 await telegramProfilePool.query(`INSERT INTO social_telegram_user_profiles(app_id,app_user_id,telegram_username,first_name,last_name,updated_at) VALUES($1,$2,$3,$4,$5,now()) ON CONFLICT(app_id,app_user_id) DO UPDATE SET telegram_username=EXCLUDED.telegram_username,first_name=EXCLUDED.first_name,last_name=EXCLUDED.last_name,updated_at=now()`,[appId,profile.value.appUserId,ctx.from.username??null,ctx.from.first_name??null,ctx.from.last_name??null]);
}
async function requestContext(ctx: Context) {
  if (!ctx.from) throw new Error("Telegram user is required.");
  const accessToken = await authFor(ctx.from.id);
  return {
    appId,
    authorizationHeader: `Bearer ${accessToken}`,
  };
}

const mainKeyboard = {
  keyboard: [
    [{ text: "👤 پروفایل من" }, { text: "🔎 راهنمای کاربران" }],
    [{ text: "👥 دوستان" }, { text: "📨 درخواست‌ها" }],
    [{ text: "💬 راهنمای پیام" }],
  ],
  resize_keyboard: true,
};

bot.command("start", async (ctx) => {
  if (!ctx.from) return;
  await authFor(ctx.from.id);
  const auth = await requestContext(ctx);
  const current = await social.client.profiles.get(auth);
  if (current.status === "success" && !current.value) {
    await social.client.profiles.save({
      ...auth,
      displayName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" "),
      username: null,
      bio: null,
      avatarUrl: null,
    });
  }
  // Persist Telegram-native username and names separately from the Social Core username.
  await saveTelegramProfile(ctx);
  await ctx.reply(
    "به Social Playground خوش آمدی. حساب تلگرامت با موفقیت به Social Core متصل شد.\n\nبرای شروع، یک نام کاربری انتخاب کن:\n/username your_name",
    { reply_markup: mainKeyboard },
  );
});

bot.command("username", async (ctx) => {
  const username = ctx.match.trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{3,24}$/.test(username)) {
    await ctx.reply("نام کاربری باید ۳ تا ۲۴ حرف و شامل حروف انگلیسی، عدد یا _ باشد.");
    return;
  }
  const auth = await requestContext(ctx);
  const profile = await social.client.profiles.get(auth);
  if (profile.status !== "success" || !profile.value) {
    await ctx.reply("ابتدا /start را اجرا کن.");
    return;
  }
  const saved = await social.client.profiles.save({
    ...auth,
    username,
    displayName: profile.value.displayName,
    bio: profile.value.bio,
    avatarUrl: profile.value.avatarUrl,
  });
  await ctx.reply(saved.status === "success"
    ? `نام کاربری شما @${username} ثبت شد.`
    : "ثبت نام کاربری انجام نشد؛ ممکن است این نام قبلاً گرفته شده باشد.");
});

bot.command("me", async (ctx) => {
  const auth = await requestContext(ctx);
  const result = await social.client.profiles.get(auth);
  if (result.status !== "success" || !result.value) {
    await ctx.reply("پروفایلی پیدا نشد. ابتدا /start را اجرا کن.");
    return;
  }
  const p = result.value;
  await ctx.reply(`پروفایل شما\nنام: ${p.displayName}\nنام کاربری: ${p.username ? "@" + p.username : "ثبت نشده"}\nشناسه Social Core: ${p.appUserId}`);
});

bot.command("find", async (ctx) => {
  const username = ctx.match.trim().replace(/^@/, "");
  if (!username) {
    await ctx.reply("روش استفاده: /find username");
    return;
  }
  const auth = await requestContext(ctx);
  const result = await social.client.profiles.getByUsername({ ...auth, username });
  if (result.status !== "success" || !result.value) {
    await ctx.reply("کاربری با این نام پیدا نشد.");
    return;
  }
  const p = result.value;
  await ctx.reply(
    `کاربر: ${p.displayName}\nنام کاربری: @${p.username}`,
    { reply_markup: { inline_keyboard: [[{ text: "ارسال درخواست دوستی", callback_data: `friend:add:${p.appUserId}` }]] } },
  );
});

bot.command("requests", async (ctx) => {
  const auth = await requestContext(ctx);
  const result = await social.client.friendships.listRequests({ ...auth, direction: "incoming", limit: 20 });
  if (result.status !== "success" || result.value.length === 0) {
    await ctx.reply("درخواست دوستی جدیدی نداری.");
    return;
  }
  for (const request of result.value) {
    const profile = await social.client.profiles.getById({ ...auth, appUserId: request.requesterId });
    const sender = profile.status === "success" && profile.value
      ? `${profile.value.displayName}${profile.value.username ? ` (@${profile.value.username})` : ""}`
      : request.requesterId;
    await ctx.reply(
      `درخواست دوستی از ${sender}`,
      { reply_markup: { inline_keyboard: [[{ text: "پذیرفتن", callback_data: `friend:accept:${request.requestId}` }]] } },
    );
  }
});

bot.command("friends", async (ctx) => {
  const auth = await requestContext(ctx);
  const result = await social.client.friendships.listFriends({ ...auth, limit: 30 });
  if (result.status !== "success" || result.value.length === 0) {
    await ctx.reply("هنوز دوستی ثبت نشده است.");
    return;
  }
  const profiles = await Promise.all(result.value.map(async (appUserId) => {
    const profile = await social.client.profiles.getById({ ...auth, appUserId });
    if (profile.status !== "success" || !profile.value) return appUserId;
    const p = profile.value;
    return `${p.displayName}${p.username ? ` (@${p.username})` : ""}`;
  }));
  await ctx.reply("دوستان شما:\n" + profiles.map((name, index) => `${index + 1}. ${name}`).join("\n"));
});

bot.command("remove", async (ctx) => {
  const username = ctx.match.trim().replace(/^@/, "");
  if (!username) {
    await ctx.reply("روش استفاده: /remove username");
    return;
  }
  const auth = await requestContext(ctx);
  const target = await social.client.profiles.getByUsername({ ...auth, username });
  if (target.status !== "success" || !target.value) {
    await ctx.reply("کاربر پیدا نشد.");
    return;
  }
  const result = await social.client.friendships.removeFriend({
    ...auth,
    friendId: target.value.appUserId,
  });
  await ctx.reply(result.status === "success"
    ? "دوستی با این کاربر حذف شد."
    : "حذف دوستی انجام نشد؛ ممکن است این کاربر در فهرست دوستان شما نباشد.");
});

bot.command("block", async (ctx) => {
  const username = ctx.match.trim().replace(/^@/, "");
  if (!username) {
    await ctx.reply("روش استفاده: /block username");
    return;
  }
  const auth = await requestContext(ctx);
  const target = await social.client.profiles.getByUsername({ ...auth, username });
  if (target.status !== "success" || !target.value) {
    await ctx.reply("کاربر پیدا نشد.");
    return;
  }
  const result = await social.client.friendships.block({
    ...auth,
    blockedId: target.value.appUserId,
  });
  await ctx.reply(result.status === "success"
    ? "این کاربر مسدود شد؛ درخواست دوستی و پیام‌رسانی بین دو حساب متوقف می‌شود."
    : "مسدودسازی انجام نشد.");
});

bot.command("unblock", async (ctx) => {
  const username = ctx.match.trim().replace(/^@/, "");
  if (!username) {
    await ctx.reply("روش استفاده: /unblock username");
    return;
  }
  const auth = await requestContext(ctx);
  const target = await social.client.profiles.getByUsername({ ...auth, username });
  if (target.status !== "success" || !target.value) {
    await ctx.reply("کاربر پیدا نشد.");
    return;
  }
  const result = await social.client.friendships.unblock({
    ...auth,
    blockedId: target.value.appUserId,
  });
  await ctx.reply(result.status === "success" && result.value
    ? "مسدودیت این کاربر برداشته شد."
    : "این کاربر در فهرست مسدودشده‌های شما نبود.");
});

bot.command("message", async (ctx) => {
  const [username, ...parts] = ctx.match.trim().split(/\s+/);
  const body = parts.join(" ");
  if (!username || !body) {
    await ctx.reply("روش استفاده: /message username متن پیام");
    return;
  }
  const auth = await requestContext(ctx);
  const target = await social.client.profiles.getByUsername({ ...auth, username: username.replace(/^@/, "") });
  if (target.status !== "success" || !target.value) {
    await ctx.reply("کاربر پیدا نشد.");
    return;
  }
  const sent = await social.client.messaging.sendMessage({
    ...auth,
    recipientId: target.value.appUserId,
    clientMessageId: `telegram-update:${ctx.update.update_id}`,
    body,
  });
  await ctx.reply(sent.status === "success" ? "پیام ارسال شد." : "ارسال پیام انجام نشد. ابتدا باید دوستی پذیرفته شده باشد.");
});

bot.command("inbox", async (ctx) => {
  const auth = await requestContext(ctx);
  const result = await social.client.messaging.listConversations({ ...auth, limit: 20 });
  if (result.status !== "success" || result.value.length === 0) {
    await ctx.reply("گفت‌وگویی وجود ندارد.");
    return;
  }

  const telegramUserId = ctx.from?.id;
  if (!telegramUserId) return;
  const aliasPrefix = String(telegramUserId) + ":";

  for (const [index, conversation] of result.value.entries()) {
    const profile = await social.client.profiles.getById({ ...auth, appUserId: conversation.otherUserId });
    const otherUser = profile.status === "success" && profile.value
      ? profile.value.displayName + (profile.value.username ? " (@" + profile.value.username + ")" : "")
      : "کاربر Social Core";
    const lastMessage = conversation.lastMessage
      ? "\nآخرین پیام: " + conversation.lastMessage.body.slice(0, 180)
      : "\nهنوز پیامی ثبت نشده است.";
    const alias = randomUUID();
    conversationAliases.set(aliasPrefix + alias, conversation.conversationId);
    await ctx.reply(
      "گفت‌وگو با " + otherUser + lastMessage,
      { reply_markup: { inline_keyboard: [[{ text: "نمایش پیام‌ها", callback_data: "conversation:open:" + alias }]] } },
    );
  }
});

bot.callbackQuery(/^conversation:open:([0-9a-f-]{36})$/, async (ctx) => {
  const telegramUserId = ctx.from.id;
  const conversationId = conversationAliases.get(String(telegramUserId) + ":" + ctx.match[1]!);
  if (!conversationId) {
    await ctx.answerCallbackQuery({ text: "این دکمه منقضی شده است؛ دوباره /inbox را بزن." });
    return;
  }
  const auth = await requestContext(ctx);
  const [profile, page] = await Promise.all([
    social.client.profiles.get(auth),
    social.client.messaging.listMessages({ ...auth, conversationId, limit: 30 }),
  ]);
  if (page.status !== "success" || profile.status !== "success" || !profile.value) {
    await ctx.answerCallbackQuery({ text: "دریافت پیام‌ها انجام نشد." });
    return;
  }
  if (page.value.messages.length === 0) {
    await ctx.answerCallbackQuery({ text: "پیامی در این گفت‌وگو وجود ندارد." });
    return;
  }
  const readReceipt = await social.client.notifications.markConversationRead({ ...auth, conversationId });
  if (readReceipt.status !== "success") {
    await ctx.answerCallbackQuery({ text: "وضعیت خوانده‌شدن پیام‌ها به‌روزرسانی نشد." });
    return;
  }
  await ctx.answerCallbackQuery();
  const lines = page.value.messages.map((message) => {
    const sender = message.senderId === profile.value!.appUserId ? "شما" : "طرف مقابل";
    return sender + ": " + message.body;
  });
  await ctx.reply("پیام‌های گفت‌وگو:\n\n" + lines.join("\n\n"));
});

bot.callbackQuery(/^friend:add:(.+)$/, async (ctx) => {
  const auth = await requestContext(ctx);
  const addresseeId = ctx.match[1]! as AppUserId;
  const result = await social.client.friendships.sendRequest({ ...auth, addresseeId });
  await ctx.answerCallbackQuery({ text: result.status === "success" ? "درخواست ارسال شد." : "ارسال درخواست ممکن نشد." });
});

bot.callbackQuery(/^friend:accept:(.+)$/, async (ctx) => {
  const auth = await requestContext(ctx);
  const requestId = ctx.match[1]!;
  const result = await social.client.friendships.acceptRequest({ ...auth, requestId });
  await ctx.answerCallbackQuery({ text: result.status === "success" ? "درخواست پذیرفته شد." : "پذیرش درخواست انجام نشد." });
});

bot.hears("👤 پروفایل من", async (ctx) => {
  await ctx.api.sendMessage(ctx.chat.id, "برای مشاهده پروفایل دستور /me را بزن.");
});
bot.hears("🔎 راهنمای کاربران", async (ctx) => {
  await ctx.reply("برای پیدا کردن کاربر از دستور زیر استفاده کن:\n/find username");
});
bot.hears("👥 دوستان", async (ctx) => {
  await ctx.reply("برای دیدن دوستان دستور /friends را بزن.");
});
bot.hears("📨 درخواست‌ها", async (ctx) => {
  await ctx.reply("برای دیدن درخواست‌ها دستور /requests را بزن.");
});
bot.hears("💬 راهنمای پیام", async (ctx) => {
  await ctx.reply("برای ارسال پیام خصوصی:\n/message username متن پیام\nبرای دیدن گفت‌وگوها:\n/inbox");
});

bot.catch(async (error) => {
  await handleTelegramUpdateError(error.ctx);
});

await bootstrap();
if (!social.notificationOutboxWorker) throw new Error("Notification outbox worker was not configured.");
void social.notificationOutboxWorker.start();
console.log("Social Core notification delivery worker started.");
const adminServer = await startAdminConsole({ social, appId });
const miniAppServer = await startTelegramMiniApp({ social, appId, botToken });
await bot.api.setMyCommands([
  { command: "start", description: "شروع و ورود" },
  { command: "username", description: "ثبت نام کاربری" },
  { command: "me", description: "پروفایل من" },
  { command: "find", description: "جستجوی کاربر" },
  { command: "requests", description: "درخواست‌های دوستی" },
  { command: "friends", description: "فهرست دوستان" },
  { command: "remove", description: "حذف دوست" },
  { command: "block", description: "مسدودکردن کاربر" },
  { command: "unblock", description: "رفع مسدودیت کاربر" },
  { command: "message", description: "ارسال پیام به دوست" },
  { command: "inbox", description: "گفت‌وگوها" },
]);

let shutdownPromise: Promise<void> | null = null;

function closeHttpServer(server: typeof adminServer | typeof miniAppServer): Promise<void> {
  if (!server) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

const shutdown = (): Promise<void> => {
  if (shutdownPromise) return shutdownPromise;

  shutdownPromise = (async () => {
    const results = await Promise.allSettled([
      Promise.resolve().then(() => bot.stop()),
      closeHttpServer(adminServer),
      closeHttpServer(miniAppServer),
      social.notificationOutboxWorker?.stop() ?? Promise.resolve(),
      telegramProfilePool.end(),
      social.close(),
    ]);
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failures.length > 0) {
      for (const failure of failures) {
        console.error("Shutdown task failed:", failure.reason);
      }
      process.exitCode = 1;
    }
  })();

  return shutdownPromise;
};

process.once("SIGINT", () => { void shutdown(); });
process.once("SIGTERM", () => { void shutdown(); });

await bot.start();
