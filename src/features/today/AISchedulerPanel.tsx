'use client'
import { useState } from 'react'
import { CalendarClock, Check, Sparkles, X } from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import { useLiveWorkspace } from '@/lib/WorkspaceContext'
import { scheduleDayAI, type ScheduleBlockSuggestion } from '@/features/copilot/ai'
import { saveEntry, undoCalendar } from './calendar'
import { clock, prettyDate } from '@/ui/format'
import { pillarLabels } from '@/ui/PillarIcon'
import type { DateKey, EntryFields } from '@/types/planner'
import './workspace.css'

export function AISchedulerPanel() {
  const { s, commit, notify } = usePlanner()
  const { calendar } = useLiveWorkspace()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [summaryText, setSummaryText] = useState('')
  const [blocks, setBlocks] = useState<ScheduleBlockSuggestion[]>([])
  const [applying, setApplying] = useState(false)
  const [appliedCount, setAppliedCount] = useState<number | null>(null)

  async function generatePlan() {
    setLoading(true)
    setError('')
    setAppliedCount(null)
    try {
      const res = await scheduleDayAI(s, calendar.items)
      setSummaryText(res.summary)
      setBlocks(res.blocks)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to generate daily schedule right now.')
    } finally {
      setLoading(false)
    }
  }

  function removeBlock(idx: number) {
    setBlocks((prev) => prev.filter((_, i) => i !== idx))
  }

  async function applySchedule() {
    if (!blocks.length || applying) return
    setApplying(true)
    setError('')
    let opId = ''
    const count = blocks.length
    try {
      const ok = await commit(
        `Scheduled ${count} AI time ${count === 1 ? 'block' : 'blocks'}`,
        (d) => {
          opId = d.opId
          for (const b of blocks) {
            const start = Math.max(0, Math.min(1410, Math.round(b.startMinute)))
            const end = Math.max(start + 15, Math.min(1439, Math.round(b.endMinute)))
            saveEntry(d, {
              title: b.title.slice(0, 120),
              pillar: b.pillar,
              kind: b.kind,
              action:
                b.pillar === 'lais'
                  ? ((b.action === 'none' ? 'other' : b.action) as EntryFields['action'])
                  : null,
              notes: b.reason,
              timing: {
                kind: 'timed',
                startDate: s.date as DateKey,
                startMinute: start,
                endDate: s.date as DateKey,
                endMinute: end,
              },
              busy: true,
              heavy: false,
              repeat: null,
            })
          }
        },
        { kind: 'neutral', throwOnError: true, undo: (d) => undoCalendar(d, opId) },
      )
      if (ok) {
        setBlocks([])
        setAppliedCount(count)
        notify(`Applied ${count} time ${count === 1 ? 'block' : 'blocks'} to ${prettyDate(s.date)}.`)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not apply schedule blocks.')
    } finally {
      setApplying(false)
    }
  }

  return (
    <section className="panel stack ws-panel" aria-label="AI daily schedule planner">
      <div className="between ws-head">
        <div className="ws-title-group">
          <CalendarClock size={18} aria-hidden />
          <h2>AI Time-Block Planner</h2>
        </div>
        <button
          type="button"
          className="btn"
          disabled={loading || applying}
          onClick={() => void generatePlan()}
        >
          <Sparkles size={15} className={loading ? 'ns-spin' : ''} aria-hidden />
          {loading ? 'Planning…' : blocks.length ? 'Re-plan day' : 'Plan day with AI'}
        </button>
      </div>

      <p className="ws-meta muted">
        {prettyDate(s.date)} · Checks open tasks, overdue work, and{' '}
        {calendar.items.filter((e) => e.startDate <= s.date && e.endDate >= s.date).length} Google Calendar{' '}
        {calendar.items.filter((e) => e.startDate <= s.date && e.endDate >= s.date).length === 1
          ? 'event'
          : 'events'}
      </p>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {loading && (
        <div className="ws-skeletons" aria-label="Generating conflict-free schedule">
          <div className="ws-skeleton-row" />
          <div className="ws-skeleton-row" />
        </div>
      )}

      {!loading && appliedCount !== null && !blocks.length && (
        <p className="ws-ai-ok" role="status">
          <Check size={15} aria-hidden />
          Added {appliedCount} time {appliedCount === 1 ? 'block' : 'blocks'} to {prettyDate(s.date)}.
        </p>
      )}

      {!loading && summaryText && (
        <p className="ws-ai-summary">{summaryText}</p>
      )}

      {!loading && !!blocks.length && (
        <>
          <ul className="ws-list">
            {blocks.map((block, idx) => (
              <li key={`${block.title}-${idx}`} className="ws-item">
                <div className="ws-item-top">
                  <span className="ws-item-title">{block.title}</span>
                  <span className="ws-item-time mono">
                    {clock(block.startMinute)}–{clock(block.endMinute)}
                  </span>
                </div>
                <div className="ws-item-meta muted">
                  <span>{pillarLabels[block.pillar]}</span>
                  <span aria-hidden>·</span>
                  <span>{block.kind}</span>
                  <button
                    type="button"
                    className="ws-inline-dismiss"
                    aria-label={`Remove ${block.title}`}
                    onClick={() => removeBlock(idx)}
                  >
                    <X size={13} aria-hidden />
                    Remove
                  </button>
                </div>
                {block.reason && <p className="ws-snippet muted">{block.reason}</p>}
              </li>
            ))}
          </ul>
          <div className="row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn primary"
              disabled={applying}
              onClick={() => void applySchedule()}
            >
              <Check size={16} aria-hidden />
              {applying ? 'Applying…' : `Apply ${blocks.length} ${blocks.length === 1 ? 'block' : 'blocks'}`}
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={applying}
              onClick={() => {
                setBlocks([])
                setSummaryText('')
              }}
            >
              Dismiss
            </button>
          </div>
        </>
      )}

      {!loading && !blocks.length && appliedCount === null && !summaryText && !error && (
        <p className="ws-empty muted">
          Generate a calm, conflict-free schedule around your existing meetings and daily capacity, then review
          before applying.
        </p>
      )}
    </section>
  )
}
