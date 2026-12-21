import { check, dictionary, fields, Problem, uuid } from './core'
import { runtimePool } from './storage'

type Setup = {
  url: string
  key: string
  db: string
  space: string
  origin: string
  owner: string
  email: string
  secure: boolean
}
export type Session = Omit<Setup, 'secure' | 'email'> & { token: string; sessionId: string }
const headers = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Vercel-CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  Vary: 'Cookie, Origin',
}
const fail = (status = 503) => Response.json({ ok: false }, { status, headers })
const success = (ownerId?: string) => Response.json({ ok: true, ownerId }, { headers })
const originRE = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/
const localRE = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/

function setup(req: Request): Setup {
  const e = process.env
  check(
    e.NORTHSTAR_CLOUD_ENABLED === 'true' &&
      e.NEXT_PUBLIC_NORTHSTAR_DEVICE_ONLY !== 'true' &&
      e.VITE_NORTHSTAR_DEVICE_ONLY !== 'true',
    503,
    'disabled',
  )
  const origin = e.NORTHSTAR_ORIGIN ?? ''
  const url = e.SUPABASE_URL ?? ''
  const key = e.SUPABASE_PUBLISHABLE_KEY ?? ''
  const db = e.NORTHSTAR_DB_POOL_URL ?? ''
  const owner = e.NORTHSTAR_OWNER_ID ?? ''
  const email = e.NORTHSTAR_OWNER_EMAIL?.trim().toLowerCase() ?? ''
  const space = e.NORTHSTAR_SPACE ?? ''
  const profile = e.NORTHSTAR_ENV
  const local = profile === 'local'
  check(uuid.test(owner) && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && key.length >= 20 && db, 503, 'config')
  check(e.NORTHSTAR_MEDIA_BUCKET === 'planner-media', 503, 'config')
  check(
    profile === 'production' ? space === 'production' : /^test-[a-z0-9-]{1,40}$/.test(space),
    503,
    'config',
  )
  const conn = new URL(db)
  if (local) {
    check(
      !e.VERCEL &&
        !e.VERCEL_ENV &&
        localRE.test(origin) &&
        localRE.test(url) &&
        ['localhost', '127.0.0.1'].includes(conn.hostname) &&
        conn.username === 'ns27_app',
      503,
      'config',
    )
  } else {
    const ref = /^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(url)?.[1]
    const hostedOk = e.VERCEL === '1' ? e.VERCEL_ENV === profile : profile === 'production' || profile === 'preview'
    check(
      hostedOk &&
        originRE.test(origin) &&
        ref &&
        conn.username === 'ns27_app.' + ref &&
        conn.hostname.endsWith('.pooler.supabase.com') &&
        conn.port === '6543' &&
        key.startsWith('sb_publishable_'),
      503,
      'config',
    )
  }
  check(
    !key.startsWith('sb_secret_') &&
      (key.startsWith('sb_publishable_') ||
        (local && JSON.parse(Buffer.from(key.split('.')[1] || '', 'base64url').toString()).role === 'anon')),
    503,
    'config',
  )
  check(
    new URL(req.url).origin === origin &&
      req.headers.get('X-Northstar') === '1' &&
      (!req.headers.has('Sec-Fetch-Site') || req.headers.get('Sec-Fetch-Site') === 'same-origin') &&
      ((req.method === 'GET' && !req.headers.has('Origin')) || req.headers.get('Origin') === origin),
    403,
    'origin',
  )
  return { url, key, db, origin, space, owner, email, secure: !local }
}

