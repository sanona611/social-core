# Avatars Module

The optional Avatars module stores private, app-scoped avatar objects through the Core `StorageAdapter` contract.

- Accepts decoded JPEG, PNG, and WebP content only; the client MIME type is never trusted.
- Rejects uploads above 5 MiB, dimensions above 6000px, and images above 24 million pixels.
- Uses Sharp to decode, apply orientation, crop/resize, and re-encode to WebP (512px maximum edge).
- Persisting the opaque object key happens inside the tenant-scoped PostgreSQL transaction.
- If reference persistence fails, the newly written object is removed best-effort.
- A failed deletion of a replaced object is reported as `cleanupPending`; the active reference remains valid.
- Storage objects are private; serve them only through an authenticated application endpoint.

Run `npm install`, `npm run typecheck`, and `npm test` in this package.
