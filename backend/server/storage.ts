import { Pool } from 'pg'
import type { Session } from './session'
import type { PrivateStorage } from './media'
import { check, Problem, uuid } from './core'

let shared: { url: string; pool: Pool } | undefined
const loopback = (host: string) =>
  !process.env.VERCEL && !process.env.VERCEL_ENV && (host === '127.0.0.1' || host === 'localhost')

// No raw connectionString is forwarded to pg. In particular, URL options cannot
// override certificate checks. Only the caller's already checked project is used.
export function runtimePool(db: string): Pool {
  const u = new URL(db)
  const local = loopback(u.hostname)
  const user = decodeURIComponent(u.username)
  check(
    ['postgresql:', 'postgres:'].includes(u.protocol) &&
      !u.search &&
      !u.hash &&
      u.password &&
      (u.pathname === '/postgres' || (local && u.pathname === '/ns27_synthetic')) &&
      (local
        ? user === 'ns27_app' && !!u.port
        : /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname) &&
          u.port === '6543' &&
          /^ns27_app\.[a-z0-9]{20}$/.test(user)),
    503,
    'database',
  )
  if (shared) {
    check(shared.url === db, 503, 'database')
    return shared.pool
  }
  const ca = process.env.NORTHSTAR_DB_CA_PEM?.replace(/\\n/g, '\n')
  const pool = new Pool({
    host: u.hostname,
    port: Number(u.port),
    user,
    password: decodeURIComponent(u.password),
    database: u.pathname.slice(1),
    ssl: local ? false : { rejectUnauthorized: true, servername: u.hostname, ...(ca ? { ca } : {}) },
    max: 2,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 8_000,
    allowExitOnIdle: true,
  })
  // An idle socket can be reclaimed by a serverless pooler. pg evicts it.
  // Never log the driver's raw error or export connection details.
  pool.on('error', () => {})
  shared = { url: db, pool }
  return pool
}

const chunk = 512 * 1024
async function boundedPart(response: Response) {
  const reader = response.body?.getReader()
  check(reader, 503, 'storage')
  const bytes = new Uint8Array(chunk)
  let position = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) return bytes.slice(0, position).buffer
    if (position + value.length > chunk) {
      await reader.cancel()
      throw new Problem(503, 'storage')
    }
    bytes.set(value, position)
    position += value.length
  }
}

// The URL and publishable key come from server configuration. The JWT belongs
// to the authenticated planner user, so Storage RLS governs every operation.
export function privateStorage({ url, key, token, owner, space }: Session): PrivateStorage {
  const project = new URL(url)
  check(
    project.origin === url.replace(/\/$/, '') &&
      (loopback(project.hostname)
        ? project.protocol === 'http:'
        : project.protocol === 'https:' && /^[a-z0-9]{20}\.supabase\.co$/.test(project.host)) &&
      key &&
      token &&
      uuid.test(owner) &&
      /^(production|test-[a-z0-9-]{1,40})$/.test(space),
    503,
    'storage',
  )
  const base = project.origin + '/storage/v1/object/'
  const bucket = 'planner-media'
  const prefix = space + '/' + owner + '/'
  async function request(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    data?: ArrayBuffer,
    repair = false,
  ) {
    check(/^[a-f0-9]{64}\/(0|[1-9]|[12][0-9]|3[01])$/.test(path), 422, 'path')
    const object = prefix + path
    const endpoint =
      method === 'GET'
        ? 'authenticated/' + bucket + '/' + object
        : method === 'DELETE'
          ? bucket
          : bucket + '/' + object
    const response = await fetch(base + endpoint, {
      method,
      body: method === 'DELETE' ? JSON.stringify({ prefixes: [object] }) : data,
      headers: {
        apikey: key,
        Authorization: 'Bearer ' + token,
        ...(method === 'POST'
          ? { 'Content-Type': 'application/octet-stream', 'x-upsert': repair ? 'false' : 'true' }
          : {}),
        ...(method === 'DELETE' ? { 'Content-Type': 'application/json' } : {}),
      },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    if (response.ok) return response
    if (response.status === 401 || response.status === 403 || response.status === 429)
      throw new Problem(response.status, 'storage')
    if (response.status === 404 && method === 'GET') return null
    if (response.status === 400 && method === 'GET') {
      const error = await response.json().catch(() => null)
      if (error?.code === 'NoSuchKey' || String(error?.statusCode) === '404') return null
    }
    throw new Problem(503, 'storage')
  }
  return {
    async get(path) {
      const response = await request('GET', path)
      return response ? boundedPart(response) : null
    },
    async set(path, bytes, verifiedRepair = false) {
      check(bytes.byteLength > 0 && bytes.byteLength <= chunk, 413, 'oversized')
      const response = await request('POST', path, bytes, verifiedRepair)
      const result = await response?.json()
      check(result?.Key === bucket + '/' + prefix + path, 503, 'storage')
    },
    async remove(path) {
      const response = await request('DELETE', path)
      const removed: unknown = await response?.json()
      check(
        Array.isArray(removed) && removed.length <= 1 && removed.every((row) => row?.name === prefix + path),
        503,
        'storage',
      )
      // An empty deletion response can mean an already-absent chunk or a refused
      // deletion. Retain the SQL transfer for retry if a chunk is still readable.
      if (removed.length === 0) {
        const left = await request('GET', path)
        if (left) {
          await left.body?.cancel()
          throw new Problem(503, 'storage')
        }
      }
    },
  }
}
