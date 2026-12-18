# راه‌اندازی سریع SocialCore

این راهنما مسیر حداقلی اجرای SocialCore برای یک برنامه را نشان می‌دهد: PostgreSQL، ثبت برنامه، ورود تلگرام، مجوزها، پروفایل، دوستی، پیام خصوصی و خاموش‌سازی.

## 1. آماده‌سازی پایگاه داده

برای دیتابیس خالی، تمام migrationها را با کاربر migration اجرا کنید:

```bash
DATABASE_URL="$SOCIAL_CORE_MIGRATION_URL" npm run db:migrate
DATABASE_URL="$SOCIAL_CORE_MIGRATION_URL" npm run db:migrate:status
```

برای دیتابیس موجودی که migrationها قبلاً دستی اجرا شده‌اند، ابتدا وضعیت واقعی schema را بررسی و سپس طبق هشدارهای بخش Migration runner در README اصلی، baseline انجام دهید. baseline جای اجرای migration را نمی‌گیرد.

## 2. ساخت Runtime و ثبت برنامه

Runtime فقط در backend اجرا می‌شود. توکن بات و رشته اتصال دیتابیس نباید به کلاینت یا Telegram WebApp ارسال شوند.

```ts
import {
  createSocialCoreFromConnectionString,
  TelegramMiniAppVerifier,
} from "@social-core/core";
import type { AppId } from "@social-core/core";

const appId = "my-game" as AppId;

const social = createSocialCoreFromConnectionString({
  connectionString: process.env.SOCIAL_CORE_DATABASE_URL!,
  defaultUserRoleId: "user",
});

await social.appRegistry.register({
  appId,
  slug: "my-game",
  displayName: "My Game",
});

const telegramVerifier = new TelegramMiniAppVerifier({
  botToken: process.env.TELEGRAM_BOT_TOKEN!,
  maxAuthAgeSeconds: 300,
});
```

ثبت برنامه را یک‌بار در فرایند راه‌اندازی/استقرار انجام دهید، نه در هر درخواست HTTP. در راه‌اندازی مجدد، ابتدا `getById` را بررسی کنید و فقط در صورت نبود برنامه آن را ثبت کنید. همچنین نقش پایه و مجوزهای آن را در مرحله bootstrap تعریف کنید؛ قبل از اولین ورود باید نقش `user` وجود داشته باشد.

## 3. ورود تلگرام

پیش‌نیاز: مرحله bootstrap باید نقش `user` را با مجوزهای بخش 4 تعریف کرده باشد. `defaultUserRoleId` فقط تخصیص خودکار را انجام می‌دهد و نقش یا مجوزهای آن را ایجاد نمی‌کند.

از مقدار خام `Telegram.WebApp.initData` استفاده کنید؛ `initDataUnsafe` قابل اعتماد نیست.

```ts
const result = await social.authenticateTelegram({
  appId,
  initData: request.body.initData,
  verifier: telegramVerifier,
});

response.json({
  appUserId: result.appUserId,
  accountCreated: result.accountCreated,
  accessToken: result.session.accessToken,
  refreshToken: result.session.refreshToken,
  accessExpiresAt: result.session.accessExpiresAt,
  refreshExpiresAt: result.session.refreshExpiresAt,
});
```

توکن‌ها را فقط از طریق HTTPS تحویل دهید و در log ثبت نکنید. برای ورود Google، از `createCredentialNonce` و verifier ثبت‌شده در `credentialProviders` استفاده کنید؛ nonce باید برای هر تلاش ورود تازه باشد.

## ورود Google در Backend

برای هر تلاش ورود، ابتدا از `social.createCredentialNonce(appId)` nonce تازه بگیرید و آن را در session سمت سرور ذخیره کنید. همان nonce را به درخواست OIDC ارسال کنید. در callback، ID token را به `social.authenticate` بدهید؛ هرگز از `email` یا پروفایل ارسالی مرورگر برای اتصال حساب استفاده نکنید.

هنگام ساخت runtime، `GoogleIdTokenVerifier` را با audience مربوط به OAuth Client بسازید و در `credentialProviders` برای همان `appId` و provider برابر `google` ثبت کنید. issuer باید `https://accounts.google.com` و audiences باید شامل Client ID باشد. در callback:

```ts
const login = await social.authenticate({
  appId,
  provider: "google",
  token: request.body.idToken,
  expectedNonce: request.session.googleNonce,
});
```

nonce را پس از callback از session حذف کنید. SocialCore امضای ID token، issuer، audience، زمان و nonce یک‌بارمصرف را بررسی می‌کند. redirect، state و تبادل authorization code با Google بر عهده backend میزبان است. نمونه verifier در بخش Google OpenID Connect در README آمده است.

## 4. تعریف نقش و مجوزها

مجوزها باید از سمت backend و در فرایند bootstrap تعریف شوند. نمونه نقش پایه برای کاربر عادی:

