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
  constructor(private readonly repository: ExternalIdentityRepository, private readonly ids: ExternalIdentityIdGenerator) {
    if (!this.repository || typeof this.repository.attachAtomically !== "function" ||
        typeof this.repository.resolveOrCreateAccountAtomically !== "function" ||
        typeof this.repository.findByProviderIdentity !== "function" ||
        typeof this.repository.listForAccount !== "function" ||
        typeof this.repository.detachAtomically !== "function") {
      throw new TypeError("External identity repository must implement the complete persistence contract.");
    }
    if (!this.ids || typeof this.ids.generate !== "function") {
      throw new TypeError("External identity ID generator must provide generate().");
    }
  }

  private generateValidatedIdentityId(): IdentityId {
    const id = this.ids.generate();
    if (typeof id !== "string" || !id.trim() || id.length > 128) {
      throw new InvalidExternalIdentityError();
    }
    return id;
  }

  private copyVerifiedIdentity(identity: VerifiedExternalIdentity): VerifiedExternalIdentity {
    return {
      provider: identity.provider,
      issuer: identity.issuer,
      subject: identity.subject,
      verifiedAt: new Date(identity.verifiedAt.getTime()),
    };
  }

  private copyRecord(record: ExternalIdentityRecord): ExternalIdentityRecord {
    return { ...record, verifiedAt: new Date(record.verifiedAt.getTime()) };
  }

  generateIdentityId(): IdentityId { return this.generateValidatedIdentityId(); }
  async attach(input: { appId: AppId; appUserId: AppUserId; identity: VerifiedExternalIdentity }): Promise<ExternalIdentityRecord> {
    const v = input.identity;
    if (!input.appId || !input.appUserId || !v || typeof v.provider !== "string" || !v.provider.trim() || v.provider.length > 64 ||
        typeof v.issuer !== "string" || !v.issuer.trim() || v.issuer.length > 512 ||
        typeof v.subject !== "string" || !v.subject.trim() || v.subject.length > 1024 ||
        !(v.verifiedAt instanceof Date) || !Number.isFinite(v.verifiedAt.getTime())) throw new InvalidExternalIdentityError();
    const record: ExternalIdentityRecord = { id: this.generateValidatedIdentityId(), appId: input.appId, appUserId: input.appUserId,
      provider: v.provider, issuer: v.issuer, subject: v.subject, verifiedAt: new Date(v.verifiedAt.getTime()) };
    try { await this.repository.attachAtomically(this.copyRecord(record)); }
    catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && (error as {code?:string}).code === "23505") throw new ExternalIdentityConflictError();
      throw error;
    }
    return this.copyRecord(record);
  }
  async resolveOrCreateAccount(input: { appId: AppId; identity: VerifiedExternalIdentity; appUserId: AppUserId }): Promise<ResolveOrCreateAccountResult> {
    const v=input.identity;
    if (!input.appId || !input.appUserId || !v || typeof v.provider!=="string" || !v.provider.trim() || v.provider.length>64 ||
        typeof v.issuer!=="string" || !v.issuer.trim() || v.issuer.length>512 ||
        typeof v.subject!=="string" || !v.subject.trim() || v.subject.length>1024 ||
        !(v.verifiedAt instanceof Date) || !Number.isFinite(v.verifiedAt.getTime())) throw new InvalidExternalIdentityError();
    try {
      return await this.repository.resolveOrCreateAccountAtomically({
        appId:input.appId, appUserId:input.appUserId, identityId:this.generateValidatedIdentityId(), identity:this.copyVerifiedIdentity(v),
      });
    } catch (error) {
      if (typeof error==="object" && error!==null && "code" in error &&
          (error as {code?:string}).code==="23505") throw new ExternalIdentityConflictError();
      throw error;
    }
  }
  private validateLookup(input: { appId: AppId; provider: IdentityProvider; issuer: string; subject: string }): void {
    if (!input || typeof input.appId !== "string" || !input.appId.trim() || input.appId.length > 128 ||
        typeof input.provider !== "string" || !input.provider.trim() || input.provider.length > 64 ||
        typeof input.issuer !== "string" || !input.issuer.trim() || input.issuer.length > 512 ||
        typeof input.subject !== "string" || !input.subject.trim() || input.subject.length > 1024) {
      throw new InvalidExternalIdentityError();
    }
  }

  async findAccount(input: { appId: AppId; provider: IdentityProvider; issuer: string; subject: string }): Promise<ExternalIdentityRecord | null> {
    this.validateLookup(input);
    const record = await this.repository.findByProviderIdentity({ ...input });
    return record ? this.copyRecord(record) : null;
  }

  async listForAccount(input: { appId: AppId; appUserId: AppUserId }): Promise<readonly ExternalIdentityRecord[]> {
    if (!input || typeof input.appId !== "string" || !input.appId.trim() || input.appId.length > 128 ||
        typeof input.appUserId !== "string" || !input.appUserId.trim() || input.appUserId.length > 128) {
      throw new InvalidExternalIdentityError();
    }
    const records = await this.repository.listForAccount({ ...input });
    return records.map((record) => this.copyRecord(record));
  }

  async detach(input: { appId: AppId; appUserId: AppUserId; identityId: IdentityId }): Promise<boolean> {
    if (!input || typeof input.appId !== "string" || !input.appId.trim() || input.appId.length > 128 ||
        typeof input.appUserId !== "string" || !input.appUserId.trim() || input.appUserId.length > 128 ||
        typeof input.identityId !== "string" || !input.identityId.trim() || input.identityId.length > 128) {
      throw new InvalidExternalIdentityError();
    }
    return this.repository.detachAtomically({ ...input });
  }
}
