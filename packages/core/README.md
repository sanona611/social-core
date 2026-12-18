# SocialCore Core Foundation

Framework-neutral lifecycle and module registry for SocialCore V2.

## Current scope

- Application-scoped core instance.
- Explicit module registration.
- Dependency validation and topological initialization.
- Duplicate module and dependency-cycle detection.
- Reverse-order disposal.
- Initialization rollback when a module fails.
- Stable typed error codes.

No database, authentication provider, profile, friendship, messaging, or game logic belongs in this package.

## Development

Requires Node.js 20+.

```bash
npm install
npm run typecheck
npm test
```

## Minimal usage

```ts
import { SocialCore } from "@social-core/core-foundation";

const social = await SocialCore.create({
  app: { id: "my-app" },
});

await social.close();
```

## Registering a module

```ts
const social = await SocialCore.create({
  app: { id: "my-app" },
  modules: [
    {
      name: "profiles",
      register: async ({ appId }) => new ProfileService(appId),
      dispose: async (service) => service.close(),
    },
    {
      name: "messaging",
      dependencies: ["profiles"],
      register: async ({ appId }) => new MessagingService(appId),
    },
  ],
});
```

Module registration is explicit. Dependencies must be registered, are initialized first, and are disposed after their dependents.
