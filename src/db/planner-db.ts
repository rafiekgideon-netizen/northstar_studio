import { Dexie, type Table } from 'dexie'
import type {
  ContentStore,
  StoreName,
  PlannerTables,
  OwnerId,
  Id,
  Row,
  Instant,
  CalendarTables,
  GoalTables,
  BudgetTables,
  BoardTables,
  PlannerSettings,
} from '../types/planner.js'
import { seedTargets } from '../contract/goal.js'

// Versioned independently of the product and file format. Never edit v1 in place after release.
export const DB_VERSION = 1 as const

const calendarIndexes = {
  entries: 'id,ownerId,[ownerId+pillar],[ownerId+kind]',
  occurrences:
    'id,ownerId,[ownerId+entryId],&[ownerId+entryId+originalDate],[ownerId+startDate],[ownerId+endDate],[ownerId+status],[ownerId+completedAt]',
  entryHistory: 'id,ownerId,&[ownerId+occurrenceId+occurrenceRevision],[ownerId+entryId],[ownerId+lastOpId]',
  commitments: 'id,ownerId,&[ownerId+occurrenceId+date],[ownerId+date]',
  dayProtections: 'id,ownerId,&[ownerId+date]',
  focusSessions: 'id,ownerId,[ownerId+occurrenceId],[ownerId+state],[ownerId+startedAt]',
  reviews: 'id,ownerId,&[ownerId+period+startDate],[ownerId+endDate]',
  plannerPrompts: 'id,ownerId,&[ownerId+kind+periodStart],[ownerId+snoozedUntil]',
} as const satisfies Record<keyof CalendarTables, string>

const goalIndexes = {
  clients: 'id,ownerId,[ownerId+displayName]',
  agreements: 'id,ownerId,[ownerId+clientId],&[ownerId+reference]',
  goalResults:
    'id,ownerId,[ownerId+date],[ownerId+agreementId+date],[ownerId+clientId+date],[ownerId+originalResultId],[ownerId+auditOccurrenceId]',
  monthlyTargets: 'id,ownerId,&[ownerId+month]',
  targetRevisions: 'id,ownerId,&[ownerId+targetId+resultingRevision],[ownerId+month+approvedAt]',
} as const satisfies Record<keyof GoalTables, string>

const budgetIndexes = {
  budgetMonths: 'id,ownerId,&[ownerId+month]',
  incomePlans: 'id,ownerId,[ownerId+month],&[ownerId+month+source]',
  incomeReceipts: 'id,ownerId,[ownerId+date],&[ownerId+planId]',
  budgetCategories: 'id,ownerId,[ownerId+group]',
  allocations: 'id,ownerId,[ownerId+month],&[ownerId+month+categoryId]',
  billRules: 'id,ownerId,[ownerId+firstMonth],[ownerId+categoryId]',
  bills: 'id,ownerId,[ownerId+month],[ownerId+dueDate],&[ownerId+ruleId+month]',
  expenses: 'id,ownerId,[ownerId+date],[ownerId+categoryId+date],&[ownerId+billId]',
  refunds: 'id,ownerId,[ownerId+date],[ownerId+expenseId]',
  reserveSnapshots: 'id,ownerId,&[ownerId+date]',
  reserveTransfers: 'id,ownerId,[ownerId+date],&[ownerId+reversesId]',
  runwayScenarios: 'id,ownerId,[ownerId+month]',
} satisfies Record<keyof BudgetTables, string>

