# NORTHSTAR 27 · Supabase database handoff

**Cloud access is closed after migration.** Keep `NORTHSTAR_CLOUD_ENABLED` off until the separate Auth, database, Storage and private Vercel checks succeed. A Vercel build never provisions an account, creates a bucket, runs migrations or authorises access.

## Prepare an isolated test project

1. Use a separate approved Supabase project with no real data. Check free project availability, existing roles, grants, storage policies, Auth schema version, and backup and recovery first. Do not modify a shared project. Stop if any `ns27` names or existing object policies conflict.
2. Disable public sign-ups and anonymous sign-in. Keep only the expected email provider. Keep `ns27` outside Data API schemas and Realtime. Disable unused Data API access. Provision the explicitly chosen owner using an approved administrative flow. Independently verify their reserved Supabase Auth UUID and exact email from that project. For the invite flow bind the invited UUID before the user follows the invite link. The permission check still requires confirmation and a live session before any access. A user cannot claim access through the app.
3. Apply the three files in `migrations/` in lexical order using the approved Supabase migration workflow, restricted to the identified test project. Use a transaction per migration. The first two establish the planner tables and media metadata. The third requires Supabase Auth and Storage schemas, creates a restricted role without a password, adds the deployment and owner binding, and limits Storage operations. It intentionally fails on prior Storage policies or disabled object RLS. A permission error blocks the release. Never grant superuser or bypass-RLS privileges to resolve it.
4. In Storage, create a **private** `planner-media` bucket via the dashboard or Storage API. Set an object limit of 524288 bytes and allow only `application/octet-stream`. The server validates the final decoded JPEG or WebP before committing the reference. Keep public bucket URLs disabled. Do not insert Storage metadata directly.
5. On an empty deployment, use the migration operator and the following parameterised statements in one transaction. They are a provisioning template for a trusted PostgreSQL client. Bind `$1` to exactly the server's environment space, e.g. `test-isolated`, and `$2` to the independently checked Auth UUID. Bind `$3` to the matching owner email configured on the server. Neither value comes from an application request. Expect exactly one inserted row per statement. Roll back on mismatch. A separate future production project requires space `production`. Only one owner is permitted there.

```sql
INSERT INTO ns27.deployment(space) VALUES ($1);
INSERT INTO ns27.approved(space,owner_id)
SELECT $1, id FROM auth.users
WHERE id=$2::uuid AND lower(email)=lower($3::text)
  AND (email_confirmed_at IS NOT NULL OR invited_at IS NOT NULL)
  AND deleted_at IS NULL AND NOT is_anonymous;
```

6. As the approved database operator, set a fresh random password via a secure password prompt such as `\password ns27_app` in psql, then enable LOGIN for `ns27_app`. Verify the pooler supports this restricted role, `SET LOCAL ROLE ns27_runtime`, and verified TLS. Store the restricted transaction pool URI in the private server configuration only. Never use postgres, a migration user or a service key in the runtime. Confirm the Auth URL, database and private bucket use the same project.
7. Test the exact project using synthetic data. Check a missing, second, banned and signed-out user, a stale JWT after logout, disabled account, wrong space, unknown transfer, out-of-range chunk, replay, repeated login, interrupted download and unauthorised listing. Verify storage by API and the database by restricted role. A generic health response is insufficient.

## Boundary and recovery

- All six planner tables require row-level security. One checked-out transaction binds the trusted owner, space and live session. A definer helper reads only the required Auth information and returns a boolean. A new login or a refreshed user still needs a valid session in the allowlist. No password or JWT is saved in the planner tables.
- Each chunk belongs to a committed media transfer. Paths use the space, owner UUID, hashed transfer prefix and bounded index. Treat logs as sensitive. Changing or deleting an existing verified chunk through the object policies is denied. A missing chunk can be inserted. The application still verifies its digest and the final image before use. The database cannot verify actual object bytes. Repair of a corrupted existing verified object needs separate review. No automatic deletion is scheduled.
- The policies assume a fresh dedicated project. Existing media from a different host have no transfer grants. Preserve the original local copies and complete backups. Plan a separately validated import, including the images. Never bulk-mark unknown media as trusted.
- To suspend access, stop cloud traffic, remove the approved binding with an authorised parameterised change, revoke the Auth session and verify the denial. Prevent new database connections by disabling the login when necessary. Preserve the database, private objects, local databases and queues together. Rehearse database and media recovery in isolation before enabling cloud writes. Rolling back Vercel alone cannot restore data.

