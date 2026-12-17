import test from "node:test";
import assert from "node:assert/strict";
import { ApiErrorMapper } from "../src/api-errors/api-error-mapper.js";
import { createSocialCoreApiErrorMapper } from "../src/api-errors/default-social-core-errors.js";
import { InvalidProfileInputError, ProfileUsernameConflictError } from "../src/profile/profile.types.js";
import { InvalidRateLimitInputError } from "../src/rate-limit/rate-limit.types.js";
class InvalidInputError extends Error {}
test("maps registered errors to stable safe responses", () => {
 const mapper = new ApiErrorMapper().register(InvalidInputError, { status: 400, code: "INVALID_INPUT", category: "validation", message: "The request is invalid." });
 assert.deepEqual(mapper.map(new InvalidInputError("secret")), { status: 400, body: { error: { code: "INVALID_INPUT", category: "validation", message: "The request is invalid." } } });
});
test("redacts unknown errors and non-error values", () => {
 const mapper = new ApiErrorMapper();
 assert.equal(mapper.map(new Error("sensitive")).body.error.message, "An unexpected error occurred.");
 assert.equal(mapper.map("private").status, 500);
});
test("rejects duplicate registrations and invalid definitions", () => {
 const mapper = new ApiErrorMapper(), d = { status: 404, code: "NOT_FOUND", category: "not_found" as const, message: "Not found." };
 mapper.register(InvalidInputError, d);
 assert.throws(() => mapper.register(InvalidInputError, d), /already registered/);
 assert.throws(() => new ApiErrorMapper({ status: 200, code: "OK", category: "internal", message: "bad" }), /Invalid API error/);
});

test("default SocialCore mapper classifies invalid profile input and username conflicts", () => {
 const mapper = createSocialCoreApiErrorMapper();
 assert.deepEqual(mapper.map(new InvalidProfileInputError("private input")), {
  status: 400,
  body: { error: { code: "INVALID_REQUEST", category: "validation", message: "The request is invalid." } },
 });
 assert.deepEqual(mapper.map(new ProfileUsernameConflictError()), {
  status: 409,
  body: { error: { code: "RESOURCE_CONFLICT", category: "conflict", message: "The request conflicts with the current resource state." } },
 });
});

test("default SocialCore mapper classifies invalid rate-limit input as validation", () => {
 const mapped = createSocialCoreApiErrorMapper().map(new InvalidRateLimitInputError("sensitive details"));
 assert.deepEqual(mapped, {
  status: 400,
  body: { error: { code: "INVALID_REQUEST", category: "validation", message: "The request is invalid." } },
 });
});
