/** NORTHSTAR 27 v4 · Stage 2. Units and identifiers are valid only after boundary validation. */
export type Id = string
export type OwnerId = string
export type DateKey = `${number}-${string}-${string}` // YYYY-MM-DD, device local timezone
export type MonthKey = `2027-${string}` // YYYY-MM (target year)
export type Instant = string // ISO 8601 UTC, milliseconds and Z
export type Cents = number // safe integer ZAR cents
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7 // Monday = 1
export type Pillar = 'lais' | 'trading' | 'family' | 'fitness' | 'dayJob' | 'budget'
export interface Row {
  id: Id
  ownerId: OwnerId
  revision: number // local CAS, starts at one
  createdAt: Instant
  updatedAt: Instant
  deletedAt: Instant | null
  lastOpId: Id
}

/** SAST minutes, 00:00 = 0. 24:00 = 1440 is accepted only as an end. */
export type EntryTiming =
  | { kind: 'undated' }
  | { kind: 'allDay'; startDate: DateKey; endDate: DateKey }
  | { kind: 'timed'; startDate: DateKey; startMinute: number; endDate: DateKey; endMinute: number }
export type DatedTiming = Exclude<EntryTiming, { kind: 'undated' }>
export interface WeeklyRule {
  weekdays: readonly Weekday[]
  until: DateKey // inclusive last permitted start
}
export interface EntryFields {
  title: string
  notes: string
  pillar: Pillar
  kind: 'task' | 'appointment' | 'milestone' | 'routine' | 'boundary'
  action: 'audit' | 'pitch' | 'prototype' | 'other' | null
  heavy: boolean
  busy: boolean
}
export interface Entry extends Row, EntryFields {
  timing: EntryTiming
  repeat: WeeklyRule | null
}
export type OccurrenceState =
  | { status: 'completed'; completedAt: Instant; mergedIntoId: null }
  | { status: 'open' | 'cancelled' | 'dropped'; completedAt: null; mergedIntoId: null }
  | { status: 'merged'; completedAt: null; mergedIntoId: Id }
export interface OccurrencePlan {
  entryId: Id
  originalDate: DateKey | null
  timing: EntryTiming
  startDate: DateKey | null // first occupied date
  endDate: DateKey | null // last occupied date (inclusive even if ending at midnight)
  exception: boolean
  override: EntryFields | null // frozen details if edited separately or finalised
  protectedOverrideAt: Instant | null // explicit acknowledgement of this slot only
}
export type OccurrenceSnapshot = OccurrencePlan & OccurrenceState
export type Occurrence = Row & OccurrenceSnapshot

export type SeriesScope = 'one' | 'fromHere' | 'series'
export interface MoveOccurrence {
  entryId: Id
  occurrenceId: Id
  expectedRevision: number
  toDate: DateKey
  startMinute: number | null
}
export type TriageChoice = 'today' | 'tomorrow' | 'nextWeek' | 'drop' | 'merge'
export interface EntryHistory extends Row {
  entryId: Id
  occurrenceId: Id
  occurrenceRevision: number
  kind:
    'create' | 'move' | 'extend' | 'edit' | 'complete' | 'reopen' | 'cancel' | 'triage' | 'undo' | 'correct'
  scope: SeriesScope
  triage: TriageChoice | null
  effectiveAt: Instant
  reversesHistoryId: Id | null
  reason: string | null
  before: OccurrenceSnapshot | null
  after: OccurrenceSnapshot
}
export interface Commitment extends Row {
  occurrenceId: Id
  date: DateKey
  committedAt: Instant
  basis: 'planned' | 'sameDay'
  action: NonNullable<EntryFields['action']>
  voidedAt: Instant | null
  voidReason: string | null
}
export interface DayProtection extends Row {
  date: DateKey
  reasons: readonly ('leave' | 'recovery' | 'emergency' | 'unavailable')[]
  historicalLight: boolean | null // freeze past dates when default protection changes
  countForMomentumAt: Instant | null
  note: string | null
}
export interface FocusInterval {
  start: Instant
  end: Instant | null
}
export interface FocusSession extends Row {
  occurrenceId: Id
  startedAt: Instant
  durationMinutes: 25 | 50
  intervals: readonly FocusInterval[]
  state: 'running' | 'paused' | 'cancelled' | 'finished'
  endedAt: Instant | null
}
export interface ReviewContent {
  wins: string
  budgetVarianceNote: string
  pillarNotes: Record<Pillar, string>
  nextPriorityOccurrenceIds: readonly Id[]
  nextMonthNote: string | null
}
export type ReviewPeriod = 'week' | 'month'
export interface PlannerReview extends Row {
  period: ReviewPeriod
  startDate: DateKey // clipped to this planning year
  endDate: DateKey
  draft: Partial<ReviewContent> | null
  approved: { summary: ReviewContent; approvedAt: Instant; approvalOpId: Id } | null
}
export interface PlannerPrompt extends Row {
  kind: 'triage' | 'noGoalTime' | 'weeklyReview' | 'monthlyReview'
  periodStart: DateKey
  firstShownAt: Instant
  snoozedUntil: Instant | null
  dismissedAt: Instant | null
}

