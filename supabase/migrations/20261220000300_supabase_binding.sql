-- Run with migration privileges in an isolated Supabase project only.
-- A new installation starts with no permitted owners and no login password.
CREATE ROLE ns27_app NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT ns27_runtime TO ns27_app;
GRANT USAGE ON SCHEMA ns27 TO ns27_app;
REVOKE ALL ON ALL TABLES IN SCHEMA ns27 FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA ns27 REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
CREATE TABLE ns27.deployment (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  space text UNIQUE NOT NULL CHECK(space ~ '^(production|test-[a-z0-9-]{1,40})$')
);
CREATE TABLE ns27.approved (
  space text NOT NULL REFERENCES ns27.deployment(space),
  owner_id uuid NOT NULL,
  PRIMARY KEY (space,owner_id)
);
CREATE UNIQUE INDEX ns27_sole_owner ON ns27.approved(space) WHERE space='production';
REVOKE ALL ON ns27.approved,ns27.deployment FROM PUBLIC,anon,authenticated,ns27_app,ns27_runtime;

-- Auth tables are read only. The session must still exist, belong to the
-- verified owner, and be valid in the same environment as this database.
CREATE FUNCTION ns27.permitted(p_owner uuid, p_space text, p_session uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM ns27.approved a
    JOIN auth.users u ON u.id=a.owner_id
    JOIN auth.sessions s ON s.user_id=u.id
    WHERE a.owner_id=p_owner AND a.space=p_space AND s.id=p_session
      AND u.email_confirmed_at IS NOT NULL AND u.deleted_at IS NULL AND NOT u.is_anonymous
      AND (u.banned_until IS NULL OR u.banned_until<=statement_timestamp())
      AND (s.not_after IS NULL OR s.not_after>statement_timestamp())
  )
$$;
REVOKE ALL ON FUNCTION ns27.permitted(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ns27.permitted(uuid,text,uuid) TO ns27_runtime,ns27_app;

CREATE FUNCTION ns27.bound(p_owner uuid, p_space text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT p_owner::text=current_setting('ns27.owner',true)
    AND p_space=current_setting('ns27.space',true)
    AND ns27.permitted(p_owner,p_space,nullif(current_setting('ns27.session',true),'')::uuid)
$$;
REVOKE ALL ON FUNCTION ns27.bound(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION ns27.bound(uuid,text) TO ns27_runtime;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['planner_workspaces','planner_records','planner_operations','planner_changes','planner_links','planner_media']
  LOOP
    EXECUTE format('ALTER POLICY bound_owner ON ns27.%I USING (ns27.bound(owner_id, space)) WITH CHECK (ns27.bound(owner_id, space))',t);
  END LOOP;
END $$;

-- The Storage service uses its own transaction. Mirror the approved transfer
-- prefix and part count, never the user's bytes or metadata, at commit time.
-- Empty, unregistered or old transfers stay inaccessible after an upgrade.
CREATE TABLE ns27.object_grants (
  space text NOT NULL, owner_id uuid NOT NULL, prefix text NOT NULL,
  parts integer NOT NULL CHECK(parts BETWEEN 1 AND 32), staged boolean NOT NULL,
  PRIMARY KEY (space,owner_id,prefix)
);
REVOKE ALL ON ns27.object_grants FROM PUBLIC,anon,authenticated,ns27_app,ns27_runtime;
CREATE FUNCTION ns27.track_transfer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    DELETE FROM ns27.object_grants WHERE space=OLD.space AND owner_id=OLD.owner_id
      AND prefix=encode(sha256(convert_to(OLD.space||'/'||OLD.owner_id::text||'/'||OLD.transfer_id::text,'UTF8')),'hex');
    RETURN OLD;
  END IF;
  INSERT INTO ns27.object_grants(space,owner_id,prefix,parts,staged)
  VALUES (NEW.space,NEW.owner_id,
    encode(sha256(convert_to(NEW.space||'/'||NEW.owner_id::text||'/'||NEW.transfer_id::text,'UTF8')),'hex'),
    (NEW.byte_length+524287)/524288, NEW.state='staged')
  ON CONFLICT (space,owner_id,prefix) DO UPDATE SET staged=EXCLUDED.staged;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ns27.track_transfer() FROM PUBLIC,anon,authenticated,ns27_app,ns27_runtime;
CREATE TRIGGER ns27_track_transfer AFTER INSERT OR UPDATE OF state OR DELETE ON ns27.planner_media
FOR EACH ROW EXECUTE FUNCTION ns27.track_transfer();

-- Supabase Storage validates the user's JWT. Deny expired or revoked
-- sessions independently and confine access to approved transfer chunks.
CREATE FUNCTION ns27.object_allowed(path text, staged_only boolean)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  ident uuid := auth.uid();
  claims jsonb := auth.jwt();
  part text[] := string_to_array(path,'/');
BEGIN
  IF ident IS NULL OR array_length(part,1) IS DISTINCT FROM 4
    OR part[2]<>ident::text OR part[3]!~'^[0-9a-f]{64}$'
    OR part[4]!~'^(0|[1-9][0-9]?)$' OR claims->>'role' IS DISTINCT FROM 'authenticated'
    OR coalesce((claims->>'exp')::bigint,0)<=extract(epoch FROM statement_timestamp())
    OR NOT ns27.permitted(ident,part[1],(claims->>'session_id')::uuid) THEN
    RETURN false;
  END IF;
  RETURN EXISTS(SELECT 1 FROM ns27.object_grants
    WHERE space=part[1] AND owner_id=ident AND prefix=part[3]
      AND parts>part[4]::int AND (staged OR NOT staged_only));
END $$;
REVOKE ALL ON FUNCTION ns27.object_allowed(text,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ns27.object_allowed(text,boolean) TO authenticated;
-- On a clean dedicated project reject earlier policies rather than OR-ing them
-- with ours. Create the private bucket separately via the Storage API.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='storage.objects'::regclass AND relrowsecurity)
    OR EXISTS (SELECT 1 FROM pg_policy WHERE polrelid='storage.objects'::regclass) THEN
    RAISE EXCEPTION 'Storage needs an isolated project with RLS and no prior object policies';
  END IF;
END $$;
CREATE POLICY ns27_read ON storage.objects FOR SELECT TO authenticated
  USING(bucket_id='planner-media' AND ns27.object_allowed(name,false));
CREATE POLICY ns27_add ON storage.objects FOR INSERT TO authenticated
  WITH CHECK(bucket_id='planner-media' AND ns27.object_allowed(name,false));
CREATE POLICY ns27_replace_staged ON storage.objects FOR UPDATE TO authenticated
  USING(bucket_id='planner-media' AND ns27.object_allowed(name,true))
  WITH CHECK(bucket_id='planner-media' AND ns27.object_allowed(name,true));
CREATE POLICY ns27_remove_staged ON storage.objects FOR DELETE TO authenticated
  USING(bucket_id='planner-media' AND ns27.object_allowed(name,true));
