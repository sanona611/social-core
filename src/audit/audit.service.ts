import type { AppendAuditEventInput, AuditEvent, AuditValue, AuditLogPort, AuditEventIdGenerator } from "./audit.types.js";
import { InvalidAuditEventError, SENSITIVE_AUDIT_METADATA_KEYS } from "./audit.types.js";

const SENSITIVE_KEYS = new Set<string>(SENSITIVE_AUDIT_METADATA_KEYS);

export class AuditService {
  constructor(
    private readonly log: AuditLogPort,
    private readonly ids: AuditEventIdGenerator,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async record(input: AppendAuditEventInput): Promise<AuditEvent> {
    this.required(input.appId, "appId");
    this.required(input.actor.id, "actor.id");
    this.required(input.action, "action");
    this.required(input.resourceType, "resourceType");
    this.required(input.correlationId, "correlationId");

    if (input.appId.length > 128 || input.actor.id.length > 256 ||
        input.action.length > 128 || input.resourceType.length > 128 ||
        input.correlationId.length > 128) {
      throw new InvalidAuditEventError("An audit identifier exceeds its maximum length.");
    }
    if (input.resourceId != null && input.resourceId.length > 256) {
      throw new InvalidAuditEventError("resourceId exceeds its maximum length.");
    }
    if (input.reasonCode != null && input.reasonCode.length > 128) {
      throw new InvalidAuditEventError("reasonCode exceeds its maximum length.");
    }

    const metadata = this.validateMetadata(input.metadata ?? {});
    const event: AuditEvent = {
      ...input,
      id: this.ids.generate(),
      occurredAt: this.now(),
      metadata,
    };
    return this.log.appendAtomically(event);
  }

  private required(value: string, field: string): void {
    if (!value || !value.trim()) throw new InvalidAuditEventError(`${field} is required.`);
  }

  private validateMetadata(value: Readonly<Record<string, AuditValue>>): Readonly<Record<string, AuditValue>> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new InvalidAuditEventError("metadata must be a plain object.");
    }
    const visit = (item: AuditValue, depth: number): AuditValue => {
      if (depth > 5) throw new InvalidAuditEventError("metadata nesting exceeds five levels.");
      if (typeof item === "string") {
        if (item.length > 512) throw new InvalidAuditEventError("metadata string is too long.");
        return item;
      }
      if (item === null || typeof item === "boolean") return item;
      if (typeof item === "number") {
        if (!Number.isFinite(item)) throw new InvalidAuditEventError("metadata numbers must be finite.");
        return item;
      }
      if (Array.isArray(item)) {
        if (item.length > 50) throw new InvalidAuditEventError("metadata arrays are limited to 50 items.");
        return item.map((entry) => visit(entry, depth + 1));
      }
      if (typeof item === "object") {
        const output: Record<string, AuditValue> = {};
        for (const [key, nested] of Object.entries(item)) {
          if (SENSITIVE_KEYS.has(key.toLowerCase().replaceAll("-", "_"))) {
            throw new InvalidAuditEventError(`Sensitive metadata key is forbidden: ${key}.`);
          }
          if (key.length > 64) throw new InvalidAuditEventError("metadata key is too long.");
          output[key] = visit(nested, depth + 1);
        }
        return output;
      }
      throw new InvalidAuditEventError("metadata contains an unsupported value.");
    };
    return visit(value, 0) as Readonly<Record<string, AuditValue>>;
  }
}
