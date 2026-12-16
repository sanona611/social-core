BEGIN;

-- A claim token fences workers whose lease expired or was reclaimed.
ALTER TABLE social_notification_outbox
  ADD COLUMN lease_token uuid;

COMMIT;
