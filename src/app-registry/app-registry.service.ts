import type { AppId } from "../identity/identity.types.js";
import {
  AppNotFoundError,
  AppRegistryConflictError,
  InvalidAppRegistrationError,
  type AppRegistration,
  type AppRegistryPort,
  type RegisterAppInput,
} from "./app-registry.types.js";

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export class AppRegistryService {
  constructor(
    private readonly repository: AppRegistryPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async register(input: RegisterAppInput): Promise<AppRegistration> {
    const normalized = this.validateAndNormalize(input);

    if (await this.repository.findById(normalized.appId)) {
      throw new AppRegistryConflictError("An application with this appId already exists.");
    }

    if (await this.repository.findBySlug(normalized.slug)) {
      throw new AppRegistryConflictError("An application with this slug already exists.");
    }

    const timestamp = this.now();
    const app: AppRegistration = {
      ...normalized,
      status: "active",
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    // The adapter must translate unique-constraint violations to
    // AppRegistryConflictError to handle concurrent registration safely.
    await this.repository.create(app);
    return app;
  }

  async getById(appId: AppId): Promise<AppRegistration> {
    const app = await this.repository.findById(appId);
    if (!app) throw new AppNotFoundError(appId);
    return app;
  }

  async list(): Promise<readonly AppRegistration[]> {
    return this.repository.list();
  }

  async suspend(appId: AppId): Promise<AppRegistration> {
    return this.changeStatus(appId, "suspended");
  }

  async activate(appId: AppId): Promise<AppRegistration> {
    return this.changeStatus(appId, "active");
  }

  private async changeStatus(
    appId: AppId,
    status: AppRegistration["status"],
  ): Promise<AppRegistration> {
    const current = await this.getById(appId);
    if (current.status === status) return current;

    const updated: AppRegistration = {
      ...current,
      status,
      updatedAt: this.now(),
    };

    await this.repository.update(updated);
    return updated;
  }

  private validateAndNormalize(input: RegisterAppInput): RegisterAppInput {
    const slug = input.slug.trim().toLowerCase();
    const displayName = input.displayName.trim();

    if (!input.appId.trim()) {
      throw new InvalidAppRegistrationError("appId is required.");
    }
    if (!SLUG_PATTERN.test(slug)) {
      throw new InvalidAppRegistrationError(
        "slug must be 1-63 lowercase letters, numbers, or hyphens; it cannot start or end with a hyphen.",
      );
    }
    if (!displayName || displayName.length > 100) {
      throw new InvalidAppRegistrationError("displayName must contain 1-100 characters.");
    }

    return { appId: input.appId, slug, displayName };
  }
}
