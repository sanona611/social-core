-- Avatar references remain tenant-owned through the existing profile RLS policy.
ALTER TABLE public.social_profiles
  ADD COLUMN avatar_key text NULL
  CHECK (avatar_key IS NULL OR length(btrim(avatar_key)) BETWEEN 1 AND 160);