## Local test scope

Set `NS27_PG_BIN` to a local PostgreSQL bin directory with initdb, postgres and pg_ctl. Run `npm run test:server` from the project root. The fixture starts a disposable loopback database with random credentials. It exercises the real SQL and RLS against minimal substitute Auth and Storage tables. It cannot certify a Supabase project, token verification, Storage HTTP behaviour, public site protection or hosted pooling.

## Authoritative references

- [Supabase session lifecycle](https://supabase.com/docs/guides/auth/sessions)
- [Storage access policies](https://supabase.com/docs/guides/storage/security/access-control)
- [Storage schema](https://supabase.com/docs/guides/storage/schema/design)
- [Database roles](https://supabase.com/docs/guides/database/postgres/roles)

## SQL dictionary and access review

All tables live in the private `ns27` schema. Every data key begins with the environment space and owner UUID. The first six relations have forced RLS. The last three are protected by revoking application and client privileges. The application must never own these tables.

| Table | Remaining key | Purpose |
| --- | --- | --- |
| planner_workspaces | None | A locked tail and opaque starting cursor order committed changes. |
| planner_operations | op_id | Immutable device, digest, complete acknowledgement and commit instant. A matching retry reuses the receipt. |
| planner_records | store_name, record_id | Current payload, deletion marker, server revision, protocol and operation link. The natural key index enforces business uniqueness. Protocol 2 covers the five planner extension records. |
| planner_changes | seq | Ordered, whole mutation groups, independent opaque cursor and one unique entry per operation. |
| planner_links | source and target store, id | Same-owner, same-environment references between current records. |
| planner_media | media_id | Transfer UUID, expected hash, JPEG/WebP dimensions, byte count, part digests and state. The object service holds the bytes. |
| deployment | Singleton | Exact environment label. Changing a Vercel alias never changes this binding. |
| approved | None | Explicit Auth UUID binding. Production permits one owner. Revoke access by removing the binding through the authorised administration workflow. |
| object_grants | prefix | Trigger-maintained prefix, part count and staged flag. No access for the runtime, login, anonymous or authenticated role directly. |

The login may switch only to `ns27_runtime`. Neither role may hold administrative rights. Granting the login direct access to planner data, granting unrelated role memberships, or making owner configuration visible to the runtime causes a closed response. Use a separate migration operator. Revoking an accidental privilege requires an authorised change and renewed validation.

To rehearse the SQL checks with a disposable PostgreSQL cluster, install the prerequisites in the main README and run from the application root as a non-root user. These checks need no service tokens. The Node harness creates an isolated database and removes it on completion.

```sh
export NS27_PG_BIN="$(pg_config --bindir)"
node --import tsx --test --test-concurrency=1 backend/tests/release-db.test.ts backend/tests/postgres.test.ts
```

Before real use, test the actual Data API role grants, Storage service, local mail delivery, callback flow and TLS pooler in isolation. Confirm no prior object policies, a private bucket, no exposed planner schema, and no anonymous access. The production configuration must start empty. Never use a live database to rehearse rollback.

## Recovery sequence

1. Keep a complete private portable export and verify photo counts, SHA-256 values, outstanding operations and media before moving devices. Preserve the original browser until verification succeeds on the replacement.
2. For a server incident, suspend new cloud requests while leaving local saves and export available. Record the application revision, ordered migrations, last trusted cursor and pending work. Protect independent, access-controlled copies of the database and private objects. A database export alone omits object bytes.
3. Recover in isolation. Re-enrol the sole owner only after verifying identity. A new UUID changes the object path and owner-bound references. Prefer a reviewed remapped portable import whenever identity changes. Never copy tokens, Auth sessions or prior access grants into a new environment.
4. Check object count and digests, owner-scoped rows, paid results, financial totals, undo history and journal continuity. Confirm a foreign identity still has no access. Reconcile pending work before an authorised switch. Keep rollback copies until the owner verifies the restored planner.
