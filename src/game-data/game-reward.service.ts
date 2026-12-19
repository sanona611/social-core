import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import { GAME_REWARD_CREDIT_TOKEN, type GameWalletService } from "./game-wallet.service.js";
import type { GameWalletLedgerEntry } from "./game-wallet.types.js";
import type { GameRewardRepository, GameRewardDefinition, GameRewardGrant } from "./game-reward.types.js";
import { InvalidGameRewardInputError } from "./game-reward.types.js";

const CODE = /^[a-z][a-z0-9._-]{0,63}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const AMOUNT = /^[1-9][0-9]{0,37}$/;
function validMetadata(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  try {
    const encoded = JSON.stringify(value);
    return typeof encoded === "string" && Buffer.byteLength(encoded) <= 3000
      && !Object.prototype.hasOwnProperty.call(value, "_rewardCode");
  } catch { return false; }
}

/** Trusted-host reward definitions and execution. Never expose this service to clients. */
export class GameRewardService {
  constructor(
    private readonly repo: GameRewardRepository,
    private readonly wallet: GameWalletService,
    private readonly capabilities: AppCapabilityChecker,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async register(input: {
    appId: AppId; rewardCode: string; currencyCode: string; amountMinor: string;
    systemAccountKey: string; description: string;
  }): Promise<GameRewardDefinition> {
    if (!input.appId || !CODE.test(input.rewardCode) || !/^[A-Z][A-Z0-9_]{0,15}$/.test(input.currencyCode)
      || !AMOUNT.test(input.amountMinor) || !/^[a-z][a-z0-9._-]{0,63}$/.test(input.systemAccountKey)
      || typeof input.description !== "string" || !input.description.trim() || input.description.length > 160) {
      throw new InvalidGameRewardInputError();
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repo.register({ ...input, now: this.clock() });
  }

  async get(input: { appId: AppId; rewardCode: string }): Promise<GameRewardDefinition> {
    if (!input.appId || !CODE.test(input.rewardCode)) throw new InvalidGameRewardInputError();
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repo.get(input);
  }

  async grant(input: {
    appId: AppId; appUserId: AppUserId; rewardCode: string;
    idempotencyKey: string; metadata?: Readonly<Record<string, unknown>>;
  }): Promise<{ readonly grant: GameRewardGrant; readonly ledger: GameWalletLedgerEntry }> {
    if (!input.appId || !input.appUserId || !CODE.test(input.rewardCode) || !KEY.test(input.idempotencyKey)
      || !validMetadata(input.metadata ?? {})) throw new InvalidGameRewardInputError();
    await this.capabilities.assertEnabled(input.appId, "gameData");
    const definition = await this.repo.get({ appId: input.appId, rewardCode: input.rewardCode });
    const ledger = await this.wallet.creditReward({
      appId: input.appId, appUserId: input.appUserId, currencyCode: definition.currencyCode,
      amountMinor: definition.amountMinor, idempotencyKey: input.idempotencyKey,
      systemAccountKey: definition.systemAccountKey,
      metadata: { ...(input.metadata ?? {}), _rewardCode: definition.rewardCode },
    }, GAME_REWARD_CREDIT_TOKEN);
    const grant = await this.repo.getGrant({ appId: input.appId, idempotencyKey: input.idempotencyKey });
    if (!grant || grant.ledgerId !== ledger.ledgerId) throw new Error("Reward grant record is missing or inconsistent.");
    return { grant, ledger };
  }

  private clock(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new TypeError("Reward clock must return a valid Date.");
    return new Date(value);
  }
}
