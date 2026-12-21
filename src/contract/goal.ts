import { isLightDay } from './calendar.js'
import type { DateKey, Id, Instant, OwnerId } from '../types/planner.js'
import type {
  Agreement,
  AgreementEvent,
  AgreementFact,
  Client,
  GoalRack,
  GoalResult,
  GoalSnapshot,
  MonthlyTarget,
  PaceEstimate,
  ResultCorrection,
  TargetLevels,
} from '../types/planner.js'

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error('Goal contract: ' + message)
}
function key(s: string): boolean {
  return typeof s === 'string' && s.trim().length > 0
}
function positive(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}
function day(d: DateKey): void {
  check(/^\d{4}-\d{2}-\d{2}$/.test(d), 'invalid day')
  const value = Date.parse(d + 'T00:00:00Z')
  check(Number.isFinite(value) && new Date(value).toISOString().slice(0, 10) === d, 'invalid day')
}
function verifyFact(fact: AgreementFact, date: DateKey): void {
  switch (fact.kind) {
    case 'activate':
    case 'reactivate':
      check(fact.signedConfirmed === true && fact.paymentConfirmed === true, 'missing confirmation')
      day(fact.signedOn)
      day(fact.firstPaidOn)
      check(fact.signedOn <= date && fact.firstPaidOn <= date, 'premature recognition')
      check(positive(fact.rateCents), 'invalid rate')
      check(fact.auditOccurrenceId === null || key(fact.auditOccurrenceId), 'invalid audit link')
      break
    case 'rateChange':
      check(fact.replacementConfirmed === true && positive(fact.rateCents), 'unconfirmed or invalid rate')
      if (fact.increasePaidOn !== null) {
        day(fact.increasePaidOn)
        check(fact.increasePaidOn <= date, 'premature increase')
      }
      break
    case 'churn':
    case 'renew':
      break
    default:
      throw new Error('Goal contract: unknown fact')
  }
}

/** Run in the writer/import transaction, using only the relevant owner-scoped lookup results. */
export function assertGoalLinks(
  row: GoalResult,
  client: Client | undefined,
  agreement: Agreement | undefined,
  ownerId: OwnerId,
): void {
  check(
    row.ownerId === ownerId && agreement?.ownerId === ownerId && client?.ownerId === ownerId,
    'missing or foreign agreement or client',
  )
  check(
    row.clientId === client.id && row.agreementId === agreement.id && agreement.clientId === client.id,
    'client mismatch',
  )
  check(key(client.displayName) && key(agreement.reference), 'missing name or reference')
}

// Goal facts contain scalar fields and at most one nested replacement fact.
const canonical = (row: GoalResult) =>
  JSON.stringify(row, (_, value: unknown) =>
    value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value,
  )

/** Corrected truth as known now. Read the entire owner ledger, even for an older snapshot. */
export function resolveGoalEvents(rows: readonly GoalResult[], ownerId: OwnerId): AgreementEvent[] {
  check(key(ownerId), 'blank owner')
  const seen = new Map<Id, GoalResult>()
  const originals: AgreementEvent[] = []
  const first = new Map<Id, ResultCorrection>()
  const next = new Map<Id, ResultCorrection>()
  for (const row of rows) {
    check(row.ownerId === ownerId && row.deletedAt === null, 'foreign or deleted result')
    check(key(row.id) && key(row.agreementId) && key(row.clientId) && key(row.lastOpId), 'missing id')
    day(row.date)
    check(positive(row.sequence), 'invalid sequence')
    const existing = seen.get(row.id)
    if (existing) {
      check(canonical(existing) === canonical(row), 'conflicting result id')
      continue
    }
    seen.set(row.id, row)
    if (row.kind !== 'correct') {
      verifyFact(row, row.date)
      originals.push(row)
      continue
    }
    check(key(row.reason) && key(row.originalResultId), 'missing reason or original')
    if (row.replacement !== null) verifyFact(row.replacement, row.date)
    const links = row.previousCorrectionId === null ? first : next
    const predecessor = row.previousCorrectionId ?? row.originalResultId
    check(!links.has(predecessor), 'competing corrections')
    links.set(predecessor, row)
  }
  const events: AgreementEvent[] = []
  for (const original of originals) {
    let change = first.get(original.id)
    first.delete(original.id)
    let live: AgreementEvent | null = original
    while (change) {
      check(
        change.originalResultId === original.id &&
          change.agreementId === original.agreementId &&
          change.clientId === original.clientId,
        'correction changed identity',
      )
      live =
        change.replacement === null
          ? null
          : {
              ...change.replacement,
              id: original.id,
              agreementId: original.agreementId,
              clientId: original.clientId,
              ownerId,
              createdAt: original.createdAt,
              updatedAt: change.updatedAt,
              lastOpId: change.lastOpId,
              revision: original.revision,
              deletedAt: null,
              date: change.date,
              sequence: change.sequence,
            }
      const priorId: Id = change.id
      change = next.get(priorId)
      next.delete(priorId)
    }
    if (live) events.push(live)
  }
  check(first.size === 0 && next.size === 0, 'orphan or cyclic correction')
  return events.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1
    if (a.agreementId !== b.agreementId) return a.agreementId < b.agreementId ? -1 : 1
    return a.sequence - b.sequence
  })
}

