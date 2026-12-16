import type { AppId } from "../identity/identity.types.js";
import type { AuditService } from "../audit/audit.service.js";
import type { SocialCoreAdminMonitoring } from "./admin-monitoring.service.js";

export interface AdminMonitoringPrincipal {
  readonly id: string;
  /** Explicit app allow-list returned by the host's trusted admin authenticator. */
  readonly appIds: readonly AppId[];
}

export interface AdminMonitoringRequest {
  readonly method: string;
  readonly path: string;
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly correlationId: string;
  /** Opaque host request (e.g. Fastify/Express request); never interpreted by this package. */
  readonly hostRequest: unknown;
}

export interface AdminMonitoringResponse {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

export type AdminMonitoringAuthenticator =
  (request: AdminMonitoringRequest) => Promise<AdminMonitoringPrincipal | null>;

/**
 * Framework-neutral, read-only admin HTTP handler.
 * The host MUST provide an authenticator backed by its trusted admin identity
 * provider. The app scope is taken from the URL and checked against the
 * authenticator's server-derived allow-list; request bodies cannot grant scope.
 */
export class AdminMonitoringApi {
  constructor(
    private readonly monitoring: SocialCoreAdminMonitoring,
    private readonly audit: AuditService,
    private readonly authenticate: AdminMonitoringAuthenticator,
  ) {}

  async handle(request: AdminMonitoringRequest): Promise<AdminMonitoringResponse> {
    if (request.method.toUpperCase() !== "GET") {
      return { status: 405, body: { error: "METHOD_NOT_ALLOWED" } };
    }
    if (!request.correlationId?.trim() || request.correlationId.length > 128) {
      return { status: 400, body: { error: "INVALID_CORRELATION_ID" } };
    }

    const match = /^\/admin\/apps\/([A-Za-z0-9_-]{1,128})\/(messages|conversations)$/.exec(request.path);
    if (!match) return { status: 404, body: { error: "NOT_FOUND" } };
    const endpoint = endpoint;
    if (endpoint !== "messages" && endpoint !== "conversations") {
      return { status: 404, body: { error: "NOT_FOUND" } };
    }

    let principal: AdminMonitoringPrincipal | null;
    try {
      principal = await this.authenticate(request);
    } catch {
      return { status: 503, body: { error: "ADMIN_AUTH_UNAVAILABLE" } };
    }
    if (!principal || !principal.id?.trim() || !Array.isArray(principal.appIds)) {
      return { status: 401, body: { error: "UNAUTHENTICATED" } };
    }

    const appId = match[1] as AppId;
    if (!principal.appIds.includes(appId)) {
      await this.audit.record({
        appId, actor: { type: "admin", id: principal.id },
        action: "admin.monitoring.read", resourceType: endpoint,
        outcome: "denied", reasonCode: "APP_SCOPE_DENIED",
        correlationId: request.correlationId, metadata: { endpoint: endpoint },
      });
      return { status: 403, body: { error: "FORBIDDEN" } };
    }

    const query = request.query ?? {};
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    const offset = query.offset === undefined ? 0 : Number(query.offset);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isInteger(offset) || offset < 0 ||
        (query.search?.length ?? 0) > 200) {
      return { status: 400, body: { error: "INVALID_QUERY" } };
    }

    try {
      let data: unknown;
      if (endpoint === "messages") {
        const from = query.from ? new Date(query.from) : undefined;
        const to = query.to ? new Date(query.to) : undefined;
        if ((from && !Number.isFinite(from.getTime())) || (to && !Number.isFinite(to.getTime())) ||
            (from && to && from > to)) {
          return { status: 400, body: { error: "INVALID_DATE_RANGE" } };
        }
        data = await this.monitoring.listMessages({
          appId, limit, offset, ...(query.search ? { search: query.search } : {}),
          ...(from ? { from } : {}), ...(to ? { to } : {}),
        });
      } else {
        data = await this.monitoring.listConversations({
          appId, limit, offset, ...(query.search ? { search: query.search } : {}),
        });
      }

      // Do not return sensitive monitoring data unless its access event is durable.
      await this.audit.record({
        appId, actor: { type: "admin", id: principal.id },
        action: "admin.monitoring.read", resourceType: endpoint,
        outcome: "success", correlationId: request.correlationId,
        metadata: { endpoint: endpoint, limit, offset, searched: Boolean(query.search) },
      });
      return { status: 200, body: { data } };
    } catch {
      try {
        await this.audit.record({
          appId, actor: { type: "admin", id: principal.id },
          action: "admin.monitoring.read", resourceType: endpoint,
          outcome: "failure", reasonCode: "MONITORING_READ_FAILED",
          correlationId: request.correlationId, metadata: { endpoint: endpoint },
        });
      } catch {
        // Preserve the redacted failure response; never expose internal errors.
      }
      return { status: 500, body: { error: "ADMIN_MONITORING_FAILED" } };
    }
  }
}
