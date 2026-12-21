import { Dexie } from 'dexie'

// One web lock per disposable database prevents the next tab cleaning a live test.
// Without Web Locks a unique name and a retirement delay avoid deleting a peer.
const temporaryName = /^northstar27:(diagnostics|staging):local:ns27tmp_(\d{13})_[a-f0-9-]{36}$/
export function temporaryId() {
  return 'ns27tmp_' + Date.now() + '_' + crypto.randomUUID()
}
export async function exclusive<T>(name: string, work: () => Promise<T>) {
  const locks = globalThis.navigator?.locks
  if (!locks) return work()
  return locks.request('northstar:' + name, { mode: 'exclusive' }, work)
}
export async function disposable<T>(db: Dexie, work: () => Promise<T>) {
  if (!temporaryName.test(db.name)) throw Error('Incorrect test workspace')
  return exclusive(db.name, async () => {
    try {
      await db.open()
      return await work()
    } finally {
      db.close()
      await Dexie.delete(db.name)
    }
  })
}
export async function cleanupTemporaryDatabases() {
  try {
    for (const name of await Dexie.getDatabaseNames()) {
      const parts = temporaryName.exec(name)
      if (!parts) continue
      const locks = globalThis.navigator?.locks
      if (locks) {
        await locks.request('northstar:' + name, { ifAvailable: true }, async (lock) => {
          if (lock) await Dexie.delete(name)
        })
      } else if (Date.now() - Number(parts[2]) > 60 * 60 * 1000) await Dexie.delete(name)
    }
  } catch {
    // Storage may be disabled. A later launch attempts cleanup again.
  }
}

// Image decoding may never settle on a resource-constrained device. Only
// race pure, storage-free computations. Database cleanup always runs to completion.
export async function interruptible<T>(work: Promise<T>, signal?: AbortSignal) {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
