import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'

export type Scope = { owner: string; space: string; sessionId: string }
export type Db = Pick<Pool, 'connect'>
export type Client = Pick<PoolClient, 'query'>
export type Locked = Scope & { client: Client; tail: number; start: string }
export class Problem extends Error {
  constructor(
    readonly status: number,
    code: string,
  ) {
    super(code)
  }
}
export function check(value: unknown, status = 422, code = 'validation'): asserts value {
  if (!value) throw new Problem(status, code)
}
export function dictionary(value: unknown): asserts value is Record<string, unknown> {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype,
  )
}
export function fields(obj: Record<string, unknown>, names: string) {
  const list = names.split(' ')
  check(Object.keys(obj).length === list.length && list.every((k) => Object.hasOwn(obj, k)))
}
export const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/
export const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  const record = value as Record<string, unknown>
  return (
    '{' +
    Object.keys(record)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + canonical(record[key]))
      .join(',') +
    '}'
  )
}

// Deparsed by PostgreSQL 18. A provider that normalises the expression
// differently must be checked in isolation before it is trusted.
const policyFilter = 'ns27.bound(owner_id, space)'

// A borrowed client never sees an unqualified table or a session-scoped identity.
// SET LOCAL, the guard and both owner settings are inside this one transaction.
export async function transact<T>(
  pool: Db,
  scope: Scope,
  operation: (tx: Locked) => Promise<T>,
  accountOnly = false,
): Promise<T> {
  const { owner, space, sessionId } = scope
  check(uuid.test(owner) && uuid.test(sessionId) && /^(production|test-[a-z0-9-]{1,40})$/.test(space), 403, 'denied')
  const client = await pool.connect()
  let failed = false
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL lock_timeout = '5s'")
    await client.query("SET LOCAL statement_timeout = '10s'")
    await client.query('SET LOCAL ROLE ns27_runtime')
    await client.query('SET LOCAL search_path = pg_catalog')
    const policy = await client.query(
      `
      SELECT (current_user='ns27_runtime' AND session_user='ns27_app'
        AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN (current_user,session_user)
                        AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication OR rolinherit))
        AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND
                        (rolcreaterole OR rolcreatedb OR rolcanlogin OR rolreplication))
        -- The login may switch only to the fixed application role. Neither role can
        -- administer access, inherit another role or reach owner configuration directly.
        AND NOT EXISTS (
          SELECT 1 FROM pg_auth_members m
          WHERE m.member=current_user::regrole
             OR (m.member=session_user::regrole AND (m.roleid<>current_user::regrole OR m.admin_option)))
        AND NOT EXISTS (
          SELECT 1 FROM pg_class t CROSS JOIN pg_roles r
          WHERE t.relnamespace='ns27'::regnamespace AND t.relkind='r'
            AND (r.rolname IN (session_user,'anon','authenticated')
              OR (r.rolname=current_user AND t.relname IN ('approved','deployment','object_grants')))
            AND (has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE,TRIGGER')
              OR has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
        AND (SELECT count(*)=6 AND bool_and(c.relrowsecurity AND c.relforcerowsecurity
                   AND c.relowner<>current_user::regrole AND row_security_active(c.oid)
                   AND (SELECT count(*)=1 AND bool_and(p.polname='bound_owner'
                     AND p.polcmd='*' AND p.polpermissive
                     AND p.polroles=ARRAY[current_user::regrole::oid]
                     AND pg_get_expr(p.polqual,p.polrelid) IS NOT DISTINCT FROM $1::text
                     AND pg_get_expr(p.polwithcheck,p.polrelid) IS NOT DISTINCT FROM $1::text)
                     FROM pg_policy p WHERE p.polrelid=c.oid))
             FROM pg_class c WHERE c.relnamespace='ns27'::regnamespace AND c.relkind='r'
             AND c.relname IN ('planner_workspaces','planner_records','planner_operations',
               'planner_changes','planner_links','planner_media'))) AS safe`,
      [policyFilter],
    )
    check(policy.rows[0]?.safe, 503, 'isolation')
    const permitted = async () => {
      const result = await client.query('SELECT ns27.permitted($1::uuid,$2::text,$3::uuid) AS ok', [
        owner, space, sessionId,
      ])
      check(result.rows[0]?.ok, 403, 'denied')
    }
    await permitted()
    await client.query("SELECT set_config('ns27.owner',$1,true),set_config('ns27.space',$2,true),set_config('ns27.session',$3,true)", [
      owner,
      space,
      sessionId,
    ])
    if (!accountOnly)
      await client.query(
        'INSERT INTO ns27.planner_workspaces(space,owner_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [space, owner],
      )
    const workspace = await client.query(
      `SELECT tail,root_cursor FROM ns27.planner_workspaces
      WHERE space=$1 AND owner_id=$2 FOR UPDATE`,
      [space, owner],
    )
    check(accountOnly || workspace.rowCount === 1, 503, 'isolation')
    const result = await operation({
      ...scope,
      client,
      tail: Number(workspace.rows[0]?.tail ?? 0),
      start: workspace.rows[0]?.root_cursor ?? '',
    })
    await permitted()
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      failed = true
    }
    const code = (error as { code?: string })?.code
    if (code === '23505') throw new Problem(409, 'duplicate')
    if (code === '23503' || code === '23514') throw new Problem(422, 'dependency')
    throw error
  } finally {
    if (failed) client.release(true)
    else client.release()
  }
}
