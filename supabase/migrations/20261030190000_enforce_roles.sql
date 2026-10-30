-- Enforce admin, editor, and viewer in the database.
-- Screen checks are not enough: viewers could write family data, and any
-- signed-in user could change their own role. Role changes go through
-- update_user_role, which only an admin can call.

BEGIN;

CREATE OR REPLACE FUNCTION public.can_write()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_profiles
    WHERE id = auth.uid()
      AND role IN ('admin', 'editor')
  );
$$;

CREATE OR REPLACE FUNCTION public.editor_can_access_member(member_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.family_members m
    WHERE m.id = member_id
      AND (
        m.created_by = auth.uid()
        OR m.user_id = auth.uid()
        OR m.branch_root IN (
          SELECT owned.id
          FROM public.family_members owned
          WHERE owned.created_by = auth.uid()
             OR owned.user_id = auth.uid()
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.editor_owns_member_row(
  row_created_by uuid,
  row_user_id uuid,
  row_branch_root uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT row_created_by = auth.uid()
      OR row_user_id = auth.uid()
      OR row_branch_root IN (
        SELECT owned.id
        FROM public.family_members owned
        WHERE owned.created_by = auth.uid()
           OR owned.user_id = auth.uid()
      );
$$;

CREATE OR REPLACE FUNCTION public.can_manage_owned(owner uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_user_admin(auth.uid())
      OR (public.is_user_editor(auth.uid()) AND owner = auth.uid());
$$;

CREATE OR REPLACE FUNCTION public.update_user_role(
  target_user_id uuid,
  new_role text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  current_user_role text;
BEGIN
  SELECT role INTO current_user_role
  FROM public.user_profiles
  WHERE id = auth.uid();

  IF current_user_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only administrators can update user roles';
  END IF;

  IF new_role NOT IN ('admin', 'editor', 'viewer') THEN
    RAISE EXCEPTION 'Invalid role: %. Must be one of: admin, editor, viewer', new_role;
  END IF;

  UPDATE public.user_profiles
  SET role = new_role,
      updated_at = NOW()
  WHERE id = target_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found: %', target_user_id;
  END IF;

  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_profile_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.role IS DISTINCT FROM 'viewer' AND NOT public.is_user_admin(auth.uid()) THEN
      NEW.role := 'viewer';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role AND NOT public.is_user_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only administrators can change roles';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_profile_role ON public.user_profiles;
CREATE TRIGGER protect_profile_role
  BEFORE INSERT OR UPDATE ON public.user_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_role();

REVOKE ALL ON FUNCTION public.update_user_role(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_user_role(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.can_write() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.editor_can_access_member(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.editor_owns_member_row(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.can_manage_owned(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_write() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.editor_can_access_member(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.editor_owns_member_row(uuid, uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_manage_owned(uuid) TO authenticated, service_role;

-- Replace write policies that ignored the role. Personal tree layouts stay
-- available to every signed-in user. Story policies already check the role.
DO $$
DECLARE
  policy_row record;
BEGIN
  FOR policy_row IN
    SELECT policyname, tablename
    FROM pg_policies
    WHERE schemaname = 'public'
      AND cmd <> 'SELECT'
      AND tablename NOT IN ('family_stories', 'user_tree_layouts', 'schema_migrations')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', policy_row.policyname, policy_row.tablename);
  END LOOP;
END $$;

CREATE POLICY "Users can insert own profile" ON public.user_profiles
  FOR INSERT WITH CHECK (auth.uid() = id);

CREATE POLICY "Users can update own profile" ON public.user_profiles
  FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

CREATE POLICY "Admins can manage all profiles" ON public.user_profiles
  FOR ALL USING (public.is_user_admin(auth.uid()))
  WITH CHECK (public.is_user_admin(auth.uid()));

CREATE POLICY "Admins and editors can insert family members" ON public.family_members
  FOR INSERT WITH CHECK (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND public.editor_owns_member_row(created_by, user_id, branch_root)
    )
  );

CREATE POLICY "Admins and editors can update family members" ON public.family_members
  FOR UPDATE USING (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND public.editor_owns_member_row(created_by, user_id, branch_root)
    )
  )
  WITH CHECK (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND public.editor_owns_member_row(created_by, user_id, branch_root)
    )
  );

CREATE POLICY "Only admins can delete family members" ON public.family_members
  FOR DELETE USING (public.is_user_admin(auth.uid()));

CREATE POLICY "Admins and editors can insert relations" ON public.relations
  FOR INSERT WITH CHECK (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND (
        public.editor_can_access_member(from_member_id)
        OR public.editor_can_access_member(to_member_id)
      )
    )
  );

CREATE POLICY "Admins and editors can update relations" ON public.relations
  FOR UPDATE USING (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND (
        public.editor_can_access_member(from_member_id)
        OR public.editor_can_access_member(to_member_id)
      )
    )
  )
  WITH CHECK (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND (
        public.editor_can_access_member(from_member_id)
        OR public.editor_can_access_member(to_member_id)
      )
    )
  );

CREATE POLICY "Admins and editors can delete relations" ON public.relations
  FOR DELETE USING (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND (
        public.editor_can_access_member(from_member_id)
        OR public.editor_can_access_member(to_member_id)
      )
    )
  );

CREATE POLICY "Admins and editors can insert media" ON public.media
  FOR INSERT WITH CHECK (public.can_manage_owned(user_id));

CREATE POLICY "Admins and editors can update media" ON public.media
  FOR UPDATE USING (public.can_manage_owned(user_id))
  WITH CHECK (public.can_manage_owned(user_id));

CREATE POLICY "Only admins can delete media" ON public.media
  FOR DELETE USING (public.is_user_admin(auth.uid()));

CREATE POLICY "Admins and editors can insert locations" ON public.locations
  FOR INSERT WITH CHECK (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND public.editor_can_access_member(family_member_id)
    )
  );

CREATE POLICY "Admins and editors can update locations" ON public.locations
  FOR UPDATE USING (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND public.editor_can_access_member(family_member_id)
    )
  )
  WITH CHECK (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND public.editor_can_access_member(family_member_id)
    )
  );

CREATE POLICY "Admins and editors can delete locations" ON public.locations
  FOR DELETE USING (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND public.editor_can_access_member(family_member_id)
    )
  );

CREATE POLICY "Admins and editors can insert family groups" ON public.family_groups
  FOR INSERT WITH CHECK (public.can_manage_owned(user_id));

CREATE POLICY "Admins and editors can update family groups" ON public.family_groups
  FOR UPDATE USING (public.can_manage_owned(user_id))
  WITH CHECK (public.can_manage_owned(user_id));

CREATE POLICY "Admins and editors can delete family groups" ON public.family_groups
  FOR DELETE USING (public.can_manage_owned(user_id));

CREATE POLICY "Admins and editors can insert family member groups" ON public.family_member_groups
  FOR INSERT WITH CHECK (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND EXISTS (
        SELECT 1 FROM public.family_groups g
        WHERE g.id = family_group_id AND g.user_id = auth.uid()
      )
    )
  );

CREATE POLICY "Admins and editors can delete family member groups" ON public.family_member_groups
  FOR DELETE USING (
    public.is_user_admin(auth.uid())
    OR (
      public.is_user_editor(auth.uid())
      AND EXISTS (
        SELECT 1 FROM public.family_groups g
        WHERE g.id = family_group_id AND g.user_id = auth.uid()
      )
    )
  );

CREATE POLICY "Admins and editors can insert events" ON public.family_events
  FOR INSERT WITH CHECK (public.can_manage_owned(creator_id));

CREATE POLICY "Admins and editors can update events" ON public.family_events
  FOR UPDATE USING (public.can_manage_owned(creator_id))
  WITH CHECK (public.can_manage_owned(creator_id));

CREATE POLICY "Admins and editors can delete events" ON public.family_events
  FOR DELETE USING (public.can_manage_owned(creator_id));

CREATE POLICY "Admins and editors can insert event participants" ON public.event_participants
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.family_events e
      WHERE e.id = event_id AND public.can_manage_owned(e.creator_id)
    )
  );

