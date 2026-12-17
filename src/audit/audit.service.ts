import type { AppendAuditEventInput, AuditEvent, AuditValue, AuditLogPort, AuditEventIdGenerator } from "./audit.types.js";
import { InvalidAuditEventError, SENSITIVE_AUDIT_METADATA_KEYS } from "./audit.types.js";

const SENSITIVE_KEYS = new Set<string>(SENSITIVE_AUDIT_METADATA_KEYS);
const ACTOR_TYPES = new Set(["user", "admin", "service", "system"]);
const OUTCOMES = new Set(["success", "denied", "failure"]);
const SENSITIVE_KEY_PARTS = new Set(["authorization", "access", "refresh", "token", "password", "secret", "cookie", "proof"]);

export class AuditService {
  constructor(
    private readonly log: AuditLogPort,
    private readonly ids: AuditEventIdGenerator,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (!log || typeof log.appendAtomically !== "function") throw new TypeError("Audit log must implement appendAtomically.");
    if (!ids || typeof ids.generate !== "function") throw new TypeError("Audit ID generator must implement generate.");
    if (typeof now !== "function") throw new TypeError("Audit clock must be a function.");
  }

  private currentTime(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new InvalidAuditEventError("The audit clock must return a valid Date.");
    }
    return new Date(value.getTime());
  }

  async record(input: AppendAuditEventInput): Promise<AuditEvent> {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new InvalidAuditEventError("An audit event is required.");
    }
    this.required(input.appId, "appId");
    if (!input.actor || typeof input.actor !== "object" || Array.isArray(input.actor)
      || !ACTOR_TYPES.has(input.actor.type)) {
      throw new InvalidAuditEventError("A valid actor is required.");
    }
    this.required(input.actor.id, "actor.id");
    this.required(input.action, "action");
    this.required(input.resourceType, "resourceType");
    this.required(input.correlationId, "correlationId");
    if (!OUTCOMES.has(input.outcome)) {
      throw new InvalidAuditEventError("A valid audit outcome is required.");
    }

    if (input.appId.length > 128 || input.actor.id.length > 256 ||
        input.action.length > 128 || input.resourceType.length > 128 ||
        input.correlationId.length > 128) {
      throw new InvalidAuditEventError("An audit identifier exceeds its maximum length.");
    }
    if (input.resourceId != null && (typeof input.resourceId !== "string" || input.resourceId.length > 256)) {
      throw new InvalidAuditEventError("resourceId must be a string of at most 256 characters.");
    }
    if (input.reasonCode != null && (typeof input.reasonCode !== "string" || input.reasonCode.length > 128)) {
      throw new InvalidAuditEventError("reasonCode must be a string of at most 128 characters.");
    }

    const metadata = this.validateMetadata(input.metadata ?? {});
    const occurredAt = this.currentTime();
    const id = this.ids.generate();
    if (typeof id !== "string" || !id.trim() || id.length > 128) {
      throw new InvalidAuditEventError("The audit event ID generator returned an invalid ID.");
    }
    const event: AuditEvent = {
      ...input,
      id,
      occurredAt: new Date(occurredAt.getTime()),
      metadata,
    };
    return this.log.appendAtomically(event);
  }

  private required(value: unknown, field: string): asserts value is string {
    if (typeof value !== "string" || !value.trim()) {
      throw new InvalidAuditEventError(`${field} is required.`);
    }
  }

  private validateMetadata(value: Readonly<Record<string, AuditValue>>): Readonly<Record<string, AuditValue>> {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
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
        const prototype = Object.getPrototypeOf(item);
        if (prototype !== Object.prototype && prototype !== null) {
          throw new InvalidAuditEventError("metadata objects must be plain objects.");
        }
        const output = Object.create(null) as Record<string, AuditValue>;
        for (const [key, nested] of Object.entries(item)) {
          const normalizedKey = key
            .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_+|_+$/g, "");
          const keyParts = normalizedKey.split("_").filter(Boolean);
          if (SENSITIVE_KEYS.has(normalizedKey) || keyParts.some((part) => SENSITIVE_KEY_PARTS.has(part))) {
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


/** Validate and defensively copy a complete event before any persistence adapter stores it. */
export async function validateAuditEvent(event: AuditEvent): Promise<AuditEvent> {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    throw new InvalidAuditEventError("An audit event is required.");
  }
  let validated: AuditEvent | undefined;
  const validator = new AuditService(
    { appendAtomically: async (value) => { validated = value; return value; } },
    { generate: () => event.id },
    () => event.occurredAt,
  );
  await validator.record(event);
  if (!validated) throw new InvalidAuditEventError("The audit event could not be validated.");
  return validated;
}
