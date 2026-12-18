-- Tenant-scoped one-to-one direct conversations and messages.
CREATE TABLE public.social_conversations (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  conversation_id text NOT NULL,
  participant_low text NOT NULL CHECK (length(btrim(participant_low)) BETWEEN 1 AND 128),
  participant_high text NOT NULL CHECK (length(btrim(participant_high)) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz NULL,
  last_message_preview text NULL CHECK (last_message_preview IS NULL OR char_length(last_message_preview) <= 160),
  PRIMARY KEY (app_id, conversation_id),
  CONSTRAINT social_conversations_distinct_participants CHECK (participant_low < participant_high),
  CONSTRAINT social_conversations_pair_unique UNIQUE (app_id, participant_low, participant_high)
);
CREATE INDEX social_conversations_participant_recent_idx
  ON public.social_conversations (app_id, participant_low, last_message_at DESC, conversation_id DESC);
CREATE INDEX social_conversations_participant_high_recent_idx
  ON public.social_conversations (app_id, participant_high, last_message_at DESC, conversation_id DESC);

CREATE TABLE public.social_messages (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  message_id text NOT NULL,
  conversation_id text NOT NULL,
  sender_id text NOT NULL CHECK (length(btrim(sender_id)) BETWEEN 1 AND 128),
  recipient_id text NOT NULL CHECK (length(btrim(recipient_id)) BETWEEN 1 AND 128),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000),
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, message_id),
  CONSTRAINT social_messages_conversation_fk FOREIGN KEY (app_id, conversation_id)
    REFERENCES public.social_conversations(app_id, conversation_id) ON DELETE CASCADE,
  CONSTRAINT social_messages_distinct_participants CHECK (sender_id <> recipient_id),
  CONSTRAINT social_messages_idempotency_unique UNIQUE (app_id, sender_id, idempotency_key)
);
CREATE INDEX social_messages_history_idx
  ON public.social_messages (app_id, conversation_id, created_at DESC, message_id DESC);
CREATE INDEX social_messages_recipient_idx
  ON public.social_messages (app_id, recipient_id, created_at DESC);

ALTER TABLE public.social_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY social_conversations_app_isolation ON public.social_conversations
  FOR ALL
  USING (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true))
  WITH CHECK (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true));

ALTER TABLE public.social_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY social_messages_app_isolation ON public.social_messages
  FOR ALL
  USING (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true))
  WITH CHECK (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true));
