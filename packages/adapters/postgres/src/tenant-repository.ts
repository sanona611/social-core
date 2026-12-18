import type { QueryResult, SqlQuery, TenantTransaction } from "@social-core/core-foundation";

/**
 * Minimal repository base. Repositories receive a transaction whose appId is
 * fixed by the adapter; never accept tenant scope from request payloads.
 */
export abstract class TenantRepository {
  protected constructor(protected readonly transaction: TenantTransaction) {}

  protected query<Row = Record<string, unknown>>(query: SqlQuery): Promise<QueryResult<Row>> {
    return this.transaction.query<Row>(query);
  }

  protected get appId(): string {
    return this.transaction.appId;
  }
}
