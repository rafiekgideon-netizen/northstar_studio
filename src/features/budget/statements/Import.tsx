'use client'
import {
  createContext,
  useContext,
  useState,
  useRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  type ReactNode,
} from 'react'
import { FileText, LockKeyhole, ShieldCheck, ChevronRight, ScanLine } from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import { Sheet } from '@/ui/Sheet'
import type { StatementBatch, ReviewApproval, Impact } from './imports'
import { startReview, categoryChoices } from './review'
import { prepareReview, postStatement, previewReversal, reverseStatement } from './ledger'
import { ReviewList, ImportReceiptPanel, ImpactPanel, type ReviewFilter } from './ReviewList'
import { RowEditor } from './RowEditor'
import './import.css'

const ImportContext = createContext<{ openImport: () => void; hasDraft: boolean } | null>(null)
export function useImport() {
  const api = useContext(ImportContext)
  if (!api) throw new Error('Import provider unavailable.')
  return api
}
export function ImportButton({ className = 'btn' }: { className?: string }) {
  const { openImport, hasDraft } = useImport()
  return (
    <button type="button" className={className} onClick={openImport} aria-label="Import statement">
      <FileText size={17} aria-hidden />
      Import statement{hasDraft && <span className="im-draft" title="Review in progress" />}
    </button>
  )
}
/** Only the in-progress review survives an internal Back. Reading tasks belong to the open dialog. */
export function ImportProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [batch, setBatch] = useState<StatementBatch | null>(null)
  const openImport = useCallback(() => setOpen(true), [])
  return (
    <ImportContext.Provider value={{ openImport, hasDraft: !!batch }}>
      {batch && <span hidden data-pending-statement="" />}
      {children}
      {open && <ImportDialog batch={batch} save={setBatch} close={() => setOpen(false)} />}
    </ImportContext.Provider>
  )
}

type Stage =
  'choose' | 'loading' | 'password' | 'error' | 'review' | 'discard' | 'approval' | 'receipt' | 'reverse'
type Progress = {
  page: number
  pages: number
  stage: 'loading' | 'text' | 'ocr' | 'review'
  period: string | null
}
const labels = {
  loading: 'Checking the PDF',
  text: 'Reading bookings',
  ocr: 'Reading a scanned page',
  review: 'Verifying the statement',
}