CREATE POLICY "Admins and editors can delete event participants" ON public.event_participants
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.family_events e
      WHERE e.id = event_id AND public.can_manage_owned(e.creator_id)
    )
  );

CREATE POLICY "Admins and editors can insert event media" ON public.event_media
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.family_events e
      WHERE e.id = event_id AND public.can_manage_owned(e.creator_id)
    )
  );

CREATE POLICY "Admins and editors can delete event media" ON public.event_media
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.family_events e
      WHERE e.id = event_id AND public.can_manage_owned(e.creator_id)
    )
  );

CREATE POLICY "Admins and editors can insert story members" ON public.story_members
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.family_stories s
      WHERE s.id = story_id AND public.can_manage_owned(s.author_id)
    )
  );

CREATE POLICY "Admins and editors can delete story members" ON public.story_members
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.family_stories s
      WHERE s.id = story_id AND public.can_manage_owned(s.author_id)
    )
  );

CREATE POLICY "Admins and editors can insert story media" ON public.story_media
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.family_stories s
      WHERE s.id = story_id AND public.can_manage_owned(s.author_id)
    )
  );

CREATE POLICY "Admins and editors can delete story media" ON public.story_media
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.family_stories s
      WHERE s.id = story_id AND public.can_manage_owned(s.author_id)
    )
  );

CREATE POLICY "Admins and editors can insert story groups" ON public.story_groups
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.family_stories s
      WHERE s.id = story_id AND public.can_manage_owned(s.author_id)
    )
  );

