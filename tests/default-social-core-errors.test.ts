import test from "node:test";
import assert from "node:assert/strict";
import { createSocialCoreApiErrorMapper } from "../src/api-errors/default-social-core-errors.js";
import { InvalidMessagingInputError, MessagingPermissionError, MessagingNotFoundError, MessagingConflictError } from "../src/messaging/messaging.types.js";
import { InvalidRefreshTokenError } from "../src/authentication/session-manager.service.js";

test("default mapper covers validation, authentication, permission, not-found and conflict errors", () => {
 const mapper = createSocialCoreApiErrorMapper();
 assert.equal(mapper.map(new InvalidMessagingInputError("secret")).status, 400);
 assert.equal(mapper.map(new InvalidRefreshTokenError()).status, 401);
 assert.equal(mapper.map(new MessagingPermissionError()).status, 403);
 assert.equal(mapper.map(new MessagingNotFoundError()).status, 404);
 assert.equal(mapper.map(new MessagingConflictError("private")).status, 409);
});
test("default mapper never exposes original domain error messages", () => {
 const mapped = createSocialCoreApiErrorMapper().map(new InvalidMessagingInputError("database detail"));
 assert.equal(mapped.body.error.message, "The request is invalid.");
 assert.equal(JSON.stringify(mapped).includes("database detail"), false);
});
test("unknown errors remain redacted", () => {
 const mapped = createSocialCoreApiErrorMapper().map(new Error("secret"));
 assert.equal(mapped.status, 500);
 assert.equal(mapped.body.error.code, "INTERNAL_ERROR");
});
