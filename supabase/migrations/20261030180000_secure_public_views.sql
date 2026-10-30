-- Views default to security definer, so they run as the owner and skip row level
-- security. The API then shows them as unrestricted. Run them as the caller and
-- keep anonymous requests off family data.

DO $$
DECLARE
  view_name text;
BEGIN
  FOREACH view_name IN ARRAY ARRAY[
    'family_members_active',
    'family_stories_active',
    'locations_active',
    'media_active',
    'relations_active',
    'v_event_with_people',
    'v_member_timeline',
    'v_story_with_people'
  ]
  LOOP
    IF EXISTS (
      SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = view_name
        AND c.relkind = 'v'
    ) THEN
      EXECUTE format('ALTER VIEW public.%I SET (security_invoker = true)', view_name);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon', view_name);
      EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated, service_role', view_name);
    END IF;
  END LOOP;
END $$;

-- Open select policies applied to every role, including anon. Signed-in users
-- can still read the shared family records.
DO $$
DECLARE
  policy_row record;
BEGIN
  FOR policy_row IN
    SELECT tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND cmd = 'SELECT'
      AND qual = 'true'
      AND tablename <> 'schema_migrations'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', policy_row.policyname, policy_row.tablename);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL)',
      policy_row.policyname,
      policy_row.tablename
    );
  END LOOP;
END $$;

DROP POLICY IF EXISTS "Allow all operations on migrations" ON public.schema_migrations;
REVOKE ALL ON TABLE public.schema_migrations FROM PUBLIC, anon, authenticated;
