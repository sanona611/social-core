import { createHash, randomUUID } from "node:crypto";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { GameProgressionRepository, GameProgressionTrack, GamePlayerProgress, GameProgressionEvent } from "./game-progression.types.js";
import { InvalidGameProgressionInputError } from "./game-progression.types.js";

const CODE = /^[a-z][a-z0-9._-]{0,63}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const XP = /^[1-9][0-9]{0,37}$/;
function validMetadata(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  try { return Buffer.byteLength(JSON.stringify(value)) <= 3000; } catch { return false; }
}
function validThresholds(values: readonly string[]): boolean {
  if (!Array.isArray(values) || values.length < 1 || values.length > 1000 || values[0] !== "0") return false;
  let previous = -1n;
  for (const value of values) {
    if (!/^(0|[1-9][0-9]{0,37})$/.test(value)) return false;
    const current = BigInt(value);
    if (current <= previous) return false;
    previous = current;
  }
  return true;
}

/** Trusted-host XP progression. Track thresholds are immutable and all awards are append-only. */
export class GameProgressionService {
  constructor(
    private readonly repo: GameProgressionRepository,
    private readonly capabilities: AppCapabilityChecker,
    private readonly now: () => Date = () => new Date(),
  ) {}
  async registerTrack(input: { appId: AppId; trackCode: string; levelThresholds: readonly string[]; description: string }): Promise<GameProgressionTrack> {
    if (!input.appId || !CODE.test(input.trackCode) || !validThresholds(input.levelThresholds)
      || typeof input.description !== "string" || !input.description.trim() || input.description.length > 160) {
      throw new InvalidGameProgressionInputError();
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repo.registerTrack({ ...input, levelThresholds: [...input.levelThresholds], now: this.clock() });
  }
  async getTrack(input: { appId: AppId; trackCode: string }): Promise<GameProgressionTrack> {
    if (!input.appId || !CODE.test(input.trackCode)) throw new InvalidGameProgressionInputError();
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repo.getTrack(input);
  }
  async award(input: { appId: AppId; trackCode: string; appUserId: AppUserId; amountXp: string; idempotencyKey: string; metadata?: Readonly<Record<string, unknown>> }): Promise<{ event: GameProgressionEvent; progress: GamePlayerProgress }> {
    if (!input.appId || !CODE.test(input.trackCode) || !input.appUserId || !XP.test(input.amountXp)
      || !KEY.test(input.idempotencyKey) || !validMetadata(input.metadata ?? {})) throw new InvalidGameProgressionInputError();
    await this.capabilities.assertEnabled(input.appId, "gameData");
    const payload = { appId: input.appId, trackCode: input.trackCode, appUserId: input.appUserId, amountXp: input.amountXp, metadata: input.metadata ?? {} };
    const requestHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const event = await this.repo.award({ ...payload, idempotencyKey: input.idempotencyKey, requestHash, metadata: input.metadata ?? {}, eventId: randomUUID(), now: this.clock() });
    const progress = await this.repo.getProgress({ appId: input.appId, trackCode: input.trackCode, appUserId: input.appUserId });
    return { event, progress };
  }
  async getProgress(input: { appId: AppId; trackCode: string; appUserId: AppUserId }): Promise<GamePlayerProgress> {
    if (!input.appId || !CODE.test(input.trackCode) || !input.appUserId) throw new InvalidGameProgressionInputError();
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repo.getProgress(input);
  }
  async history(input: { appId: AppId; trackCode: string; appUserId: AppUserId; limit?: number }): Promise<readonly GameProgressionEvent[]> {
    const limit = input.limit ?? 50;
    if (!input.appId || !CODE.test(input.trackCode) || !input.appUserId || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new InvalidGameProgressionInputError();
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repo.history({ ...input, limit });
  }
  private clock(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new TypeError("Progression clock must return a valid Date.");
    return new Date(value);
  }
}
