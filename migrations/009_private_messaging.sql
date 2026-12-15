BEGIN;

CREATE TABLE social_conversations (
  conversation_id varchar(128) PRIMARY KEY,
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  participant_one_id varchar(128) NOT NULL,
  participant_two_id varchar(128) NOT NULL,
  participant_low_id varchar(128) GENERATED ALWAYS AS (LEAST(participant_one_id, participant_two_id)) STORED,
  participant_high_id varchar(128) GENERATED ALWAYS AS (GREATEST(participant_one_id, participant_two_id)) STORED,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT social_conversations_distinct_participants CHECK (participant_one_id <> participant_two_id),
  CONSTRAINT social_conversations_pair_unique UNIQUE (app_id, participant_low_id, participant_high_id),
  CONSTRAINT social_conversations_app_id_unique UNIQUE (app_id, conversation_id),
  CONSTRAINT social_conversations_one_fk FOREIGN KEY (app_id, participant_one_id)
    REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE CASCADE,
  CONSTRAINT social_conversations_two_fk FOREIGN KEY (app_id, participant_two_id)
    REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE CASCADE
);

CREATE TABLE social_conversation_members (
  app_id varchar(128) NOT NULL,
  conversation_id varchar(128) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  cleared_through_sequence bigint NOT NULL DEFAULT 0 CHECK (cleared_through_sequence >= 0),
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (app_id, conversation_id, app_user_id),
  CONSTRAINT social_conversation_members_conversation_fk FOREIGN KEY (app_id, conversation_id)
    REFERENCES social_conversations(app_id, conversation_id) ON DELETE CASCADE,
  CONSTRAINT social_conversation_members_account_fk FOREIGN KEY (app_id, app_user_id)
    REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE CASCADE
);

CREATE TABLE social_messages (
  message_id varchar(128) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  message_sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  app_id varchar(128) NOT NULL,
  conversation_id varchar(128) NOT NULL,
  sender_id varchar(128) NOT NULL,
  client_message_id varchar(128) NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000 AND length(btrim(body)) > 0),
  created_at timestamptz NOT NULL,
  CONSTRAINT social_messages_conversation_fk FOREIGN KEY (app_id, conversation_id)
    REFERENCES social_conversations(app_id, conversation_id) ON DELETE CASCADE,
  CONSTRAINT social_messages_sender_member_fk FOREIGN KEY (app_id, conversation_id, sender_id)
    REFERENCES social_conversation_members(app_id, conversation_id, app_user_id) ON DELETE CASCADE,
  CONSTRAINT social_messages_idempotency_unique UNIQUE (app_id, sender_id, client_message_id)
);

CREATE INDEX social_conversations_participant_one_idx
  ON social_conversations(app_id, participant_one_id, updated_at DESC);
CREATE INDEX social_conversations_participant_two_idx
  ON social_conversations(app_id, participant_two_id, updated_at DESC);
CREATE INDEX social_messages_history_idx
  ON social_messages(app_id, conversation_id, message_sequence DESC);
CREATE INDEX social_messages_sender_idx
  ON social_messages(app_id, sender_id, created_at DESC);

ALTER TABLE social_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_conversation_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY social_conversations_tenant_select ON social_conversations
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_conversations_tenant_insert ON social_conversations
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_conversations_tenant_update ON social_conversations
  FOR UPDATE USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

CREATE POLICY social_conversation_members_tenant_select ON social_conversation_members
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_conversation_members_tenant_insert ON social_conversation_members
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_conversation_members_tenant_update ON social_conversation_members
  FOR UPDATE USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

CREATE POLICY social_messages_tenant_select ON social_messages
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_messages_tenant_insert ON social_messages
  FOR INSERT WITH CHECK (app_id = social_current_app_id());

COMMIT;
