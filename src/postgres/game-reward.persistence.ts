import type { Pool, QueryResultRow } from "pg";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { GameRewardRepository, GameRewardDefinition, GameRewardGrant } from "../game-data/game-reward.types.js";
import { GameRewardConflictError } from "../game-data/game-reward.types.js";

interface D extends QueryResultRow {
  app_id: string; reward_code: string; currency_code: string; amount_minor: string;
  system_account_key: string; description: string; created_at: Date;
}
interface G extends QueryResultRow {
  app_id: string; grant_id: string; reward_code: string; app_user_id: string;
  currency_code: string; amount_minor: string; ledger_id: string;
  idempotency_key: string; created_at: Date;
}
export class PostgresGameRewardPersistence implements GameRewardRepository {
  constructor(private readonly pool: Pool) {}
  async register(x: Omit<GameRewardDefinition,"createdAt"> & { now: Date }): Promise<GameRewardDefinition> {
    try {
      const r = await this.pool.query<D>(
        `INSERT INTO social_game_reward_definitions(app_id,reward_code,currency_code,amount_minor,system_account_key,description,created_at)
         VALUES($1,$2,$3,$4::numeric,$5,$6,$7)
         RETURNING app_id,reward_code,currency_code,amount_minor::text,system_account_key,description,created_at`,
        [x.appId,x.rewardCode,x.currencyCode,x.amountMinor,x.systemAccountKey,x.description,x.now],
      );
      return this.definition(r.rows[0]!);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new GameRewardConflictError("Reward code is already registered.");
      throw error;
    }
  }
  async get(x: { appId: AppId; rewardCode: string }): Promise<GameRewardDefinition> {
    const r = await this.pool.query<D>(
      `SELECT app_id,reward_code,currency_code,amount_minor::text,system_account_key,description,created_at
       FROM social_game_reward_definitions WHERE app_id=$1 AND reward_code=$2`,[x.appId,x.rewardCode],
    );
    if (!r.rows[0]) throw new GameRewardConflictError("Reward definition was not found.");
    return this.definition(r.rows[0]);
  }
  async getGrant(x: { appId: AppId; idempotencyKey: string }): Promise<GameRewardGrant | null> {
    const r = await this.pool.query<G>(
      `SELECT app_id,grant_id,reward_code,app_user_id,currency_code,amount_minor::text,ledger_id,idempotency_key,created_at
       FROM social_game_reward_grants WHERE app_id=$1 AND idempotency_key=$2`,[x.appId,x.idempotencyKey],
    );
    const row = r.rows[0];
    return row ? {
      appId: row.app_id as AppId, grantId: row.grant_id, rewardCode: row.reward_code,
      appUserId: row.app_user_id as AppUserId, currencyCode: row.currency_code,
      amountMinor: row.amount_minor, ledgerId: row.ledger_id,
      idempotencyKey: row.idempotency_key, createdAt: row.created_at,
    } : null;
  }
  private definition(row: D): GameRewardDefinition {
    return { appId: row.app_id as AppId, rewardCode: row.reward_code, currencyCode: row.currency_code,
      amountMinor: row.amount_minor, systemAccountKey: row.system_account_key,
      description: row.description, createdAt: row.created_at };
  }
}
