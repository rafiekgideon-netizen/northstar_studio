import { assertGoalLinks, replayGoal, resolveGoalEvents, seedTargets } from '@/contract/goal'
import { row, type Session } from '@/session/model'
import type {
  Agreement,
  AgreementEvent,
  AgreementFact,
  Client,
  DateKey,
  GoalResult,
  GoalSnapshot,
  ResultIdentity,
} from '@/types/planner'

const yearEnd = '2027-12-31'
const clean = (v: string) => v.normalize('NFKC').trim().replace(/\s+/gu, ' ')
const normal = (v: string) => clean(v).toUpperCase()
const lookup = (v: string) => normal(v).replace(/[^\p{Letter}\p{Number}]/gu, '')

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}

export function seedGoal(s: Session) {
  const data = s.data
  if (data.monthlyTargets.length || data.goalResults.length) return
  data.monthlyTargets = seedTargets(s.ownerId, s.now, s.opId)
  if (!s.demo) return
  const sample = [
    ['Alto Dental', 'LA-001', 500_000, '2027-01-26', '2027-01-12'],
    ['Cape Airworks', 'LA-002', 400_000, '2027-03-11', '2027-03-03'],
    ['Field Studio', 'LA-003', 350_000, '2027-04-21', '2027-04-01'],
  ] as const
  for (const [displayName, reference, rateCents, date, auditDate] of sample) {
    const c = { ...row(s, s.ownerId + ':client:' + reference), displayName }
    const a = { ...row(s, s.ownerId + ':agreement:' + reference), reference, clientId: c.id }
    const audit = completedAudits(s).find((item) => item.completedOn === auditDate)
    data.clients.push(c)
    data.agreements.push(a)
    data.goalResults.push({
      ...row(s, s.ownerId + ':payment:' + reference),
      deletedAt: null,
      date,
      sequence: 1,
      kind: 'activate',
      clientId: c.id,
      agreementId: a.id,
      rateCents,
      signedConfirmed: true,
      paymentConfirmed: true,
      signedOn: date,
      firstPaidOn: date,
      auditOccurrenceId: audit?.id ?? null,
    })
  }
  const may = data.monthlyTargets[4]!
  may.priority = 'Turn priority audits into paid retainers'
  may.theme = 'From pitch to partnership'
  may.checkpoints = [
    'Send the first two proposals',
    'Review the response rate',
    'Follow up on open pitches',
    'Confirm signed agreements',
  ].map((label, i) => ({
    id: may.id + ':week:' + i,
    label,
    plannedAudits: null,
    expected: null,
    date: `2027-05-${String((i + 1) * 7).padStart(2, '0')}` as DateKey,
  }))
}

// A reopened audit loses its conversion credit, never its paid agreement.
export function completedAudits(s: Session) {
  return s.data.occurrences.flatMap((o) => {
    const entry = o.override ?? s.data.entries.find((item) => item.id === o.entryId)
    if (
      o.ownerId !== s.ownerId ||
      o.deletedAt ||
      o.status !== 'completed' ||
      entry?.pillar !== 'lais' ||
      entry.action !== 'audit'
    )
      return []
    const d = new Date(o.completedAt)
    const completedOn = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    return [{ id: o.id, title: entry.title, completedOn }]
  })
}

export function validateGoal(s: Session) {
  const { clients, agreements, goalResults } = s.data
  const registry = new Map(clients.map((c) => [c.id, c]))
  const byId = new Map(agreements.map((a) => [a.id, a]))
  check(registry.size === clients.length && byId.size === agreements.length, 'Duplicate client or agreement.')
  const refs = new Set<string>()
  for (const c of clients) {
    check(c.ownerId === s.ownerId && c.id && clean(c.displayName), 'Missing or foreign client.')
  }
  for (const a of agreements) {
    check(a.ownerId === s.ownerId && a.id && registry.has(a.clientId), 'Agreement has no matching client.')
    const key = lookup(a.reference)
    check(key && normal(a.reference) === a.reference, 'Check the agreement reference.')
    check(!refs.has(key), 'Agreement reference already used. Check the agreement history.')
    refs.add(key)
  }
  const results = new Set<string>()
  for (const e of goalResults) {
    check(!results.has(e.id), 'Duplicate event. Refresh the agreement history.')
    results.add(e.id)
    assertGoalLinks(e, registry.get(e.clientId), byId.get(e.agreementId), s.ownerId)
    check(e.date <= s.today && s.phase !== 'preview', 'Future results are excluded.')
    const fact = e.kind === 'correct' ? e.replacement : e
    if (fact && 'auditOccurrenceId' in fact && fact.auditOccurrenceId) {
      check(
        s.data.occurrences.some((o) => o.id === fact.auditOccurrenceId && o.ownerId === s.ownerId),
        'Missing outbound audit. Review the link.',
      )
    }
  }
  replayGoal(goalResults, s.ownerId, yearEnd)
}

