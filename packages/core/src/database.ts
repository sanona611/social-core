/** Parameterized SQL statement. Values must always be passed separately from SQL text. */
export interface SqlQuery {
  readonly text: string;
  readonly values?: readonly unknown[];
}

export interface QueryResult<Row = Record<string, unknown>> {
  readonly rows: readonly Row[];
  readonly rowCount: number;
}

export interface SqlExecutor {
  query<Row = Record<string, unknown>>(query: SqlQuery): Promise<QueryResult<Row>>;
}

export type TransactionIsolation = "read committed" | "repeatable read" | "serializable";

export interface TransactionOptions {
  readonly isolationLevel?: TransactionIsolation;
  readonly readOnly?: boolean;
}

export interface TenantTransaction extends SqlExecutor {
  /** Trusted app scope fixed when the transaction was opened. */
  readonly appId: string;
}

export interface DatabaseAdapter {
  /**
   * Opens a transaction bound to exactly one application.
   * Implementations must establish tenant context before invoking work.
   */
  transaction<T>(
    appId: string,
    work: (transaction: TenantTransaction) => Promise<T>,
    options?: TransactionOptions,
  ): Promise<T>;
  close(): Promise<void>;
}
