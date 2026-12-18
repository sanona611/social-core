-- App-scoped append-only audit log with per-app SHA-256 hash chains.
CREATE TABLE public.social_audit_chain_heads (
  app_id text PRIMARY KEY CHECK (length(btrim(app_id)) > 0),
  sequence bigint NOT NULL CHECK (sequence > 0),
  last_hash char(64) NOT NULL CHECK (last_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.social_audit_events (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  sequence bigint NOT NULL CHECK (sequence > 0),
  event_id text NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('user','admin','service','system')),
  actor_id text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NULL,
  outcome text NOT NULL CHECK (outcome IN ('success','denied','failure')),
  reason_code text NULL,
  correlation_id text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata)='object'),
  occurred_at timestamptz NOT NULL,
  previous_hash char(64) NOT NULL CHECK (previous_hash ~ '^[0-9a-f]{64}$'),
  event_hash char(64) NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64} (app_id, sequence),
  UNIQUE (app_id, event_id),
);
CREATE INDEX social_audit_events_time_idx ON public.social_audit_events(app_id, occurred_at DESC, sequence DESC);
CREATE FUNCTION public.social_audit_events_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit events are append-only'; END; $$;
CREATE TRIGGER social_audit_events_no_mutation
  BEFORE UPDATE OR DELETE ON public.social_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.social_audit_events_immutable();
CREATE FUNCTION public.social_audit_heads_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit chain heads cannot be deleted'; END; $$;
CREATE TRIGGER social_audit_heads_no_delete
  BEFORE DELETE ON public.social_audit_chain_heads
  FOR EACH ROW EXECUTE FUNCTION public.social_audit_heads_no_delete();
ALTER TABLE public.social_audit_chain_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_audit_chain_heads FORCE ROW LEVEL SECURITY;
CREATE POLICY social_audit_chain_heads_app_isolation ON public.social_audit_chain_heads
  FOR ALL USING (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true))
  WITH CHECK (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true));
ALTER TABLE public.social_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY social_audit_events_app_isolation ON public.social_audit_events
  FOR ALL USING (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true))
  WITH CHECK (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true));
),
  PRIMARY KEY (app_id, sequence),
  UNIQUE (app_id, event_id),
);
CREATE INDEX social_audit_events_time_idx ON public.social_audit_events(app_id, occurred_at DESC, sequence DESC);
CREATE FUNCTION public.social_audit_events_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit events are append-only'; END; $$;
CREATE TRIGGER social_audit_events_no_mutation
  BEFORE UPDATE OR DELETE ON public.social_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.social_audit_events_immutable();
CREATE FUNCTION public.social_audit_heads_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit chain heads cannot be deleted'; END; $$;
CREATE TRIGGER social_audit_heads_no_delete
  BEFORE DELETE ON public.social_audit_chain_heads
  FOR EACH ROW EXECUTE FUNCTION public.social_audit_heads_no_delete();
ALTER TABLE public.social_audit_chain_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_audit_chain_heads FORCE ROW LEVEL SECURITY;
CREATE POLICY social_audit_chain_heads_app_isolation ON public.social_audit_chain_heads
  FOR ALL USING (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true))
  WITH CHECK (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true));
ALTER TABLE public.social_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY social_audit_events_app_isolation ON public.social_audit_events
  FOR ALL USING (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true))
  WITH CHECK (current_setting('social.app_id',true) IS NOT NULL AND app_id=current_setting('social.app_id',true));