/** Computed selectors only. Neither the score nor the delivery state is authoritative. */
export interface MomentumDay {
  date: DateKey
  outcome: 'protected' | 'uncommitted' | 'credited' | 'missed'
  reasons: readonly string[]
}
export interface MomentumSummary {
  ownerId: OwnerId
  days: MomentumDay[]
  credited: number
  eligible: number
  percent: number | null
}

export interface CalendarTables {
  entries: Entry
  occurrences: Occurrence
  entryHistory: EntryHistory
  commitments: Commitment
  dayProtections: DayProtection
  focusSessions: FocusSession
  reviews: PlannerReview
  plannerPrompts: PlannerPrompt
}

/** Private identity. A client can hold many simultaneous agreements. */
export interface Client extends Row {
  displayName: string
}
export interface Agreement extends Row {
  clientId: Id
  reference: string // immutable normalised reference, unique within the workspace
}
export type AgreementFact =
  | {
      kind: 'activate' | 'reactivate'
      rateCents: Cents
      signedOn: DateKey
      firstPaidOn: DateKey
      signedConfirmed: true
      paymentConfirmed: true
      auditOccurrenceId: Id | null
    }
  | { kind: 'rateChange'; rateCents: Cents; replacementConfirmed: true; increasePaidOn: DateKey | null }
  | { kind: 'renew' }
  | { kind: 'churn' }

/** date is the actual effective day, sequence is a user-resolved same-day order. */
export interface ResultIdentity extends Row {
  agreementId: Id
  clientId: Id
  date: DateKey
  sequence: number
  deletedAt: null
}
export type AgreementEvent = ResultIdentity & AgreementFact
/** An amendment retains the agreement and client of the original. Null replacement voids the fact. */
export interface ResultCorrection extends ResultIdentity {
  kind: 'correct'
  originalResultId: Id
  previousCorrectionId: Id | null
  reason: string
  replacement: AgreementFact | null
}
export type GoalResult = AgreementEvent | ResultCorrection

export interface TargetLevels {
  mrrCents: Cents
  clients: number
}
export interface WeeklyCheckpoint {
  id: Id
  date: DateKey // date inside the month, identifies its Monday-first week portion
  label: string
  plannedAudits: number | null
  expected: TargetLevels | null
}
export interface TargetPlan extends TargetLevels {
  locked: boolean
  theme: string
  priority: string
  checkpoints: WeeklyCheckpoint[]
}
export interface MonthlyTarget extends Row, TargetPlan {
  month: MonthKey
  baseline: Readonly<TargetLevels>
}
export interface TargetRevision extends Row {
  targetId: Id
  month: MonthKey
  resultingRevision: number
  source: 'manual' | 'approvedReforecast' | 'restore'
  approvedAt: Instant
  reason: string
  before: TargetPlan | null
  after: TargetPlan | null // null is intentional removal
  deletedAt: null
}

/** Derived values. Nothing below is an independently editable total. */
export interface GoalSnapshot {
  asOf: DateKey
  mrrCents: Cents
  activeClients: number
  activeAgreementIds: Id[]
}
export interface GoalRack {
  revenueBays: number
  clientMarkers: number
  overdriveCents: Cents
  mrrMet: boolean
  clientsMet: boolean
}
export interface PaceEstimate {
  cutoff: DateKey
  deadline: DateKey
  gaps: TargetLevels
  surplus: TargetLevels
  eligibleDates: DateKey[]
  monthlyRequirementCents: Cents | null
  audited: number
  linkedWins: number
  winsPerAudit: number | null
  auditsPerWin: number | null
  estimatedWins: number | null
  suggestedAudits: number | null
  availableAuditSlots: number | null
  unservedAudits: number | null
  status: 'buildingBaseline' | 'noCapacity' | 'capacityUnknown' | 'shortfall' | 'withinCapacity'
}

