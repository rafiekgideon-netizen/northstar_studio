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
