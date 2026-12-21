import type { DurableRepository } from './durable'
import { refreshSession, trustedTransport } from './auth-client'

export const statusOf = (error: unknown) =>
  typeof error === 'object' && error && 'status' in error ? Number(error.status) : 0

export function requestSignal(repo: DurableRepository, timeout = 25_000) {
  return AbortSignal.any([repo.aborter.signal, AbortSignal.timeout(timeout)])
}

export class ResponseFailure extends Error {
  constructor(readonly status: number) {
    super('The account service did not confirm this operation.')
  }
}

// A renewed session may only retry after the server confirms the same planner owner.
export async function withRenewal<T>(repo: DurableRepository, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (
      statusOf(error) !== 401 ||
      !repo.active ||
      typeof window === 'undefined' ||
      !window.navigator.onLine ||
      !trustedTransport()
    )
      throw error
    await refreshSession()
    if (!repo.active) throw error
    const check = await fetch('/api/planner?action=account', {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: requestSignal(repo),
      headers: { 'X-Northstar': '1' },
    })
    if (!check.ok) throw new ResponseFailure(check.status)
    if (
      !repo.active ||
      !check.headers.get('content-type')?.includes('application/json') ||
      (await check.json()).ownerId !== repo.db.workspace.ownerId
    )
      throw new ResponseFailure(403)
    return run()
  }
}