const boardIndexes = {
  boardItems: 'id,ownerId,[ownerId+month],[ownerId+month+layer],[ownerId+mediaId]',
  boardMedia: 'id,ownerId,[ownerId+sha256],&[ownerId+privatePath]',
  boardBlobs: 'id,ownerId',
  boardThumbnails: 'id,ownerId',
  boardTransfers: 'id,ownerId,[ownerId+state],[ownerId+operationId]',
  boardPreviews: 'id,ownerId,&[ownerId+month]',
  boardViewports: 'id,ownerId,&[ownerId+month]',
} satisfies Record<keyof BoardTables, string>
const extendedIndexes = {
  settings: 'id,&ownerId',
  seedReceipts: 'id,ownerId,&[ownerId+pack]',
  approvals: 'id,ownerId,[ownerId+approvedAt],&[ownerId+reviewedDigest]',
  cashReversals: 'id,ownerId,&[ownerId+source+sourceId+sourceRevision],[ownerId+effectiveDate]',
  reallocations: 'id,ownerId,[ownerId+sourceMonth],[ownerId+destinationMonth]',
}
export const contentSchema = {
  ...calendarIndexes,
  ...goalIndexes,
  ...budgetIndexes,
  ...extendedIndexes,
  boardItems: boardIndexes.boardItems,
  boardMedia: boardIndexes.boardMedia,
} as const satisfies Record<ContentStore, string>
export const schemaV1 = {
  ...calendarIndexes,
  ...goalIndexes,
  ...budgetIndexes,
  ...extendedIndexes,
  ...boardIndexes,
  workspaces: 'id,&ownerId',
  commits: 'id,ownerId,[ownerId+createdAt]',
  drafts: 'id,ownerId,[ownerId+expiresAt]',
  undoFrames: 'id,ownerId,[ownerId+expiresAt],&[ownerId+operationId]',
  outbox: 'id,ownerId,&[ownerId+sequence],[ownerId+state+sequence],[ownerId+state+nextAttemptAt]',
  remoteHeads: 'id,ownerId,&[ownerId+store+recordId],[ownerId+pendingTailId]',
  senderLeases: 'id,&ownerId',
  conflicts: 'id,ownerId,[ownerId+store+recordId],[ownerId+localOperationId]',
  recoveryPoints: 'id,ownerId,[ownerId+state],[ownerId+createdAt]',
} as const satisfies Record<StoreName, string>

export type TypedTables = { readonly [K in StoreName]: Table<PlannerTables[K], Id> }
export interface WorkspaceKey {
  ownerId: OwnerId
  deviceId: Id
  mode: 'local' | 'linked'
  purpose: 'planner' | 'diagnostics' | 'staging'
}
export function databaseName(key: WorkspaceKey): string {
  if (
    !/^[A-Za-z0-9_-]{1,96}$/.test(key.ownerId) ||
    !/^[A-Za-z0-9_-]{1,96}$/.test(key.deviceId) ||
    !['planner', 'diagnostics', 'staging'].includes(key.purpose) ||
    !['local', 'linked'].includes(key.mode)
  )
    throw new Error('Invalid workspace key')
  return ['northstar27', key.purpose, key.mode, key.ownerId].join(':')
}
export function makeRow(ownerId: OwnerId, id: Id, now: Instant, op: Id): Row {
  if (!id.trim() || !op.trim() || !ownerId.trim() || new Date(now).toISOString() !== now)
    throw new Error('Invalid record metadata')
  return { ownerId, id, revision: 1, createdAt: now, updatedAt: now, deletedAt: null, lastOpId: op }
}
export function ownerCheck(actual: OwnerId, expected: OwnerId): void {
  if (!actual || actual !== expected) throw new Error('Workspace owner mismatch')
}

