'use client'
import { useEffect, useRef, useState } from 'react'
import {
  AudioLines,
  CheckCircle2,
  RefreshCw,
  Trash2,
  Activity,
  Sparkles,
  CalendarDays,
  Mail,
} from 'lucide-react'
import { usePlanner } from '@/session/Provider'
import { useLiveWorkspace } from '@/lib/WorkspaceContext'
import {
  DEFAULT_AI_CONFIG,
  loadAIConfigFromCloud,
  readCachedAIConfig,
  saveAIConfigToCloud,
  type AIBriefDepth,
  type AIBriefSections,
  type AIBriefTone,
  type AIConfig,
  type SavedBriefEntry,
} from '@/lib/ai-config'
import { askNodeAI, collectDailySignals, testNodeConnection } from '@/features/copilot/ai'
import { formatLocalTimeFromIso, fullDate, localTime, timeZoneLabel } from '@/ui/format'
import './brief.css'

type StudioTab = 'brief' | 'history' | 'grounding'
const TAB_ORDER: StudioTab[] = ['brief', 'history', 'grounding']

const SECTION_LABELS: { key: keyof AIBriefSections; label: string }[] = [
  { key: 'overdue', label: 'Overdue items' },
  { key: 'calendar', label: 'Google Calendar & meetings' },
  { key: 'inbox', label: 'Gmail inbox highlights' },
  { key: 'revenue', label: 'Revenue & client targets' },
  { key: 'budget', label: 'Household budget pacing' },
]