function ImportDialog({
  batch: b,
  save,
  close,
}: {
  batch: StatementBatch | null
  save: (b: StatementBatch | null) => void
  close: () => void
}) {
  const { s, commit } = usePlanner()
  const [stage, setStage] = useState<Stage>(b ? 'review' : 'choose')
  const fileRef = useRef<File | null>(null),
    task = useRef<AbortController | null>(null)
  const picker = useRef<HTMLInputElement>(null),
    password = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<Progress>({ page: 0, pages: 0, stage: 'loading', period: null })
  const [message, say] = useState('')
  const [editing, edit] = useState('')
  const [filter, setFilter] = useState<ReviewFilter>('all')
  const reading = useRef<{ index: number; top: number } | null>(null)
  const [approval, approve] = useState<ReviewApproval | null>(null)
  const [receiptId, view] = useState('')
  const [reversal, setReversal] = useState<{ revision: number; impact: Impact } | null>(null)
  const [drag, setDrag] = useState(false)
  const receipt = s.imports.receipts.find((r) => r.id === receiptId)
  const body = useRef<HTMLElement>(null),
    last = useRef('')
  const lock = useRef(false)
  const active = b?.items.find((r) => r.item.id === editing)
  const selected = b?.items.filter((i) => i.selected).length ?? 0
  const choices = stage === 'choose' ? categoryChoices(s) : []
  useLayoutEffect(() => {
    const root = body.current
    if (!root) return
    if (stage === 'review' && !editing && last.current) {
      // An approval can move the row out of Needs review. Hold the list in
      // place and return keyboard focus to the next row at that position.
      const rows = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-import-row]'))
      const position = reading.current
      const at = rows.findIndex((el) => el.dataset.importRow === last.current)
      const index = position && position.index >= 0 ? position.index : at
      const target =
        rows[Math.min(index, rows.length - 1)] ?? root.querySelector('select[name="reviewFilter"]')
      if (position && root.parentElement) root.parentElement.scrollTop = position.top
      last.current = ''
      reading.current = null
      if (target instanceof HTMLElement) {
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: 'nearest' })
        return
      }
    }
    if (root.parentElement) root.parentElement.scrollTop = 0
    if (stage === 'password') password.current?.focus()
    else root.focus({ preventScroll: true })
  }, [stage, editing])
  useEffect(
    () => () => {
      task.current?.abort()
      fileRef.current = null
    },
    [],
  )
  function stop() {
    task.current?.abort()
    task.current = null
    fileRef.current = null
    if (password.current) password.current.value = ''
  }
  function exit() {
    stop()
    close()
  }
  function reset() {
    stop()
    save(null)
    approve(null)
    edit('')
    setFilter('all')
    setStage('choose')
    say('')
  }
  function back() {
    say('')
    last.current = editing
    edit('')
    approve(null)
    setStage('review')
  }
  function displayError(err: unknown) {
    say(err instanceof Error ? err.message : 'Unable to apply changes. Please review again.')
  }
  async function read(file: File, secret?: string) {
    stop()
    say('')
    setBusy({ page: 0, pages: 0, stage: 'loading', period: null })
    setStage('loading')
    const current = new AbortController()
    task.current = current
    try {
      const { readStatement } = await import('./reader')
      if (current.signal.aborted) return
      const x = await readStatement(file, {
        signal: current.signal,
        password: secret,
        onProgress: (p) => {
          if (!current.signal.aborted) setBusy(p)
        },
      })
      if (current.signal.aborted) return
      save(startReview(s, x))
      setStage('review')
    } catch (err) {
      if (current.signal.aborted) return
      fileRef.current = file
      if (err instanceof Error && err.name === 'PasswordError') {
        setStage('password')
        if (secret) say('That password did not work. Try again or choose another PDF.')
      } else {
        setStage('error')
        say(err instanceof Error ? err.message : 'We could not read this export.')
      }
    } finally {
      if (task.current === current) task.current = null
    }
  }
  function choose(files: FileList | null) {
    if (!files?.length) return
    if (files.length !== 1) {
      stop()
      say('Choose one statement at a time.')
      setStage('error')
      return
    }
    void read(files[0])
  }
  function reviewSelected() {
    if (!b) return
    try {
      approve(prepareReview(s, b))
      say('')
      setStage('approval')
    } catch (err) {
      displayError(err)
    }
  }
  async function post() {
    if (!b || !approval || lock.current) return
    lock.current = true
    try {
      if (
        await commit('Statement applied', (d) => postStatement(d, b, approval), {
          opId: approval.opId,
          throwOnError: true,
          expectedRevision: approval.revision,
        })
      ) {
        save(null)
        approve(null)
        say('')
        view(approval.opId)
        setStage('receipt')
      }
    } catch (err) {
      displayError(err)
    } finally {
      lock.current = false
    }
  }
  function previewUndo() {
    try {
      setReversal({ revision: s.revision, impact: previewReversal(s, receiptId) })
      say('')
      setStage('reverse')
    } catch (err) {
      displayError(err)
    }
  }
  async function undo() {
    if (!reversal || lock.current) return
    lock.current = true
    try {
      if (
        await commit('Import reversed', (d) => reverseStatement(d, receiptId), {
          throwOnError: true,
          expectedRevision: reversal.revision,
        })
      ) {
        say('')
        setStage('receipt')
      }
    } catch (err) {
      displayError(err)
    } finally {
      lock.current = false
    }
  }
  const alert = message && (
    <p role="alert" className="error">
      {message}
    </p>
  )
  const footer =
    stage === 'choose' ? null : (
      <div className="im-foot">
        {stage !== 'error' && stage !== 'password' && alert}
        <div className="im-buttons">
          {['loading', 'password', 'error'].includes(stage) && (
            <button className="btn" onClick={reset}>
              Cancel
            </button>
          )}
          {stage === 'loading' && (
            <button className="btn ghost" onClick={reset}>
              Choose another file
            </button>
          )}
          {(stage === 'password' || stage === 'error') && (
            <button className="btn ghost" onClick={reset}>
              Choose another PDF
            </button>
          )}
          {stage === 'review' && active && (
            <>
              <button className="btn" onClick={back}>
                Back
              </button>
              <button className="btn primary" type="submit" form="im-booking">
                {active.kind === 'skip' ? 'Skip row' : active.linkId ? 'Link existing' : 'Approve row'}
              </button>
            </>
          )}
          {stage === 'review' && !active && (
            <>
              <button className="btn" onClick={exit}>
                Review later
              </button>
              <button className="btn primary" disabled={!selected} onClick={reviewSelected}>
                Review selected ({selected})
              </button>
            </>
          )}
          {stage === 'discard' && (
            <>
              <button className="btn" onClick={back}>
                Keep review
              </button>
              <button className="btn danger" onClick={reset}>
                Discard review
              </button>
            </>
          )}
          {stage === 'approval' && (
            <>
              <button className="btn" onClick={back}>
                Back
              </button>
              <button
                className="btn primary"
                aria-describedby="im-selection im-consequence"
                onClick={post}
              >
                Confirm selected <span aria-hidden>({selected})</span>
              </button>
            </>
          )}
          {stage === 'receipt' && (
            <>
              <button className="btn" onClick={reset}>
                Another statement
              </button>
              <button className="btn primary" onClick={exit}>
                Done
              </button>
            </>
          )}
          {stage === 'reverse' && (
            <>
              <button
                className="btn"
                onClick={() => {
                  say('')
                  setStage('receipt')
                }}
              >
                Keep import
              </button>
              <button className="btn danger" onClick={undo}>
                Confirm reversal
              </button>
            </>
          )}
        </div>
      </div>
    )
  return (
    <Sheet title="Import statement" onClose={exit} wide footer={footer}>
      <section className="im-root stack" ref={body} tabIndex={-1} data-import={stage}>
        {stage === 'choose' && (
          <>
            <div className="im-notice">
              <ShieldCheck size={20} aria-hidden />
              <div>
                <h3>Read on this device</h3>
                <p>Your PDF and scans stay here. Review each booking before it changes Budget.</p>
                <small className="im-lifetime">
                  {s.demo
                    ? 'Session only · Reloading clears changes'
                    : 'Only confirmed entries and their supporting records are saved. Unposted rows clear on reload.'}
                </small>
              </div>
            </div>
            <div
              className="im-drop"
              data-drag={drag}
              onDragOver={(e) => {
                e.preventDefault()
                setDrag(true)
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDrag(false)
                choose(e.dataTransfer.files)
              }}
            >
              <ScanLine size={24} aria-hidden />
              <h3>Bank statement</h3>
              <p className="im-drop-hint">Drop one PDF here or choose it from your device.</p>
              <input
                ref={picker}
                type="file"
                accept="application/pdf,.pdf"
                aria-label="Statement PDF"
                hidden
                style={{ display: 'none' }}
                onChange={(e) => {
                  choose(e.currentTarget.files)
                  e.currentTarget.value = ''
                }}
              />
              <button className="btn primary" onClick={() => picker.current?.click()}>
                Choose PDF
              </button>
              <small>Up to 12 MiB · 24 pages · ZAR</small>
            </div>
            <p className="muted">
              Some layouts need column mapping or manual entry. Use Expense in Budget at any time.
            </p>
            {!!s.imports.choices.length && (
              <details className="im-details">
                <summary>Saved category suggestions ({choices.length})</summary>
                <div className="stack">
                  {choices.map((c) => (
                    <p key={c.id}>
                      {c.merchant} → {c.category.label}
                    </p>
                  ))}
                  <button
                    className="btn"
                    onClick={async () =>
                      await commit('Suggestions cleared', (d) => {
                        d.imports.choices = []
                      })
                    }
                  >
                    Clear category suggestions
                  </button>
                  <small>Posted expenses stay in Budget.</small>
                </div>
              </details>
            )}
            {!!s.imports.receipts.length && (
              <div className="im-lines">
                <h3>Session receipts</h3>
                {s.imports.receipts.map((r, i) => (
                  <button
                    className="im-trigger"
                    key={r.id}
                    onClick={() => {
                      view(r.id)
                      setStage('receipt')
                    }}
                  >
                    <span>
                      Import {s.imports.receipts.length - i} · {r.from}{' '}
                      <small>
                        {r.account} ·{' '}
                        {r.reversedAt ? 'Reversed' : r.posted + ' posted, ' + r.linked + ' linked'}
                      </small>
                    </span>
                    <ChevronRight size={18} />
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {stage === 'loading' && (
          <div className="stack" role="status">
            <div className="im-notice">
              <ScanLine size={24} />
              <div>
                <h3>{labels[busy.stage]}</h3>
                <p>
                  {busy.period}{' '}
                  {busy.pages ? 'Page ' + Math.max(1, busy.page) + ' of ' + busy.pages : 'On this device'}
                </p>
              </div>
            </div>
            <progress
              aria-label="Reading PDF"
              max={busy.pages || 1}
              value={busy.pages ? busy.page : undefined}
            />
            <p className="muted">Scans take longer. Keep this tab open while the reader works.</p>
          </div>
        )}
        {stage === 'password' && (
          <form
            className="stack"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault()
              if (fileRef.current && password.current) void read(fileRef.current, password.current.value)
            }}
          >
            <div className="im-notice">
              <LockKeyhole size={20} />
              <div>
                <h3>Protected PDF</h3>
                <p>Used once to open this file on your device. The app does not save your password.</p>
              </div>
            </div>
            <label className="field">
              PDF password
              <input type="password" required autoComplete="off" ref={password} />
            </label>
            {alert}
            <button className="btn primary" type="submit">
              Unlock PDF
            </button>
          </form>
        )}
        {stage === 'error' && (
          <>
            <h3>Couldn’t read the statement</h3>
            {alert}
            <p>Try a readable PDF export from your bank or close this panel to add bookings manually.</p>
            <button
              className="btn"
              onClick={() => {
                if (fileRef.current) void read(fileRef.current)
                else reset()
              }}
            >
              Retry
            </button>
          </>
        )}
        {stage === 'review' && b && !active && (
          <ReviewList
            b={b}
            filter={filter}
            setFilter={setFilter}
            save={(next) => {
              if (next.id !== b.id) setFilter('all')
              save(next)
              say('')
            }}
            edit={(id, index) => {
              reading.current = { index, top: body.current?.parentElement?.scrollTop ?? 0 }
              say('')
              edit(id)
            }}
            discard={() => {
              say('')
              setStage('discard')
            }}
          />
        )}
        {stage === 'review' && b && active && (
          <RowEditor
            b={b}
            r={active}
            onChange={(next) => {
              save(next)
              say('')
            }}
            done={(next) => {
              save(next)
              back()
            }}
            report={say}
          />
        )}
        {stage === 'discard' && (
          <>
            <h3>Clear this review and its source?</h3>
            <p>All unposted choices and corrections will be lost. Posted transactions stay in Budget.</p>
          </>
        )}
        {stage === 'approval' && approval && (
          <>
            <h3 id="im-selection">
              Confirm {selected} selected {selected === 1 ? 'booking' : 'bookings'}
            </h3>
            <p id="im-consequence">
              Check the cash and envelope changes below. Unselected rows will be discarded.
              Your opening cash stays unchanged.
            </p>
            <ImportReceiptPanel receipt={approval.preview} preview />
          </>
        )}
        {stage === 'receipt' && receipt && (
          <>
            <h3>{receipt.reversedAt ? 'Import reversed' : 'Import receipt'}</h3>
            <ImportReceiptPanel receipt={receipt} />
            {!receipt.reversedAt && (
              <button className="btn danger" onClick={previewUndo}>
                Review reversal
              </button>
            )}
          </>
        )}
        {stage === 'reverse' && receipt && reversal && (
          <>
            <h3>Reverse this batch?</h3>
            <p>
              Undo {receipt.posted} posted rows and detach {receipt.linked} links. Existing manual records
              stay intact. No money moves at your bank.
            </p>
            <ImpactPanel impact={reversal.impact} />
            {receipt.evidence.map((e) => (
              <p key={e.rowId}>
                {e.action === 'posted' ? 'Undo' : 'Detach'} · {e.merchant} · {e.date}
              </p>
            ))}
          </>
        )}
      </section>
    </Sheet>
  )
}