export function currentDeals(s: Session) {
  const events = resolveGoalEvents(s.data.goalResults, s.ownerId)
  return s.data.agreements
    .filter((a) => !a.deletedAt)
    .map((a) => {
      const history = events.filter((e) => e.agreementId === a.id)
      const last = history.at(-1)
      const rate = history.findLast((e) => 'rateCents' in e)
      const client = s.data.clients.find((c) => c.id === a.clientId)!
      return {
        ...a,
        name: client.displayName,
        live: Boolean(last && last.kind !== 'churn'),
        voided: !last,
        rate: rate && 'rateCents' in rate ? rate.rateCents : 0,
      }
    })
}

export type ResultKind = GoalResult['kind']

export interface ResultForm {
  kind: ResultKind
  owner: string
  expectedCount: number
  agreementId: string
  originalId: string
  clientId: string
  clientName: string
  reference: string
  rate: string
  date: string
  sequence: string
  signedOn: string
  firstPaidOn: string
  signed: boolean
  paid: boolean
  auditId: string
  reason: string
  correction: 'replace' | 'void' | 'reassign'
  distinct: boolean
}

export function originals(s: Session): AgreementEvent[] {
  const resolved = resolveGoalEvents(s.data.goalResults, s.ownerId)
  return s.data.goalResults
    .flatMap((e) => (e.kind === 'correct' ? [] : [resolved.find((item) => item.id === e.id) ?? e]))
    .reverse()
}

export function resultForm(s: Session, kind: ResultKind = 'activate', target?: string): ResultForm {
  const deals = currentDeals(s)
  const list = originals(s)
  const old = kind === 'correct' ? (target ? list.find((e) => e.id === target) : list[0]) : undefined
  const deal =
    kind === 'activate'
      ? undefined
      : target || old
        ? deals.find((d) => d.id === (old?.agreementId ?? target))
        : deals.find((d) => !d.voided && d.live === (kind !== 'reactivate'))
  let i = deals.length + 1
  while (deals.some((d) => lookup(d.reference) === 'LA' + String(i).padStart(3, '0'))) ++i
  const rate = old && 'rateCents' in old ? old.rateCents : deal?.rate
  return {
    kind,
    owner: s.ownerId,
    expectedCount: s.data.goalResults.length,
    originalId: old?.id ?? '',
    agreementId: deal?.id ?? '',
    reference: 'LA-' + String(i).padStart(3, '0'),
    clientName: '',
    clientId: '',
    rate: rate ? String(rate / 100) : '',
    date: old?.date ?? s.today,
    sequence: old ? String(old.sequence) : '',
    signedOn: old && 'signedOn' in old ? old.signedOn : s.today,
    firstPaidOn:
      old && 'firstPaidOn' in old
        ? old.firstPaidOn
        : old && 'increasePaidOn' in old && old.increasePaidOn
          ? old.increasePaidOn
          : s.today,
    signed: false,
    paid: false,
    auditId: old && 'auditOccurrenceId' in old ? (old.auditOccurrenceId ?? '') : '',
    reason: '',
    correction: 'replace',
    distinct: false,
  }
}

function parseRate(input: string) {
  const amount = input.trim().replace(/^R\s*/i, '')
  if (!/^(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d{1,2})?$/.test(amount)) return 0
  const [whole, part = ''] = amount.replace(/\s/g, '').split(/[.,]/)
  const cents = Number(whole + part.padEnd(2, '0'))
  return Number.isSafeInteger(cents) && cents > 0 ? cents : 0
}

