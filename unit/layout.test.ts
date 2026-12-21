import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  applyLayout,
  assertLayoutOrder,
  beginLayout,
  defaultOrder,
  hasLayoutChanges,
  moveSection,
  normaliseOrder,
  resetLayout,
  undoMove,
  visibleOrder,
} from '@/features/today/layout'
import type { DayLayouts, SectionId } from '@/features/today/layout'

const date = '2027-05-05'
const next = '2027-05-06'
const shown: SectionId[] = ['score', 'funds', 'quick', 'actions', 'week']
const fresh = () => ({ ownerId: 'synthetic', layouts: {} as DayLayouts })

test('Layout upgrades ignore obsolete IDs, append new IDs in registry order and reject duplicates', () => {
  assert.deepEqual(visibleOrder(undefined, shown), shown)
  const updated = normaliseOrder(['old', 'week', 'funds', 'score'])
  assert.deepEqual(updated.slice(0, 3), ['week', 'funds', 'score'])
  assert.deepEqual(
    updated.slice(3),
    defaultOrder.filter((id) => !['week', 'funds', 'score'].includes(id)),
  )
  assertLayoutOrder(updated)
  assert.throws(() => normaliseOrder(['quick', 'quick']))
  assert.throws(() => assertLayoutOrder([...defaultOrder, 'unknown']))
  assert.throws(() => assertLayoutOrder(defaultOrder.slice(1)))
  assert.throws(() => assertLayoutOrder([...defaultOrder.slice(1), 'funds']))
})

test('Moves keep dormant sections anchored in every position and do not mutate the source order', () => {
  const session = fresh()
  const original = beginLayout(session, date, shown)
  for (const section of shown) {
    for (let i = 0; i < shown.length; i++) {
      const draft = moveSection(original, section, i)
      assertLayoutOrder(draft.order)
      assert.equal(visibleOrder(draft.order, shown)[i], section)
      defaultOrder.forEach((id, index) => {
        if (!shown.includes(id)) assert.equal(draft.order[index], id)
      })
      assert.deepEqual(undoMove(draft).order, defaultOrder)
    }
  }
  assert.deepEqual(original.order, defaultOrder)
  assert.deepEqual(session.layouts, {})
  assert.throws(() => moveSection(original, 'quick', -1))
  assert.throws(() => moveSection(original, 'week', shown.length))
  assert.throws(() => moveSection(original, 'vision', 0))
  assert.throws(() => moveSection(original, 'funds', 2.5))
})

test('Cancel, Reset and Undo are local to the draft until Done', () => {
  const s = fresh()
  const original = beginLayout(s, date, shown)
  assert.equal(hasLayoutChanges(original), false)
  const custom = moveSection(original, 'actions', 0)
  applyLayout(s, custom)
  const working = beginLayout(s, date, shown)
  const change = moveSection(working, 'week', 1)
  const reset = resetLayout(change)
  assert.equal(hasLayoutChanges(reset), true)
  assert.deepEqual(s.layouts[date], custom.order)
  assert.deepEqual(undoMove(reset).order, change.order)
  assert.deepEqual(undoMove(undoMove(reset)).order, custom.order)
  assert.deepEqual(beginLayout(s, date, shown).order, custom.order)
  applyLayout(s, reset)
  assert.equal(s.layouts[date], undefined)
  applyLayout(s, reset, true)
  assert.deepEqual(s.layouts[date], custom.order)
})

test('Midnight leaves the capture date intact. Undo after Done does not erase another day or a business change', () => {
  const s = { ...fresh(), date, business: { mrr: 1250000, clientCount: 3, ids: ['d1', 'd2'] } }
  const before = structuredClone(s.business)
  const pending = moveSection(beginLayout(s, date, shown), 'funds', 0)
  s.date = next
  applyLayout(s, pending)
  assert.equal(s.layouts[date]?.[0], 'funds')
  assert.equal(s.layouts[next], undefined)
  assert.deepEqual(s.business, before)
  const tomorrow = moveSection(beginLayout(s, next, shown), 'actions', 0)
  applyLayout(s, tomorrow)
  s.business.mrr += 500000
  applyLayout(s, pending, true)
  assert.equal(s.layouts[date], undefined)
  assert.deepEqual(s.layouts[next], tomorrow.order)
  assert.equal(s.business.mrr, 1750000)
  assert.equal(s.date, next)
})

test('Owner changes, stale writes, stale undo and invalid dates cannot modify a layout', () => {
  const s = fresh()
  const first = moveSection(beginLayout(s, date, shown), 'funds', 0)
  assert.throws(() => applyLayout({ ...s, ownerId: 'other' }, first))
  assert.throws(() => beginLayout(s, '2027-02-29', shown))
  applyLayout(s, first)
  const second = moveSection(beginLayout(s, date, shown), 'actions', 0)
  applyLayout(s, second)
  assert.throws(() => applyLayout(s, first))
  assert.throws(() => applyLayout(s, first, true))
  assert.deepEqual(s.layouts[date], second.order)
})
