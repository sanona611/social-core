# PostgreSQL backup, restore, and disaster recovery

This provider-neutral runbook defines a baseline for PostgreSQL deployments used by SocialCore. It is not evidence that backups are configured or recovery objectives have been met.

## Scope and recovery model

The baseline uses PostgreSQL logical backups in custom archive format (pg_dump -Fc). A database dump preserves schema and data in one consistent snapshot, but does not recreate cluster-wide roles or server configuration. This is a portable backup/restore procedure, not continuous point-in-time recovery (PITR).

PITR requires a separately operated physical-backup and WAL-archiving system (for example, pgBackRest or WAL-G), off-host WAL storage, monitoring of archive failures, and tested recovery procedures. Do not claim PITR or a sub-daily RPO until that system is deployed and recovery has been demonstrated.

## Recovery objectives

The service owner must approve and record these values for each production environment:

| Objective | Required decision |
| --- | --- |
| RPO | Maximum acceptable data loss, expressed in hours/minutes. Daily logical backups alone imply up to one backup interval of data loss. |
| RTO | Maximum time to restore service, measured using a representative restore and application validation. |
| Backup frequency | At least daily for this logical-backup baseline; increase frequency or add PITR when approved RPO requires it. |
| Retention | Daily, weekly, and monthly retention approved by product, legal, security, and cost owners. |
| Backup location | Off-host storage, preferably outside the primary infrastructure account/region. |

These are deployment decisions, not guarantees provided by SocialCore. Record approved values, owners, and last successful restore-test date in the environment operations record.

## Security requirements

- Use a dedicated backup identity with least privilege. Do not use the application service credential, tenant credentials, or a PostgreSQL superuser for routine data dumps.
- Keep credentials in the host secret manager or a protected PGPASSFILE with restrictive permissions. Never put passwords in command arguments, scripts, CI logs, or shell history.
- Use TLS with certificate verification for remote PostgreSQL connections.
- Encrypt backups before they leave the trusted host, or enforce server-side encryption in object storage with separately managed keys.
- Upload to private off-host storage. Use versioning/object lock where supported and separate backup-writer permissions from deletion permissions.
- Never store production backups in the source repository, CI artifacts, developer workstations, or the same failure domain as the primary database.
- Audit backup creation, upload, deletion, restore access, and key use. Alert on missed schedules, failed uploads, unexpected size changes, and retention-policy failures.

## Logical backup procedure

Use a controlled backup runner with PostgreSQL client tools compatible with the server major version. pg_dump obtains a transactionally consistent snapshot without stopping application writes.

Example environment configuration (credentials intentionally omitted):

    export PGHOST="db.example.internal"
    export PGPORT="5432"
    export PGDATABASE="social_core"
    export PGUSER="socialcore_backup"
    export PGSSLMODE="verify-full"
    export PGSSLROOTCERT="/etc/ssl/certs/database-ca.pem"
    umask 077
    backup_file="social_core_$(date -u +%Y%m%dT%H%M%SZ).dump"

    pg_dump --format=custom --no-owner --no-acl --file="$backup_file"
    pg_restore --list "$backup_file" >/dev/null
    sha256sum "$backup_file" > "$backup_file.sha256"

Supply credentials through the approved secret manager or protected PGPASSFILE; never type the password into the command line.

After creation:

1. Check pg_dump exit status; non-zero means backup failure.
2. Confirm the archive can be listed with pg_restore --list.
3. Encrypt the archive and checksum using the approved key-management process.
4. Upload both to designated off-host storage.
5. Verify uploaded size and checksum after download or provider-side integrity verification.
6. Record UTC start/end times, database identity, PostgreSQL version, archive size, checksum, key identifier (not the key), storage object/version, and job result.
7. Apply retention only after the new off-host copy has been verified.

A successful local dump is not a successful backup until the encrypted off-host copy has been verified.

## Roles, globals, and extensions

A database dump does not recreate cluster-wide roles or server configuration.

