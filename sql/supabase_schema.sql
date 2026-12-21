-- Review copy only. Apply the numbered migrations once instead.
-- 20261220000100_owner_log.sql
-- Atomic by design. One restricted worker role, isolated schema, no anonymous privileges.
-- A host that denies role creation must halt this release, never drop the isolation gate.
CREATE ROLE ns27_runtime NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT ns27_runtime TO CURRENT_USER;
CREATE SCHEMA ns27;
REVOKE ALL ON SCHEMA ns27 FROM PUBLIC;
GRANT USAGE ON SCHEMA ns27 TO ns27_runtime;

CREATE TABLE ns27.planner_workspaces (
  space text NOT NULL CHECK (space ~ '^(production|test-[a-z0-9-]{1,40})$'),
  owner_id uuid NOT NULL,
  tail bigint NOT NULL DEFAULT 0 CHECK(tail BETWEEN 0 AND 9007199254740991),
  root_cursor uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY(space,owner_id)
);

CREATE TABLE ns27.planner_operations (
  space text NOT NULL, owner_id uuid NOT NULL,
  op_id text NOT NULL CHECK (length(op_id) <= 256 AND op_id ~ '^[a-zA-Z0-9:_-]+$'),
  device_id text NOT NULL CHECK (device_id ~ '^[a-zA-Z0-9_-]{1,96}$'),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  ack json NOT NULL CHECK ((ack->>'ownerId'=owner_id::text AND ack->>'opId'=op_id) IS TRUE),
  committed_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  PRIMARY KEY(space,owner_id,op_id),
  FOREIGN KEY(space,owner_id) REFERENCES ns27.planner_workspaces
);

-- json preserves field order for the v1 calendar and history comparators.
CREATE TABLE ns27.planner_records (
  space text NOT NULL, owner_id uuid NOT NULL,
  store_name text NOT NULL CHECK(store_name IN (
    'entries','occurrences','entryHistory','commitments','dayProtections','focusSessions','reviews','plannerPrompts',
    'clients','agreements','goalResults','monthlyTargets','targetRevisions',
    'budgetMonths','incomePlans','incomeReceipts','budgetCategories','allocations','billRules','bills','expenses',
    'refunds','reserveSnapshots','reserveTransfers','runwayScenarios','boardItems','boardMedia',
    'settings','seedReceipts','approvals','cashReversals','reallocations','plannerExtensions'
  )),
  record_id text NOT NULL CHECK(length(record_id) <= 256 AND record_id ~ '^[a-zA-Z0-9:_-]+$'),
  server_revision bigint NOT NULL CHECK(server_revision BETWEEN 1 AND 9007199254740991),
  protocol integer NOT NULL CHECK(protocol IN (1,2)),
  payload json NOT NULL,
  tombstone boolean NOT NULL,
  op_id text NOT NULL,
  PRIMARY KEY(space,owner_id,store_name,record_id),
  FOREIGN KEY(space,owner_id,op_id) REFERENCES ns27.planner_operations,
  CHECK ((payload->>'ownerId'=owner_id::text AND payload->>'id'=record_id
    AND (payload::jsonb ? 'deletedAt') AND tombstone=(payload->>'deletedAt' IS NOT NULL)
    AND payload->>'revision' ~ '^[1-9][0-9]{0,15}$') IS TRUE),
  CHECK (store_name <> 'plannerExtensions' OR
    (protocol=2 AND record_id IN ('capacity','layouts','reviewPlans','finance','imports')))
);
-- Business keys survive voids. A corrected settlement must revive its original identity.
CREATE UNIQUE INDEX planner_natural ON ns27.planner_records
 (space,owner_id,store_name,
 (CASE store_name
   WHEN 'incomePlans' THEN (payload->>'month')||':'||(payload->>'source')
   WHEN 'incomeReceipts' THEN payload->>'planId'
   WHEN 'allocations' THEN (payload->>'month')||':'||(payload->>'categoryId')
   WHEN 'bills' THEN (payload->>'month')||':'||(payload->>'ruleId')
   WHEN 'expenses' THEN payload->>'billId'
   WHEN 'monthlyTargets' THEN payload->>'month'
   WHEN 'budgetMonths' THEN payload->>'month'
   WHEN 'agreements' THEN upper(btrim(payload->>'reference'))
   WHEN 'dayProtections' THEN payload->>'date'
   WHEN 'reserveSnapshots' THEN payload->>'date'
   WHEN 'reserveTransfers' THEN payload->>'reversesId'
   WHEN 'settings' THEN 'singleton'
   WHEN 'seedReceipts' THEN payload->>'pack'
   WHEN 'approvals' THEN payload->>'reviewedDigest'
   WHEN 'targetRevisions' THEN (payload->>'targetId')||':'||(payload->>'resultingRevision')
   WHEN 'entryHistory' THEN (payload->>'occurrenceId')||':'||(payload->>'occurrenceRevision')
   WHEN 'occurrences' THEN (payload->>'entryId')||':'||coalesce(payload->>'originalDate','undated')
   WHEN 'commitments' THEN (payload->>'occurrenceId')||':'||(payload->>'date')
   WHEN 'reviews' THEN (payload->>'period')||':'||(payload->>'startDate')
   WHEN 'plannerPrompts' THEN (payload->>'kind')||':'||(payload->>'periodStart')
   WHEN 'cashReversals' THEN (payload->>'source')||':'||(payload->>'sourceId')||':'||(payload->>'sourceRevision')
   ELSE NULL END));