export default function BriefStudio() {
  const { s, account, notify } = usePlanner()
  const { calendar, gmail, refreshAll, reconnect, reconnecting } = useLiveWorkspace()
  const uid = account?.uid ?? null

  const [config, setConfig] = useState<AIConfig>(() => readCachedAIConfig(uid))
  const [configLoaded, setConfigLoaded] = useState(false)
  const [tab, setTab] = useState<StudioTab>('brief')
  const [tabDir, setTabDir] = useState<'forward' | 'back'>('forward')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{
    ok: boolean
    model?: string
    latencyMs?: number
    message: string
    at: string
  } | null>(null)

  const [generating, setGenerating] = useState(false)
  const [genError, setGenError] = useState('')
  const saveTimer = useRef<number | null>(null)

  useEffect(() => {
    let active = true
    if (!uid) {
      setConfig(DEFAULT_AI_CONFIG)
      setConfigLoaded(true)
      return
    }
    void loadAIConfigFromCloud(uid).then((loaded) => {
      if (!active) return
      setConfig(loaded)
      setConfigLoaded(true)
    })
    return () => {
      active = false
    }
  }, [uid])

  useEffect(() => {
    return () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    }
  }, [])

  function persistConfig(next: AIConfig, immediate = false) {
    setConfig(next)
    setSaveError('')
    if (!uid) return
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    const run = async () => {
      setSaving(true)
      try {
        await saveAIConfigToCloud(uid, next)
      } catch (e) {
        setSaveError(e instanceof Error ? e.message : 'Could not sync AI Brief settings to cloud.')
      } finally {
        setSaving(false)
      }
    }
    if (immediate) {
      void run()
    } else {
      saveTimer.current = window.setTimeout(() => void run(), 650)
    }
  }

  function switchTab(next: StudioTab) {
    if (next === tab) return
    const fromIdx = TAB_ORDER.indexOf(tab)
    const toIdx = TAB_ORDER.indexOf(next)
    setTabDir(toIdx >= fromIdx ? 'forward' : 'back')
    setTab(next)
  }

  async function runConnectionTest() {
    setTesting(true)
    setTestResult(null)
    try {
      const res = await testNodeConnection()
      setTestResult({
        ok: true,
        model: res.model,
        latencyMs: res.latencyMs,
        message: res.summary,
        at: new Date().toISOString(),
      })
    } catch (e) {
      setTestResult({
        ok: false,
        message: e instanceof Error ? e.message : 'Unable to reach live Gemini service.',
        at: new Date().toISOString(),
      })
    } finally {
      setTesting(false)
    }
  }

  const signals = collectDailySignals(s)
  const latestBrief = config.history[0] ?? null

  async function regenerateBrief() {
    setGenerating(true)
    setGenError('')
    try {
      const reply = await askNodeAI('brief', s, '', undefined, {
        calendarEvents: calendar.items,
        gmailMessages: gmail.items,
        preferences: {
          tone: config.tone,
          depth: config.depth,
          includeSections: config.includeSections,
          customFocus: config.customFocus,
        },
      })
      if (!reply.brief) {
        throw new Error('AI returned an incomplete daily brief. Please try again.')
      }
      const entry: SavedBriefEntry = {
        id: `brief_${Date.now()}`,
        createdAt: new Date().toISOString(),
        dateKey: s.today,
        latencyMs: reply.latencyMs ?? 0,
        model: reply.model ?? 'gemini-helium',
        tone: config.tone,
        headline: reply.message,
        overdueSummary: reply.brief.overdueSummary,
        meetingsSummary: reply.brief.meetingsSummary,
        inboxSummary: reply.brief.inboxSummary ?? '',
        revenueSummary: reply.brief.revenueSummary,
        budgetSummary: reply.brief.budgetSummary ?? '',
        nextSteps: reply.brief.nextSteps,
        grounding: {
          overdueCount: signals.overdue.length,
          calendarCount: calendar.items.length,
          gmailCount: gmail.items.length,
        },
      }
      const next: AIConfig = {
        ...config,
        history: [entry, ...config.history].slice(0, 10),
      }
      persistConfig(next, true)
      setTabDir('back')
      setTab('brief')
      notify('Live NODE daily brief updated.')
    } catch (e) {
      setGenError(e instanceof Error ? e.message : 'Unable to generate daily brief right now.')
    } finally {
      setGenerating(false)
    }
  }

  function clearHistory() {
    persistConfig({ ...config, history: [] }, true)
    notify('Saved brief history cleared.')
  }

  const todayCalCount = calendar.items.filter(
    (ev) => ev.startDate <= s.today && ev.endDate >= s.today,
  ).length

  return (
    <div className="bs-root">
      <div className="bs-head">
        <div>
          <h1>AI Brief</h1>
          <p className="bs-subtitle">
            {fullDate(s.today)} · {localTime(s.now)} {timeZoneLabel(s.now)}
            {saving ? ' · Saving settings…' : configLoaded ? ' · Synced across devices' : ''}
          </p>
        </div>
        <div className="bs-head-actions">
          <div className="bs-tabs" role="group" aria-label="AI Brief sections">
            <button type="button" aria-pressed={tab === 'brief'} onClick={() => switchTab('brief')}>
              Latest brief
            </button>
            <button type="button" aria-pressed={tab === 'history'} onClick={() => switchTab('history')}>
              History ({config.history.length})
            </button>
            <button type="button" aria-pressed={tab === 'grounding'} onClick={() => switchTab('grounding')}>
              Context
            </button>
          </div>
          <button
            type="button"
            className="btn primary"
            disabled={generating}
            onClick={() => void regenerateBrief()}
          >
            <Sparkles size={16} aria-hidden />
            {generating ? 'Generating…' : 'Regenerate brief'}
          </button>
        </div>
      </div>

      <div className="bs-grid">
        <section className="panel bs-brief-card" aria-label="NODE daily brief output">
          <div className="ns-tab-pane" key={tab} data-dir={tabDir}>
            {tab === 'brief' && (
              <div className="stack" style={{ gap: '16px' }}>
                {genError && (
                  <p className="error" role="alert">
                    {genError}
                  </p>
                )}
                {generating && (
                  <div className="stack" aria-label="Generating live Gemini daily brief">
                    <div className="bs-skeleton" style={{ width: '58%' }} />
                    <div className="bs-skeleton" style={{ width: '92%' }} />
                    <div className="bs-skeleton" style={{ width: '84%' }} />
                    <div className="bs-skeleton" style={{ width: '74%' }} />
                  </div>
                )}
                {!generating && !latestBrief && (
                  <div className="stack" style={{ gap: '12px' }}>
                    <div className="row" style={{ gap: '8px' }}>
                      <AudioLines size={19} aria-hidden />
                      <h2 style={{ margin: 0, fontSize: '1.125rem' }}>No brief generated yet</h2>
                    </div>
                    <p className="bs-empty">
                      Run a live Gemini-powered NODE daily brief grounded in your overdue tasks, Google Calendar,
                      Gmail inbox, revenue targets, and household budget.
                    </p>
                    <div>
                      <button
                        type="button"
                        className="btn primary"
                        disabled={generating}
                        onClick={() => void regenerateBrief()}
                      >
                        <Sparkles size={16} aria-hidden />
                        Generate first brief
                      </button>
                    </div>
                  </div>
                )}
                {!generating && latestBrief && (
                  <div className="stack" style={{ gap: '14px' }}>
                    <div className="bs-meta-row">
                      <span>{fullDate(latestBrief.dateKey as never)}</span>
                      <span aria-hidden>·</span>
                      <span>Generated {formatLocalTimeFromIso(latestBrief.createdAt)}</span>
                      <span aria-hidden>·</span>
                      <span className="mono">{latestBrief.model}</span>
                      {latestBrief.latencyMs > 0 && (
                        <>
                          <span aria-hidden>·</span>
                          <span className="mono">{latestBrief.latencyMs} ms</span>
                        </>
                      )}
                      <span aria-hidden>·</span>
                      <span style={{ textTransform: 'capitalize' }}>{latestBrief.tone} tone</span>
                    </div>
                    <p className="bs-headline">{latestBrief.headline}</p>
                    <dl className="bs-sections-dl">
                      <div>
                        <dt>Overdue items</dt>
                        <dd>{latestBrief.overdueSummary || 'None flagged.'}</dd>
                      </div>
                      <div>
                        <dt>Calendar &amp; meetings</dt>
                        <dd>{latestBrief.meetingsSummary || 'No meetings scheduled.'}</dd>
                      </div>
                      <div>
                        <dt>Inbox highlights</dt>
                        <dd>{latestBrief.inboxSummary || 'No notable emails loaded.'}</dd>
                      </div>
                      <div>
                        <dt>Revenue targets</dt>
                        <dd>{latestBrief.revenueSummary || 'Targets unchanged.'}</dd>
                      </div>
                      {latestBrief.budgetSummary && (
                        <div>
                          <dt>Budget pacing</dt>
                          <dd>{latestBrief.budgetSummary}</dd>
                        </div>
                      )}
                    </dl>
                    {!!latestBrief.nextSteps.length && (
                      <div className="bs-steps">
                        <small className="muted">Priority next steps</small>
                        <ul>
                          {latestBrief.nextSteps.map((step) => (
                            <li key={step}>{step}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <p className="bs-meta-row" style={{ margin: 0 }}>
                      <span>Grounded on {latestBrief.grounding.overdueCount} overdue</span>
                      <span aria-hidden>·</span>
                      <span>{latestBrief.grounding.calendarCount} calendar events</span>
                      <span aria-hidden>·</span>
                      <span>{latestBrief.grounding.gmailCount} Gmail messages</span>
                    </p>
                  </div>
                )}
              </div>
            )}

            {tab === 'history' && (
              <div className="stack" style={{ gap: '14px' }}>
                <div className="between">
                  <h2 style={{ margin: 0, fontSize: '1.0625rem' }}>Recent briefs</h2>
                  {!!config.history.length && (
                    <button type="button" className="btn ghost" onClick={clearHistory}>
                      <Trash2 size={15} aria-hidden />
                      Clear history
                    </button>
                  )}
                </div>
                {!config.history.length ? (
                  <p className="bs-empty">
                    Generated briefs are saved here (up to 10 recent entries) and synced across your devices.
                  </p>
                ) : (
                  <ul className="bs-history-list">
                    {config.history.map((item) => (
                      <li key={item.id} className="bs-history-item">
                        <div className="bs-meta-row">
                          <span>{item.dateKey}</span>
                          <span aria-hidden>·</span>
                          <span>{formatLocalTimeFromIso(item.createdAt)}</span>
                          <span aria-hidden>·</span>
                          <span style={{ textTransform: 'capitalize' }}>{item.tone}</span>
                          {item.latencyMs > 0 && (
                            <>
                              <span aria-hidden>·</span>
                              <span className="mono">{item.latencyMs} ms</span>
                            </>
                          )}
                        </div>
                        <p style={{ margin: 0, fontSize: '0.9375rem', lineHeight: 1.5 }}>{item.headline}</p>
                        <span className="bs-meta-row">
                          {item.grounding.calendarCount} events · {item.grounding.gmailCount} emails ·{' '}
                          {item.grounding.overdueCount} overdue
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {tab === 'grounding' && (
              <div className="stack" style={{ gap: '16px' }}>
                <div className="between">
                  <h2 style={{ margin: 0, fontSize: '1.0625rem' }}>Live context snapshot</h2>
                  {calendar.needsReauth || gmail.needsReauth ? (
                    <button
                      type="button"
                      className="btn"
                      disabled={reconnecting}
                      onClick={() => void reconnect()}
                    >
                      {reconnecting ? 'Reconnecting…' : 'Reconnect Google'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      disabled={calendar.loading || gmail.loading}
                      onClick={() => void refreshAll()}
                    >
                      <RefreshCw size={15} className={calendar.loading || gmail.loading ? 'ns-spin' : ''} aria-hidden />
                      Refresh sources
                    </button>
                  )}
                </div>
                <div className="bs-grounding-grid">
                  <div className="bs-grounding-stat">
                    <strong>{todayCalCount}</strong>
                    <small>Today&apos;s Google Calendar events</small>
                  </div>
                  <div className="bs-grounding-stat">
                    <strong>{calendar.items.length}</strong>
                    <small>Total upcoming events loaded</small>
                  </div>
                  <div className="bs-grounding-stat">
                    <strong>{gmail.items.filter((m) => m.unread).length}</strong>
                    <small>Unread Gmail messages shown</small>
                  </div>
                  <div className="bs-grounding-stat">
                    <strong>{signals.overdue.length}</strong>
                    <small>Overdue planner items</small>
                  </div>
                </div>
                <div className="stack" style={{ gap: '6px' }}>
                  <p className="session-line" style={{ paddingBlock: 2 }}>
                    <CalendarDays size={16} aria-hidden />
                    Calendar ·{' '}
                    {calendar.needsReauth
                      ? 'Reconnect needed to include live events'
                      : calendar.lastSyncedAt
                        ? `Synced ${formatLocalTimeFromIso(calendar.lastSyncedAt)}`
                        : 'Ready'}
                  </p>
                  <p className="session-line" style={{ paddingBlock: 2 }}>
                    <Mail size={16} aria-hidden />
                    Gmail ·{' '}
                    {gmail.needsReauth
                      ? 'Reconnect needed to include live inbox'
                      : gmail.lastSyncedAt
                        ? `Synced ${formatLocalTimeFromIso(gmail.lastSyncedAt)}`
                        : 'Ready'}
                  </p>
                </div>
              </div>
            )}
          </div>
        </section>

        <aside className="panel stack" style={{ gap: '18px' }} aria-label="AI Brief preferences and diagnostics">
          <div className="stack" style={{ gap: '8px' }}>
            <h2 style={{ margin: 0, fontSize: '1.0625rem' }}>Brief settings</h2>
            <p className="muted" style={{ margin: 0, fontSize: '0.875rem' }}>
              Tune how NODE summarizes your day. Changes sync automatically across your devices.
            </p>
            {saveError && (
              <p className="error" role="alert">
                {saveError}
              </p>
            )}
          </div>

          <div className="bs-control-group">
            <label>Brief tone</label>
            <div className="bs-seg" role="group" aria-label="Brief tone">
              {(['crisp', 'coaching', 'executive'] as AIBriefTone[]).map((tone) => (
                <button
                  key={tone}
                  type="button"
                  aria-pressed={config.tone === tone}
                  onClick={() => persistConfig({ ...config, tone })}
                >
                  {tone.charAt(0).toUpperCase() + tone.slice(1)}
                </button>
              ))}
            </div>
          </div>

          <div className="bs-control-group">
            <label>Reasoning depth</label>
            <div className="bs-seg" role="group" aria-label="Reasoning depth">
              {([
                { key: 'fast', label: 'Fast' },
                { key: 'balanced', label: 'Balanced' },
              ] as { key: AIBriefDepth; label: string }[]).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={config.depth === opt.key}
                  onClick={() => persistConfig({ ...config, depth: opt.key })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="bs-control-group">
            <label>Included sections</label>
            <div className="bs-check-grid">
              {SECTION_LABELS.map(({ key, label }) => (
                <label key={key} className="bs-check">
                  <input
                    type="checkbox"
                    checked={config.includeSections[key]}
                    onChange={(e) =>
                      persistConfig({
                        ...config,
                        includeSections: {
                          ...config.includeSections,
                          [key]: e.target.checked,
                        },
                      })
                    }
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="bs-control-group">
            <label htmlFor="bs-custom-focus">Custom focus instructions</label>
            <textarea
              id="bs-custom-focus"
              className="bs-textarea"
              maxLength={300}
              placeholder="e.g. Call out any client proposal deadlines first and keep evening focus strictly on outbound."
              value={config.customFocus}
              onChange={(e) => persistConfig({ ...config, customFocus: e.target.value })}
            />
            <small className="muted mono">{config.customFocus.length} / 300</small>
          </div>

          <div className="bs-control-group" style={{ borderTop: '1px solid var(--color-hairline)', paddingTop: '14px' }}>
            <label>Gemini connection check</label>
            <div className="row" style={{ flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="button"
                className="btn"
                disabled={testing}
                onClick={() => void runConnectionTest()}
              >
                <Activity size={16} className={testing ? 'ns-spin' : ''} aria-hidden />
                {testing ? 'Testing…' : 'Test Gemini'}
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={generating}
                onClick={() => void regenerateBrief()}
              >
                <RefreshCw size={15} className={generating ? 'ns-spin' : ''} aria-hidden />
                Run brief
              </button>
            </div>
            {testResult && (
              <div className="bs-test-result" role="status">
                {testResult.ok ? (
                  <>
                    <span className="bs-test-ok">
                      <CheckCircle2 size={15} aria-hidden />
                      Connected · {testResult.latencyMs} ms · {testResult.model}
                    </span>
                    <span className="muted">{testResult.message}</span>
                  </>
                ) : (
                  <span className="error">{testResult.message}</span>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
