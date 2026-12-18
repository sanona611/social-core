-- App-scoped reporting, immutable evidence, reversible enforcement and appeals.
CREATE TABLE public.social_moderation_reports (
  app_id text NOT NULL,
  report_id text NOT NULL,
  reporter_id text NOT NULL,
  target_user_id text NULL,
  message_id text NULL,
  reason text NOT NULL CHECK (reason IN ('harassment','spam','hate','impersonation','inappropriate_content','threats','other')),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','resolved','dismissed')),
  reviewer_id text NULL,
  resolution_code text NULL CHECK (resolution_code IS NULL OR resolution_code ~ '^[a-z][a-z0-9_.-]{1,31}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, report_id),
  CHECK ((target_user_id IS NOT NULL AND message_id IS NULL) OR (target_user_id IS NULL AND message_id IS NOT NULL))
);
CREATE INDEX social_moderation_reports_queue_idx ON public.social_moderation_reports(app_id,status,created_at,report_id);
CREATE INDEX social_moderation_reports_reporter_idx ON public.social_moderation_reports(app_id,reporter_id,created_at DESC,report_id DESC);
CREATE UNIQUE INDEX social_moderation_reports_open_dedupe_idx
  ON public.social_moderation_reports(app_id,reporter_id,COALESCE(target_user_id,''),COALESCE(message_id,''))
  WHERE status IN ('open','reviewing');

CREATE TABLE public.social_moderation_evidence (
  app_id text NOT NULL,
  report_id text NOT NULL,
  message_id text NOT NULL,
  sender_id text NOT NULL,
  message_body text NOT NULL,
  message_created_at timestamptz NOT NULL,
  context_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(context_snapshot)='array'),
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,report_id),
  FOREIGN KEY (app_id,report_id) REFERENCES public.social_moderation_reports(app_id,report_id) ON DELETE RESTRICT
);
CREATE FUNCTION public.social_moderation_evidence_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'moderation evidence is immutable';
END; $$;
CREATE TRIGGER social_moderation_evidence_no_mutation
  BEFORE UPDATE OR DELETE ON public.social_moderation_evidence
  FOR EACH ROW EXECUTE FUNCTION public.social_moderation_evidence_immutable();

CREATE TABLE public.social_moderation_actions (
  app_id text NOT NULL,
  action_id text NOT NULL,
  actor_id text NOT NULL,
  target_user_id text NOT NULL,
  message_id text NULL,
  action_type text NOT NULL CHECK (action_type IN ('warn','remove_message','restrict_messaging','suspend_account','ban_account')),
  reason_code text NOT NULL CHECK (reason_code ~ '^[a-z][a-z0-9_.-]{1,31}$'),
  note text NOT NULL DEFAULT '' CHECK (char_length(note)<=500),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NULL,
  revoked_at timestamptz NULL,
  revoked_by text NULL,
  revoke_reason_code text NULL,
  PRIMARY KEY (app_id,action_id),
  CHECK ((action_type IN ('restrict_messaging','suspend_account') AND expires_at IS NOT NULL)
      OR (action_type NOT IN ('restrict_messaging','suspend_account') AND expires_at IS NULL)),
  CHECK (action_type <> 'remove_message' OR message_id IS NOT NULL)
);
CREATE INDEX social_moderation_actions_target_idx ON public.social_moderation_actions(app_id,target_user_id,created_at DESC,action_id DESC);
CREATE FUNCTION public.social_moderation_action_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'moderation action history is append-only'; END IF;
  IF OLD.app_id IS DISTINCT FROM NEW.app_id OR OLD.action_id IS DISTINCT FROM NEW.action_id
    OR OLD.actor_id IS DISTINCT FROM NEW.actor_id OR OLD.target_user_id IS DISTINCT FROM NEW.target_user_id
    OR OLD.message_id IS DISTINCT FROM NEW.message_id OR OLD.action_type IS DISTINCT FROM NEW.action_type
    OR OLD.reason_code IS DISTINCT FROM NEW.reason_code OR OLD.note IS DISTINCT FROM NEW.note
    OR OLD.created_at IS DISTINCT FROM NEW.created_at OR OLD.expires_at IS DISTINCT FROM NEW.expires_at
    OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_by IS NULL OR NEW.revoke_reason_code IS NULL
  THEN RAISE EXCEPTION 'moderation action history is immutable except one-way revocation'; END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER social_moderation_actions_immutable
  BEFORE UPDATE OR DELETE ON public.social_moderation_actions
  FOR EACH ROW EXECUTE FUNCTION public.social_moderation_action_immutable();

CREATE TABLE public.social_moderation_restrictions (
  app_id text NOT NULL,
  action_id text NOT NULL,
  target_user_id text NOT NULL,
  restriction_type text NOT NULL CHECK (restriction_type IN ('messaging','account')),
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NULL,
  revoked_at timestamptz NULL,
  PRIMARY KEY (app_id,action_id),
  FOREIGN KEY (app_id,action_id) REFERENCES public.social_moderation_actions(app_id,action_id) ON DELETE RESTRICT,
  CHECK (expires_at IS NULL OR expires_at > starts_at)
);
CREATE INDEX social_moderation_restrictions_active_idx
  ON public.social_moderation_restrictions(app_id,target_user_id,restriction_type)
  WHERE revoked_at IS NULL;

CREATE TABLE public.social_moderation_appeals (
  app_id text NOT NULL,
  appeal_id text NOT NULL,
  action_id text NOT NULL,
  appellant_id text NOT NULL,
  statement text NOT NULL CHECK (char_length(btrim(statement)) BETWEEN 10 AND 2000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','upheld','overturned','withdrawn')),
  reviewer_id text NULL,
  decision_note text NULL CHECK (decision_note IS NULL OR char_length(decision_note)<=1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz NULL,
  PRIMARY KEY (app_id,appeal_id),
  FOREIGN KEY (app_id,action_id) REFERENCES public.social_moderation_actions(app_id,action_id) ON DELETE RESTRICT,
  UNIQUE (app_id,action_id,appellant_id)
);
CREATE INDEX social_moderation_appeals_queue_idx ON public.social_moderation_appeals(app_id,status,created_at,appeal_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['social_moderation_reports','social_moderation_evidence','social_moderation_actions','social_moderation_restrictions','social_moderation_appeals']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL USING (current_setting(''social.app_id'',true) IS NOT NULL AND app_id=current_setting(''social.app_id'',true)) WITH CHECK (current_setting(''social.app_id'',true) IS NOT NULL AND app_id=current_setting(''social.app_id'',true))',t||'_app_isolation',t);
  END LOOP;
END $$;

ALTER TABLE public.social_messages ADD COLUMN moderation_removed_at timestamptz NULL;
ALTER TABLE public.social_messages ADD COLUMN moderation_action_id text NULL;
