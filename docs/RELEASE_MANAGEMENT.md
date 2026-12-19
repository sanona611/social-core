# Release management, versioning, and rollback

This runbook defines a controlled release process for SocialCore and consuming hosts. It does not claim that a production deployment, package publication, signed tag, or automated rollback pipeline currently exists.

## Current repository state

- The GitHub repository `sanona611/social-core` is public and uses `main` as its default branch.
- The package currently declares version `0.1.0` and `private: true`; this is an npm publication setting and does not make the GitHub repository private. Public npm publication is not enabled.
- CI validates pushes and pull requests, builds the library, runs runtime/PostgreSQL tests, and builds the Telegram example.
- There is no dedicated release workflow in the repository at the time this runbook was reviewed.
- The library has numbered SQL migrations through `038` (latest: `038_game_wallet_ledger_balance_guard.sql`). Applied migration files must be treated as immutable.
- SocialCore is a backend library. The consuming host owns its deployable artifact, image, runtime configuration, and production promotion.

Do not infer production readiness from a Git commit, successful local build, or CI result alone.

## Versioning policy

Use Semantic Versioning for the library API once release distribution is enabled:

- **MAJOR**: incompatible public API or behavior changes requiring consumer changes.
- **MINOR**: backward-compatible public functionality.
- **PATCH**: backward-compatible fixes and security corrections.

Before a release, update `package.json` version and any generated release metadata in the same reviewed change. The `private: true` field prevents npm publication; remove or change it only when public npm publication is intentionally approved. Enabling publication requires an explicit ownership, access-control, provenance, and registry decision.

A release identifier must resolve to one immutable source commit. Use annotated tags named `vMAJOR.MINOR.PATCH`; protect release tags from replacement/deletion. Where signing infrastructure is available, sign tags and verify signatures in the release process. Never move an existing release tag to a different commit.

The host deployment record must also capture the consuming application version, SocialCore commit/tag, dependency lockfile, build artifact or image digest, migration target, and deployment environment.

## Branch and promotion policy

- Use `main` as the default integration and release-candidate branch in this repository. Create short-lived development branches from `main` and merge through reviewed pull requests.
- Promote through reviewed pull requests. Do not deploy directly from a developer working tree or a moving branch name.
- Require CI checks, review, and a clean dependency audit before merge/promotion.
- Protect `main` and release tags with repository rulesets/branch protection, required reviews, and required status checks before production release. Repository administrators must configure and verify these controls; this document does not enable them.
- Build once from the release commit and promote the same immutable artifact through staging and production. Do not rebuild separately for each environment.
- Keep environment configuration and secrets outside the artifact.

## Release candidate procedure

1. **Freeze scope.** Confirm the intended commit range, reviewed changes, known limitations, and release owner.
2. **Verify source.** Confirm the target branch is up to date, the working tree is clean, and the release commit is the reviewed merge commit.
3. **Run CI.** Require passing typecheck, unit/runtime tests, PostgreSQL integration tests, dependency audit, build, and example build. Record the workflow run URL and exact commit SHA. A queued or missing workflow is not a pass.
4. **Review dependencies.** Inspect dependency changes and lockfile reproducibility. Resolve high/critical vulnerabilities or document an explicit risk acceptance with owner and expiry.
5. **Review migrations.** Compare current and target schema versions; inspect every new migration for lock duration, table rewrites, backfill cost, data loss, extension/role requirements, and compatibility with both old and new application versions.
6. **Create release metadata.** Update package version, release notes, known limitations, migration range, and artifact provenance. Create an immutable annotated release tag only after the release commit is final.
7. **Build artifact.** Build from the tagged commit in CI, record artifact/image digest, and retain the exact build provenance and test evidence.
8. **Deploy staging.** Apply migrations using a separate, least-privilege migration job. Verify migration status, readiness, authentication, tenant isolation, core social flows, notifications/outbox, moderation, audit verification, and host observability.
9. **Exercise recovery.** Verify that the previous application artifact is available and that the schema remains compatible with it. Confirm backup freshness and the restore runbook before any production schema change.
10. **Promote production.** Use the same artifact digest tested in staging. Apply the approved rollout strategy, monitor the release dashboard, and keep the release owner available for the observation window.
11. **Close release.** Record deployment times, artifact digest, migration versions, test evidence, incident/rollback decision, and post-release verification.

## Database migration compatibility

Treat migrations as forward-only unless a migration has an explicitly reviewed and tested down procedure. Do not assume that reverting application code reverts database changes.

Use an expand-and-contract sequence for schema changes that must support rolling deployments:

