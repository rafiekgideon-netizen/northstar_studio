'use client'
import { useMemo, useState } from 'react'
import {
  CalendarDays,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Mail,
  RefreshCw,
  Search,
  Video,
  Users,
  MapPin,
  Sparkles,
  Plus,
  Check,
  X,
} from 'lucide-react'
import { useLiveWorkspace } from '@/lib/WorkspaceContext'
import { usePlanner } from '@/session/Provider'
import { triageInboxAI, type TriageTaskItem } from '@/features/copilot/ai'
import { saveEntry, undoCalendar } from './calendar'
import {
  clock,
  deviceTimeZone,
  formatLocalTimeFromIso,
  prettyDate,
  timeZoneLabel,
} from '@/ui/format'
import { pillarLabels } from '@/ui/PillarIcon'
import type { DateKey } from '@/types/planner'
import './workspace.css'

function formatEventWhen(startIso: string, endIso: string, allDay: boolean, startDate: string): string {
  const datePart = prettyDate(startDate as DateKey)
  if (allDay) return `${datePart} · All day`
  const start = formatLocalTimeFromIso(startIso)
  const end = formatLocalTimeFromIso(endIso)
  return `${datePart} · ${start}–${end}`
}

function formatMailTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const tz = deviceTimeZone()
  const sameDay =
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d) ===
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now)
  if (sameDay) return formatLocalTimeFromIso(iso)
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    timeZone: tz,
  })
}