export function resultContext(s: Session, f: ResultForm) {
  const old = f.kind === 'correct' ? originals(s).find((e) => e.id === f.originalId) : undefined
  const type = old?.kind ?? f.kind
  const remove = !!old && f.correction === 'void'
  const reassign = !!old && f.correction === 'reassign'
  const rate = parseRate(f.rate)
  const events = resolveGoalEvents(s.data.goalResults, s.ownerId)
  const related = events.filter((e) => e.agreementId === f.agreementId && e.id !== f.originalId)
  const same = remove || reassign ? [] : related.filter((e) => e.date === f.date)
  const sequence = same.length || f.sequence ? Number(f.sequence) : 1
  const prior = related.findLast(
    (e) =>
      'rateCents' in e && (e.date < f.date || (e.date === f.date && e.sequence < (sequence || Infinity))),
  )
  const previous = prior && 'rateCents' in prior ? prior.rateCents : 0
  const signed = !remove && (type === 'activate' || type === 'reactivate' || type === 'rateChange')
  const paid = signed && (type !== 'rateChange' || rate > previous)
  const similarName =
    !f.clientId &&
    !!lookup(f.clientName) &&
    s.data.clients.some((c) => lookup(c.displayName) === lookup(f.clientName))
  const similarDeal = events.some(
    (e) =>
      e.id !== f.originalId &&
      e.clientId === f.clientId &&
      e.date === f.date &&
      e.kind === 'activate' &&
      e.rateCents === rate,
  )
  const duplicate =
    (f.kind === 'activate' || reassign) &&
    (similarName || similarDeal || (reassign && f.clientId === old?.clientId))
  return { old, type, remove, reassign, rate, same, sequence, previous, signed, paid, duplicate, events }
}

function affectedPeriods(s: Session, revised: GoalResult[]) {
  const changes: { date: DateKey; before: GoalSnapshot; after: GoalSnapshot }[] = []
  for (let month = 1; month <= Number(s.today.slice(5, 7)); month++) {
    const last = new Date(Date.UTC(2027, month, 0)).toISOString().slice(0, 10)
    const date = last < s.today ? (last as DateKey) : s.today
    const before = replayGoal(s.data.goalResults, s.ownerId, date)
    const after = replayGoal(revised, s.ownerId, date)
    if (
      before.mrrCents !== after.mrrCents ||
      before.activeClients !== after.activeClients ||
      before.activeAgreementIds.join(',') !== after.activeAgreementIds.join(',')
    ) {
      changes.push({ date, before, after })
    }
  }
  return changes
}