CREATE POLICY "Admins and editors can delete story groups" ON public.story_groups
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.family_stories s
      WHERE s.id = story_id AND public.can_manage_owned(s.author_id)
    )
  );

CREATE POLICY "Admins and editors can insert artifacts" ON public.artifacts
  FOR INSERT WITH CHECK (public.can_manage_owned(owner_id));

CREATE POLICY "Admins and editors can update artifacts" ON public.artifacts
  FOR UPDATE USING (public.can_manage_owned(owner_id))
  WITH CHECK (public.can_manage_owned(owner_id));

CREATE POLICY "Admins and editors can delete artifacts" ON public.artifacts
  FOR DELETE USING (public.can_manage_owned(owner_id));

CREATE POLICY "Admins and editors can insert artifact media" ON public.artifact_media
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.artifacts a
      WHERE a.id = artifact_id AND public.can_manage_owned(a.owner_id)
    )
  );

CREATE POLICY "Admins and editors can delete artifact media" ON public.artifact_media
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.artifacts a
      WHERE a.id = artifact_id AND public.can_manage_owned(a.owner_id)
    )
  );

CREATE POLICY "Admins and editors can insert story artifacts" ON public.story_artifacts
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.family_stories s
      WHERE s.id = story_id AND public.can_manage_owned(s.author_id)
    )
  );

CREATE POLICY "Admins and editors can delete story artifacts" ON public.story_artifacts
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.family_stories s
      WHERE s.id = story_id AND public.can_manage_owned(s.author_id)
    )
  );

CREATE POLICY "Admins and editors can insert albums" ON public.albums
  FOR INSERT WITH CHECK (public.can_manage_owned(user_id));

CREATE POLICY "Admins and editors can update albums" ON public.albums
  FOR UPDATE USING (public.can_manage_owned(user_id))
  WITH CHECK (public.can_manage_owned(user_id));

CREATE POLICY "Admins and editors can delete albums" ON public.albums
  FOR DELETE USING (public.can_manage_owned(user_id));

CREATE POLICY "Admins and editors can insert album family groups" ON public.album_family_groups
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.albums a
      WHERE a.id = album_id AND public.can_manage_owned(a.user_id)
    )
  );

CREATE POLICY "Admins and editors can delete album family groups" ON public.album_family_groups
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.albums a
      WHERE a.id = album_id AND public.can_manage_owned(a.user_id)
    )
  );

CREATE POLICY "Admins and editors can insert album family members" ON public.album_family_members
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.albums a
      WHERE a.id = album_id AND public.can_manage_owned(a.user_id)
    )
  );

CREATE POLICY "Admins and editors can delete album family members" ON public.album_family_members
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.albums a
      WHERE a.id = album_id AND public.can_manage_owned(a.user_id)
    )
  );

CREATE POLICY "Admins and editors can insert album story categories" ON public.album_story_categories
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.albums a
      WHERE a.id = album_id AND public.can_manage_owned(a.user_id)
    )
  );

CREATE POLICY "Admins and editors can delete album story categories" ON public.album_story_categories
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.albums a
      WHERE a.id = album_id AND public.can_manage_owned(a.user_id)
    )
  );

CREATE POLICY "Admins and editors can insert album media" ON public.album_media
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.albums a
      WHERE a.id = album_id AND public.can_manage_owned(a.user_id)
    )
  );

CREATE POLICY "Admins and editors can update album media" ON public.album_media
  FOR UPDATE USING (
    EXISTS (
      SELECT 1 FROM public.albums a
      WHERE a.id = album_id AND public.can_manage_owned(a.user_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.albums a
      WHERE a.id = album_id AND public.can_manage_owned(a.user_id)
    )
  );

CREATE POLICY "Admins and editors can delete album media" ON public.album_media
  FOR DELETE USING (
    EXISTS (
      SELECT 1 FROM public.albums a
      WHERE a.id = album_id AND public.can_manage_owned(a.user_id)
    )
  );

DROP POLICY IF EXISTS "Allow authenticated users to upload to family-media bucket" ON storage.objects;
DROP POLICY IF EXISTS "Allow authenticated users to update family-media files" ON storage.objects;
DROP POLICY IF EXISTS "Allow authenticated users to delete family-media files" ON storage.objects;
DROP POLICY IF EXISTS "Admins and editors can upload family media" ON storage.objects;
DROP POLICY IF EXISTS "Admins and editors can update family media" ON storage.objects;
DROP POLICY IF EXISTS "Admins and editors can delete family media" ON storage.objects;

CREATE POLICY "Admins and editors can upload family media" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'family-media' AND public.can_write());

CREATE POLICY "Admins and editors can update family media" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'family-media' AND public.can_write())
  WITH CHECK (bucket_id = 'family-media' AND public.can_write());

CREATE POLICY "Admins and editors can delete family media" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'family-media' AND public.is_user_admin(auth.uid()));

NOTIFY pgrst, 'reload schema';

COMMIT;