export function replayGoal(rows: readonly GoalResult[], ownerId: OwnerId, asOf: DateKey): GoalSnapshot {
  day(asOf)
  const clientByAgreement = new Map<Id, Id>()
  const active = new Map<Id, number>()
  const order = new Set<string>()
  for (const fact of resolveGoalEvents(rows, ownerId)) {
    if (fact.date > asOf) break
    const id = fact.agreementId
    const position = JSON.stringify([id, fact.date, fact.sequence])
    check(!order.has(position), 'ambiguous same-day sequence')
    order.add(position)
    const client = clientByAgreement.get(id)
    check(client === undefined || client === fact.clientId, 'agreement changed client')
    const old = active.get(id)
    switch (fact.kind) {
      case 'activate':
      case 'reactivate':
        check(
          old === undefined && (fact.kind === 'activate') === (client === undefined),
          'invalid or duplicate activation',
        )
        clientByAgreement.set(id, fact.clientId)
        active.set(id, fact.rateCents)
        break
      case 'renew':
        check(old !== undefined, 'inactive renewal')
        break
      case 'rateChange':
        check(old !== undefined && old !== fact.rateCents, 'invalid rate change')
        check(fact.rateCents < old || fact.increasePaidOn !== null, 'unpaid increase')
        active.set(id, fact.rateCents)
        break
      case 'churn':
        check(active.delete(id), 'inactive churn')
        break
    }
  }
  const activeAgreementIds = [...active.keys()].sort()
  const mrrCents = [...active.values()].reduce((a, b) => a + b, 0)
  check(Number.isSafeInteger(mrrCents), 'amount overflow')
  const activeClients = new Set(activeAgreementIds.map((id) => clientByAgreement.get(id))).size
  return { asOf, mrrCents, activeClients, activeAgreementIds }
}

export function goalRack(
  actual: GoalSnapshot,
  target: TargetLevels = { mrrCents: 5_000_000, clients: 10 },
): GoalRack {
  check(positive(target.mrrCents) && positive(target.clients), 'invalid year-end target')
  return {
    revenueBays: Math.min(10, (actual.mrrCents / target.mrrCents) * 10),
    clientMarkers: Math.min(10, (actual.activeClients / target.clients) * 10),
    overdriveCents: Math.max(0, actual.mrrCents - target.mrrCents),
    mrrMet: actual.mrrCents >= target.mrrCents,
    clientsMet: actual.activeClients >= target.clients,
  }
}

/** Pure template. Only insert when initialising an unseeded workspace. */
export function seedTargets(ownerId: OwnerId, now: Instant, operationId: Id): MonthlyTarget[] {
  check(key(ownerId) && key(operationId), 'blank seed owner or operation')
  return [1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10].map((clients, i): MonthlyTarget => {
    const month = `2027-${String(i + 1).padStart(2, '0')}` as const
    const mrrCents = clients * 500_000
    return {
      id: ownerId + ':target:' + month,
      ownerId,
      revision: 1,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      lastOpId: operationId,
      month,
      mrrCents,
      clients,
      baseline: { mrrCents, clients },
      locked: i < 3 || i >= 10,
      theme: i === 11 ? 'Hold & Protect' : '',
      priority: '',
      checkpoints: [],
    }
  })
}