- Maintain role definitions and grants as reviewed infrastructure-as-code or a separately protected administrative procedure. Provision required roles before restoring ownership or grants.
- Avoid routinely exporting role password verifiers. If a globals export is required, restrict and encrypt it as highly sensitive material, review it before restore, and do not blindly replay superuser or provider-managed role definitions.
- Keep a versioned inventory of required extensions and server prerequisites. SocialCore migrations currently require extensions including pg_trgm; ensure the extension is available and installable by the approved DBA/migration role.
- Keep migration credentials separate from the running application role. Never restore production data into a developer or benchmark database.

## Isolated restore drill

Run restore drills in an isolated recovery environment, never over production. Use the same PostgreSQL major version where practical and document version differences.

1. Provision an empty recovery database and required non-superuser roles using the approved role-provisioning process.
2. Install required trusted extensions, including pg_trgm, where DBA pre-provisioning is required.
3. Download the encrypted archive; verify its checksum before decryption.
4. Restore into a newly created empty database. Example:

       createdb --template=template0 social_core_restore_test
       pg_restore --exit-on-error --single-transaction \
         --dbname=social_core_restore_test \
         --no-owner --no-acl "$backup_file"

5. Apply ownership and grants using the reviewed role-provisioning procedure. The example dump omits original owners and ACLs deliberately; the target must reapply its approved privilege model.
6. Validate schema and migration history. Run npm run db:migrate:status with the restored database connection; this command is read-only and should report the expected migration state. Do not run db:migrate unless the drill explicitly tests a migration upgrade.
7. Run PostgreSQL integration tests against the isolated restore, then smoke-test authentication/session lookup, tenant isolation, friendships/presence, messaging, notifications/outbox, moderation, and audit-chain verification.
8. Compare critical table counts and integrity checks against the backup-time inventory. Investigate missing extensions, invalid indexes, constraint failures, sequence state, role/grant differences, and audit-chain failures.
9. Measure elapsed time to validated service readiness. Record achieved RTO and the backup timestamp represented to determine achieved RPO.
10. Destroy the isolated recovery environment and securely remove temporary plaintext files after retaining evidence.

A restore is accepted only when the application starts with the intended service role, tenant boundaries remain enforced, and smoke/integrity checks pass. A successful pg_restore exit alone is insufficient.

## Restore and cutover controls

For an actual incident:

- Declare an incident owner and record the selected recovery point, expected data loss, and authorization to restore.
- Stop or isolate writes to the damaged database. Never allow old and restored primaries to accept writes concurrently.
- Restore to a new database/instance; preserve the damaged system for forensic investigation where feasible.
- Validate roles, extensions, migrations, constraints, application startup, tenant isolation, and critical domain workflows before cutover.
- Change application connection configuration through the approved secret/configuration deployment process.
- Reconcile external systems not included in PostgreSQL, including object-storage attachments and provider-side notification operations. Prevent duplicate outbox delivery where provider idempotency is not guaranteed.
- Monitor errors, connection saturation, queue backlog, replication state if applicable, and data consistency after cutover.
- Record the incident timeline, actual RPO/RTO, data loss, corrective actions, and whether approved objectives were met.

## Retention and deletion interaction

Backups may contain records deleted or anonymized in the primary database. Define how retention, legal holds, user-deletion obligations, and backup expiry interact before production use. A restore must not silently reintroduce deleted data into an active environment; apply the approved post-restore deletion/reconciliation process before reopening traffic where required.

Do not purge audit events, moderation evidence, messages, identity-link records, or outbox/dead-letter records merely to reduce backup size. Follow the decisions in data-retention.md.

## Operational acceptance checklist

- [ ] RPO/RTO and retention are approved by named owners.
- [ ] Scheduled encrypted backups run using a dedicated least-privilege identity.
- [ ] Off-host copies are verified and protected against unauthorized deletion.
- [ ] Backup and restore failures generate actionable alerts.
- [ ] Required roles, grants, extensions, and PostgreSQL major version are documented.
- [ ] An isolated restore drill has passed.
- [ ] Application, tenant-isolation, audit, and outbox checks passed after restore.
- [ ] Achieved RPO/RTO and restore-test evidence are recorded.
- [ ] PITR is explicitly not provided or separately implemented and tested.

Until these checks are completed for a deployment, its backup and disaster-recovery capability must be marked **not yet production-verified**.
