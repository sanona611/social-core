import { randomUUID } from "node:crypto";
import process from "node:process";
import pg from "pg";
import { PostgresPresencePersistence } from "../dist/postgres/presence.persistence.js";

const { Pool } = pg;
const enabled = process.env.SOCIAL_CORE_BENCHMARK_CONFIRM === "1";
if (!enabled) throw new Error("Set SOCIAL_CORE_BENCHMARK_CONFIRM=1 to run against an explicitly provisioned benchmark database.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");

function positiveInt(name, fallback, maximum) {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(name + " must be an integer between 1 and " + maximum + ".");
  }
  return value;
}
const users = positiveInt("BENCH_USERS", 10000, 1000000);
const concurrency = positiveInt("BENCH_CONCURRENCY", 100, 2000);
const durationSeconds = positiveInt("BENCH_DURATION_SECONDS", 60, 3600);
const warmupSeconds = positiveInt("BENCH_WARMUP_SECONDS", 10, 600);
const poolMax = positiveInt("BENCH_POOL_MAX", Math.min(concurrency + 10, 100), 500);
if (users < 3) throw new Error("BENCH_USERS must be at least 3.");

const appId = "sc-bench-" + randomUUID();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: poolMax,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
});
const persistence = new PostgresPresencePersistence(pool);
const samples = { heartbeat: [], friends: [] };
const counts = { heartbeat: 0, friends: 0 };
const errors = { heartbeat: 0, friends: 0 };
const errorLogCounts = { heartbeat: 0, friends: 0 };
const poolSamples = { count: 0, total: 0, idle: 0, waiting: 0, maxTotal: 0, maxIdle: 0, maxWaiting: 0 };
let operationSequence = 0;
const startedAt = new Date();
const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)].toFixed(2));
};
const summary = values => ({
  count: values.length,
  p50_ms: percentile(values, 0.50),
  p95_ms: percentile(values, 0.95),
  p99_ms: percentile(values, 0.99),
  max_ms: values.length ? Number(values.reduce((max, value) => Math.max(max, value), 0).toFixed(2)) : null,
});