/** Persisted stores. Primary IDs are global, including deterministic owner-qualified seed IDs. */
export interface GoalTables {
  clients: Client
  agreements: Agreement
  goalResults: GoalResult
  monthlyTargets: MonthlyTarget
  targetRevisions: TargetRevision
}

/** Private monthly inputs. Null means unknown, including household cash at opening. */
export interface BudgetMonth extends Row {
  month: MonthKey
  openingCashCents: Cents | null
  earmarkedCents: Cents
  drawEnabled: boolean
  essentialsReviewed: boolean
}

export type IncomeSource = 'ownerSalary' | 'partnerSalary' | 'laisDraw'
export interface IncomePlan extends Row {
  month: MonthKey
  source: IncomeSource
  expectedCents: Cents | null
  recurringConfirmed: boolean
  nominalDay: number | null // retain the original 1..31 across shorter months
  overrideDate: DateKey | null
  minuteOfDay: number | null
}
export interface IncomeReceipt extends Row {
  planId: Id
  date: DateKey
  amountCents: Cents
}

export type BudgetGroup = 'fixedEssentials' | 'debtSavings' | 'variable'
export interface BudgetCategory extends Row {
  group: BudgetGroup
  label: string
  archived: boolean
}
export interface Allocation extends Row {
  month: MonthKey
  categoryId: Id
  amountCents: Cents
  essentialCents: Cents | null
  rollover: boolean
  // Override a specific closing boundary. Last portion never rolls automatically.
  rolloverOverrides: Partial<Record<DateKey, boolean>>
}

export interface BillRule extends Row {
  label: string
  categoryId: Id
  firstMonth: MonthKey
  lastMonth: MonthKey
  nominalDay: number
  minuteOfDay: number | null
  amountCents: Cents
}
export interface Bill extends Row {
  ruleId: Id | null // null for one-off commitments
  month: MonthKey // nominal occurrence month, fixed even when dueDate changes
  categoryId: Id
  label: string
  dueDate: DateKey | null
  minuteOfDay: number | null
  amountCents: Cents
  overridden: boolean
}
export interface Expense extends Row {
  date: DateKey
  categoryId: Id
  amountCents: Cents
  billId: Id | null
  merchant: string | null
  note: string | null
}
export interface Refund extends Row {
  expenseId: Id
  date: DateKey // actual refund receipt
  amountCents: Cents
}
export interface ReserveSnapshot extends Row {
  date: DateKey // opening of this SAST day, excludes spending cash
  amountCents: Cents
}
export interface ReserveTransfer extends Row {
  date: DateKey
  direction: 'toReserve' | 'fromReserve'
  amountCents: Cents
  categoryId: Id | null // optional link to a savings goal
  reversesId: Id | null
}
export interface RunwayScenario extends Row {
  month: MonthKey
  label: string
  draw: { mode: 'exclude' } | { mode: 'sustainable'; netCents: Cents }
}

/** Selector output. No weekly, balance or forecast stores. */
export interface EnvelopePortion {
  start: DateKey
  end: DateKey
  days: number
  baseCents: Cents
  inboundCents: Cents
  netSpentCents: Cents
  remainingCents: Cents
  parkedCents: Cents
  carryOutCents: Cents
}
export type RunwayEstimate =
  | { state: 'incomplete'; missing: string[] }
  | { state: 'covered'; shortfallCents: 0 }
  | { state: 'months'; shortfallCents: Cents; months: number }

export interface BudgetTables {
  budgetMonths: BudgetMonth
  incomePlans: IncomePlan
  incomeReceipts: IncomeReceipt
  budgetCategories: BudgetCategory
  allocations: Allocation
  billRules: BillRule
  bills: Bill
  expenses: Expense
  refunds: Refund
  reserveSnapshots: ReserveSnapshot
  reserveTransfers: ReserveTransfer
  runwayScenarios: RunwayScenario
}

/** Relative to a fixed square artboard. Rotation is about this centre. */
export interface BoardFrame {
  cx: number
  cy: number
  width: number
  height: number
}

