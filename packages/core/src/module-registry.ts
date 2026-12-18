import { SocialCoreError } from "./errors.js";
import type { ModuleContext, SocialModule } from "./types.js";

export class ModuleRegistry {
  readonly #definitions = new Map<string, SocialModule<unknown>>();
  readonly #services = new Map<string, unknown>();
  #registrationOrder: string[] = [];

  register<TServices>(module: SocialModule<TServices>): this {
    if (!module.name.trim()) {
      throw new SocialCoreError("INVALID_CONFIGURATION", "Module name must not be empty.");
    }
    if (this.#definitions.has(module.name)) {
      throw new SocialCoreError("DUPLICATE_MODULE", `Module "${module.name}" is already registered.`);
    }
    this.#definitions.set(module.name, module as SocialModule<unknown>);
    return this;
  }

  has(name: string): boolean {
    return this.#definitions.has(name);
  }

  get<TServices>(name: string): TServices {
    if (!this.#services.has(name)) {
      throw new SocialCoreError("MODULE_NOT_FOUND", `Module "${name}" is not initialized or is not registered.`);
    }
    return this.#services.get(name) as TServices;
  }

  get initializedModules(): readonly string[] {
    return [...this.#registrationOrder];
  }

  async initialize(context: ModuleContext): Promise<void> {
    const order = this.#resolveOrder();

    try {
      for (const name of order) {
        const definition = this.#definitions.get(name)!;
        const services = await definition.register(context);
        this.#services.set(name, services);
        this.#registrationOrder.push(name);
      }
    } catch (cause) {
      await this.dispose();
      throw new SocialCoreError(
        "MODULE_INITIALIZATION_FAILED",
        "A module failed to initialize. Previously initialized modules were disposed.",
        { cause },
      );
    }
  }

  async dispose(): Promise<void> {
    const errors: unknown[] = [];
    for (const name of [...this.#registrationOrder].reverse()) {
      const definition = this.#definitions.get(name)!;
      try {
        await definition.dispose?.(this.#services.get(name));
      } catch (error) {
        errors.push(error);
      } finally {
        this.#services.delete(name);
      }
    }
    this.#registrationOrder = [];
    if (errors.length > 0) {
      throw new AggregateError(errors, "One or more modules failed to dispose.");
    }
  }

  #resolveOrder(): string[] {
    const state = new Map<string, "visiting" | "visited">();
    const order: string[] = [];

    const visit = (name: string, chain: string[]): void => {
      const current = state.get(name);
      if (current === "visited") return;
      if (current === "visiting") {
        throw new SocialCoreError(
          "MODULE_DEPENDENCY_CYCLE",
          `Module dependency cycle detected: ${[...chain, name].join(" -> ")}.`,
        );
      }

      const definition = this.#definitions.get(name);
      if (!definition) {
        throw new SocialCoreError(
          "MISSING_MODULE_DEPENDENCY",
          `Required module "${name}" is not registered.`,
        );
      }

      state.set(name, "visiting");
      for (const dependency of definition.dependencies ?? []) {
        if (!this.#definitions.has(dependency)) {
          throw new SocialCoreError(
            "MISSING_MODULE_DEPENDENCY",
            `Module "${name}" requires "${dependency}", but it is not registered.`,
          );
        }
        visit(dependency, [...chain, name]);
      }
      state.set(name, "visited");
      order.push(name);
    };

    for (const name of this.#definitions.keys()) visit(name, []);
    return order;
  }
}
