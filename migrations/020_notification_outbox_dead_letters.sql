BEGIN;

ALTER TABLE social_notification_outbox
  ADD COLUMN dead_lettered_at timestamptz;

CREATE INDEX social_notification_outbox_dead_letter_idx
  ON social_notification_outbox(dead_lettered_at, created_at)
  WHERE dead_lettered_at IS NOT NULL;

COMMIT;
