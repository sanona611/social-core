-- Tenant-scoped friendship graph and directional user blocks.
CREATE TABLE public.social_friendships (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  request_id text NOT NULL,
  requester_id text NOT NULL CHECK (length(btrim(requester_id)) BETWEEN 1 AND 128),
  addressee_id text NOT NULL CHECK (length(btrim(addressee_id)) BETWEEN 1 AND 128),
  least_user_id text GENERATED ALWAYS AS (LEAST(requester_id, addressee_id)) STORED,
  greatest_user_id text GENERATED ALWAYS AS (GREATEST(requester_id, addressee_id)) STORED,
  status text NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, request_id),
  CONSTRAINT social_friendships_distinct_users CHECK (requester_id <> addressee_id),
  CONSTRAINT social_friendships_pair_unique UNIQUE (app_id, least_user_id, greatest_user_id)
);

CREATE INDEX social_friendships_incoming_idx
  ON public.social_friendships (app_id, addressee_id, created_at DESC) WHERE status = 'pending';
CREATE INDEX social_friendships_outgoing_idx
  ON public.social_friendships (app_id, requester_id, created_at DESC) WHERE status = 'pending';
CREATE INDEX social_friendships_accepted_requester_idx
  ON public.social_friendships (app_id, requester_id, updated_at DESC) WHERE status = 'accepted';
CREATE INDEX social_friendships_accepted_addressee_idx
  ON public.social_friendships (app_id, addressee_id, updated_at DESC) WHERE status = 'accepted';

CREATE TABLE public.social_user_blocks (
  app_id text NOT NULL CHECK (length(btrim(app_id)) > 0),
  blocker_id text NOT NULL CHECK (length(btrim(blocker_id)) BETWEEN 1 AND 128),
  blocked_id text NOT NULL CHECK (length(btrim(blocked_id)) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, blocker_id, blocked_id),
  CONSTRAINT social_user_blocks_distinct_users CHECK (blocker_id <> blocked_id)
);
CREATE INDEX social_user_blocks_reverse_idx ON public.social_user_blocks (app_id, blocked_id);

ALTER TABLE public.social_friendships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_friendships FORCE ROW LEVEL SECURITY;
CREATE POLICY social_friendships_app_isolation ON public.social_friendships
  FOR ALL
  USING (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true))
  WITH CHECK (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true));

ALTER TABLE public.social_user_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_user_blocks FORCE ROW LEVEL SECURITY;
CREATE POLICY social_user_blocks_app_isolation ON public.social_user_blocks
  FOR ALL
  USING (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true))
  WITH CHECK (current_setting('social.app_id', true) IS NOT NULL AND app_id = current_setting('social.app_id', true));
