# SocialCore Profiles Module

App-scoped profile read/update capability for SocialCore V2.

## Usage

```ts
import { SocialCore } from "@social-core/core-foundation";
import { PostgresDatabase } from "@social-core/postgres";
import { createProfilesModule, type ProfilesServices } from "@social-core/profiles";

const database = new PostgresDatabase({ connectionString: process.env.DATABASE_URL });
const social = await SocialCore.create({
  app: { id: "my-app" },
  modules: [createProfilesModule({ database })],
});

const actor = social.issueActor({ userId: verifiedHostUser.id }); // server-side only
const profiles = social.getModule<ProfilesServices>("profiles");
await profiles.updateMyProfile(actor, { displayName: "Ada", bio: "Builder" });
```

The host must authenticate the request before calling `issueActor`. Never expose that method to untrusted clients.

## API

- `getMyProfile(actor)`: returns the authenticated user's profile or `null`.
- `updateMyProfile(actor, input)`: creates or updates the authenticated user's profile.

Display names are trimmed and limited to 1–80 characters. Bio is trimmed and limited to 500 characters. Profile records are scoped by the SocialCore app context; callers cannot select another app or user through request input. Actor instances must be issued by the same SocialCore instance that owns the module.

## Architecture and persistence

- `ProfileRepository` owns parameterized SQL reads and upserts.
- The module service owns actor validation, input normalization, and transaction boundaries.
- The repository receives only a `TenantTransaction`; its app scope is read from the transaction and cannot be supplied by request input.
- Reads use read-only transactions. Writes use a single atomic PostgreSQL upsert, so concurrent updates cannot produce partially written profile rows; the last committed update wins.
- Returned profile objects are immutable snapshots.

Requires the baseline PostgreSQL migration `001_initial_schema`, which creates `social_profiles` with an app-scoped primary key and RLS. The baseline schema includes `bio` as an empty-string default. Run migrations using the PostgreSQL migration manager before enabling the module. The runtime database role needs `SELECT`, `INSERT`, and `UPDATE` privileges on `public.social_profiles`; keep migration privileges separate.
