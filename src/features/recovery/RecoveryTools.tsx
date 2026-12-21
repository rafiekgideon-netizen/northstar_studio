'use client'

import { useEffect, useRef, useState } from 'react'
import {
  Archive, Ban, ChevronRight, CircleMinus, CircleX, Clipboard, Download, Stethoscope, TriangleAlert,
} from 'lucide-react'
import { Sheet } from '@/ui/Sheet'
import { usePlanner } from '@/session/Provider'
import type { DurableRepository } from '@/session/durable'
import { MAX_BYTES, RecoveryError, expectSafe } from './codec'
import { exportBackup, previewRestore, type Preview } from './portable'
import { applyRestore, latestPoint, manualRollback } from './restore'
import { runDiagnostics, type Result } from './diagnostics'
import { deviceTimeZone, timeZoneLabel } from '@/ui/format'
import './recovery.css'

const time = new Intl.DateTimeFormat(undefined, {
  timeZone: deviceTimeZone(),
  dateStyle: 'medium',
  timeStyle: 'medium',
  hourCycle: 'h23',
})
const stamp = (date: string) => time.format(new Date(date)) + ' ' + timeZoneLabel(date)
const message = (e: unknown) =>
  e instanceof RecoveryError
    ? e.message
    : 'This operation could not finish. Check the file, linked records and free space, then try again.'
type Dismiss = { close: () => void }

const exceptions = {
  Failed: CircleX,
  Blocked: TriangleAlert,
  Unsupported: Ban,
  Untested: CircleMinus,
}

function CheckResult({ status }: Pick<Result, 'status'>) {
  const Icon = status === 'Passed' ? null : exceptions[status]
  return (
    <strong data-status={status}>
      {Icon && <Icon size={16} aria-hidden />}
      {status}
    </strong>
  )
}

function Diagnostics({ close }: Dismiss) {
  const controller = useRef<AbortController | null>(null)
  const [results, setResults] = useState<Result[]>([])
  const [running, setRunning] = useState(false)
  const [status, setStatus] = useState('')
  const [manual, setManual] = useState('')
  const cancel = () => controller.current?.abort()
  useEffect(() => cancel, [])
  async function start() {
    if (controller.current) return
    const token = new AbortController()
    controller.current = token
    setManual('')
    setStatus('Checking this device…')
    setRunning(true)
    setResults([])
    try {
      const report = await runDiagnostics(token.signal, (r) => setResults((previous) => [...previous, r]))
      const count = report.filter((r) => r.status === 'Passed').length
      setStatus(count + ' of ' + report.length + ' checks passed. Open a result for details.')
    } catch {
      setStatus(
        token.signal.aborted ? 'Checks cancelled.' : 'Checks interrupted. Check site storage and try again.',
      )
    } finally {
      controller.current = null
      setRunning(false)
    }
  }
  async function copy() {
    const report = JSON.stringify({ app: 'NORTHSTAR 27', checks: results }, null, 2)
    try {
      await navigator.clipboard.writeText(report)
      setManual('')
      setStatus('Report copied.')
    } catch {
      setManual(report)
      setStatus('Clipboard access is unavailable. Select and copy the report below.')
    }
  }
  return (
    <Sheet title="Diagnostics" onDismiss={cancel} onClose={close}>
      <div className="stack ns-recovery">
        <p>Check this device with temporary test data. The report contains no personal records.</p>
        <button className="btn primary" onClick={running ? cancel : start}>
          {running ? 'Cancel checks' : results.length ? 'Run again' : 'Run checks'}
        </button>
        {status && <p role="status">{status}</p>}
        {results.length > 0 && (
          <div className="ns-checks">
            {results.map((r) => (
              <details key={r.name}>
                <summary>
                  <span>{r.name}</span>
                  <CheckResult status={r.status} />
                </summary>
                <div className="stack">
                  <p>
                    <strong>Expected</strong>
                    <br />
                    {r.expected}
                  </p>
                  <p>
                    <strong>Observed</strong>
                    <br />
                    {r.observed}
                  </p>
                  <p>
                    <strong>Next step</strong>
                    <br />
                    {r.remedy}
                  </p>
                  <time className="muted mono" dateTime={r.at}>
                    {stamp(r.at)}
                  </time>
                </div>
              </details>
            ))}
          </div>
        )}
        {results.length > 0 && !running && (
          <button className="btn" onClick={copy}>
            <Clipboard aria-hidden size={18} />
            Copy report
          </button>
        )}
        {manual && (
          <textarea
            aria-label="Diagnostics report"
            readOnly
            rows={8}
            value={manual}
            onFocus={(e) => e.target.select()}
          />
        )}
      </div>
    </Sheet>
  )
}

function Counts({ rows }: { rows: Record<string, number> }) {
  return (
    <dl className="ns-recovery-counts">
      {Object.entries(rows).map(([key, count]) => {
        const label = key.replace(/[A-Z]/g, (m) => ' ' + m.toLowerCase())
        return (
          <div className="between" key={key}>
            <dt>{label[0].toUpperCase() + label.slice(1)}</dt>
            <dd className="mono">{count}</dd>
          </div>
        )
      })}
    </dl>
  )
}
type Point = Awaited<ReturnType<typeof latestPoint>>

