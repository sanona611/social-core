# Performance, Load Testing, and Scalability

## Status and scope

This document defines the repeatable performance-validation contract for SocialCore. A target such as 20,000 online users is a workload objective, not a measured capacity statement. No throughput, latency, or maximum-user claim is valid until backed by a retained run against a production-like deployment.

The first performance pass prioritizes PostgreSQL-backed presence and messaging, notification outbox delivery, connection-pool saturation, and tenant-isolated query behavior. Redis and object storage are optional integrations and are not assumed to be available.

## Workload model

Model online users separately from active requests. The load generator must maintain virtual sessions and issue operations at configured rates; opening idle sockets alone is not a meaningful SocialCore load test.

Required scenarios:

1. Presence heartbeat: authenticated virtual users renew one lease per active session at the configured heartbeat interval. Include reconnects and multiple sessions per account.
2. Friend presence reads: users query bounded friend lists with realistic friend-degree distributions. Include privacy and block filtering.
3. Messaging: a configurable subset of users sends messages to accepted friends; readers fetch conversation pages. Include hot conversations and a long-tail distribution.
4. Notifications/outbox: message sends create notification work; workers claim, deliver, acknowledge, retry, and recover expired leases.
5. Mixed steady state: combine all above with realistic ratios, app distribution, and burst periods.
6. Failure/recovery: restart one application replica and one worker during load; inject bounded database latency and verify backpressure, retries, and recovery without duplicate acknowledged delivery.

Every scenario must specify virtual users, active-user fraction, operation rates, app count, friend-degree distribution, conversation/message cardinality, worker count, pool size per replica, replica count, ramp duration, steady-state duration, and cooldown.

## Required stages

Run the same seeded workload at 1K, 5K, 10K, and 20K concurrent online sessions. Hold each stage for at least 15 minutes after warm-up; extend the hold if the system has not reached steady state. Repeat the final stage with at least two application replicas and the intended worker topology.

The test environment must record exact versions and configuration for Node.js, SocialCore commit, PostgreSQL, extensions, host resources, pool configuration, and load-generator commit. Use a staging database with production-like indexes and representative data cardinalities. Never run destructive or unbounded load tests against production.

## Measurements

Collect time-series data at one-minute resolution and request-level latency histograms:

- Operation throughput by endpoint/use case and app.
- p50, p95, and p99 latency by operation.
- Error, timeout, retry, and rejected-request rates.
- Pool total/idle/waiting counts and connection-acquisition wait latency.
- PostgreSQL active connections, CPU, memory, disk I/O, cache hit ratio, lock waits, deadlocks, and replication lag.
- Query latency and rows/blocks read for presence, conversation-list, message-page, and outbox claim/acknowledgement queries.
- Outbox queue depth, oldest-event age, delivery rate, retry count, dead-letter count, and lease-loss count.
- Event-loop delay, heap usage, garbage-collection pause time, and process CPU per application replica.

Preserve raw histograms and time-series output. Do not report only averages; averages hide tail latency and saturation.

## Pool and database capacity

For each pool, record max, connectionTimeoutMillis, idleTimeoutMillis, and shutdown behavior. Calculate the deployment-wide upper bound:

service replicas × pool max + worker pools + admin pools + migration/monitoring connections

Keep the result below the database connection budget with reserved capacity for failover and operators. Pool size must be increased only when pool wait is a demonstrated bottleneck and PostgreSQL has CPU, memory, and I/O headroom. A larger pool can reduce throughput through lock contention, context switching, and memory pressure.

The load generator must distinguish application queueing from pool wait and database execution. Configure finite request deadlines and database statement/idle-transaction timeouts. Verify that every transaction is committed or rolled back before a connection is released.

## Acceptance criteria

Before a run, the service owner must define SLOs for each operation. The report must evaluate:

- p95 and p99 latency against the declared SLOs at every load stage.
- Error and timeout rates against the declared error budget.
- Stable queue depth and outbox age during steady state; no unbounded growth.
- No cross-app or cross-user data leakage under mixed-tenant load.
- No connection leak, unbounded memory growth, or sustained event-loop starvation.
- Recovery to the declared SLO after replica/worker restart and injected transient failures.
- No unexplained dead-letter growth or repeated delivery beyond the documented at-least-once semantics.

Do not invent universal latency thresholds in this repository. SLOs must be set by the deployment owner based on product requirements and infrastructure budget, then held constant when comparing commits.

## Query-plan and index review

For each representative query, retain EXPLAIN (ANALYZE, BUFFERS) output from the staging dataset. Include small, median, and high-cardinality tenants, plus short and long search terms where relevant. Check whether planner choices are appropriate; do not force index scans or add indexes without evidence.