/** Reference selector. Calendar supplies completed outbound occurrences and free, unprotected days. */
export function estimatePace(input: {
  ownerId: OwnerId
  cutoff: DateKey
  deadline: DateKey
  target: TargetLevels
  results: readonly GoalResult[]
  completedAudits: readonly { ownerId: OwnerId; occurrenceId: Id; completedOn: DateKey }[]
  eligibleDates: readonly DateKey[]
  availableAuditSlots: number | null
  policy?: Parameters<typeof isLightDay>[1]
}): PaceEstimate {
  const { ownerId, cutoff, deadline, target, availableAuditSlots } = input
  day(deadline)
  const actual = replayGoal(input.results, ownerId, cutoff)
  check(deadline >= cutoff, 'deadline before cutoff')
  check(
    Number.isSafeInteger(target.clients) &&
      target.clients >= 0 &&
      Number.isSafeInteger(target.mrrCents) &&
      target.mrrCents >= 0,
    'invalid pace target',
  )
  check(
    availableAuditSlots === null || (Number.isSafeInteger(availableAuditSlots) && availableAuditSlots >= 0),
    'invalid capacity',
  )
  const eligibleDates = [...new Set(input.eligibleDates)].sort()
  for (const d of eligibleDates) {
    day(d)
    check(d >= cutoff && d <= deadline && !isLightDay(d, input.policy), 'invalid or protected workday')
  }
  const months = new Set(eligibleDates.map((d) => d.slice(0, 7))).size
  const gap = (a: TargetLevels, b: TargetLevels) => ({
    mrrCents: Math.max(0, a.mrrCents - b.mrrCents),
    clients: Math.max(0, a.clients - b.clients),
  })
  const levels = { mrrCents: actual.mrrCents, clients: actual.activeClients }
  const gaps = gap(target, levels)
  const days = (a: DateKey, b: DateKey) => (Date.parse(a) - Date.parse(b)) / 86400000
  const cohort = new Map<Id, DateKey>()
  for (const audit of input.completedAudits) {
    check(audit.ownerId === ownerId && key(audit.occurrenceId), 'invalid audit owner or id')
    day(audit.completedOn)
    const age = days(cutoff, audit.completedOn)
    if (age < 30 || age > 119) continue
    const existing = cohort.get(audit.occurrenceId)
    check(!existing || existing === audit.completedOn, 'ambiguous audit date')
    cohort.set(audit.occurrenceId, audit.completedOn)
  }
  const clients = new Set<Id>()
  const credits = new Map<Id, number>()
  for (const event of resolveGoalEvents(input.results, ownerId)) {
    if (event.date > cutoff) break
    if (event.kind !== 'activate' || clients.has(event.clientId)) continue
    clients.add(event.clientId)
    const id = event.auditOccurrenceId
    if (id === null || credits.has(id)) continue
    const completedOn = cohort.get(id)
    if (completedOn && days(event.date, completedOn) >= 0 && days(event.date, completedOn) <= 30)
      credits.set(id, event.rateCents)
  }
  const audited = cohort.size,
    linkedWins = credits.size
  let estimatedWins: number | null = null,
    suggestedAudits: number | null = null
  if (audited >= 20 && linkedWins >= 2) {
    const amounts = [...credits.values()].sort((a, b) => a - b)
    // Keep both middle rates for exact arithmetic even if their mean is a half-cent.
    const twiceMedian =
      BigInt(amounts[Math.floor((linkedWins - 1) / 2)]!) + BigInt(amounts[Math.floor(linkedWins / 2)]!)
    const ceilDiv = (a: bigint, b: bigint) => Number((a + b - 1n) / b)
    estimatedWins = Math.max(gaps.clients, ceilDiv(BigInt(gaps.mrrCents) * 2n, twiceMedian))
    suggestedAudits = ceilDiv(BigInt(estimatedWins) * BigInt(audited), BigInt(linkedWins))
    check(Number.isSafeInteger(suggestedAudits), 'quota overflow')
  }
  const slots = months ? availableAuditSlots : 0
  const unservedAudits =
    slots === null || suggestedAudits === null ? null : Math.max(0, suggestedAudits - slots)
  return {
    cutoff,
    deadline,
    gaps,
    surplus: gap(levels, target),
    eligibleDates,
    monthlyRequirementCents: months ? Math.ceil(gaps.mrrCents / months) : null,
    audited,
    linkedWins,
    winsPerAudit: audited ? linkedWins / audited : null,
    auditsPerWin: linkedWins ? audited / linkedWins : null,
    estimatedWins,
    suggestedAudits,
    availableAuditSlots: slots,
    unservedAudits,
    status:
      !months || slots === 0
        ? 'noCapacity'
        : suggestedAudits === null
          ? 'buildingBaseline'
          : slots === null
            ? 'capacityUnknown'
            : unservedAudits
              ? 'shortfall'
              : 'withinCapacity',
  }
}
