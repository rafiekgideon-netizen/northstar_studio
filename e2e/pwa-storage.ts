import { expect, type Page } from '@playwright/test'

// Only used with fresh synthetic test profiles. Return counts and flags, never
// an installation, owner identifier, record, source text or generated digest.
export async function noSampleRecords(page: Page) {
  const snapshot = await page.evaluate(async () => {
    const list = await indexedDB.databases()
    const planner = list.find(({name}) => name?.startsWith('northstar27:planner:local:'))
    if (!planner?.name) throw Error('Local planner not found')
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(planner.name!)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const names = Array.from(db.objectStoreNames)
      const counts: Record<string, number> = {}
      let sensitive = false
      const tx = db.transaction(names)
      await Promise.all(names.map(store => new Promise<void>((resolve, reject) => {
        const request = tx.objectStore(store).getAll()
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          counts[store] = request.result.length
          sensitive ||= /local-demo|Checkers|%PDF|dental practice|sample:|encrypted statement/i.test(JSON.stringify(request.result))
          resolve()
        }
      })))
      return {
        databases: list.length,
        installed: list.some(item => item.name === 'northstar27:installation'),
        sensitive, counts,
      }
    } finally {
      db.close()
    }
  })
  expect(snapshot).toMatchObject({
    databases: 2, installed: true, sensitive: false,
    counts: { seedReceipts: 1, expenses: 0, approvals: 0, commits: 0, entries: 0, outbox: 0 },
  })
}
