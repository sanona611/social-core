# SocialCore V2 — App Context & Identity Foundation

## Scope

This document defines the first identity boundary for V2. It does not prescribe a login UI, token format, session store, or identity vendor.

## Application context

Every SocialCore instance is created for exactly one application identifier. The immutable `AppContext` is exposed as `social.app` and passed to module registration. Tenant-owned repositories and services must derive their application scope from this trusted context, not from request payload fields.

## Host-owned authentication

Authentication remains optional. A host may authenticate requests using its existing session, JWT, API gateway, or another trusted mechanism. If it wants SocialCore to verify credentials, it supplies a server-side `TrustedIdentityProvider`. If the host has already authenticated the request, its trusted server-side code may issue an actor with `social.issueActor({ userId })`.

The provider receives opaque credentials and the immutable application context, and returns a verified principal or `null`. It must validate signature, issuer, audience, expiry, revocation/session state, and any application membership rules appropriate to the host's authentication scheme.

A provider must never treat an arbitrary client-supplied `userId` as proof of identity.

## Actor context

`social.authenticate(credentials)` asks the configured provider to verify credentials and returns an immutable `ActorContext` containing the application ID and stable host user ID. Alternatively, `social.issueActor(principal)` creates the same context after the host has independently authenticated the request. This method is a server-only trust bridge and must never be exposed to untrusted clients.

An actor context is issued by one SocialCore instance. `social.assertActor(actor)` rejects fabricated contexts and contexts issued by another instance. Every tenant-facing service must perform equivalent actor/app authorization at its boundary; this in-memory check is an early guard, not a replacement for database scoping or authorization.

## Isolation rules

- Every tenant-owned query must include the trusted `appId` from the SocialCore instance.
- Never accept `appId` or `userId` from an untrusted request body as the authorization source.
- Validate resource ownership independently of authentication.
- Do not infer cross-app identity from matching user IDs, email addresses, or provider subjects.
- Cross-app linking is excluded from the default identity model.
- Database RLS, when enabled later, is defense in depth and must be transaction-scoped safely.

## Example

```ts
const social = await SocialCore.create({
  app: { id: "game-a" },
  identityProvider: hostIdentityProvider,
});

const actor = await social.authenticate(request.headers.authorization);\n// Or, after host-side verification: const actor = social.issueActor({ userId: session.userId });
social.assertActor(actor);

// Pass actor to module services; repositories still scope all operations by social.app.id.
```

## Security boundary

The trusted identity provider and `issueActor` must be used only in a server-side environment. Never bundle provider secrets or privileged verification code into browser/mobile clients. When the host authenticates externally and does not configure a provider, it must pass identity through a trusted server-side integration and must not expose direct client access to privileged SocialCore methods.