```ts
await social.authorization.defineRole({
  appId,
  roleId: "user",
  name: "User",
  permissions: [
    "profiles.read", "profiles.manage", "profiles.search",
    "sessions.read", "sessions.revoke",
    "friendships.read", "friendships.request", "friendships.respond",
    "friendships.manage", "friendships.block",
    "messaging.create", "messaging.read", "messaging.send", "messaging.manageHistory",
    "notifications.read", "notifications.manage",
    "notifications.preferences.read", "notifications.preferences.manage",
    "notifications.readReceipts.read", "notifications.readReceipts.update",
    "presence.read", "presence.update", "presence.manage"
  ],
});
```

برای تخصیص خودکار نقش پایه، `defaultUserRoleId: "user"` را هنگام ساخت runtime تنظیم کنید. نقش `user` باید قبلاً تعریف شده باشد. runtime پس از هر ورود موفق Google یا Telegram آن را به‌شکل idempotent تخصیص می‌دهد؛ بنابراین اگر تخصیص در یک تلاش با خطای موقت مواجه شود، ورود بعدی آن را ترمیم می‌کند. این گزینه را فقط با شناسه نقش کم‌دسترسی تنظیم کنید. برای تخصیص دستی/مدیریتی همچنان می‌توانید از API زیر استفاده کنید:

```ts
await social.authorization.assignRole({
  appId,
  appUserId: result.appUserId,
  roleId: "user",
  assignedBy: "system:account-provisioning",
});
```

در استقرار واقعی، از نقش و permissionهای متناسب با محصول استفاده کنید. عملیات تعریف/تخصیص نقش و مدیریت برنامه API مدیریتی مورد اعتماد هستند و نباید مستقیماً به کاربر نهایی ارائه شوند.

## 5. جست‌وجوی حساب برای شروع ارتباط

پس از اینکه کاربرها username خود را ثبت کردند، می‌توان حساب مقصد را با جست‌وجوی دقیق username پیدا کرد. این API فقط در محدوده همان app جست‌وجو می‌کند و نیازمند مجوز `profiles.search` است:

```ts
const target = await social.client.profiles.getByUsername({
  appId,
  authorizationHeader: request.headers.authorization,
  username: request.params.username,
});

if (target.status === "success" && target.value) {
  await social.client.friendships.sendRequest({
    appId,
    authorizationHeader: request.headers.authorization,
    addresseeId: target.value.appUserId,
  });
}
```

## 6. استفاده از API امن کاربر

در هر درخواست، appId را از host mapping یا پیکربندی مورد اعتماد سرور تعیین کنید. توکن Bearer را از هدر Authorization بخوانید. facade کاربر شناسه حساب و actor را از principal احراز‌شده استخراج می‌کند:

```ts
const auth = {
  appId,
  authorizationHeader: request.headers.authorization,
};

const profile = await social.client.profiles.get(auth);
const friends = await social.client.friendships.listFriends(auth);
const inbox = await social.client.notifications.list(auth);

const sent = await social.client.messaging.sendMessage({
  ...auth,
  recipientId,
  clientMessageId: crypto.randomUUID(),
  body: "سلام",
});
```

خروجی facade یک envelope با وضعیت `success` یا `error` است؛ پاسخ آن را در adapter HTTP خود به status code مناسب تبدیل کنید. برای درخواست‌های tenant-facing از `social.client` استفاده کنید، نه سرویس‌های سطح پایین یا `social.persistence`.

## 7. تمدید نشست

```ts
const rotated = await social.rotateRefreshToken({
  appId,
  refreshToken: request.body.refreshToken,
});
```

فقط جفت توکن جدید را برگردانید. refresh token قبلی یک‌بارمصرف است؛ در صورت تشخیص استفاده مجدد، نشست آلوده تلقی می‌شود و کاربر باید دوباره احراز هویت کند.

## 8. سلامت، نگهداری و خاموش‌سازی

```ts
const health = await social.health.check();
await social.maintenance.runBatch({ limit: 500 });

// هنگام SIGTERM/SIGINT:
await social.close();
```

اگر برای ارسال اعلان خارجی handler تعریف کرده‌اید، worker صف outbox را مدیریت می‌کند. تحویل at-least-once است؛ handler باید با eventId idempotent باشد. برای ارسال اعلان، یک provider adapter واقعی در backend پیکربندی کنید.

## محدوده فعلی

هسته قابل استفاده شامل احراز هویت و نشست، پروفایل، دوستی/مسدودسازی، پیام خصوصی، اعلان‌ها، حضور، مجوزها، tenant isolation، audit، rate limit و عملیات نگهداری است. قابلیت‌های گزارش/بازبینی و moderation فعلاً از اولویت توسعه خارج هستند؛ در این مرحله روی کامل‌کردن و تثبیت مسیرهای اصلی حساب و ارتباطات تمرکز می‌شود.

این پروژه یک کتابخانه backend است، نه HTTP server یا UI آماده. اتصال routeها، مدیریت cookie/session در کلاینت، OAuth redirect و ارسال واقعی push/Telegram notification بر عهده برنامه میزبان است.
