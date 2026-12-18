export type AppId = string;

export interface AppContext {
  readonly id: AppId;
}

export interface VerifiedPrincipal {
  /** Stable identifier assigned by the host application's identity system. */
  readonly userId: string;
  readonly issuer?: string;
  readonly subject?: string;
}

/**
 * Server-side identity boundary. Implementations must verify credentials
 * cryptographically or through a trusted host session; never trust a raw userId.
 */
export interface TrustedIdentityProvider {
  authenticate(
    credentials: unknown,
    app: AppContext,
  ): Promise<VerifiedPrincipal | null>;
}

export interface ActorContext {
  readonly appId: AppId;
  readonly userId: string;
  readonly issuer?: string;
  readonly subject?: string;
}

export interface SocialCoreLogger {
  info(message: string, context?: Readonly<Record<string, unknown>>): void;
  warn(message: string, context?: Readonly<Record<string, unknown>>): void;
  error(message: string, context?: Readonly<Record<string, unknown>>): void;
}

export interface ModuleContext {
  /** Validates that an actor was issued by this SocialCore instance. */
  readonly assertActor: (actor: ActorContext) => void;
  readonly app: AppContext;
  /** @deprecated Use app.id. Retained for compatibility during V2 foundation work. */
  readonly appId: AppId;
  readonly logger: SocialCoreLogger;
}

export interface SocialModule<TServices = unknown> {
  readonly name: string;
  readonly dependencies?: readonly string[];
  register(context: ModuleContext): TServices | Promise<TServices>;
  dispose?(services: TServices): void | Promise<void>;
}

export type SocialCoreState = "created" | "initializing" | "ready" | "closing" | "closed";