CREATE TABLE ns27.planner_changes (
  space text NOT NULL, owner_id uuid NOT NULL,
  seq bigint NOT NULL CHECK(seq > 0),
  cursor_id uuid NOT NULL DEFAULT gen_random_uuid(),
  op_id text NOT NULL, changes json NOT NULL CHECK(json_array_length(changes)>0),
  PRIMARY KEY(space,owner_id,seq),
  UNIQUE(space,owner_id,cursor_id),
  UNIQUE(space,owner_id,op_id),
  FOREIGN KEY(space,owner_id,op_id) REFERENCES ns27.planner_operations
);

-- Index projected graph edges. A record can never reference a different owner's object.
CREATE TABLE ns27.planner_links (
  space text NOT NULL, owner_id uuid NOT NULL,
  source_store text NOT NULL, source_id text NOT NULL,
  target_store text NOT NULL, target_id text NOT NULL,
  PRIMARY KEY(space,owner_id,source_store,source_id,target_store,target_id),
  FOREIGN KEY(space,owner_id,source_store,source_id) REFERENCES ns27.planner_records,
  FOREIGN KEY(space,owner_id,target_store,target_id) REFERENCES ns27.planner_records
);
CREATE INDEX planner_referrers ON ns27.planner_links(space,owner_id,target_store,target_id);
DO $$
DECLARE relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['planner_workspaces','planner_records','planner_operations','planner_changes','planner_links']
  LOOP
    EXECUTE format('ALTER TABLE ns27.%I ENABLE ROW LEVEL SECURITY',relation_name);
    EXECUTE format('ALTER TABLE ns27.%I FORCE ROW LEVEL SECURITY',relation_name);
    EXECUTE format($rule$CREATE POLICY bound_owner ON ns27.%I TO ns27_runtime
      USING (owner_id::text=current_setting('ns27.owner',true) AND space=current_setting('ns27.space',true))
      WITH CHECK (owner_id::text=current_setting('ns27.owner',true) AND space=current_setting('ns27.space',true))$rule$,relation_name);
  END LOOP;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA ns27 FROM PUBLIC;
GRANT SELECT,INSERT ON ALL TABLES IN SCHEMA ns27 TO ns27_runtime;
GRANT UPDATE (tail) ON ns27.planner_workspaces TO ns27_runtime;
GRANT UPDATE (protocol,payload,tombstone,op_id,server_revision) ON ns27.planner_records TO ns27_runtime;
GRANT DELETE ON ns27.planner_links TO ns27_runtime;

-- 20261220000200_private_media.sql
-- Additive. Incomplete staged files remain invisible to the record API.
CREATE TABLE ns27.planner_media (
  space text NOT NULL, owner_id uuid NOT NULL,
  media_id text NOT NULL CHECK(length(media_id) <= 256 AND media_id ~ '^[a-zA-Z0-9_-]+$'),
  transfer_id uuid NOT NULL DEFAULT gen_random_uuid(),
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  mime text NOT NULL CHECK(mime IN ('image/jpeg','image/webp')),
  width_px integer NOT NULL CHECK(width_px BETWEEN 1 AND 1600),
  height_px integer NOT NULL CHECK(height_px BETWEEN 1 AND 1600),
  byte_length integer NOT NULL CHECK(byte_length BETWEEN 1 AND 16777216),
  chunks jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(chunks)='object'),
  state text NOT NULL DEFAULT 'staged' CHECK(state IN ('staged','verified','removing')),
  updated_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  PRIMARY KEY(space,owner_id,media_id),
  UNIQUE(space,owner_id,transfer_id),
  FOREIGN KEY(space,owner_id) REFERENCES ns27.planner_workspaces
);
ALTER TABLE ns27.planner_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns27.planner_media FORCE ROW LEVEL SECURITY;
CREATE POLICY bound_owner ON ns27.planner_media TO ns27_runtime
  USING (owner_id::text=current_setting('ns27.owner',true) AND space=current_setting('ns27.space',true))
  WITH CHECK (owner_id::text=current_setting('ns27.owner',true) AND space=current_setting('ns27.space',true));
REVOKE ALL ON ns27.planner_media FROM PUBLIC;
GRANT SELECT,INSERT,DELETE,UPDATE(state,chunks,updated_at) ON ns27.planner_media TO ns27_runtime;

-- 20261220000300_supabase_binding.sql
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