export function LiveCalendarPanel({ selectedDate }: { selectedDate: string }) {
  const { calendar, reconnect, reconnecting } = useLiveWorkspace()
  const [scope, setScope] = useState<'today' | 'upcoming'>('upcoming')
  const tzLabel = timeZoneLabel()

  const filtered = useMemo(() => {
    if (scope === 'today') {
      return calendar.items.filter((e) => e.startDate <= selectedDate && e.endDate >= selectedDate)
    }
    return calendar.items.filter((e) => e.endDate >= selectedDate).slice(0, 10)
  }, [calendar.items, scope, selectedDate])

  return (
    <section className="panel stack ws-panel" aria-label="Google Calendar schedule">
      <div className="between ws-head">
        <div className="ws-title-group">
          <CalendarDays size={18} aria-hidden />
          <h2>Google Calendar</h2>
        </div>
        <div className="row ws-controls">
          <div className="ws-segmented" role="group" aria-label="Calendar range">
            <button
              type="button"
              aria-pressed={scope === 'today'}
              onClick={() => setScope('today')}
            >
              Day
            </button>
            <button
              type="button"
              aria-pressed={scope === 'upcoming'}
              onClick={() => setScope('upcoming')}
            >
              14 days
            </button>
          </div>
          <button
            type="button"
            className="icon-btn ws-refresh"
            aria-label="Refresh Google Calendar"
            disabled={calendar.loading}
            onClick={() => void calendar.refresh()}
          >
            <RefreshCw size={16} className={calendar.loading ? 'ws-spin' : ''} aria-hidden />
          </button>
        </div>
      </div>

      <p className="ws-meta muted">
        Read-only · {tzLabel}
        {calendar.lastSyncedAt && (
          <>
            {' · '}Updated {formatLocalTimeFromIso(calendar.lastSyncedAt)}
          </>
        )}
      </p>

      {calendar.needsReauth ? (
        <div className="ws-state">
          <p>{calendar.error || 'Reconnect Google Calendar to view your live events.'}</p>
          <button
            type="button"
            className="btn primary"
            disabled={reconnecting}
            onClick={() => void reconnect()}
          >
            {reconnecting ? 'Reconnecting…' : 'Reconnect Google'}
          </button>
        </div>
      ) : calendar.loading && !calendar.items.length ? (
        <div className="ws-skeletons" aria-label="Loading calendar events">
          <div className="ws-skeleton-row" />
          <div className="ws-skeleton-row" />
          <div className="ws-skeleton-row" />
        </div>
      ) : calendar.error ? (
        <div className="ws-state">
          <p className="error" role="alert">{calendar.error}</p>
          <button type="button" className="btn" onClick={() => void calendar.refresh()}>
            Retry
          </button>
        </div>
      ) : !filtered.length ? (
        <p className="ws-empty muted">
          {scope === 'today'
            ? 'No Google Calendar events scheduled for this day.'
            : 'No upcoming Google Calendar events in the next 14 days.'}
        </p>
      ) : (
        <ul className="ws-list">
          {filtered.map((ev) => (
            <li key={ev.id} className="ws-item">
              <div className="ws-item-top">
                <span className="ws-item-title">{ev.title}</span>
                <span className="ws-item-time mono">
                  {formatEventWhen(ev.startIso, ev.endIso, ev.allDay, ev.startDate)}
                </span>
              </div>
              {(ev.location || ev.attendeeCount > 0 || ev.hangoutLink || ev.htmlLink) && (
                <div className="ws-item-meta muted">
                  {ev.location && (
                    <span className="ws-inline-detail">
                      <MapPin size={13} aria-hidden />
                      {ev.location}
                    </span>
                  )}
                  {ev.attendeeCount > 0 && (
                    <span className="ws-inline-detail">
                      <Users size={13} aria-hidden />
                      {ev.attendeeCount} {ev.attendeeCount === 1 ? 'attendee' : 'attendees'}
                    </span>
                  )}
                  {ev.hangoutLink && (
                    <a
                      href={ev.hangoutLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ws-link"
                    >
                      <Video size={13} aria-hidden />
                      Join call
                    </a>
                  )}
                  {!ev.hangoutLink && ev.htmlLink && (
                    <a
                      href={ev.htmlLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ws-link"
                    >
                      <ExternalLink size={13} aria-hidden />
                      Open
                    </a>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function LiveGmailPanel() {
  const { gmail, unreadOnly, setUnreadOnly, reconnect, reconnecting } = useLiveWorkspace()
  const { s, commit, notify } = usePlanner()
  const [search, setSearch] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [triageLoading, setTriageLoading] = useState(false)
  const [triageError, setTriageError] = useState('')
  const [triageSummary, setTriageSummary] = useState('')
  const [triageItems, setTriageItems] = useState<TriageTaskItem[]>([])
  const [addedKeys, setAddedKeys] = useState<Record<string, boolean>>({})

  async function runInboxTriage() {
    if (!gmail.items.length) return
    setTriageLoading(true)
    setTriageError('')
    setAddedKeys({})
    try {
      const res = await triageInboxAI(s, gmail.items)
      setTriageSummary(res.summary)
      setTriageItems(res.items)
    } catch (e) {
      setTriageError(e instanceof Error ? e.message : 'Unable to triage inbox right now.')
    } finally {
      setTriageLoading(false)
    }
  }

  async function addTriageTask(item: TriageTaskItem, key: string) {
    let opId = ''
    const start = Math.max(0, Math.min(1410, Math.round(item.suggestedMinute || 540)))
    const dateKey = (/^\d{4}-\d{2}-\d{2}$/.test(item.suggestedDate) ? item.suggestedDate : s.today) as DateKey
    try {
      const ok = await commit(
        `Added from Gmail · ${item.title}`,
        (d) => {
          opId = d.opId
          saveEntry(d, {
            title: item.title.slice(0, 120),
            pillar: item.pillar,
            kind: item.kind,
            action: item.pillar === 'lais' ? 'other' : null,
            notes: `${item.reason} (From ${item.fromEmail}: ${item.subject})`.slice(0, 480),
            timing: {
              kind: 'timed',
              startDate: dateKey,
              startMinute: start,
              endDate: dateKey,
              endMinute: Math.min(1439, start + 30),
            },
            busy: item.kind === 'appointment',
            heavy: false,
            repeat: null,
          })
        },
        { kind: 'neutral', throwOnError: true, undo: (d) => undoCalendar(d, opId) },
      )
      if (ok) {
        setAddedKeys((prev) => ({ ...prev, [key]: true }))
        notify(`Added "${item.title}" to ${prettyDate(dateKey)}.`)
      }
    } catch (e) {
      setTriageError(e instanceof Error ? e.message : 'Could not add task to planner.')
    }
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return gmail.items
    return gmail.items.filter(
      (m) =>
        m.subject.toLowerCase().includes(q) ||
        m.from.toLowerCase().includes(q) ||
        m.fromEmail.toLowerCase().includes(q) ||
        m.snippet.toLowerCase().includes(q),
    )
  }, [gmail.items, search])

  return (
    <section className="panel stack ws-panel" aria-label="Gmail inbox highlights">
      <div className="between ws-head">
        <div className="ws-title-group">
          <Mail size={18} aria-hidden />
          <h2>Gmail Inbox</h2>
        </div>
        <div className="row ws-controls">
          <div className="ws-segmented" role="group" aria-label="Inbox filter">
            <button
              type="button"
              aria-pressed={!unreadOnly}
              onClick={() => setUnreadOnly(false)}
            >
              All
            </button>
            <button
              type="button"
              aria-pressed={unreadOnly}
              onClick={() => setUnreadOnly(true)}
            >
              Unread
            </button>
          </div>
          {!gmail.needsReauth && !!gmail.items.length && (
            <button
              type="button"
              className="btn ws-triage-btn"
              disabled={triageLoading}
              onClick={() => void runInboxTriage()}
            >
              <Sparkles size={14} className={triageLoading ? 'ns-spin' : ''} aria-hidden />
              {triageLoading ? 'Triaging…' : 'Triage'}
            </button>
          )}
          <button
            type="button"
            className="icon-btn ws-refresh"
            aria-label="Refresh Gmail inbox"
            disabled={gmail.loading}
            onClick={() => void gmail.refresh()}
          >
            <RefreshCw size={16} className={gmail.loading ? 'ws-spin' : ''} aria-hidden />
          </button>
        </div>
      </div>

      <p className="ws-meta muted">
        Read-only · {gmail.items.filter((m) => m.unread).length} unread shown
        {gmail.lastSyncedAt && (
          <>
            {' · '}Updated {formatLocalTimeFromIso(gmail.lastSyncedAt)}
          </>
        )}
      </p>

      {(triageError || triageSummary || triageItems.length > 0) && (
        <div className="ws-triage-box" aria-label="AI email triage suggestions">
          <div className="between">
            <strong className="ws-triage-heading">AI Email Triage</strong>
            <button
              type="button"
              className="ws-inline-dismiss"
              onClick={() => {
                setTriageItems([])
                setTriageSummary('')
                setTriageError('')
              }}
            >
              <X size={13} aria-hidden />
              Close
            </button>
          </div>
          {triageError && <p className="error" role="alert">{triageError}</p>}
          {triageSummary && <p className="ws-ai-summary">{triageSummary}</p>}
          {!!triageItems.length && (
            <ul className="ws-list">
              {triageItems.map((item, idx) => {
                const key = `${item.title}-${idx}`
                const added = Boolean(addedKeys[key])
                return (
                  <li key={key} className="ws-item">
                    <div className="ws-item-top">
                      <span className="ws-item-title">{item.title}</span>
                      <span className="ws-item-time mono">
                        {prettyDate(item.suggestedDate as DateKey)} · {clock(item.suggestedMinute)}
                      </span>
                    </div>
                    <div className="ws-item-meta muted">
                      <span>{pillarLabels[item.pillar]}</span>
                      <span aria-hidden>·</span>
                      <span style={{ textTransform: 'capitalize' }}>{item.urgency} priority</span>
                      <span aria-hidden>·</span>
                      <span>{item.fromEmail}</span>
                    </div>
                    <p className="ws-snippet muted">{item.reason}</p>
                    <div>
                      <button
                        type="button"
                        className={added ? 'btn ghost' : 'btn'}
                        disabled={added}
                        onClick={() => void addTriageTask(item, key)}
                      >
                        {added ? <Check size={14} aria-hidden /> : <Plus size={14} aria-hidden />}
                        {added ? 'Added' : 'Add to planner'}
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      {!gmail.needsReauth && (
        <div className="ws-search">
          <Search size={15} aria-hidden />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by sender or subject"
            aria-label="Filter Gmail messages"
          />
        </div>
      )}

      {gmail.needsReauth ? (
        <div className="ws-state">
          <p>{gmail.error || 'Reconnect Gmail to view your recent inbox messages.'}</p>
          <button
            type="button"
            className="btn primary"
            disabled={reconnecting}
            onClick={() => void reconnect()}
          >
            {reconnecting ? 'Reconnecting…' : 'Reconnect Google'}
          </button>
        </div>
      ) : gmail.loading && !gmail.items.length ? (
        <div className="ws-skeletons" aria-label="Loading Gmail inbox">
          <div className="ws-skeleton-row" />
          <div className="ws-skeleton-row" />
          <div className="ws-skeleton-row" />
        </div>
      ) : gmail.error ? (
        <div className="ws-state">
          <p className="error" role="alert">{gmail.error}</p>
          <button type="button" className="btn" onClick={() => void gmail.refresh()}>
            Retry
          </button>
        </div>
      ) : !filtered.length ? (
        <p className="ws-empty muted">
          {search.trim()
            ? 'No inbox messages match that filter.'
            : unreadOnly
              ? 'No unread messages in your inbox.'
              : 'Your inbox returned no recent messages.'}
        </p>
      ) : (
        <ul className="ws-list">
          {filtered.map((msg) => {
            const expanded = expandedId === msg.id
            return (
              <li key={msg.id} className="ws-item">
                <button
                  type="button"
                  className="ws-mail-toggle"
                  aria-expanded={expanded}
                  onClick={() => setExpandedId(expanded ? null : msg.id)}
                >
                  <div className="ws-item-top">
                    <span className={msg.unread ? 'ws-item-title ws-unread' : 'ws-item-title'}>
                      {msg.subject}
                    </span>
                    <span className="ws-item-time mono">
                      {formatMailTime(msg.receivedAt)}
                    </span>
                  </div>
                  <div className="ws-item-meta muted">
                    <span>{msg.from}</span>
                    {msg.unread && (
                      <>
                        <span aria-hidden>·</span>
                        <span className="ws-unread-label">Unread</span>
                      </>
                    )}
                    <span className="ws-expand-icon" aria-hidden>
                      {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </span>
                  </div>
                  {!expanded && msg.snippet && (
                    <p className="ws-snippet muted">{msg.snippet}</p>
                  )}
                </button>
                {expanded && (
                  <div className="ws-mail-body">
                    <p className="ws-mail-from muted">From {msg.fromEmail}</p>
                    <p className="ws-mail-text">{msg.bodyText || msg.snippet || 'No message text available.'}</p>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
