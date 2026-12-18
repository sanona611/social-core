# SocialCore Core Foundation

Framework-neutral lifecycle, module registry, application context, and host-owned identity boundary for SocialCore V2.

## Current scope

- Application-scoped core instance and immutable app context.
- Explicit module registration and dependency validation.
- Reverse-order disposal and initialization rollback.
- Optional server-side trusted identity provider.
- Immutable actor contexts bound to the SocialCore instance.
- Rejection of fabricated or cross-instance actor contexts.
- Stable typed error codes.

No database vendor implementation, profile, friendship, messaging, or game logic belongs in this package. The package exports vendor-neutral database contracts from `database.ts`.

## Development

Requires Node.js 20+.

```bash
npm install
npm run typecheck
npm test
```

## Host-owned identity

The host may authenticate users itself and integrate a trusted server-side provider:

```ts
const social = await SocialCore.create({
  app: { id: "my-game" },
  identityProvider: {
    async authenticate(credentials, app) {
      const session = await hostAuth.verify(credentials);
      if (!session || !session.allowedApps.includes(app.id)) return null;
      return { userId: session.userId, issuer: "host-auth", subject: session.subject };
    },
  },
});

const actor = await social.authenticate(request.headers.authorization);
social.assertActor(actor);
```

The provider must verify credentials and app membership. It must not trust a raw user ID supplied by the client. Keep this integration on the server.\n\nIf the host already authenticated the request itself, trusted server code may call `social.issueActor({ userId: session.userId })`. This is a privileged server-side bridge; never expose it through a client-facing endpoint.

## App context

Modules receive an immutable `app` context during registration. Use its ID as the trusted tenant scope for repositories and services. Never take tenant scope from an untrusted request payload.
