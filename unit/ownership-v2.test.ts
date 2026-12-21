import 'fake-indexeddb/auto'
import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { DurableDatabase } from '@/session/durable-data'

test('All 48 Dexie v2 tables keep their owner boundary after rebinding the schema', async () => {
  const key = { purpose: 'staging', mode: 'local', ownerId: 'test-owner', deviceId: 'test-device' } as const
  const db = new DurableDatabase(key)
  await db.open()
  try {
    assert.equal(db.tables.length, 48)
    Object.assign(key, { ownerId: 'different' })
    for (const table of db.tables) {
      await table.clear()
      const row = { id: 'row', ownerId: 'test-owner' }
      await assert.rejects(table.add({ ...row, ownerId: 'different' }), /owner/i, table.name)
      await table.add(row)
      await assert.rejects(table.update('row', { ownerId: 'different' }), /owner/i, table.name)
      await assert.rejects(table.update('row', { ownerId: ['test-owner'] }), /owner/i, table.name)
      assert.deepEqual(await table.get('row'), row)
    }
  } finally {
    await db.delete()
  }
})
