import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;

test("PostgreSQL installs trigram indexes for Admin substring search", { skip: !databaseUrl }, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const extension = await pool.query(
      "SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'",
    );
    assert.equal(extension.rowCount, 1, "pg_trgm extension must be installed");

    const expected = [
      "social_app_profiles_display_name_trgm_idx",
      "social_app_profiles_username_trgm_idx",
      "social_telegram_user_profiles_username_trgm_idx",
      "social_external_identities_telegram_subject_trgm_idx",
      "social_messages_body_trgm_idx",
    ];
    const result = await pool.query(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ANY($1::text[])",
      [expected],
    );
    assert.deepEqual(
      result.rows.map((row) => row.indexname).sort(),
      [...expected].sort(),
      "all Admin search trigram indexes must exist",
    );
    for (const row of result.rows) {
      assert.match(row.indexdef, /USING gin .*gin_trgm_ops/i, row.indexname);
    }
  } finally {
    await pool.end();
  }
});