try {
  await pool.query(
    "INSERT INTO social_apps(app_id,slug,display_name,status,created_at,updated_at) VALUES($1,$2,$3,'active',now(),now())",
    [appId, "bench-" + appId.slice(-12), "SocialCore Benchmark " + appId.slice(-8)],
  );
  await pool.query(
    `INSERT INTO social_app_accounts(app_id,app_user_id,created_at)
     SELECT $1, 'bench-user-' || lpad(n::text, 8, '0'), now()
     FROM generate_series(1,$2::integer) AS n`,
    [appId, users],
  );
  await pool.query(
    `INSERT INTO social_friendships(app_id,requester_id,addressee_id,status,created_at,updated_at)
     SELECT $1,
       'bench-user-' || lpad(n::text, 8, '0'),
       'bench-user-' || lpad((n+1)::text, 8, '0'),
       'accepted', now(), now()
     FROM generate_series(1,$2::integer-1) AS n`,
    [appId, users],
  );
  await pool.query(
    `INSERT INTO social_user_presence(app_id,user_id,last_seen_at,visibility,show_last_seen,updated_at)
     SELECT $1, 'bench-user-' || lpad(n::text, 8, '0'), now(), 'friends', false, now()
     FROM generate_series(1,$2::integer) AS n`,
    [appId, users],
  );
  await pool.query("ANALYZE social_friendships");
  await pool.query("ANALYZE social_user_presence");
  await pool.query("ANALYZE social_presence_leases");

  const runPhase = async (seconds, collect) => {
    const deadline = Date.now() + seconds * 1000;
    const poolSampler = collect ? setInterval(() => {
      const total = pool.totalCount;
      const idle = pool.idleCount;
      const waiting = pool.waitingCount;
      poolSamples.count += 1;
      poolSamples.total += total;
      poolSamples.idle += idle;
      poolSamples.waiting += waiting;
      poolSamples.maxTotal = Math.max(poolSamples.maxTotal, total);
      poolSamples.maxIdle = Math.max(poolSamples.maxIdle, idle);
      poolSamples.maxWaiting = Math.max(poolSamples.maxWaiting, waiting);
    }, 100) : null;
    try {
      await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
        const kind = worker % 2 === 0 ? "heartbeat" : "friends";
        const sessionId = "bench-session-" + randomUUID();
        while (Date.now() < deadline) {
          // Rotate every operation across the complete seeded user population.
          const userNumber = (operationSequence++ % users) + 1;
          const userId = "bench-user-" + String(userNumber).padStart(8, "0");
          const begin = performance.now();
          try {
            if (kind === "heartbeat") {
              const now = new Date();
              await persistence.heartbeat({
                appId, userId, sessionId, now,
                expiresAt: new Date(now.getTime() + 90000),
              });
            } else {
              await persistence.listFriendsPresence({
                appId, viewerId: userId, limit: 50, now: new Date(),
              });
            }
            if (collect) {
              samples[kind].push(performance.now() - begin);
              counts[kind] += 1;
            }
          } catch (error) {
            if (collect) errors[kind] += 1;
            errorLogCounts[kind] += 1;
            if (errorLogCounts[kind] <= 3) {
              process.stderr.write(kind + " error: " + (error instanceof Error ? error.message : "unknown") + "\n");
            }
            await new Promise(resolve => setTimeout(resolve, 100));
          }
        }
      }));
    } finally {
      if (poolSampler) clearInterval(poolSampler);
    }
  };

  process.stdout.write("Warm-up: " + warmupSeconds + "s; users=" + users + "; concurrency=" + concurrency + "; poolMax=" + poolMax + "\n");
  await runPhase(warmupSeconds, false);
  const measuredAt = new Date();
  const cpuBefore = process.cpuUsage();
  const memoryBefore = process.memoryUsage();
  await runPhase(durationSeconds, true);
  const cpu = process.cpuUsage(cpuBefore);
  const memoryAfter = process.memoryUsage();
  const elapsedSeconds = (Date.now() - measuredAt.getTime()) / 1000;
  const poolStats = { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
  const report = {
    schema: "social-core-presence-benchmark/v1",
    appId,
    startedAt: startedAt.toISOString(),
    measuredAt: measuredAt.toISOString(),
    finishedAt: new Date().toISOString(),
    configuration: { users, concurrency, durationSeconds, warmupSeconds, poolMax },
    throughput_ops_per_second: {
      heartbeat: Number((counts.heartbeat / elapsedSeconds).toFixed(2)),
      friends: Number((counts.friends / elapsedSeconds).toFixed(2)),
      total: Number(((counts.heartbeat + counts.friends) / elapsedSeconds).toFixed(2)),
    },
    latency_ms: { heartbeat: summary(samples.heartbeat), friends: summary(samples.friends) },
    errors,
    process: {
      cpu_user_ms: Math.round(cpu.user / 1000),
      cpu_system_ms: Math.round(cpu.system / 1000),
      heap_used_before: memoryBefore.heapUsed,
      heap_used_after: memoryAfter.heapUsed,
      rss_after: memoryAfter.rss,
    },
    pool: {
      end: poolStats,
      samples: poolSamples.count,
      average: poolSamples.count ? {
        total: Number((poolSamples.total / poolSamples.count).toFixed(2)),
        idle: Number((poolSamples.idle / poolSamples.count).toFixed(2)),
        waiting: Number((poolSamples.waiting / poolSamples.count).toFixed(2)),
      } : null,
      max: {
        total: poolSamples.maxTotal,
        idle: poolSamples.maxIdle,
        waiting: poolSamples.maxWaiting,
      },
    },
    error_logging: {
      emitted_per_kind: {
        heartbeat: Math.min(errorLogCounts.heartbeat, 3),
        friends: Math.min(errorLogCounts.friends, 3),
      },
      suppressed_per_kind: {
        heartbeat: Math.max(0, errorLogCounts.heartbeat - 3),
        friends: Math.max(0, errorLogCounts.friends - 3),
      },
    },
    note: "Application-side benchmark only. User identities rotate across the full seeded population. Pool metrics are sampled every 100ms during measurement; collect PostgreSQL host metrics and EXPLAIN (ANALYZE, BUFFERS) separately. No capacity claim is implied.",
  };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} finally {
  try {
    await pool.query("DELETE FROM social_friendships WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_presence_leases WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_user_presence WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_app_accounts WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_apps WHERE app_id=$1", [appId]);
  } finally {
    await pool.end();
  }
}
