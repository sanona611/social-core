import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export interface TelegramInitDataReplayStore {
  consumeOnce(input: { readonly digest: string; readonly expiresAt: Date; readonly now: Date }): Promise<boolean>;
}

export class TelegramInitDataReplayError extends Error {
  constructor() { super("Telegram initData has already been used."); this.name = "TelegramInitDataReplayError"; }
}

export interface TelegramMiniAppVerifierOptions {
  readonly botToken: string;
  readonly maxAuthAgeSeconds?: number;
  readonly futureToleranceSeconds?: number;
  readonly now?: () => Date;
}
export interface TelegramMiniAppUser {
  readonly id: number;
  readonly [key: string]: unknown;
}
export interface VerifiedTelegramMiniAppData {
  readonly subject: string;
  readonly user: TelegramMiniAppUser;
  readonly authDate: Date;
  readonly queryId?: string;
  readonly startParam?: string;
  readonly chatInstance?: string;
  readonly chatType?: string;
}

/** Verifies the original Telegram.WebApp.initData string on the server. */
export class TelegramMiniAppVerifier {
  private readonly now: () => Date;
  private readonly maxAuthAge: number;
  private readonly futureTolerance: number;
  private readonly secretKey: Buffer;

  constructor(options: TelegramMiniAppVerifierOptions) {
    if (typeof options.botToken !== "string" || !options.botToken.trim()) {
      throw new TypeError("A valid Telegram bot token is required.");
    }
    this.maxAuthAge = options.maxAuthAgeSeconds ?? 300;
    this.futureTolerance = options.futureToleranceSeconds ?? 30;
    if (!Number.isSafeInteger(this.maxAuthAge) || this.maxAuthAge < 1 ||
        !Number.isSafeInteger(this.futureTolerance) || this.futureTolerance < 0 ||
        this.futureTolerance > 300) {
      throw new TypeError("Invalid Telegram initData time configuration.");
    }
    this.now = options.now ?? (() => new Date());
    if (typeof this.now !== "function") throw new TypeError("Telegram verifier clock must be a function.");
    this.secretKey = createHmac("sha256", "WebAppData").update(options.botToken).digest();
  }

  async verifyOnce(initData: string, replayStore: TelegramInitDataReplayStore): Promise<VerifiedTelegramMiniAppData> {
    if (typeof initData !== "string" || initData.length < 1 || initData.length > 16_384 ||
        !replayStore || typeof replayStore.consumeOnce !== "function") {
      throw new TypeError("Invalid Telegram Mini App replay verification input.");
    }
    const now = this.currentTime();
    const verified = this.verifyAt(initData, now);
    const expiresAt = new Date(Math.max(
      verified.authDate.getTime() + this.maxAuthAge * 1000,
      now.getTime() + 1_000,
    ));
    const hash = new URLSearchParams(initData).get("hash")!;
    const digest = createHash("sha256").update(hash, "utf8").digest("hex");
    if (!(await replayStore.consumeOnce({ digest, expiresAt, now: new Date(now.getTime()) }))) {
      throw new TelegramInitDataReplayError();
    }
    return verified;
  }

  verify(initData: string): VerifiedTelegramMiniAppData {
    return this.verifyAt(initData, this.currentTime());
  }

  private currentTime(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new TypeError("Telegram verifier clock returned an invalid date.");
    }
    return new Date(value.getTime());
  }

  private verifyAt(initData: string, now: Date): VerifiedTelegramMiniAppData {
    if (typeof initData !== "string" || initData.length < 1 || initData.length > 16_384) {
      throw new TypeError("Invalid Telegram Mini App initData.");
    }
    const values = new Map<string, string>();
    for (const [key, value] of new URLSearchParams(initData)) {
      if (values.has(key)) throw new TypeError("Duplicate Telegram initData parameter.");
      values.set(key, value);
    }
    const suppliedHash = values.get("hash");
    if (!suppliedHash || !/^[a-f0-9]{64}$/i.test(suppliedHash)) {
      throw new TypeError("Telegram initData signature is missing or malformed.");
    }
    const checkString = [...values.entries()]
      .filter(([key]) => key !== "hash")
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");
    const expected = createHmac("sha256", this.secretKey).update(checkString).digest();
    const actual = Buffer.from(suppliedHash, "hex");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new TypeError("Telegram initData signature verification failed.");
    }

    const authDateValue = values.get("auth_date");
    if (!authDateValue || !/^\d+$/.test(authDateValue)) {
      throw new TypeError("Telegram initData auth_date is missing or malformed.");
    }
    const authTimestamp = Number(authDateValue);
    if (!Number.isSafeInteger(authTimestamp)) throw new TypeError("Invalid Telegram auth_date.");
    const nowSeconds = Math.floor(now.getTime() / 1000);
    if (authTimestamp > nowSeconds + this.futureTolerance ||
        authTimestamp < nowSeconds - this.maxAuthAge) {
      throw new TypeError("Telegram initData has expired or is not yet valid.");
    }

    const userValue = values.get("user");
    if (!userValue) throw new TypeError("Telegram initData does not contain a user.");
    let user: unknown;
    try { user = JSON.parse(userValue); }
    catch { throw new TypeError("Telegram initData user payload is malformed."); }
    if (!user || typeof user !== "object" || Array.isArray(user) ||
        !Number.isSafeInteger((user as Record<string, unknown>).id) ||
        ((user as Record<string, unknown>).id as number) <= 0) {
      throw new TypeError("Telegram initData user ID is invalid.");
    }
    return {
      subject: String((user as TelegramMiniAppUser).id),
      user: user as TelegramMiniAppUser,
      authDate: new Date(authTimestamp * 1000),
      ...(values.has("query_id") ? { queryId: values.get("query_id")! } : {}),
      ...(values.has("start_param") ? { startParam: values.get("start_param")! } : {}),
      ...(values.has("chat_instance") ? { chatInstance: values.get("chat_instance")! } : {}),
      ...(values.has("chat_type") ? { chatType: values.get("chat_type")! } : {}),
    };
  }
}
