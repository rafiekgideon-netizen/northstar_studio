import { check, dictionary, fields, Problem, transact, uuid, type Db, type Scope } from './core'
import { parseBatch } from './validation'
import { pull, push } from './sync'
import { media, type PrivateStorage } from './media'

import type { Session } from './session'

export type Services = {
  session: (req: Request) => Promise<Session>
  database: (session: Session) => Db
  storage: (session: Session) => PrivateStorage
}
const postLimit = 3 * 1024 * 1024
const headers = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Vercel-CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  Vary: 'Cookie, Origin',
}
function reply(data: unknown, status = 200) {
  const json = JSON.stringify(data)
  if (Buffer.byteLength(json) > 4 * 1024 * 1024)
    return Response.json({ error: 'capacity' }, { status: 413, headers })
  return new Response(json, { status, headers: { ...headers, 'Content-Type': 'application/json' } })
}

// Per-instance brake alongside the protected deployment and DB constraints.
// It is not a fleet-wide quota. Only count an authenticated, verified owner.
const windows = new Map<string, { until: number; count: number }>()
function limit(owner: string) {
  const now = Date.now()
  let window = windows.get(owner)
  if (!window || now >= window.until) {
    window = { until: now + 60_000, count: 0 }
    windows.set(owner, window)
  }
  check(++window.count <= 180, 429, 'rate')
}

async function readBody(req: Request) {
  const length = Number(req.headers.get('Content-Length') ?? '0')
  check(Number.isInteger(length) && length >= 0 && length <= postLimit, 413, 'oversized')
  const stream = req.body?.getReader()
  check(stream, 400, 'json')
  const chunks: Buffer[] = []
  let bytes = 0
  while (true) {
    const { done, value } = await stream.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > postLimit) {
      await stream.cancel()
      throw new Problem(413, 'oversized')
    }
    chunks.push(Buffer.from(value))
  }
  try {
    const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
    dictionary(body)
    return body
  } catch {
    throw new Problem(400, 'json')
  }
}

export async function serve(req: Request, services: Services) {
  try {
    const url = new URL(req.url)
    check(url.pathname === '/api/planner', 404, 'route')
    check(req.method === 'GET' || req.method === 'POST', 405, 'method')
    if (req.method === 'GET') {
      check(url.searchParams.size === 1)
      const action = url.searchParams.get('action')
      if (action === 'ready') return reply({ ok: true })
      check(action === 'account')
    } else {
      check(!url.search)
      check(req.headers.get('origin') === url.origin, 403, 'origin')
      check(
        /^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('content-type') ?? '') &&
          !req.headers.has('content-encoding'),
        415,
        'type',
      )
    }
    check(
      req.headers.get('X-Northstar') === '1' &&
        (!req.headers.has('Sec-Fetch-Site') || req.headers.get('Sec-Fetch-Site') === 'same-origin') &&
        (!req.headers.has('origin') || req.headers.get('origin') === url.origin),
      403,
      'origin',
    )
    const session = await services.session(req)
    const { owner, space, sessionId } = session
    check(
      session.origin === url.origin &&
        uuid.test(owner) &&
        uuid.test(sessionId) &&
        /^(production|test-[a-z0-9-]{1,40})$/.test(space),
      403,
      'denied',
    )
    limit(owner)
    const scope: Scope = { owner, space, sessionId }
    if (req.method === 'GET') {
      return reply(
        await transact(
          services.database(session),
          scope,
          async (tx) => {
            const counts = await tx.client.query(
              `SELECT store_name,count(*)::integer AS n FROM ns27.planner_records
          WHERE space=$1 AND owner_id=$2 AND NOT tombstone GROUP BY store_name`,
              [scope.space, scope.owner],
            )
            return {
              ownerId: scope.owner,
              revision: tx.tail,
              counts: Object.fromEntries(counts.rows.map((r) => [r.store_name, r.n])),
            }
          },
          true,
        ),
      )
    }
    const body = await readBody(req)
    if (body.action === 'push') {
      fields(body, 'action batch')
      const batch = parseBatch(body.batch, scope.owner)
      return reply(
        await transact(services.database(session), scope, (tx) => push(tx, batch, new Date().toISOString())),
      )
    }
    if (body.action === 'pull') {
      fields(body, 'action after')
      return reply(await transact(services.database(session), scope, (tx) => pull(tx, body.after)))
    }
    check(
      ['mediaStart', 'mediaChunk', 'mediaFinish', 'mediaRead', 'mediaList', 'mediaAbandon'].includes(
        String(body.action),
      ),
    )
    return reply(
      await transact(services.database(session), scope, (tx) => media(tx, services.storage(session), body)),
    )
  } catch (error) {
    if (error instanceof Problem) return reply({ error: error.message }, error.status)
    // Never include exception text. A database or provider error may contain a row, token or URL.
    return reply({ error: 'unavailable' }, 503)
  }
}
