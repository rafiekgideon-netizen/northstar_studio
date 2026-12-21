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
