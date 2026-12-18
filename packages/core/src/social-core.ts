import { SocialCoreError } from "./errors.js";
import { ModuleRegistry } from "./module-registry.js";
import type { AppId, ModuleContext, SocialCoreLogger, SocialCoreState, SocialModule } from "./types.js";

const noopLogger: SocialCoreLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export interface SocialCoreOptions {
  readonly app: { readonly id: AppId };
  readonly logger?: SocialCoreLogger;
  readonly modules?: readonly SocialModule<unknown>[];
}

export class SocialCore {
  readonly appId: AppId;
  readonly modules: ModuleRegistry;
  readonly #context: ModuleContext;
  #state: SocialCoreState = "created";
  #closePromise: Promise<void> | undefined;

  private constructor(options: SocialCoreOptions) {
    if (!options.app.id.trim()) {
      throw new SocialCoreError("INVALID_CONFIGURATION", "app.id must not be empty.");
    }
    this.appId = options.app.id;
    this.modules = new ModuleRegistry();
    this.#context = Object.freeze({
      appId: this.appId,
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
