export type AuditActorType = "user" | "admin" | "service" | "system";
export type AuditOutcome = "success" | "denied" | "failure";
export type AuditValue = string | number | boolean | null | readonly AuditValue[] | { readonly [key: string]: AuditValue };

export interface AuditActor {
  readonly type: AuditActorType;
  readonly id: string;
}

export interface AppendAuditEventInput {
  readonly appId: string;
  readonly actor: AuditActor;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId?: string | null;
  readonly outcome: AuditOutcome;
  readonly reasonCode?: string | null;
  readonly correlationId: string;
  /** Only non-sensitive, explicitly allowlisted metadata. Never pass request bodies or credentials. */
  readonly metadata?: Readonly<Record<string, AuditValue>>;
}

export interface AuditEvent extends AppendAuditEventInput {
  readonly id: string;
  readonly occurredAt: Date;
  readonly metadata: Readonly<Record<string, AuditValue>>;
}

export interface AuditLogPort {
  /**
   * Append-only persistence. The adapter must never update/delete events.
   * In one transaction it must allocate a per-app sequence, read the previous
   * hash, canonicalize the event, calculate its cryptographic hash, and append
   * the event plus chain metadata. Concurrent appends must serialize safely.
   */
  appendAtomically(event: AuditEvent): Promise<AuditEvent>;
}

export interface AuditEventIdGenerator {
  generate(): string;
}

export class InvalidAuditEventError extends Error {
  readonly code = "INVALID_AUDIT_EVENT";
  constructor(message: string) {
    super(message);
    this.name = "InvalidAuditEventError";
  }
}

export const SENSITIVE_AUDIT_METADATA_KEYS = [
  "authorization", "access_token", "refresh_token", "token", "password",
  "secret", "client_secret", "cookie", "set_cookie", "proof",
] as const;
