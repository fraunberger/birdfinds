-- Tighten database permissions the website doesn't need.
-- Run in Supabase SQL Editor. Safe to run more than once.

-- 1. These two functions look up accounts with the owner's rights, and Supabase lets
--    the public API call any new function by default. Only the server uses them.
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.find_auth_user_by_email(text)',
    'public.find_profile_by_normalized_username(text[])'
  ] loop
    if to_regprocedure(fn) is not null then
      execute format('revoke execute on function %s from public, anon, authenticated', fn);
      execute format('grant execute on function %s to service_role', fn);
    end if;
  end loop;
end $$;

-- 2. Uploads: photos and avatars only, no SVG (an SVG can carry scripts).
--    Matches the allowlists in src/app/api/social/avatar and src/app/api/social/photo.
update storage.buckets
set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/heic', 'image/heif']
where id = 'avatars';

update storage.buckets
set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']
where id = 'photos';

-- Check: signing in needs the first function to find profiles from before Clerk. No rows means it's there.
select 'Run create_find_auth_user_by_email.sql, then this file again' as missing
where to_regprocedure('public.find_auth_user_by_email(text)') is null;
