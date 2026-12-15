import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { ConsentDecision, SharingConsent } from "./consent.types.js";
import {
  ConsentNotFoundError,
  InvalidConsentRequestError,
  type ConsentAuditEvent,
  type ConsentEnginePort,
  type ConsentIdGenerator,
  type GrantConsentInput,
  type RevokeConsentInput,
} from "./consent-engine.types.js";

export class ConsentEngineService {
  constructor(
    private readonly repository: ConsentEnginePort,
    private readonly ids: ConsentIdGenerator,
    private readonly now: () => Date = () => new Date(),
    private readonly capabilities: AppCapabilityChecker,
  ) {}

  async grant(input: GrantConsentInput): Promise<SharingConsent> {
    this.validateScope(input);
    await this.assertIdentityEnabled(input.sourceAppId, input.targetAppId);
    const existing = await this.repository.findActive(input);
    if (existing) return existing;

    const grantedAt = this.now();
    const consent: SharingConsent = {
      id: this.ids.generate(),
      globalUserId: input.globalUserId,
      sourceAppId: input.sourceAppId,
      targetAppId: input.targetAppId,
      permission: input.permission,
      grantedAt,
      revokedAt: null,
      policyVersion: input.policyVersion.trim(),
    };
    const auditEvent: ConsentAuditEvent = {
      type: "consent.granted",
      consentId: consent.id,
      globalUserId: consent.globalUserId,
      sourceAppId: consent.sourceAppId,
      targetAppId: consent.targetAppId,
      permission: consent.permission,
      policyVersion: consent.policyVersion,
      occurredAt: grantedAt,
    };

    return this.repository.grantAtomically({ consent, auditEvent });
  }

  async revoke(input: RevokeConsentInput): Promise<SharingConsent> {
    this.validateScope(input);
    if (!input.consentId.trim()) {
      throw new InvalidConsentRequestError("consentId is required.");
    }
    if (!input.policyVersion.trim()) {
      throw new InvalidConsentRequestError("policyVersion is required.");
    }
    await this.assertIdentityEnabled(input.sourceAppId, input.targetAppId);

    const revokedAt = this.now();
    const auditEvent: ConsentAuditEvent = {
      type: "consent.revoked",
      consentId: input.consentId,
      globalUserId: input.globalUserId,
      sourceAppId: input.sourceAppId,
      targetAppId: input.targetAppId,
      permission: input.permission,
      policyVersion: input.policyVersion.trim(),
      occurredAt: revokedAt,
    };
    const revoked = await this.repository.revokeAtomically({
      ...input,
      revokedAt,
      auditEvent,
    });
    if (!revoked) throw new ConsentNotFoundError();
    return revoked;
  }

  async evaluate(input: {
    readonly globalUserId: SharingConsent["globalUserId"];
    readonly sourceAppId: SharingConsent["sourceAppId"];
    readonly targetAppId: SharingConsent["targetAppId"];
    readonly permission: SharingConsent["permission"];
  }): Promise<ConsentDecision> {
    this.validateScope(input);
    await this.assertIdentityEnabled(input.sourceAppId, input.targetAppId);
    const active = await this.repository.findActive(input);
    return active
      ? { allowed: true, consentId: active.id }
      : { allowed: false, consentId: null };
  }

  private async assertIdentityEnabled(sourceAppId: SharingConsent["sourceAppId"], targetAppId: SharingConsent["targetAppId"]): Promise<void> {
    await this.capabilities.assertEnabled(sourceAppId, "identity");
    await this.capabilities.assertEnabled(targetAppId, "identity");
  }

  private validateScope(input: {
    readonly sourceAppId: string;
    readonly targetAppId: string;
    readonly policyVersion?: string;
  }): void {
    if (!input.sourceAppId.trim() || !input.targetAppId.trim()) {
      throw new InvalidConsentRequestError("Both sourceAppId and targetAppId are required.");
    }
    if (input.sourceAppId === input.targetAppId) {
      throw new InvalidConsentRequestError("Cross-app consent requires two different applications.");
    }
    if ("policyVersion" in input && !input.policyVersion?.trim()) {
      throw new InvalidConsentRequestError("policyVersion is required.");
    }
  }
}
