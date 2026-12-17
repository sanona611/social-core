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

const SHAREABLE_PERMISSIONS = [
  "profile.display_name", "profile.avatar", "profile.username",
  "profile.friends", "presence.online", "game.statistics",
] as const;

export class ConsentEngineService {
  constructor(
    private readonly repository: ConsentEnginePort,
    private readonly ids: ConsentIdGenerator,
    private readonly now: () => Date = () => new Date(),
    private readonly capabilities: AppCapabilityChecker,
  ) {
    if (typeof this.now !== "function") throw new TypeError("Consent clock must be a function.");
    if (!this.ids || typeof this.ids.generate !== "function") throw new TypeError("Consent ID generator must provide generate().");
  }

  private currentTime(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new TypeError("Consent clock must return a valid Date.");
    }
    return new Date(value.getTime());
  }

  private cloneConsent(consent: SharingConsent): SharingConsent {
    return {
      ...consent,
      grantedAt: new Date(consent.grantedAt.getTime()),
      revokedAt: consent.revokedAt ? new Date(consent.revokedAt.getTime()) : null,
    };
  }

  async grant(input: GrantConsentInput): Promise<SharingConsent> {
    this.validateScope(input);
    await this.assertIdentityEnabled(input.sourceAppId, input.targetAppId);
    const existing = await this.repository.findActive(input);
    if (existing) return this.cloneConsent(existing);

    const grantedAt = this.currentTime();
    const id = this.ids.generate();
    if (typeof id !== "string" || !id.trim() || id.length > 128) {
      throw new InvalidConsentRequestError("Consent ID generator returned an invalid identifier.");
    }
    const consent: SharingConsent = {
      id,
      globalUserId: input.globalUserId,
      sourceAppId: input.sourceAppId,
      targetAppId: input.targetAppId,
      permission: input.permission,
      grantedAt: new Date(grantedAt.getTime()),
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
      occurredAt: new Date(grantedAt.getTime()),
    };

    await this.repository.grantAtomically({
      consent: {
        ...consent,
        grantedAt: new Date(consent.grantedAt.getTime()),
      },
      auditEvent: {
        ...auditEvent,
        occurredAt: new Date(auditEvent.occurredAt.getTime()),
      },
    });
    return this.cloneConsent(consent);
  }

  async revoke(input: RevokeConsentInput): Promise<SharingConsent> {
    this.validateScope(input);
    if (typeof input.consentId !== "string" || !input.consentId.trim() || input.consentId.length > 128) {
      throw new InvalidConsentRequestError("consentId is required.");
    }
    await this.assertIdentityEnabled(input.sourceAppId, input.targetAppId);

    const revokedAt = this.currentTime();
    const auditEvent: ConsentAuditEvent = {
      type: "consent.revoked",
      consentId: input.consentId,
      globalUserId: input.globalUserId,
      sourceAppId: input.sourceAppId,
      targetAppId: input.targetAppId,
      permission: input.permission,
      policyVersion: input.policyVersion.trim(),
      occurredAt: new Date(revokedAt.getTime()),
    };
    const revoked = await this.repository.revokeAtomically({
      ...input,
      revokedAt: new Date(revokedAt.getTime()),
      auditEvent,
    });
    if (!revoked) throw new ConsentNotFoundError();
    return this.cloneConsent(revoked);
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
    return active ? { allowed: true, consentId: active.id } : { allowed: false, consentId: null };
  }

  private async assertIdentityEnabled(sourceAppId: SharingConsent["sourceAppId"], targetAppId: SharingConsent["targetAppId"]): Promise<void> {
    await this.capabilities.assertEnabled(sourceAppId, "identity");
    await this.capabilities.assertEnabled(targetAppId, "identity");
  }

  private validateScope(input: {
    readonly globalUserId: string;
    readonly sourceAppId: string;
    readonly targetAppId: string;
    readonly permission: string;
    readonly policyVersion?: string;
  }): void {
    if (!input || typeof input !== "object"
      || typeof input.globalUserId !== "string" || !input.globalUserId.trim() || input.globalUserId.length > 128
      || typeof input.sourceAppId !== "string" || !input.sourceAppId.trim() || input.sourceAppId.length > 128
      || typeof input.targetAppId !== "string" || !input.targetAppId.trim() || input.targetAppId.length > 128) {
      throw new InvalidConsentRequestError("Valid globalUserId, sourceAppId, and targetAppId are required.");
    }
    if (input.sourceAppId === input.targetAppId) {
      throw new InvalidConsentRequestError("Cross-app consent requires two different applications.");
    }
    if (!(SHAREABLE_PERMISSIONS as readonly string[]).includes(input.permission)) {
      throw new InvalidConsentRequestError("Permission is not shareable.");
    }
    if ("policyVersion" in input
      && (typeof input.policyVersion !== "string" || !input.policyVersion.trim() || input.policyVersion.length > 128)) {
      throw new InvalidConsentRequestError("A valid policyVersion is required.");
    }
  }
}