/** Focal coordinates in the upright source image. Zoom is a multiplier over cover. */
export interface BoardCrop {
  focalX: number
  focalY: number
  zoom: number
}

interface PlacedItem extends Row {
  month: MonthKey
  frame: BoardFrame
  rotationDeg: number // integer clockwise degrees, -180 to +179
  layer: number // non-negative integer, larger values sit in front
}

export interface BoardPhoto extends PlacedItem {
  kind: 'photo'
  mediaId: Id
  alt: string
  crop: BoardCrop
}

export interface BoardNote extends PlacedItem {
  kind: 'note'
  text: string
}

export type BoardItem = BoardPhoto | BoardNote

export type BoardMime = 'image/webp' | 'image/jpeg'

/** Immutable encoded file. A local-only asset has a null privatePath. */
export interface BoardMedia extends Row {
  mime: BoardMime
  widthPx: number
  heightPx: number
  byteLength: number
  sha256: string // lowercase hex of recompressed bytes
  privatePath: string | null // ownerId/mediaId.webp or ownerId/mediaId.jpg
}

/** Device-only rows. Blob, thumbnail and transfer primary keys equal the media id. */
export interface BoardBlob extends Row {
  bytes: Blob
}

export interface BoardThumbnail extends BoardBlob {
  sourceSha256: string
  widthPx: number
  heightPx: number
}

export interface BoardTransfer extends Row {
  direction: 'upload' | 'download' | 'remove'
  operationId: Id
  state: 'pending' | 'active' | 'blocked' | 'failed' | 'complete'
  failure: 'missing' | 'auth' | 'offline' | 'quota' | 'integrity' | 'conflict' | null
  acknowledgedAt: Instant | null
}

/** Regenerable composite for the Month view. Its sourceKey is a derived dependency key. */
export interface BoardPreview extends BoardBlob {
  month: MonthKey
  sourceKey: string
  widthPx: number
  heightPx: number
}

/** Last settled view on this device. Independent of photo crop, excluded from sync. */
export interface BoardViewport extends Row {
  month: MonthKey
  zoom: number // 0.5 through 2 inclusive, 1 represents fit
  centreX: number
  centreY: number
  selectedItemId: Id | null
}

/** These fields never enter IndexedDB, backups, history URLs or sync. */
export interface BoardGesture {
  itemId: Id
  baseRevision: number
  pointerId: number
  mode: 'move' | 'resize' | 'rotate' | 'crop'
  origin: { clientX: number; clientY: number }
  draft: BoardItem
}

export interface BoardTables {
  boardItems: BoardItem
  boardMedia: BoardMedia
  boardBlobs: BoardBlob
  boardThumbnails: BoardThumbnail
  boardTransfers: BoardTransfer
  boardPreviews: BoardPreview
  boardViewports: BoardViewport
}

// Workspace preferences and a private, optional one-time seed
export interface PlannerSettings extends Row {
  year: 2027
  currency: 'ZAR'
  timezone: 'Africa/Johannesburg'
  locale: 'en-ZA'
  workWindows: { weekday: Weekday; startMinute: number; endMinute: number }[] | null
  capacityMinutes: number | null
  outboundMinute: number
  suggestedMinutes: number
  heavyMinutes: number
  protectedWindow: { start: DateKey; end: DateKey }
  lightWeekdays: Weekday[]
  incomeLabels: { ownerSalary: string | null; partnerSalary: string | null }
  preferredCategoryId: Id | null
  haptics: boolean
  reviewDay: Weekday
}
export interface SeedReceipt extends Row {
  pack: 'planner-2027' | 'private-anchors'
  version: number
  installedIds: Id[]
}
export type CashReversal = Row & {
  sourceId: Id
  sourceRevision: number
  reason: string
  effectiveDate: DateKey
  // A full void sets the current row's deletedAt. Reposting updates the same identity.
} & (
    | { source: 'expenses'; before: Expense; after: Expense | null }
    | { source: 'incomeReceipts'; before: IncomeReceipt; after: IncomeReceipt | null }
    | { source: 'refunds'; before: Refund; after: Refund | null }
  )