// Preparing the full transaction is also the form's preview. Neither path changes the source rows.
export function prepareResult(s: Session, f: ResultForm) {
  const { old, type, remove, reassign, rate, same, sequence, signed, paid, duplicate, events } =
    resultContext(s, f)
  check(s.phase !== 'preview', 'Switch to an active planning period before logging results.')
  check(
    f.owner === s.ownerId && f.expectedCount === s.data.goalResults.length,
    'The ledger changed. Reopen this form and review the latest agreement.',
  )
  check(f.kind !== 'correct' || (old && old.agreementId === f.agreementId), 'Select the original result.')
  check(!reassign || type === 'activate', 'Only a new retainer can be reassigned.')
  const date = (remove ? old?.date : f.date) as DateKey
  check(date && date >= '2026-01-01' && date <= s.today, 'Use a date up to today.')
  const sameDay = 'Specify a unique positive order for this agreement on that date.'
  check(
    remove || (Number.isSafeInteger(sequence) && sequence > 0 && !same.some((e) => e.sequence === sequence)),
    sameDay,
  )

  const newIdentity = f.kind === 'activate' || reassign
  const prefix = s.ownerId + ':' + s.opId
  const client: Client | undefined =
    newIdentity && !f.clientId
      ? { ...row(s, prefix + ':client'), displayName: clean(f.clientName) }
      : undefined
  if (client)
    check(client.displayName && client.displayName.length <= 80, 'Enter a client name or select a client.')
  if (newIdentity) {
    const ref = lookup(f.reference)
    check(ref && clean(f.reference).length <= 40, 'Give this agreement a reference.')
    check(
      !s.data.agreements.some((a) => lookup(a.reference) === ref),
      'Agreement already exists. Use its history for renewals and rate changes.',
    )
    check(!duplicate || f.distinct, 'Review the possible duplicate before confirming.')
  }
  const agreement: Agreement | undefined = newIdentity
    ? { ...row(s, prefix + ':agreement'), reference: normal(f.reference), clientId: client?.id ?? f.clientId }
    : s.data.agreements.find((a) => a.id === f.agreementId)
  check(agreement && !agreement.deletedAt, 'Select a valid agreement.')
  const party = client ?? s.data.clients.find((c) => c.id === agreement.clientId)
  check(party && !party.deletedAt, 'Select an active client identity.')
  if (signed) {
    check(rate > 0, 'Enter a positive monthly amount with up to two decimal places.')
    check(
      f.signed,
      type === 'rateChange' ? 'Confirm the replacement rate.' : 'Confirm a signed monthly retainer.',
    )
    if (type !== 'rateChange')
      check(f.signedOn && f.signedOn <= date, 'The agreement must be signed by its effective date.')
    if (paid) {
      check(f.paid, 'Confirm receipt of payment.')
      check(f.firstPaidOn && f.firstPaidOn <= date, 'Payment must arrive by the effective date.')
    }
  }
  if (f.kind === 'correct') check(clean(f.reason), 'Add a reason to preserve the correction history.')
  let fact: AgreementFact | null
  if (remove) fact = null
  else if (type === 'activate' || type === 'reactivate') {
    if (f.auditId && !(old && 'auditOccurrenceId' in old && old.auditOccurrenceId === f.auditId)) {
      const link = completedAudits(s).find((a) => a.id === f.auditId)
      check(link && link.completedOn <= date, 'Choose an audit completed by the effective date.')
      check(
        !events.some(
          (e) => e.id !== old?.id && 'auditOccurrenceId' in e && e.auditOccurrenceId === f.auditId,
        ),
        'That audit is already linked. Choose a different one or leave it unlinked.',
      )
    }
    fact = {
      kind: type,
      rateCents: rate,
      signedConfirmed: true,
      paymentConfirmed: true,
      signedOn: f.signedOn as DateKey,
      firstPaidOn: f.firstPaidOn as DateKey,
      auditOccurrenceId: f.auditId || null,
    }
  } else if (type === 'rateChange') {
    fact = {
      kind: type,
      rateCents: rate,
      replacementConfirmed: true,
      increasePaidOn: paid ? (f.firstPaidOn as DateKey) : null,
    }
  } else {
    check(type === 'churn' || type === 'renew', 'Select an agreement event.')
    check(type !== 'renew' || !same.some((e) => e.kind === 'renew'), 'A renewal already exists for that day.')
    fact = { kind: type }
  }

  const rows: GoalResult[] = []
  const stamp: ResultIdentity = {
    ...row(s, prefix + ':event'),
    deletedAt: null,
    agreementId: agreement.id,
    clientId: party.id,
    date,
    sequence,
  }
  if (old) {
    const previous = s.data.goalResults.findLast((e) => e.kind === 'correct' && e.originalResultId === old.id)
    rows.push({
      ...stamp,
      kind: 'correct',
      originalResultId: old.id,
      previousCorrectionId: previous?.id ?? null,
      agreementId: old.agreementId,
      clientId: old.clientId,
      reason: clean(f.reason),
      date: remove || reassign ? old.date : date,
      sequence: remove || reassign ? old.sequence : sequence,
      replacement: reassign ? null : fact,
    })
  }
  if (!old || reassign) {
    check(fact, 'Enter the new agreement details.')
    rows.push({ ...stamp, id: reassign ? prefix + ':reassigned' : stamp.id, ...fact })
  }

  const data = { ...s.data, goalResults: [...s.data.goalResults, ...rows] }
  if (client) data.clients = [...data.clients, client]
  if (newIdentity) data.agreements = [...data.agreements, agreement]
  validateGoal({ ...s, data })
  const before = replayGoal(s.data.goalResults, s.ownerId, s.today)
  const after = replayGoal(data.goalResults, s.ownerId, s.today)
  const win = !old && paid && after.mrrCents > before.mrrCents
  return { data, before, after, win, changes: affectedPeriods(s, data.goalResults) }
}

export function applyResult(s: Session, f: ResultForm) {
  const planned = prepareResult(s, f)
  s.data = planned.data
  return planned.win
}
