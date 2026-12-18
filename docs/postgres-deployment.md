# PostgreSQL deployment model

## Supported connection topology

SocialCore currently has two distinct PostgreSQL access paths. They are not interchangeable.

### 1. Trusted SocialCore service connection

The `PostgresPersistence` adapter accepts a `pg.Pool` and is a **trusted backend adapter**. Its queries span authentication, identity, sessions, friendships, messaging, notifications, moderation, audit, maintenance, and the global notification outbox. Most of these tables do not yet have tenant RLS policies.

Therefore:

- Construct the adapter with a server-only service pool, never with a browser/client credential or a tenant login pool.
- Treat every method on `PostgresPersistence`, the raw pool, and the legacy `SocialCoreRuntime` service properties as privileged in-process APIs.
- The service connection must have the database privileges required by the adapter. If it uses a role with `BYPASSRLS`, that role is highly privileged and must be restricted to the backend. Do not use a PostgreSQL superuser for routine application traffic.
- Do not assume that RLS protects queries made through this connection. The application service layer and authenticated request facade must enforce tenant and user scope.
- Keep migrations on a separate owner/migration credential. Do not run the application process as the schema owner.

### 2. Per-app tenant SQL connection

Migration `002_tenant_security.sql` supports a separate PostgreSQL LOGIN role for each app. RLS maps `session_user` to exactly one `app_id`. This path is intended for narrowly granted direct SQL access to the tables explicitly covered by the migration and role-provisioning guide.

- Never share a tenant login between apps.
- Tenant roles must not own tables, inherit privileged roles, or have `BYPASSRLS`.
- Do not use a tenant pool for the current full `PostgresPersistence` adapter. Its required table privileges and cross-domain operations are broader than the tenant grants.
- The current migration does not enable RLS on every SocialCore table. A tenant role must not be granted access to unprotected tables merely because the role is mapped.
- Do not use `SET app.current_id` or another caller-controlled GUC as tenant identity. The policy uses `session_user`.

## Connection-pool rules

- A pool is a credential boundary. Create separate pools for the trusted service role and each tenant role; never switch tenants by changing session variables on a shared connection.
- Set connection, idle, and statement timeouts appropriate to the host. Ensure transactions always commit or roll back before a client is returned to the pool.
- Use TLS when connecting across an untrusted network and keep connection strings in server-side secret management.
- On shutdown, stop accepting work and drain in-flight operations before ending pools. SocialCore runtime lifecycle handling drains operations using its owned pool; externally supplied pools remain owned by the host and must be closed by the host after the runtime has drained.

## Migration prerequisites

Migration `022_admin_search_trigram_indexes.sql` installs the trusted `pg_trgm` extension and GIN trigram indexes for the Admin Console's substring-search fields. The migration role needs the PostgreSQL `CREATE` privilege on the database to install this trusted extension. If database policy reserves extension installation for a DBA, have the DBA run `CREATE EXTENSION IF NOT EXISTS pg_trgm` first; the migration will then create the indexes. Do not grant the running application role database-level `CREATE` solely for migrations.

## Required production review

Before production deployment, verify all of the following against the actual PostgreSQL roles—not just mocked pools:

1. The migration role owns schema objects and is not used by the running service.
2. The service role can perform the required adapter operations but is not a superuser.
3. Each tenant role maps to exactly one app and cannot read or mutate another app's rows in the RLS-covered tables.
4. An unmapped tenant role sees no rows; a tenant cannot change its app mapping, assign `global_user_id`, or write consent/audit records.
5. Tenant roles cannot access tables that are not yet protected by RLS.
6. Cross-app and cross-user requests through `SocialCoreClient` fail closed, even when the caller supplies forged IDs in request data.
7. Operational APIs such as `SocialCoreAdmin`, notification outbox maintenance, raw persistence, and runtime service properties are reachable only from trusted backend code.

The repository's PostgreSQL integration suite exercises persistence behavior, but a passing suite does not by itself prove the production role topology. Run role-level tests using the same grants and role attributes planned for deployment.

## Current limitation

The current architecture is a trusted modular backend, not a fully isolated database-per-tenant or RLS-on-every-table system. The tenant-facing facade reduces actor-ID spoofing at the supported API boundary; it does not make legacy domain services safe to expose directly. Expanding RLS coverage and adding automated real-role cross-tenant tests remain production-hardening work.


