-- User-controlled directory visibility; existing profiles remain discoverable by default.
ALTER TABLE public.social_profiles
  ADD COLUMN discoverable boolean NOT NULL DEFAULT true;
CREATE INDEX social_profiles_discoverable_name_idx
  ON public.social_profiles (app_id, lower(display_name), user_id)
  WHERE discoverable = true;
