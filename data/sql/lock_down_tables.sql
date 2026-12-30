-- Let only the website's server read and write the tables.
--
-- The browser used to read them itself with the project's public key. Now it asks
-- /api/social/read, which works out what each visitor may see.
--
-- Run in Supabase SQL Editor, but only AFTER a version of the site with
-- /api/social/read is live: older versions can't load anything once this has run.
-- Safe to run more than once. When you add a table, add it here and run this again.

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'user_profiles',
    'social_statuses',
    'social_items',
    'social_comments',
    'social_reports',
    'follows',
    'user_habits',
    'habit_logs',
    'saved_items',
    'elections',
    'daily_posts',
    'clerk_user_links',
    'nh48_ascents'
  ] loop
    if to_regclass('public.' || tbl) is not null then
      execute format('alter table public.%I enable row level security', tbl);
      execute format('revoke all on public.%I from public, anon, authenticated', tbl);
      execute format('grant all on public.%I to service_role', tbl);
    end if;
  end loop;
end $$;

-- Uploaded images are public by address, but nobody else needs a list of them.
-- If this isn't allowed here, the check below says so: remove it under Storage > Policies.
do $$
begin
  drop policy if exists "avatar_select" on storage.objects;
exception when insufficient_privilege then
  raise notice 'Could not drop the avatar_select policy';
end $$;

-- To undo the table part (the read policies are still there):
--   grant select on public.user_profiles, public.social_statuses, public.social_items,
--     public.social_comments, public.follows, public.user_habits, public.habit_logs,
--     public.saved_items, public.elections to anon, authenticated;

-- Check: what the public key can still read. No rows means nothing.
-- A row is fine only if you mean that table or those files to be public.
select 'table or view: ' || c.relname as still_public
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relkind in ('r', 'p', 'v', 'm', 'f')
  and (
    has_any_column_privilege('anon', c.oid, 'select')
    or has_any_column_privilege('authenticated', c.oid, 'select')
  )
  and (
    not c.relrowsecurity
    or exists (
      select 1
      from pg_policy p
      where p.polrelid = c.oid
        and p.polcmd in ('r', '*')
        and p.polroles && array[0, 'anon'::regrole, 'authenticated'::regrole]::oid[]
    )
  )
union all
select 'list of uploaded files, by storage policy: ' || policyname
from pg_policies
where schemaname = 'storage'
  and tablename = 'objects'
  and cmd in ('SELECT', 'ALL')
  and roles && array['public', 'anon', 'authenticated']::name[]
order by 1;
