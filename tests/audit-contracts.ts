import type { AppendAuditEventInput, AuditEvent, AuditLogPort } from "../src/audit/index.js";
import { SENSITIVE_AUDIT_METADATA_KEYS } from "../src/audit/index.js";

type Assert<T extends true> = T;
type IsAssignable<From, To> = [From] extends [To] ? true : false;

type AuditRequiresAppScope = Assert<IsAssignable<Omit<AppendAuditEventInput, "appId">, AppendAuditEventInput> extends false ? true : false>;
type AuditRequiresActor = Assert<IsAssignable<Omit<AppendAuditEventInput, "actor">, AppendAuditEventInput> extends false ? true : false>;
type AuditRequiresCorrelation = Assert<IsAssignable<Omit<AppendAuditEventInput, "correlationId">, AppendAuditEventInput> extends false ? true : false>;

declare const event: AuditEvent;
declare const port: AuditLogPort;
void event;
void port;
void SENSITIVE_AUDIT_METADATA_KEYS;
