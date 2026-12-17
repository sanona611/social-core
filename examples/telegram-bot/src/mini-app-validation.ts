import type { AppUserId } from "@social-core/core";

export interface MiniAppMessageInput {
  readonly recipientId: AppUserId;
  readonly body: string;
  readonly clientMessageId?: string;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const clientMessageIdPattern = /^[a-z0-9-]{16,64}$/i;

export function parseMiniAppMessageInput(value: unknown): MiniAppMessageInput | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const payload = value as Record<string, unknown>;
  if (typeof payload.recipientId !== "string" || !uuidPattern.test(payload.recipientId)) return null;
  if (typeof payload.body !== "string" || !payload.body.trim() || payload.body.length > 4000) return null;
  if (payload.clientMessageId !== undefined &&
      (typeof payload.clientMessageId !== "string" || !clientMessageIdPattern.test(payload.clientMessageId))) return null;
  return {
    recipientId: payload.recipientId as AppUserId,
    body: payload.body.trim(),
    ...(typeof payload.clientMessageId === "string" ? { clientMessageId: payload.clientMessageId } : {}),
  };
}

export interface MiniAppErrorResponse {
  readonly status: 400 | 413 | 500;
  readonly error: "INVALID_JSON" | "BODY_TOO_LARGE" | "INTERNAL_ERROR";
}

export function mapMiniAppRequestError(error: unknown): MiniAppErrorResponse {
  if (error instanceof Error && error.message === "BODY_TOO_LARGE") {
    return { status: 413, error: "BODY_TOO_LARGE" };
  }
  if (error instanceof SyntaxError) return { status: 400, error: "INVALID_JSON" };
  return { status: 500, error: "INTERNAL_ERROR" };
}