function Backups({ repo, close }: Dismiss & { repo: DurableRepository }) {
  const { db } = repo
  const { s } = usePlanner()
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [point, setPoint] = useState<Point>(null)
  const [rollback, setRollback] = useState(false)
  const [plan, setPlan] = useState<Preview | null>(null)
  const [approved, setApproved] = useState(false)
  const [missing, setMissing] = useState<string[]>([])
  const task = useRef<AbortController | null>(null)
  const json = useRef('')
  const input = useRef<HTMLInputElement>(null)
  const linked = db.workspace.mode === 'linked'
  const held = linked && !!point
  const remap = plan && plan.owner !== plan.incomingOwner
  const cancel = () => {
    task.current?.abort()
    json.current = ''
  }
  useEffect(() => {
    let live = true
    repo.aborter.signal.addEventListener('abort', cancel)
    latestPoint(db)
      .then((p) => {
        if (live) setPoint(p)
      })
      .catch(() => {
        if (live) setError('Could not check for a rollback copy. Reopen Settings.')
      })
    return () => {
      live = false
      repo.aborter.signal.removeEventListener('abort', cancel)
      cancel()
    }
  }, [db, repo, s.revision])
  async function operation(pending: string, work: (signal: AbortSignal) => Promise<string>) {
    if (task.current || !repo.active) return
    const token = new AbortController()
    task.current = token
    setBusy(true)
    setError('')
    setMissing([])
    setStatus(pending)
    try {
      setStatus(await work(token.signal))
    } catch (e) {
      setStatus('')
      if (!token.signal.aborted) setError(message(e))
    } finally {
      setBusy(false)
      task.current = null
    }
  }
  function clear() {
    json.current = ''
    if (input.current) input.current.value = ''
    setPlan(null)
    setApproved(false)
    setRollback(false)
  }
  function download() {
    return operation('Checking this copy…', async (signal) => {
      const out = await exportBackup(db)
      signal.throwIfAborted()
      const url = URL.createObjectURL(new Blob([out.json], { type: 'application/json' }))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = out.name
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 30000)
      setMissing(out.missingMediaIds)
      return out.partial
        ? 'Partial backup. Some photos are unavailable. Reconnect and open those photos before exporting again.'
        : 'Complete backup prepared. Keep the downloaded file somewhere private.'
    })
  }
  function review(file: File | null, prefer = false) {
    setPlan(null)
    setApproved(false)
    setRollback(false)
    return operation('Checking the backup in temporary storage…', async (signal) => {
      if (file) {
        json.current = ''
        expectSafe(file.size > 0 && file.size <= MAX_BYTES, 'Choose a non-empty JSON file up to 96 MiB.')
        const text = await file.text()
        signal.throwIfAborted()
        json.current = text
      }
      const preview = await previewRestore(db, json.current, prefer)
      signal.throwIfAborted()
      setPlan(preview)
      return ''
    })
  }
  function write(label: string, work: (signal: AbortSignal) => Promise<string>) {
    return operation(label, async (signal) => {
      try {
        return await work(signal)
      } finally {
        clear()
        if (repo.active) {
          await repo.refresh()
          setPoint(await latestPoint(db))
        }
      }
    })
  }
  return (
    <Sheet title="Backup and recovery" onClose={close} onDismiss={cancel}>
      <div className="stack ns-recovery">
        <section className="stack">
          <h3>Keep a private copy</h3>
          <p>
            <strong>Anyone with the file can read it.</strong> This unencrypted JSON backup includes
            plans, financial records, history and available photos.
          </p>
          <button className={plan || point ? 'btn' : 'btn primary'} disabled={busy} onClick={download}>
            <Download size={18} aria-hidden />
            Download backup
          </button>
          {missing.length > 0 && (
            <details>
              <summary>Missing photos ({missing.length})</summary>
              <ul>
                {missing.map((id) => (
                  <li key={id}>{id}</li>
                ))}
              </ul>
            </details>
          )}
        </section>
        {status && <p role="status">{status}</p>}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {point && (
          <section className="stack">
            <h3>{held ? 'Review before syncing' : 'Undo the last restore'}</h3>
            <p className="muted">{stamp(point.createdAt)}</p>
            {held && (
              <>
                <p>
                  Edits and sync are paused. These changes will join {point.pending} pending deliveries in a
                  full comparison with your account. Newer cloud edits will need review.
                </p>
                <details>
                  <summary>Restored records</summary>
                  <Counts rows={point.differences} />
                </details>
                <h3>Compared with the last synced copy</h3>
                {point.cloud && <Counts rows={point.cloud} />}
                {!!point.cloud?.missingUploads && (
                  <p className="error">
                    Some photos cannot be sent. Undo this restore and import a complete backup.
                  </p>
                )}
                <button
                  className="btn primary"
                  disabled={busy || !point.cloud || !!point.cloud.missingUploads}
                  onClick={() =>
                    write('Preparing changes…', async () => {
                      await repo.resumeSync()
                      return 'Sync resumed. Check sync status for conflicts.'
                    })
                  }
                >
                  Approve changes and resume sync
                </button>
              </>
            )}
            {rollback ? (
              <>
                <p>Reinstate the planner and pending work saved immediately before this restore?</p>
                <button
                  className="btn danger"
                  disabled={busy}
                  onClick={() =>
                    write('Checking your previous copy…', async () => {
                      await manualRollback(db, point.id)
                      return 'Your previous planner and pending work are back.'
                    })
                  }
                >
                  Confirm rollback
                </button>
                <button className="btn" disabled={busy} onClick={() => setRollback(false)}>
                  Keep restored planner
                </button>
              </>
            ) : (
              <>
                <p className="muted">You can undo this restore until the next change.</p>
                <button className="btn" disabled={busy} onClick={() => setRollback(true)}>
                  Undo restore
                </button>
              </>
            )}
          </section>
        )}
        {!held && !rollback && (
          <section className="stack">
            <h3>Restore from a file</h3>
            <p>Choose a trusted NORTHSTAR 27 backup. Review the changes before importing anything.</p>
            <label className="field">
              Choose backup
              <input
                ref={input}
                type="file"
                accept="application/json,.json"
                disabled={busy}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0]
                  if (file) void review(file)
                  else clear()
                }}
              />
              <small>JSON v1 or v2 · Up to 96 MiB</small>
            </label>
            {plan && (
              <>
                <h3>Review changes</h3>
                <p className="muted">{stamp(plan.createdAt)}</p>
                <Counts
                  rows={{
                    additions: plan.added,
                    unchanged: plan.same,
                    retainedOnDevice: plan.retained,
                    differences: plan.differences,
                    photosToRecover: plan.photos,
                    pendingDeliveries: plan.pending,
                  }}
                />
                {plan.missing > 0 && (
                  <p className="error">Partial restore. {plan.missing} photos will still be unavailable.</p>
                )}
                {plan.differences > 0 && (
                  <>
                    <details>
                      <summary>Conflicting records</summary>
                      <Counts rows={plan.conflicts} />
                    </details>
                    <p>
                      {plan.preferBackup
                        ? 'Use the backup for editable conflicts.'
                        : 'Keep local edits where versions conflict.'}{' '}
                      New history is combined. Existing receipts and photos stay protected.
                    </p>
                    {!linked && !plan.pending && (
                      <label className="row">
                        <input
                          type="checkbox"
                          checked={plan.preferBackup}
                          disabled={busy}
                          onChange={(e) => review(null, e.target.checked)}
                        />
                        Use backup versions for editable conflicts
                      </label>
                    )}
                  </>
                )}
                {plan.changes.length > 0 && (
                  <details>
                    <summary>Records to change ({plan.changes.length})</summary>
                    <Counts rows={plan.groups} />
                  </details>
                )}
                {!plan.changes.length && !plan.photos ? (
                  <p>No changes to apply.</p>
                ) : (
                  <>
                    <p>
                      A rollback copy will be saved first.{' '}
                      {linked ? 'Sync will pause until you review the changes.' : ''}
                    </p>
                    {remap && (
                      <label className="row">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={approved}
                          onChange={(e) => setApproved(e.target.checked)}
                        />
                        This file comes from another workspace. Import a separate copy with new record IDs
                        into this planner.
                      </label>
                    )}
                    <button
                      className="btn primary"
                      disabled={busy || (!!remap && !approved)}
                      onClick={() =>
                        write('Saving and checking your planner…', async (signal) => {
                          await applyRestore(db, plan, {
                            confirm: true,
                            importOwner: approved ? plan.incomingOwner : undefined,
                            signal,
                          })
                          return 'Restore verified. Your previous planner is available for rollback.'
                        })
                      }
                    >
                      {remap ? 'Confirm separate import' : 'Confirm restore'}
                    </button>
                  </>
                )}
                <button className="btn" disabled={busy} onClick={clear}>
                  Cancel import
                </button>
              </>
            )}
          </section>
        )}
      </div>
    </Sheet>
  )
}

export default function RecoveryTools() {
  const { durable, s } = usePlanner()
  const [panel, setPanel] = useState<'backup' | 'diagnostics' | null>(null)
  const close = () => setPanel(null)
  return (
    <section className="setting-group stack">
      <h3>Data and checks</h3>
      {durable && !s.demo ? (
        <button className="btn settings-route" onClick={() => setPanel('backup')}>
          <Archive aria-hidden size={20} />
          Backup and recovery
          <ChevronRight aria-hidden size={18} />
        </button>
      ) : (
        <p className="muted">Backups are available in your saved personal planner.</p>
      )}
      <button className="btn settings-route" onClick={() => setPanel('diagnostics')}>
        <Stethoscope aria-hidden size={20} />
        Diagnostics
        <ChevronRight aria-hidden size={18} />
      </button>
      {panel === 'backup' && durable && !s.demo && <Backups key={s.ownerId} repo={durable} close={close} />}
      {panel === 'diagnostics' && <Diagnostics close={close} />}
    </section>
  )
}