function name(c: Setup, kind: 'refresh' | 'access') {
  return (c.secure ? '__Host-' : '') + 'ns27_' + kind
}
function cookie(req: Request, c: Setup, k: 'refresh' | 'access') {
  const n = name(c, k) + '='
  const vals = (req.headers.get('cookie') ?? '')
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x.startsWith(n))
  check(vals.length <= 1, 401, 'session')
  const v = vals[0]?.slice(n.length) || ''
  check(v.length < 3850 && !/[^a-zA-Z0-9_.~-]/.test(v), 401, 'session')
  return v
}
function setCookies(r: Response, c: Setup, access = '', refresh = '') {
  for (const [key, value] of [
    ['access', access],
    ['refresh', refresh],
  ] as const) {
    check(value.length < 3850 && !/[^a-zA-Z0-9_.~-]/.test(value), 503, 'cookie')
    r.headers.append(
      'Set-Cookie',
      name(c, key) +
        '=' +
        value +
        '; Path=/; HttpOnly; SameSite=Lax' +
        (c.secure ? '; Secure' : '') +
        '; Max-Age=' +
        (value ? 604800 : 0),
    )
  }
  return r
}

async function auth(
  c: Setup,
  path: string,
  method: string,
  body?: object,
  token?: string,
): Promise<Record<string, unknown>> {
  const h: Record<string, string> = { apikey: c.key, 'Content-Type': 'application/json' }
  if (token) h.Authorization = 'Bearer ' + token
  const r = await fetch(c.url + '/auth/v1/' + path, {
    headers: h,
    method,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
    cache: 'no-store',
    redirect: 'error',
  })
  if (!r.ok) {
    // Only a definitive rejection of the saved refresh token is terminal.
    // A network failure, bad configuration or throttle must keep a sign-out pending.
    if (path === 'token?grant_type=refresh_token' && [400, 401].includes(r.status)) {
      const reason = await r.json().catch(() => null)
      if (['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired']
        .includes(reason?.error_code ?? reason?.code)) throw new Problem(401, 'expired-refresh')
    }
    throw new Problem(r.status === 429 ? 429 : r.status >= 500 ? 503 : 401, 'auth')
  }
  if (r.status === 204 || path.startsWith('logout')) return {}
  const value: unknown = await r.json()
  dictionary(value)
  return value
}

// The payload is never accepted on its own. Auth validates this exact bearer
// token and SQL separately checks the live session and owner under RLS.
async function validated(c: Setup, token: string): Promise<Session> {
  check(token && token.split('.').length === 3, 401, 'session')
  const user = await auth(c, 'user', 'GET', undefined, token)
  const payload: unknown = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
  dictionary(payload)
  const sid = payload.session_id
  check(
    payload.iss === c.url + '/auth/v1' &&
      payload.aud === 'authenticated' &&
      payload.role === 'authenticated' &&
      typeof payload.exp === 'number' &&
      payload.exp * 1000 > Date.now() &&
      typeof sid === 'string' &&
      uuid.test(sid) &&
      user.id === payload.sub &&
      user.is_anonymous !== true &&
      user.role === 'authenticated' &&
      typeof user.email_confirmed_at === 'string' &&
      Date.parse(user.email_confirmed_at) <= Date.now(),
    401,
    'identity',
  )
  check(
    user.id === c.owner && typeof user.email === 'string' && user.email.toLowerCase() === c.email,
    403,
    'owner',
  )
  const { owner, space, origin, url, key, db } = c
  return { owner, space, origin, url, key, db, token, sessionId: sid }
}
async function bound(c: Setup, token: string) {
  const s = await validated(c, token)
  const q = await runtimePool(s.db).query('SELECT ns27.permitted($1::uuid,$2::text,$3::uuid) AS ok', [
    s.owner,
    s.space,
    s.sessionId,
  ])
  check(q.rows[0]?.ok === true, 403, 'owner')
  return s
}
export async function plannerSession(request: Request): Promise<Session> {
  const c = setup(request)
  return validated(c, cookie(request, c, 'access'))
}