export interface Reallocation extends Row {
  sourceMonth: MonthKey
  sourceCategoryId: Id
  destinationMonth: MonthKey
  destinationCategoryId: Id
  amountCents: Cents
  reason: string
  // Audit of an approved pair of allocation changes. Never add it to cash.
  sourceBefore: Cents
  destinationBefore: Cents
}
export interface Workspace extends Row {
  deviceId: Id
  seedVersion: 1
  mode: 'local' | 'linked'
  syncEnabled: boolean
  access: 'ready' | 'signedOut' | 'restoring' | 'review'
  nextSequence: number
  pullCursor: string | null
  lastPullAt: Instant | null
  lastAckAt: Instant | null
}
export interface CommitReceipt extends Row {
  // id = opId. An immutable receipt deliberately contains no animation flag.
  source: 'manual' | 'review' | 'restore' | 'pull' | 'seed' | 'undo'
  changes: RecordRef[]
  reversesId: Id | null
  requestDigest: string
}
export interface UndoFrame extends Row {
  operationId: Id
  expiresAt: Instant
  before: SavedRecord[]
  created: RecordRef[]
  requiredMediaIds: Id[]
}
export type Destination = 'today' | 'month' | 'year' | 'goal' | 'budget' | 'board'
export interface ViewState {
  destination: Destination
  date: DateKey
  lastPlanView: 'month' | 'year'
  filters: Pillar[]
  hideRoutines: boolean
  scroll: { x: number; y: number }
  focusId: Id | null
  overlay: 'preview' | 'command' | 'detail' | 'review' | 'settings' | 'diagnostics' | null
  board: Pick<BoardViewport, 'zoom' | 'centreX' | 'centreY' | 'selectedItemId'> | null
}
export interface CaptureDraft {
  view: Destination
  kind: 'entry' | 'result' | 'expense' | 'command' | 'review'
  text: string
  date: DateKey
  amountText: string | null
  editedAt: Instant
}
export interface DeviceDraft extends Row {
  draft: CaptureDraft
  expiresAt: Instant
}
export interface DailyReadout {
  date: DateKey
  goal: GoalSnapshot
  topOccurrenceIds: readonly Id[]
  remainingCents: Cents | null
  nextBillId: Id | null
  light: boolean
}

// Commands are proposals until the local reviewer constructs an approval.
// No provider fields can name a store, sign a contract or grant authority.
export type ProposalMode = 'local' | 'paste' | 'direct'
export type ActionSuggestion =
  | { kind: 'expense'; date: DateKey; categoryId: Id; amountCents: Cents; merchant: string | null }
  | { kind: 'move'; occurrenceId: Id; toDate: DateKey; startMinute: number | null }
  | {
      kind: 'entry'
      title: string
      timing: EntryTiming
      pillar: Pillar
      action: EntryFields['action']
      repeat: WeeklyRule | null
    }
  | { kind: 'result'; clientId: Id; agreementId: Id; rateCents: Cents; date: DateKey }
  | { kind: 'month'; month: MonthKey; theme: string; priority: string; checkpoints: WeeklyCheckpoint[] }
  | { kind: 'review'; period: ReviewPeriod; startDate: DateKey; summary: string }
  | { kind: 'transferPlan'; month: MonthKey; fromCategoryId: Id; toCategoryId: Id; amountCents: Cents }
export interface ProposedChange {
  key: Id
  dependsOn: Id[]
  reason: string
  action: ActionSuggestion
}
export interface ProposalEnvelope {
  version: 1
  changes: ProposedChange[]
}
export interface ReviewDraft {
  proposal: ProposalEnvelope
  source: ProposalMode
  ownerId: OwnerId
  referenceDate: DateKey
  unresolved: Id[]
  readSet: { key: Id; records: LocalRead[] }[]
}
export interface LocalRead {
  ref: RecordRef
  expectedRevision: number | null
}
export interface ApprovedCommand {
  ownerId: OwnerId
  operationId: Id
  selectedKeys: Id[]
  approvedAt: Instant
  reviewedDigest: string
  approvalChecks: { key: Id; signedOn: DateKey; paidOn: DateKey; confirmed: true }[]
}
export interface ApprovalRecord extends Row {
  source: ProposalMode
  reviewedDigest: string
  approvedAt: Instant
  selectedKeys: Id[]
  changes: RecordRef[]
}
export type CommitOutcome =
  | { status: 'unchanged'; reason: 'duplicate' | 'rejected' }
  | { status: 'committed'; opId: Id; feedback: 'none' | 'check' | 'paidIncrease' }

