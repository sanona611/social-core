export type AppId = string;

export interface SocialCoreLogger {
  info(message: string, context?: Readonly<Record<string, unknown>>): void;
  warn(message: string, context?: Readonly<Record<string, unknown>>): void;
  error(message: string, context?: Readonly<Record<string, unknown>>): void;
}

export interface ModuleContext {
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
