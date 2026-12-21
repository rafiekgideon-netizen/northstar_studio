import { serve, type Services } from '../server/api'
import type { Session } from '../server/session'
import type { Db } from '../server/core'

export const A = '11111111-1111-4111-8111-111111111111',
  B = '22222222-2222-4222-8222-222222222222'
export const origin = 'https://private-preview.invalid'
export const space = 'test-isolated'

// Injected only into tests. The PostgreSQL fixture also uses owner as session ID.
export function synthetic(owner = A): Session {
  return {
    owner,
    space,
    sessionId: owner,
    origin,
    token: 'test-token',
    key: 'test-publishable',
    url: 'https://abcdefghijklmnopqrst.supabase.co',
    db: '',
  }
}
export function harness(db?: Db) {
  const files = new Map<string, ArrayBuffer>()
  const services: Services = {
    session: async () => synthetic(),
    database: () => {
      if (!db) throw Error('no database')
      return db
    },
    storage: () => ({
      get: async (key) => files.get(key) ?? null,
      set: async (key, data) => {
        files.set(key, data)
      },
      remove: async (key) => {
        files.delete(key)
      },
    }),
  }
  function get(action: string, s = services, site = origin) {
    return serve(new Request(site + '/api/planner?action=' + action, { headers: { 'X-Northstar': '1' } }), s)
  }
  function post(body: unknown, owner = A, headers: Record<string, string> = {}) {
    return serve(
      new Request(origin + '/api/planner', {
        method: 'POST',
        headers: {
          Origin: origin,
          'x-northstar': '1',
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(body),
      }),
      { ...services, session: async () => synthetic(owner) },
    )
  }
  return { get, post, services, files }
}
