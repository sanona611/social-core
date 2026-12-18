import { SocialCoreError } from "./errors.js";
import { ModuleRegistry } from "./module-registry.js";
import type {
  ActorContext,
  AppContext,
  AppId,
  ModuleContext,
  SocialCoreLogger,
  SocialCoreState,
  SocialModule,
  TrustedIdentityProvider,
  VerifiedPrincipal,
} from "./types.js";

const noopLogger: SocialCoreLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export interface SocialCoreOptions {
  readonly app: { readonly id: AppId };
  readonly logger?: SocialCoreLogger;
  readonly modules?: readonly SocialModule<any>[];
  /** Optional server-side provider. Hosts may instead omit it and authenticate externally. */
  readonly identityProvider?: TrustedIdentityProvider;
}

export class SocialCore {
  readonly appId: AppId;
  readonly app: AppContext;
  readonly modules: ModuleRegistry;
  readonly #context: ModuleContext;
  readonly #identityProvider: TrustedIdentityProvider | undefined;
  readonly #issuedActors = new WeakSet<object>();
  #state: SocialCoreState = "created";
  #closePromise: Promise<void> | undefined;

  private constructor(options: SocialCoreOptions) {
    if (!options.app.id.trim()) {
      throw new SocialCoreError("INVALID_CONFIGURATION", "app.id must not be empty.");
    }
    this.appId = options.app.id.trim();
    this.app = Object.freeze({ id: this.appId });
    this.#identityProvider = options.identityProvider;
    this.modules = new ModuleRegistry();
    this.#context = Object.freeze({
      app: this.app,
      appId: this.appId,
      assertActor: (actor: ActorContext) => this.assertActor(actor),
      logger: options.logger ?? noopLogger,
    });
    for (const module of options.modules ?? []) this.modules.register(module);
  }

  static async create(options: SocialCoreOptions): Promise<SocialCore> {
    const core = new SocialCore(options);
    await core.initialize();
    return core;
  }

  get state(): SocialCoreState {
    return this.#state;
  }

  get isReady(): boolean {
    return this.#state === "ready";
  }

  getModule<TServices>(name: string): TServices {
    if (!this.isReady) {
      throw new SocialCoreError("INVALID_LIFECYCLE_STATE", "Modules can only be accessed while SocialCore is ready.");
    }
    return this.modules.get<TServices>(name);
  }

  /**
   * Verifies host credentials and issues an app-bound actor context.
   * Raw user IDs are never accepted as authentication credentials by Core.
   */
  async authenticate(credentials: unknown): Promise<ActorContext> {
    if (!this.isReady) {
      throw new SocialCoreError("INVALID_LIFECYCLE_STATE", "Authentication is only available while SocialCore is ready.");
    }
    if (!this.#identityProvider) {
      throw new SocialCoreError(
        "IDENTITY_PROVIDER_NOT_CONFIGURED",
        "No trusted identity provider is configured. Authenticate in the host and integrate a trusted provider.",
      );
    }

    let principal: VerifiedPrincipal | null;
    try {
      principal = await this.#identityProvider.authenticate(credentials, this.app);
    } catch (cause) {
      throw new SocialCoreError("AUTHENTICATION_FAILED", "The trusted identity provider rejected authentication.", { cause });
    }

    if (!principal || typeof principal.userId !== "string" || !principal.userId.trim()) {
      throw new SocialCoreError("AUTHENTICATION_FAILED", "Credentials did not resolve to a valid application user.");
    }

    return this.issueActor(principal);
  }

  /**
   * Issues an actor after the host has already authenticated the request.
   * SERVER-ONLY: call this only after verifying the host session/token. Never
   * expose this method through an untrusted client-facing endpoint.
   */
  issueActor(principal: VerifiedPrincipal): ActorContext {
    if (!this.isReady) {
      throw new SocialCoreError("INVALID_LIFECYCLE_STATE", "Actor contexts can only be issued while SocialCore is ready.");
    }
    if (!principal || typeof principal.userId !== "string" || !principal.userId.trim()) {
      throw new SocialCoreError("AUTHENTICATION_FAILED", "A verified principal with a non-empty userId is required.");
    }
    const actor: ActorContext = Object.freeze({
      appId: this.appId,
      userId: principal.userId.trim(),
      ...(principal.issuer ? { issuer: principal.issuer } : {}),
      ...(principal.subject ? { subject: principal.subject } : {}),
    });
    this.#issuedActors.add(actor);
    return actor;
  }

  /**
   * Must be called at service boundaries before using an actor for tenant data.
   * Actor contexts issued by another SocialCore instance are rejected.
   */
  assertActor(actor: ActorContext): void {
    if (!this.isReady) {
      throw new SocialCoreError("INVALID_LIFECYCLE_STATE", "Actor contexts can only be used while SocialCore is ready.");
    }
    if (!actor || typeof actor !== "object" || !this.#issuedActors.has(actor)) {
      throw new SocialCoreError("INVALID_ACTOR_CONTEXT", "Actor context was not issued by this SocialCore instance.");
    }
    if (actor.appId !== this.appId) {
      throw new SocialCoreError("CROSS_APP_ACCESS_DENIED", "Actor context belongs to a different application.");
    }
  }

  async close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise;
    if (this.#state === "closed") return;

    this.#state = "closing";
    this.#closePromise = (async () => {
      try {
        await this.modules.dispose();
      } finally {
        this.#state = "closed";
      }
    })();
    return this.#closePromise;
  }

  private async initialize(): Promise<void> {
    if (this.#state !== "created") {
      throw new SocialCoreError("INVALID_LIFECYCLE_STATE", "SocialCore can only be initialized once.");
    }
    this.#state = "initializing";
    try {
      await this.modules.initialize(this.#context);
      this.#state = "ready";
    } catch (error) {
      this.#state = "closed";
      throw error;
    }
  }
}
