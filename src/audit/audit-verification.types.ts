export type AuditChainFailure = "sequence_gap" | "previous_hash_mismatch" | "event_hash_mismatch" | "head_mismatch";
export interface AuditChainVerification {
  readonly appId: string;
  readonly valid: boolean;
  readonly checkedEvents: number;
  readonly firstInvalidSequence: string | null;
  readonly failure: AuditChainFailure | null;
  readonly expectedHeadSequence: string;
  readonly actualHeadSequence: string;
}
export interface AuditChainVerificationPort {
  verifyChain(appId: string): Promise<AuditChainVerification>;
}