Measure index storage and write amplification alongside read latency. Presence heartbeats update both user-presence and session-lease rows in a transaction; measure contention for hot users and reconnect storms. Friend-presence reads must be tested with realistic friendship and block distributions rather than a tiny fixture.

## Reproducibility and reporting

Each run produces a report containing:

- SocialCore commit SHA and dirty/clean source status.
- Infrastructure and database versions/configuration.
- Dataset generator seed and cardinality summary.
- Full workload profile and load-generator revision.
- Stage-by-stage throughput, latency percentiles, errors, and resource metrics.
- Query plans and pool metrics for the saturated stage.
- Deviations, bottleneck hypothesis, and follow-up experiment.

Compare runs only when workload, dataset, topology, and environment are materially equivalent. A performance optimization is accepted only when the benchmark demonstrates improvement without weakening authorization, tenant isolation, delivery semantics, or correctness tests.

## Initial baseline checklist

- [ ] Seed a multi-app dataset with realistic account, friendship, conversation, message, presence-lease, and notification-outbox cardinalities.
- [ ] Establish a repeatable presence heartbeat/read workload and a messaging pagination workload.
- [ ] Capture pool wait and PostgreSQL resource metrics.
- [ ] Run 1K/5K/10K/20K stages and retain raw results.
- [ ] Identify the first saturated resource before changing pool sizes or adding indexes.
- [ ] Re-run correctness, tenant-security, and PostgreSQL integration suites after every performance change.

Until these measurements are retained, SocialCore makes no 20K-online-user capacity claim.

## PostgreSQL presence benchmark harness

The opt-in benchmark command runs the real PostgresPresencePersistence implementation against a dedicated disposable/staging database. It seeds a unique temporary app and removes only rows belonging to that app in a finally cleanup. The explicit SOCIAL_CORE_BENCHMARK_CONFIRM=1 guard and DATABASE_URL requirement remain mandatory.

The current harness is version 2. BENCH_USERS must be at least 1,000 and divisible by four. It creates four equal, disjoint ring cohorts with exact undirected friend degrees of 10, 50, 100, and 200. Each cohort contains one quarter of the configured users. At 1,000 users this produces 45,000 accepted friendship rows; at 10,000 users it produces 450,000. It adds one-way blocks to 10% of friendship edges, enables last-seen visibility for synthetic friend reads, and seeds two active presence leases per account. The report includes dataset cardinalities and friend-read throughput/latency (p50/p95/p99/max) separately for each degree cohort.

Odd-numbered workers execute friend-presence reads and are distributed across the four cohorts; even-numbered workers execute heartbeats while rotating through the seeded account population. BENCH_CONCURRENCY is the number of active benchmark workers, not the number of online sessions. Pool total/idle/waiting is sampled every 100 ms; it is sampled telemetry, not exact event-level pool-wait measurement. The harness reports application-side timings only. Correlate timestamps with PostgreSQL CPU, memory, I/O, active connections, lock waits, and query plans from the staging database; it does not collect host metrics automatically.

Example:

~~~sh
SOCIAL_CORE_BENCHMARK_CONFIRM=1 \
DATABASE_URL='postgres://…' \
BENCH_USERS=1000 \
BENCH_CONCURRENCY=25 \
BENCH_WARMUP_SECONDS=10 \
BENCH_DURATION_SECONDS=60 \
BENCH_POOL_MAX=35 \
npm run benchmark:presence
~~~

The graph is synthetic and uses disjoint degree cohorts, not a production friendship distribution. It does not simulate idle online sockets, messaging, outbox delivery, multiple application replicas, or production capacity. Use the same dataset profile and topology when comparing runs; do not infer a 20K-online-user capacity guarantee from this harness.


### Retained benchmark dataset (v2)

By default, the harness removes its generated app data in `finally`. Set `BENCH_KEEP_DATA=1` to retain the generated dataset after a successful report for manual query-plan inspection. The JSON report includes `diagnostics.retained` and an exact app-scoped `diagnostics.cleanupCommand`. Execute that SQL in the benchmark database after inspection. If the run fails before producing its report, normal cleanup still occurs. Do not retain data on shared or production databases.

```sh
BENCH_KEEP_DATA=1 \
SOCIAL_CORE_BENCHMARK_CONFIRM=1 \
DATABASE_URL='postgres://…' \
BENCH_USERS=1000 \
BENCH_CONCURRENCY=25 \
BENCH_WARMUP_SECONDS=10 \
BENCH_DURATION_SECONDS=60 \
BENCH_POOL_MAX=35 \
npm run benchmark:presence
```

