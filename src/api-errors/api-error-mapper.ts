export type ApiErrorCategory = "validation" | "unauthenticated" | "forbidden" | "not_found" | "conflict" | "rate_limited" | "unavailable" | "internal";
export interface ApiErrorDefinition { readonly status: number; readonly code: string; readonly category: ApiErrorCategory; readonly message: string; }
export interface MappedApiError { readonly status: number; readonly body: { readonly error: { readonly code: string; readonly category: ApiErrorCategory; readonly message: string; }; }; }
export type ErrorConstructor<T extends Error = Error> = abstract new (...args: any[]) => T;
/** Explicit allow-list mapper. Unknown errors are redacted; messages and stacks are never serialized. */
export class ApiErrorMapper {
  private readonly registrations = new Map<ErrorConstructor, ApiErrorDefinition>();
  constructor(private readonly fallback: ApiErrorDefinition = { status: 500, code: "INTERNAL_ERROR", category: "internal", message: "An unexpected error occurred." }) { this.validate(fallback); }
  register<T extends Error>(type: ErrorConstructor<T>, definition: ApiErrorDefinition): this {
    if (this.registrations.has(type)) throw new TypeError("An API mapping is already registered for this error type.");
    this.validate(definition); this.registrations.set(type, Object.freeze({ ...definition })); return this;
  }
  map(error: unknown): MappedApiError {
    let definition: ApiErrorDefinition | undefined;
    if (error instanceof Error) for (const [type, candidate] of this.registrations) if (error instanceof type) { definition = candidate; break; }
    const safe = definition ?? this.fallback;
    return Object.freeze({ status: safe.status, body: Object.freeze({ error: Object.freeze({ code: safe.code, category: safe.category, message: safe.message }) }) });
  }
  private validate(d: ApiErrorDefinition): void {
    if (!d || !Number.isInteger(d.status) || d.status < 400 || d.status > 599 || typeof d.code !== "string" || !/^[A-Z][A-Z0-9_]{1,63}$/.test(d.code) || !["validation","unauthenticated","forbidden","not_found","conflict","rate_limited","unavailable","internal"].includes(d.category) || typeof d.message !== "string" || !d.message.trim() || d.message.length > 300) throw new TypeError("Invalid API error definition.");
  }
}
