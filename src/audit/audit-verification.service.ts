import type { AuditChainVerification, AuditChainVerificationPort } from "./audit-verification.types.js";

export class AuditChainVerificationService {
  constructor(private readonly port: AuditChainVerificationPort) {}

  async verify(input: { appId: string }): Promise<AuditChainVerification> {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        typeof input.appId !== "string" || !input.appId.trim() || input.appId.length > 128) {
      throw new TypeError("A valid appId is required.");
    }
    return this.port.verifyChain(input.appId);
  }
}