## Admin substring-search performance

Migration `022_admin_search_trigram_indexes.sql` adds GIN trigram indexes for the columns used by Admin `ILIKE '%term%'` filters. These indexes are an acceleration path, not a guarantee that every search uses an index:

- PostgreSQL generally needs at least three consecutive useful characters to extract trigrams. Very short terms (one or two characters), punctuation-heavy terms, and low-selectivity patterns may still require a sequential or bitmap scan.
- The planner may correctly prefer a sequential scan on small tables or when a term matches a large fraction of rows. Do not force index scans to make a plan look faster.
- GIN indexes add write amplification and storage overhead. Monitor index size, write latency, and vacuum behavior as message volume grows.
- After bulk imports or major data changes, run `ANALYZE` (or rely on appropriately configured autovacuum) so the planner has current statistics.

Validate the actual workload on a production-like staging dataset with representative app IDs and search terms. Capture `EXPLAIN (ANALYZE, BUFFERS)` for the Admin users, messages, and conversations queries, including one-character, two-character, and three-or-more-character terms. Record planning/execution time, shared buffer hits/reads, rows removed by filters, and whether the trigram indexes are selected. Do not run `EXPLAIN ANALYZE` against sensitive production workloads without considering the cost of executing the query.

The conversation list also performs per-conversation latest-message and message-count lookups. The existing `social_messages_history_idx (app_id, conversation_id, message_sequence DESC)` supports those lookups, but exact count work remains proportional to the messages examined. If conversation-list latency becomes material, consider a transactionally maintained message-count/last-message summary rather than adding redundant indexes blindly.


## Capacity planning and load validation

A PostgreSQL pool is a concurrency limiter, not a target to size to the number of online users. Twenty thousand connected game clients must not imply twenty thousand database connections. Keep application concurrency, request queues, and database connection concurrency as separate limits.

For each service replica, record its configured `max` pool size and calculate the deployment-wide upper bound:

`total service connections = replica count × pool max`

Add connections used by migration jobs, background workers, monitoring, and administrative processes. Keep the sum below the database's usable connection budget, leaving capacity for failover and operator access. Start with a conservative pool and increase it only when measurements show pool wait is a bottleneck and PostgreSQL has CPU, memory, and I/O headroom. Increasing pool size can reduce throughput when it causes excess context switching, lock contention, or memory pressure.

Configure and observe, at minimum:

- `connectionTimeoutMillis` so requests fail predictably instead of waiting indefinitely for a slot.
- `idleTimeoutMillis` and an explicit pool shutdown path.
- PostgreSQL `statement_timeout` and `idle_in_transaction_session_timeout` appropriate to the workload.
- Pool total, idle, and waiting counts; acquisition wait duration; connection errors; transaction duration; and query latency.
- PostgreSQL active connections, CPU, memory, I/O, lock waits, deadlocks, and replication lag where applicable.

Do not publish a universal pool size: the correct value depends on database capacity, replica count, query mix, and transaction duration. If using PgBouncer, validate the selected pooling mode against the actual driver's prepared-statement behavior, session state, advisory locks, and transaction boundaries before production rollout. Do not assume transaction pooling is compatible without an integration test.

### Staged 20K-online-user validation

Treat 20,000 concurrent online users as a load-test target, not a capacity claim. Use a production-like staging database and representative data cardinalities. Ramp through 1K, 5K, 10K, and 20K simulated online users; hold each stage long enough to observe steady state, then repeat with multiple service replicas.

The workload should mix presence heartbeats and friend-presence reads with realistic rates of friendship changes, message sends, notification reads, and outbox delivery. Avoid a test that only opens idle sockets: it does not exercise SocialCore's database hot paths.

Capture per-stage throughput, error and timeout rates, p50/p95/p99 latency, pool wait, query latency, database CPU/memory/I/O, active connections, lock waits, and replication lag. Preserve the workload profile, seed-data scale, environment configuration, and results so regressions can be compared. Establish service-level objectives before declaring a stage successful. Run these benchmarks outside required CI; CI should retain deterministic functional and integration tests rather than requiring 20K-user infrastructure.