/** Dexie installs the table objects on this instance. No database opens on module import. */
export interface PlannerDatabase extends TypedTables {}
export class PlannerDatabase extends Dexie {
  readonly workspace: Readonly<WorkspaceKey>
  constructor(key: WorkspaceKey, clock: () => Instant = () => new Date().toISOString()) {
    super(databaseName(key), { autoOpen: false })
    this.workspace = Object.freeze({ ...key })
    this.version(DB_VERSION).stores(schemaV1)
    // Fail closed on accidental cross-workspace inserts and owner reassignment.
    // Remote policy enforcement remains necessary. Raw tables stay inside the repository.
    for (const name of Object.keys(schemaV1)) {
      const table = this.table<Row, Id>(name)
      table.hook('creating', (_key, value) => ownerCheck(value.ownerId, this.workspace.ownerId))
      table.hook('updating', (changes, _key, old) => {
        ownerCheck(old.ownerId, this.workspace.ownerId)
        if ('ownerId' in changes && changes.ownerId !== this.workspace.ownerId)
          throw new Error('Cannot change workspace owner')
      })
    }
    this.on('versionchange', () => {
      this.close()
    })
    this.on('populate', async () => {
      const { ownerId, deviceId, mode, purpose } = this.workspace
      const now = clock(),
        op = ownerId + ':seed:1'
      const base = (id: Id) => makeRow(ownerId, id, now, op)
      await this.workspaces.add({
        ...base(ownerId),
        deviceId,
        mode,
        syncEnabled: false,
        access: purpose === 'staging' ? 'restoring' : 'ready',
        seedVersion: 1,
        nextSequence: 1,
        pullCursor: null,
        lastPullAt: null,
        lastAckAt: null,
      })
      // A candidate restore opens empty, with no synthetic data or default targets.
      if (purpose === 'staging') return
      const targets = seedTargets(ownerId, now, op)
      const settings: PlannerSettings = {
        ...base(ownerId),
        year: 2027,
        currency: 'ZAR',
        timezone: 'Africa/Johannesburg',
        locale: 'en-ZA',
        workWindows: null,
        capacityMinutes: null,
        outboundMinute: 1020,
        suggestedMinutes: 25,
        heavyMinutes: 50,
        protectedWindow: { start: '2027-12-15', end: '2027-12-31' },
        lightWeekdays: [6, 7],
        incomeLabels: { ownerSalary: null, partnerSalary: null },
        preferredCategoryId: null,
        haptics: false,
        reviewDay: 7,
      }
      const categories = [
        ['fixedEssentials', 'Bond or rent'],
        ['fixedEssentials', 'Utilities'],
        ['fixedEssentials', 'School and children'],
        ['fixedEssentials', 'Transport'],
        ['fixedEssentials', 'Insurance'],
        ['debtSavings', 'Required debt payments'],
        ['debtSavings', 'Extra repayments'],
        ['debtSavings', 'Emergency reserve'],
        ['debtSavings', 'Savings goals'],
        ['variable', 'Groceries'],
        ['variable', 'Fuel'],
        ['variable', 'Family outings'],
        ['variable', 'Personal spending'],
      ] as const
      const categoryRows = categories.map(([group, label], i) => ({
        ...base(ownerId + ':category:' + i),
        group,
        label,
        archived: false,
      }))
      await this.monthlyTargets.bulkAdd(targets)
      await this.budgetCategories.bulkAdd(categoryRows)
      await this.settings.add(settings)
      await this.seedReceipts.add({
        ...base(op),
        pack: 'planner-2027',
        version: 1,
        installedIds: [settings, ...targets, ...categoryRows].map((row) => row.id),
      })
    })
  }

  store<K extends StoreName>(name: K): Table<PlannerTables[K], Id> {
    return this.table<PlannerTables[K], Id>(name)
  }
  async assertReady(actor: OwnerId) {
    ownerCheck(actor, this.workspace.ownerId)
    const state = await this.workspaces.get(actor)
    if (
      !state ||
      state.ownerId !== actor ||
      state.mode !== this.workspace.mode ||
      state.deviceId !== this.workspace.deviceId ||
      state.access !== 'ready' ||
      state.deletedAt
    )
      throw new Error('Workspace unavailable or locked')
    return state
  }
  async readOwned<K extends StoreName>(actor: OwnerId, name: K, id: Id) {
    return this.transaction('r', [this.workspaces, this.store(name)], async () => {
      await this.assertReady(actor)
      const value = await this.store(name).get(id)
      if (value) ownerCheck(value.ownerId, actor)
      return value
    })
  }
}

/** No destructive fallback. Caller handles blocked/failed opens and offers recovery. */
export async function openPlanner(key: WorkspaceKey, clock?: () => Instant, onBlocked?: () => void) {
  const db = new PlannerDatabase(key, clock)
  if (onBlocked) db.on('blocked', onBlocked)
  try {
    await db.open()
    const ws = await db.workspaces.get(key.ownerId)
    if (
      !ws ||
      ws.ownerId !== key.ownerId ||
      ws.mode !== key.mode ||
      ws.deviceId !== key.deviceId ||
      ws.seedVersion !== 1 ||
      ws.deletedAt
    )
      throw new Error('Workspace identity or version mismatch')
    if (
      key.purpose !== 'staging' &&
      !(await db.seedReceipts.where('[ownerId+pack]').equals([key.ownerId, 'planner-2027']).count())
    )
      throw new Error('Missing seed receipt. Inspect a backup before recovery.')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