async function input(req: Request) {
  check(req.method === 'POST' && !new URL(req.url).search, 405, 'method')
  check(
    /^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('content-type') || '') &&
      !req.headers.has('content-encoding'),
    415,
    'type',
  )
  check(Number(req.headers.get('content-length') ?? 0) <= 4096, 413, 'size')
  const reader = req.body?.getReader()
  check(reader, 400, 'json')
  const parts: Buffer[] = []
  let length = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    length += chunk.value.byteLength
    if (length > 4096) {
      await reader.cancel()
      throw new Problem(413, 'size')
    }
    parts.push(Buffer.from(chunk.value))
  }
  try {
    const obj: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)))
    dictionary(obj)
    return obj
  } catch {
    throw new Problem(400, 'json')
  }
}
const budget = new Map<string, { start: number; attempts: number }>()
function limit(k: string, n: number) {
  const now = Date.now()
  let window = budget.get(k)
  if (!window || window.start + 60_000 <= now) {
    window = { start: now, attempts: 0 }
    budget.set(k, window)
  }
  check(++window.attempts <= n, 429, 'rate')
}

export async function authRequest(req: Request): Promise<Response> {
  try {
    const c = setup(req)
    const body = await input(req)
    const action = body.action
    if (action === 'logout') {
      fields(body, 'action')
      const cleared = () => setCookies(Response.json({ ok: true, remote: false }, { headers }), c)
      let access = cookie(req, c, 'access')
      const refresh = cookie(req, c, 'refresh')
      if (!access && !refresh) return cleared()
      try {
        await validated(c, access)
      } catch (error) {
        if (!(error instanceof Problem && error.status === 401)) throw error
        if (!refresh) return cleared()
        const updated = await auth(c, 'token?grant_type=refresh_token', 'POST', { refresh_token: refresh })
          .catch((e) => {
            if (e instanceof Problem && e.message === 'expired-refresh') return null
            throw e
          })
        if (!updated) return cleared()
        check(typeof updated.access_token === 'string', 401, 'auth')
        access = updated.access_token
        await validated(c, access)
      }
      await auth(c, 'logout?scope=local', 'POST', undefined, access)
      return setCookies(Response.json({ ok: true, remote: true }, { headers }), c)
    }
    if (action === 'recover') {
      fields(body, 'action email')
      limit('recover', 2)
      if (typeof body.email === 'string' && body.email.trim().toLowerCase() === c.email) {
        await auth(c, 'recover', 'POST', { email: c.email }).catch(() => undefined)
      }
      return success()
    }
    let pair: Record<string, unknown>
    if (action === 'refresh') {
      fields(body, 'action')
      const refresh_token = cookie(req, c, 'refresh')
      check(refresh_token, 401, 'session')
      limit('refresh', 24)
      pair = await auth(c, 'token?grant_type=refresh_token', 'POST', { refresh_token })
    } else if (action === 'login') {
      fields(body, 'action email password')
      limit('login', 10)
      check(
        typeof body.password === 'string' &&
          body.password.length > 0 &&
          typeof body.email === 'string' &&
          body.email.trim().toLowerCase() === c.email,
        401,
        'auth',
      )
      pair = await auth(c, 'token?grant_type=password', 'POST', { email: c.email, password: body.password })
    } else if (action === 'confirm') {
      fields(body, 'action tokenHash type password')
      limit('confirm', 6)
      check(
        (body.type === 'invite' || body.type === 'recovery') &&
          typeof body.tokenHash === 'string' &&
          /^[a-zA-Z0-9_-]{24,512}$/.test(body.tokenHash) &&
          typeof body.password === 'string' &&
          body.password.length >= 12 &&
          body.password.length <= 256,
        422,
        'invalid',
      )
      const verified = await auth(c, 'verify', 'POST', { type: body.type, token_hash: body.tokenHash })
      check(typeof verified.access_token === 'string', 401, 'identity')
      const token = verified.access_token
      try {
        await bound(c, token)
        await auth(c, 'user', 'PUT', { password: body.password }, token)
      } finally {
        await auth(c, 'logout?scope=local', 'POST', undefined, token).catch(() => undefined)
      }
      return setCookies(success(), c)
    } else throw new Problem(400, 'action')
    check(
      typeof pair.access_token === 'string' &&
        typeof pair.refresh_token === 'string' &&
        pair.refresh_token.length > 0,
      401,
      'session',
    )
    const session = await bound(c, pair.access_token)
    return setCookies(success(session.owner), c, session.token, pair.refresh_token)
  } catch (e) {
    return fail(e instanceof Problem ? e.status : 503)
  }
}