// Domain records move across devices. Previews, access state and retries stay local.
export interface ContentTables extends CalendarTables, GoalTables, BudgetTables {
  boardItems: BoardItem
  boardMedia: BoardMedia
  settings: PlannerSettings
  seedReceipts: SeedReceipt
  approvals: ApprovalRecord
  cashReversals: CashReversal
  reallocations: Reallocation
}
export type ContentStore = keyof ContentTables
export interface RecordRef {
  store: ContentStore
  id: Id
}
export type SavedRecord = {
  [K in ContentStore]: { store: K; row: ContentTables[K] }
}[ContentStore]
export type RemoteBase =
  | { kind: 'known'; serverRevision: number } // zero means expected absence
  | { kind: 'after'; opId: Id } // replace with the prior acknowledgement before first send
export type RecordMutation = {
  [K in ContentStore]: { store: K; row: ContentTables[K]; intent: 'put' | 'tombstone'; base: RemoteBase }
}[ContentStore]
export interface SyncBatch {
  protocol: 1
  ownerId: OwnerId
  opId: Id
  deviceId: Id
  changes: RecordMutation[]
  requiredMediaIds: Id[]
}
export interface OutboxRecord extends Row {
  // One row per atomic command, id = batch.opId
  sequence: number
  batch: SyncBatch
  dependencies: Id[]
  state: 'pending' | 'sending' | 'retry' | 'auth' | 'conflict' | 'acknowledged' | 'superseded'
  attempts: number
  nextAttemptAt: Instant | null
  leaseEpoch: number | null
  lastFailure: 'network' | 'auth' | 'stale' | 'media' | 'validation' | 'duplicate' | null
  acknowledgedAt: Instant | null
}
export interface RemoteRevision extends RecordRef {
  serverRevision: number
}
export interface SyncAck {
  ownerId: OwnerId
  opId: Id
  serverTime: Instant
  revisions: RemoteRevision[]
}
export interface PullPage {
  ownerId: OwnerId
  after: string | null
  next: string
  batches: { opId: Id; changes: { record: SavedRecord; serverRevision: number }[] }[]
  hasMore: boolean
}
export interface RemoteHead extends Row {
  store: ContentStore
  recordId: Id
  serverRevision: number
  localRevisionAtAck: number
  lastRemoteOpId: Id
  pendingTailId: Id | null
}
export interface SenderLease extends Row {
  holderId: Id
  epoch: number
  expiresAt: Instant
}
export interface Conflict extends Row {
  store: ContentStore
  recordId: Id
  localOperationId: Id | null
  local: SavedRecord | null
  remote: SavedRecord | null
  remoteRevision: number
  cause: 'duplicate' | 'sameField' | 'deleteEdit' | 'finance' | 'invalidReference' | 'restore'
  resolutionOpId: Id | null
}
export interface BackupAsset {
  mediaId: Id
  base64: string
  sha256: string
}
export type BackupRows = { [K in ContentStore]: ContentTables[K][] }
export interface BackupV1 {
  format: 'northstar-27'
  version: 1
  sourceOwner: OwnerId
  createdAt: Instant
  snapshotId: Id
  counts: Record<ContentStore, number>
  rows: BackupRows
  assets: BackupAsset[]
  missingMediaIds: Id[]
  completeness: 'complete' | 'partial'
  contentSha256: string
}
export interface RestorePlan {
  ownerId: OwnerId
  sourceSnapshotId: Id
  additions: RecordRef[]
  unchanged: RecordRef[]
  conflicts: RecordRef[]
  keepLocal: RecordRef[]
  missingMediaIds: Id[]
  rollbackId: Id
}
export interface RecoveryPoint extends Row {
  // Device-only snapshot, never a portable export. Exclude recoveryPoints itself.
  state: 'prepared' | 'applying' | 'verifying' | 'restored' | 'rolledBack'
  includesPending: true
  image: Blob
  sha256: string
  mediaIds: Id[]
}
export interface PlannerTables extends ContentTables, BoardTables {
  workspaces: Workspace
  commits: CommitReceipt
  drafts: DeviceDraft
  undoFrames: UndoFrame
  outbox: OutboxRecord
  remoteHeads: RemoteHead
  senderLeases: SenderLease
  conflicts: Conflict
  recoveryPoints: RecoveryPoint
}
export type StoreName = keyof PlannerTables
export type DbOperation = 'move' | 'paidResult' | 'expense' | 'reviewBatch' | 'media' | 'restore'
