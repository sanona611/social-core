import type { AppId, AppUserId, IdentityId, IdentityProvider, VerifiedExternalIdentity, ExternalIdentityRecord } from "../identity/identity.types.js";

export interface ResolveOrCreateAccountResult {
  readonly appUserId: AppUserId;
  readonly created: boolean;
}
export interface ResolveOrCreateAccountInput {
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly identityId: IdentityId;
  readonly identity: VerifiedExternalIdentity;
}
export interface ExternalIdentityRepository {
  attachAtomically(record: ExternalIdentityRecord): Promise<void>;
  resolveOrCreateAccountAtomically(input: ResolveOrCreateAccountInput): Promise<ResolveOrCreateAccountResult>;
  findByProviderIdentity(input: { appId: AppId; provider: IdentityProvider; issuer: string; subject: string }): Promise<ExternalIdentityRecord | null>;
  listForAccount(input: { appId: AppId; appUserId: AppUserId }): Promise<readonly ExternalIdentityRecord[]>;
  detachAtomically(input: { appId: AppId; appUserId: AppUserId; identityId: IdentityId }): Promise<boolean>;
}
export interface ExternalIdentityIdGenerator { generate(): IdentityId; }
export class ExternalIdentityConflictError extends Error {
  readonly code = "EXTERNAL_IDENTITY_CONFLICT";
  constructor() { super("This external identity is already attached to another account in this application."); this.name = "ExternalIdentityConflictError"; }
}
export class InvalidExternalIdentityError extends Error {
  readonly code = "INVALID_EXTERNAL_IDENTITY";
  constructor() { super("A verified external identity and valid account reference are required."); this.name = "InvalidExternalIdentityError"; }
}
export class ExternalIdentityRegistryService {
  constructor(private readonly repository: ExternalIdentityRepository, private readonly ids: ExternalIdentityIdGenerator) {}
  generateIdentityId(): IdentityId { return this.ids.generate(); }
  async attach(input: { appId: AppId; appUserId: AppUserId; identity: VerifiedExternalIdentity }): Promise<ExternalIdentityRecord> {
    const v = input.identity;
    if (!input.appId || !input.appUserId || !v || typeof v.provider !== "string" || !v.provider.trim() || v.provider.length > 64 ||
        typeof v.issuer !== "string" || !v.issuer.trim() || v.issuer.length > 512 ||
        typeof v.subject !== "string" || !v.subject.trim() || v.subject.length > 1024 ||
        !(v.verifiedAt instanceof Date) || !Number.isFinite(v.verifiedAt.getTime())) throw new InvalidExternalIdentityError();
    const record: ExternalIdentityRecord = { id: this.ids.generate(), appId: input.appId, appUserId: input.appUserId,
      provider: v.provider, issuer: v.issuer, subject: v.subject, verifiedAt: v.verifiedAt };
    try { await this.repository.attachAtomically(record); }
    catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && (error as {code?:string}).code === "23505") throw new ExternalIdentityConflictError();
      throw error;
    }
    return record;
  }
  async resolveOrCreateAccount(input: { appId: AppId; identity: VerifiedExternalIdentity; appUserId: AppUserId }): Promise<ResolveOrCreateAccountResult> {
    const v=input.identity;
    if (!input.appId || !input.appUserId || !v || typeof v.provider!=="string" || !v.provider.trim() || v.provider.length>64 ||
        typeof v.issuer!=="string" || !v.issuer.trim() || v.issuer.length>512 ||
        typeof v.subject!=="string" || !v.subject.trim() || v.subject.length>1024 ||
        !(v.verifiedAt instanceof Date) || !Number.isFinite(v.verifiedAt.getTime())) throw new InvalidExternalIdentityError();
    try {
      return await this.repository.resolveOrCreateAccountAtomically({
        appId:input.appId, appUserId:input.appUserId, identityId:this.ids.generate(), identity:v,
      });
    } catch (error) {
      if (typeof error==="object" && error!==null && "code" in error &&
          (error as {code?:string}).code==="23505") throw new ExternalIdentityConflictError();
      throw error;
    }
  }
  findAccount(input: { appId: AppId; provider: IdentityProvider; issuer: string; subject: string }) {
    return this.repository.findByProviderIdentity(input);
  }
  listForAccount(input: { appId: AppId; appUserId: AppUserId }) { return this.repository.listForAccount(input); }
  detach(input: { appId: AppId; appUserId: AppUserId; identityId: IdentityId }) { return this.repository.detachAtomically(input); }
}