1. **Expand:** add backward-compatible tables/columns/indexes or nullable fields. Avoid removing or renaming fields used by the currently deployed application.
2. **Deploy compatible code:** deploy code that can operate with both old and expanded schema, while preserving old behavior during the transition.
3. **Backfill:** run bounded, resumable, observable backfills separately from latency-sensitive request paths. Verify counts and integrity.
4. **Switch reads/writes:** deploy code that uses the new representation. Keep compatibility for the rollback window.
5. **Contract later:** remove obsolete schema only in a later release after all old application instances and rollback candidates are retired and the compatibility window has expired.

Before a migration that is destructive, rewrites a large table, changes RLS/policies, or affects tenant isolation:

- Obtain DBA/release-owner review and estimate locks, duration, disk/WAL growth, and replication impact.
- Take and verify the required backup; confirm restore readiness against the approved RPO/RTO.
- Test against a representative staging dataset and PostgreSQL major version.
- Define stop conditions and the forward-repair plan before execution.

Do not combine a destructive contract migration with the first application release that stops using the old schema. Prefer a later release after the rollback window.

## Rollback decision and procedure

Rollback is a controlled incident decision, not an automatic reaction to every alert.

Trigger rollback or halt promotion when the release causes sustained SLO breach, critical authentication or tenant-isolation failures, data corruption, unacceptable error rates, or a security regression. The incident/release owner decides whether to roll back the application, pause traffic, or repair forward.

### Application rollback

1. Stop further rollout and preserve deployment logs, metrics, and the failing artifact digest.
2. Identify the last known-good artifact and confirm its compatibility with the current database schema and data.
3. If compatibility is confirmed, redeploy the exact previous immutable artifact/configuration. Do not rebuild from an old branch tip.
4. Keep migrations in place when they are backward-compatible. Do not run ad-hoc SQL to reverse them.
5. Verify readiness, authentication/session flows, tenant isolation, messaging, presence, notifications/outbox, moderation, and audit integrity.
6. Monitor error/latency SLOs and queue recovery; record the rollback commit, artifact digest, schema version, and outcome.

### When application rollback is unsafe

If the new schema is not compatible with the previous artifact, do not blindly redeploy old code. Choose one of these reviewed paths:

- **Forward fix:** deploy a corrected application version compatible with the current schema.
- **Compatibility patch:** restore old application behavior while retaining the expanded schema.
- **Database restore:** only when data corruption or loss requires it, and only through the approved backup/restore incident procedure. A restore can lose writes after the selected recovery point and requires an explicit RPO decision, traffic isolation, external-system reconciliation, and validation before cutover.

Never use a production database restore merely to undo an ordinary application release. Never run destructive down SQL without an approved, tested recovery plan.

## Rollout and observation

Use a deployment strategy appropriate to the consuming host (rolling, canary, or blue/green). For each stage:

- Keep old and new instances schema-compatible during overlap.
- Confirm readiness before shifting traffic.
- Observe request rate, 5xx rate, p95/p99 latency, process resources, PostgreSQL pool waiting/saturation, outbox oldest-pending age, retries, lease loss, and dead letters.
- Pause promotion on unexpected regressions; compare with the pre-release baseline.
- Ensure graceful shutdown drains requests and managed workers before terminating old instances.

Thresholds and observation windows must be approved per environment and SLO. Do not use universal hard-coded production thresholds.

## Release record template

Record the following in the host's release/deployment system:

- Release version and immutable tag:
- Source commit SHA:
- CI workflow run and conclusion:
- Artifact/image digest:
- Consuming host version:
- Environment and deployment window:
- Previous known-good artifact:
- Database migration version before/after:
- Backup identifier, timestamp, and verified restore status:
- Staging smoke-test evidence:
- Production rollout and observation results:
- Rollback/forward-fix decision and reason:
- Release owner and approver:

Do not put credentials, database URLs, tokens, private user data, or backup encryption keys in release records.

## Production release acceptance checklist

- [ ] Release version follows the approved versioning policy and resolves to an immutable commit.
- [ ] Reviewed PR and required CI checks are complete for that exact commit.
- [ ] Dependency/security audit and known limitations have been reviewed.
- [ ] Artifact digest and build provenance are recorded.
- [ ] Migration compatibility and lock/backfill risks are reviewed.
- [ ] Backup freshness and restore readiness meet the approved recovery objectives.
- [ ] Staging smoke tests and observability checks pass.
- [ ] Previous artifact is available and compatible with the target schema, or a forward-repair plan is approved.
- [ ] Production rollout owner, observation window, and rollback decision authority are assigned.
- [ ] Post-deployment verification and release record are complete.

Until the consuming host, registry, branch protections, release automation, production rollout, and recovery path are configured and exercised, mark release engineering as **documented but not production-verified**.
