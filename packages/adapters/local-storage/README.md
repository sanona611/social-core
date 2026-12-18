# Local Storage Adapter

Private, app-scoped filesystem implementation of the Core `StorageAdapter` contract. Intended for development and single-host deployments; use a private object-storage adapter for multi-host production deployments.

- Requires an absolute storage root.
- Restricts app IDs and object keys to safe path segments.
- Writes files with owner-only permissions and atomic rename.
- Enforces a configurable maximum object size.
- Never exposes filesystem paths as public URLs.
