'use client'
import { usePathname } from './navigation'
import { useState, useCallback, useEffect, useRef, type MouseEvent } from 'react'
import {
  CalendarDays,
  Wallet,
  PanelsTopLeft,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  Moon,
  Settings2,
  Sun,
  Target,
  RefreshCw,
  ShieldCheck,
  LogOut,
  Mail,
  Sparkles,
} from 'lucide-react'
import { usePlanner, type CloudSyncState } from '@/session/Provider'
import { useLiveWorkspace } from '@/lib/WorkspaceContext'
import { Brand, PillarIcon, pillarLabels } from '@/ui/PillarIcon'
import type { Pillar } from '@/types/planner'
import { Sheet } from '@/ui/Sheet'
import BriefStudio from '@/features/brief/BriefStudio'
import Goal from '@/features/goal/Goal'
import Today from '@/features/today/Today'
import { ShellStatus } from './Worker'
import {
  dayOfYear,
  daysInYear,
  deviceTimeZone,
  formatLocalTimeFromIso,
  fullDate,
  localDate,
  localTime,
  timeZoneLabel,
} from '@/ui/format'
import Board from '@/features/board/Board'
import RecoveryTools from '@/features/recovery/RecoveryTools'
import Budget from '@/features/budget/Budget'
import { ImportProvider } from '@/features/budget/statements/Import'
import Plan, { PlanProvider } from '@/features/plan/Plan'
import CommandBar from '@/features/copilot/CommandBar'
import { NodeMark } from '@/features/copilot/node/Artwork'
import { createReceiptGate } from '@/features/copilot/node/controller'
import { RecallProvider, MemoryControls } from '@/features/copilot/Recall'
import { EditSheet } from '@/features/today/Daily'
import { ResultEditor } from '@/features/goal/Results'
import { ReviewForm, span } from '@/features/today/Review'
import { ToolsContext, type Tools, type PilotMode, type BudgetMode, type BudgetTarget } from './Tools'
import { afterLayer, navigate, type Route } from './navigation'
import './shell.css'

function cloudLabel(cloud: CloudSyncState) {
  if (cloud.status === 'syncing') return 'Syncing…'
  if (cloud.status === 'offline') return 'Offline'
  if (cloud.status === 'error') return 'Sync retry needed'
  if (cloud.status === 'synced' && cloud.lastSyncedAt) {
    return 'Synced ' + localTime(cloud.lastSyncedAt)
  }
  return 'Cloud ready'
}

const slots = ['Today', 'Plan', 'Goal', 'Budget', 'Board', 'AI Brief'] as const

function routeIndex(pathname: string): number {
  if (pathname.startsWith('/plan')) return 1
  if (pathname === '/goal') return 2
  if (pathname === '/budget') return 3
  if (pathname === '/board') return 4
  if (pathname === '/brief') return 5
  return 0
}

function routeLabel(pathname: string): string {
  if (pathname === '/plan/year') return 'Plan · Year'
  if (pathname.startsWith('/plan')) return 'Plan · Month'
  if (pathname === '/goal') return 'Goal'
  if (pathname === '/budget') return 'Budget'
  if (pathname === '/board') return 'Board'
  if (pathname === '/brief') return 'AI Brief'
  return 'Today'
}

function Preferences({ close }: { close: () => void }) {
  const { s, haptics, setHaptics, theme, setTheme, cloudSync, account, signOut } = usePlanner()
  const workspace = useLiveWorkspace()
  const canVibrate = typeof navigator.vibrate === 'function'
  const initials = (account?.displayName || account?.email || 'N')
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('')

  return (
    <Sheet title="Settings" onClose={close}>
      <div className="stack settings">
        <div className="setting-summary stack">
          {account && (
            <div className="account-profile-row">
              {account.photoURL ? (
                <img
                  src={account.photoURL}
                  alt={account.displayName}
                  className="account-avatar"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span className="account-avatar-fallback" aria-hidden>
                  {initials}
                </span>
              )}
              <div className="account-meta">
                <strong>{account.displayName}</strong>
                <span>{account.email}</span>
              </div>
            </div>
          )}
          <p className="session-line">
            <ShieldCheck size={18} aria-hidden />
            {cloudLabel(cloudSync)}
          </p>
          {cloudSync.error && <p className="error">{cloudSync.error}</p>}
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              disabled={cloudSync.status === 'syncing'}
              onClick={cloudSync.syncNow}
            >
              <RefreshCw size={16} aria-hidden />
              Sync now
            </button>
            <button type="button" className="btn ghost" onClick={signOut}>
              <LogOut size={16} aria-hidden />
              Sign out
            </button>
          </div>
        </div>

        <section className="setting-group stack">
          <h3>Google Workspace</h3>
          <p className="muted">
            Read-only access to Gmail and Google Calendar. NORTHSTAR 27 never sends messages or alters events.
          </p>
          <p className="session-line">
            <CalendarDays size={16} aria-hidden />
            Calendar · {workspace.calendar.needsReauth ? 'Reconnect needed' : `${workspace.calendar.items.length} events loaded`}
          </p>
          <p className="session-line">
            <Mail size={16} aria-hidden />
            Gmail · {workspace.gmail.needsReauth ? 'Reconnect needed' : `${workspace.gmail.items.length} messages loaded`}
          </p>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {workspace.calendar.needsReauth || workspace.gmail.needsReauth ? (
              <button
                type="button"
                className="btn primary"
                disabled={workspace.reconnecting}
                onClick={() => void workspace.reconnect()}
              >
                {workspace.reconnecting ? 'Reconnecting…' : 'Reconnect Google'}
              </button>
            ) : (
              <button
                type="button"
                className="btn"
                disabled={workspace.calendar.loading || workspace.gmail.loading}
                onClick={() => void workspace.refreshAll()}
              >
                <RefreshCw size={16} aria-hidden />
                Refresh inbox & calendar
              </button>
            )}
          </div>
        </section>

        <RecoveryTools />

        <section className="setting-group stack">
          <h3>Appearance</h3>
          <div className="theme-switch" role="group" aria-label="Appearance" aria-keyshortcuts="Alt+Shift+L">
            <button type="button" aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}>
              <Moon size={18} aria-hidden />
              Dark
            </button>
            <button type="button" aria-pressed={theme === 'light'} onClick={() => setTheme('light')}>
              <Sun size={18} aria-hidden />
              Light
            </button>
          </div>
          <small className="muted">Alt + Shift + L switches theme in any view.</small>
        </section>

        <section className="setting-group stack">
          <h3>Feedback</h3>
          <label className="row">
            <input
              type="checkbox"
              disabled={!canVibrate}
              checked={haptics}
              onChange={(e) => setHaptics(e.target.checked)}
            />
            Haptic feedback
          </label>
          <p className="muted">
            {canVibrate
              ? 'Optional vibration after a check or paid increase.'
              : 'This browser does not support vibration.'}{' '}
            Motion follows your device preferences.
          </p>
        </section>

        <div className="setting-group stack">
          <h3>Time and currency</h3>
          <p>
            {deviceTimeZone()} · ZAR
          </p>
          <p className="muted">
            {fullDate(localDate(s.now))} · {localTime(s.now)} {timeZoneLabel(s.now)}
          </p>
          <details className="pillar-key">
            <summary>Calendar symbols</summary>
            <ul>
              {(Object.keys(pillarLabels) as Pillar[]).map((pillar) => (
                <li key={pillar}>
                  <PillarIcon pillar={pillar} size={16} />
                  <PillarIcon pillar={pillar} size={24} />
                  <PillarIcon pillar={pillar} size={pillar === 'dayJob' ? 96 : 48} />
                  <span>{pillarLabels[pillar]}</span>
                </li>
              ))}
            </ul>
          </details>
        </div>

        <div className="setting-group stack">
          <h3>Co-Pilot memory</h3>
          <MemoryControls />
        </div>

        <div className="setting-group stack">
          <h3>Offline cache</h3>
          <ShellStatus />
        </div>
      </div>
    </Sheet>
  )
}

function scopeFor(path: string): PilotMode {
  return path === '/goal'
    ? 'goal'
    : path === '/budget'
      ? 'budget'
      : path.startsWith('/plan') || path === '/board'
        ? 'month'
        : 'daily'
}

export default function Experience() {
  const path = usePathname()
  const { s, selectDate, cloudSync, notify } = usePlanner()
  const workspace = useLiveWorkspace()
  const status = cloudLabel(cloudSync)
  const [compact, collapse] = useState(false)
  const [settings, open] = useState(false)
  const [budgetTarget, setTarget] = useState<BudgetTarget | null>(null)
  const [budgetMode, setBudgetMode] = useState<BudgetMode>('weekly')
  const [modal, show] = useState<PilotMode | 'capture' | 'result' | 'week' | 'monthReview' | null>(null)
  const [planPath, rememberPath] = useState<Route>(path === '/plan/year' ? '/plan/year' : '/plan')
  const inPlan = path.startsWith('/plan')
  const current = scopeFor(path)
  const [gate] = useState(createReceiptGate)
  const [introduced, setIntroduced] = useState(false)
  const prevIdxRef = useRef<number>(routeIndex(path))
  const [routeDir, setRouteDir] = useState<'forward' | 'back' | 'none'>('none')
  const pilotOpen = modal !== null && !['capture', 'result', 'week', 'monthReview'].includes(modal)
  const close = () => {
    if (pilotOpen) setIntroduced(true)
    show(null)
  }
  const clearBudgetTarget = useCallback(() => setTarget(null), [])
  const tools: Tools = {
    openPilot: (mode) => afterLayer(() => show(mode)),
    budgetTarget,
    clearBudgetTarget,
    budgetMode,
    setBudgetMode,
    openBudget: (target) =>
      afterLayer(() => {
        setTarget(target ?? null)
        navigate('/budget')
      }),
    openCapture: () => afterLayer(() => show('capture')),
    openResult: () => afterLayer(() => show('result')),
    openReview: (period) => afterLayer(() => show(period === 'week' ? 'week' : 'monthReview')),
  }

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (!document.querySelector('dialog[open]')) show(scopeFor(window.location.pathname))
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const last = useRef(path)
  const positions = useRef<Record<string, number>>({})
  useEffect(() => {
    if (path === '/plan/year' || path === '/plan/month' || path === '/plan')
      queueMicrotask(() => rememberPath(path))
    if (last.current !== path) {
      const nextIdx = routeIndex(path)
      setRouteDir(nextIdx >= prevIdxRef.current ? 'forward' : 'back')
      prevIdxRef.current = nextIdx
      window.scrollTo(0, positions.current[path] ?? 0)
      document.querySelector<HTMLElement>('main')?.focus({ preventScroll: true })
      last.current = path
    }
    const save = () => {
      positions.current[path] = scrollY
    }
    window.addEventListener('scroll', save)
    return () => window.removeEventListener('scroll', save)
  }, [path])

  const click = (e: MouseEvent, href: Route) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    e.preventDefault()
    if (window.location.pathname === href) {
      if (href === '/') selectDate(s.today)
      window.scrollTo(0, 0)
    } else navigate(href)
  }

  const activeYear = Number(s.date.slice(0, 4)) || new Date().getFullYear()
  const activeDayNumber = dayOfYear(s.date)
  const yearTotalDays = daysInYear(activeYear)
  const tzAbbr = timeZoneLabel(s.now)

  const todayEventsCount = workspace.calendar.items.filter(
    (ev) => ev.startDate <= s.today && ev.endDate >= s.today,
  ).length

  async function handleQuickCalendarSync() {
    if (workspace.calendar.needsReauth) {
      await workspace.reconnect()
      return
    }
    await workspace.calendar.refresh()
    notify('Google Calendar synced for today.')
  }

  const handleSettings = (
    <button type="button" className="nav-settings" onClick={() => open(true)} aria-label="Settings">
      <Settings2 size={21} />
      <span>Settings</span>
    </button>
  )

  return (
    <ToolsContext.Provider value={tools}>
      <RecallProvider>
        <PlanProvider>
          <ImportProvider>
            <div className="application" data-collapsed={compact}>
              <header className="phone-top">
                <Brand />
                <time className="shell-time">
                  {localTime(s.now)} {tzAbbr}
                </time>
                <button
                  type="button"
                  className="cal-sync-icon"
                  aria-label={
                    workspace.calendar.needsReauth
                      ? 'Reconnect Google Calendar'
                      : 'Sync today Google Calendar events'
                  }
                  disabled={workspace.calendar.loading || workspace.reconnecting}
                  onClick={() => void handleQuickCalendarSync()}
                >
                  <RefreshCw
                    size={18}
                    className={workspace.calendar.loading || workspace.reconnecting ? 'ns-spin' : ''}
                    aria-hidden
                  />
                </button>
                {handleSettings}
              </header>
              <aside className="rail">
                <Brand />
                <div className="rail-mode">
                  <span className="status-dot">{status}</span>
                  <button
                    type="button"
                    className="icon-btn"
                    title={compact ? 'Expand navigation' : 'Collapse navigation'}
                    aria-expanded={!compact}
                    aria-label={compact ? 'Expand navigation' : 'Collapse navigation'}
                    onClick={() => collapse((value) => !value)}
                  >
                    {compact ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}
                  </button>
                </div>
                <nav aria-label="Planner">
                  {slots.map((label) => {
                    const href =
                      label === 'Today'
                        ? '/'
                        : label === 'Plan'
                          ? planPath
                          : label === 'Goal'
                            ? '/goal'
                            : label === 'Board'
                              ? '/board'
                              : label === 'AI Brief'
                                ? '/brief'
                                : '/budget'
                    const Icon =
                      label === 'Today'
                        ? Sun
                        : label === 'Plan'
                          ? CalendarDays
                          : label === 'Goal'
                            ? Target
                            : label === 'Board'
                              ? PanelsTopLeft
                              : label === 'AI Brief'
                                ? Sparkles
                                : Wallet
                    return (
                      <a
                        key={label}
                        href={href}
                        className="nav-key"
                        aria-current={(label === 'Plan' ? inPlan : path === href) ? 'page' : undefined}
                        onClick={(e) => click(e, href)}
                      >
                        <Icon size={22} aria-hidden />
                        <span>{label}</span>
                      </a>
                    )
                  })}
                </nav>
                <button
                  className="pilot-trigger"
                  aria-label="Co-Pilot"
                  aria-keyshortcuts="Control+k Meta+k"
                  onClick={() => show(current)}
                >
                  <NodeMark hidden={pilotOpen} />
                  <b>Co-Pilot</b>
                  <span>
                    {inPlan || path === '/board'
                      ? 'Month planner'
                      : path === '/goal'
                        ? 'Goal gaps'
                        : path === '/budget'
                          ? 'Ask about spending'
                          : 'Daily brief'}
                  </span>
                  <ChevronRight className="pilot-chevron" size={18} aria-hidden />
                  <kbd aria-hidden="true">Ctrl K</kbd>
                </button>
                {handleSettings}
                <div className="rail-foot">
                  <div className="rail-day">
                    <div className="between">
                      <b>{activeYear}</b>
                      <time className="shell-time">
                        {localTime(s.now)} {tzAbbr}
                      </time>
                    </div>
                    <span className="mono">
                      Day {activeDayNumber} / {yearTotalDays}
                    </span>
                    <progress
                      value={activeDayNumber}
                      max={yearTotalDays}
                      aria-label={`Selected day of ${activeYear}`}
                    />
                  </div>
                  <div className="status-row">
                    <ShieldCheck size={19} aria-hidden />
                    {status}
                  </div>
                </div>
              </aside>
              <main tabIndex={-1}>
                <header className="workspace-topbar" aria-label="Workspace actions">
                  <div className="workspace-topbar-title">
                    <span>{routeLabel(path)}</span>
                    <span className="cal-sync-meta" aria-hidden>·</span>
                    <time className="cal-sync-meta">
                      {fullDate(s.today)} · {localTime(s.now)} {tzAbbr}
                    </time>
                  </div>
                  <div className="workspace-topbar-actions">
                    {!workspace.calendar.needsReauth && (
                      <span className="cal-sync-meta">
                        {todayEventsCount} today
                        {workspace.calendar.lastSyncedAt
                          ? ` · ${formatLocalTimeFromIso(workspace.calendar.lastSyncedAt)}`
                          : ''}
                      </span>
                    )}
                    <button
                      type="button"
                      className="cal-sync-btn"
                      disabled={workspace.calendar.loading || workspace.reconnecting}
                      onClick={() => void handleQuickCalendarSync()}
                    >
                      <RefreshCw
                        size={15}
                        className={workspace.calendar.loading || workspace.reconnecting ? 'ns-spin' : ''}
                        aria-hidden
                      />
                      {workspace.calendar.needsReauth
                        ? workspace.reconnecting
                          ? 'Reconnecting…'
                          : 'Reconnect Calendar'
                        : workspace.calendar.loading
                          ? 'Syncing…'
                          : 'Sync Calendar'}
                    </button>
                  </div>
                </header>
                <div className="route" key={path} data-dir={routeDir}>
                  {path === '/board' ? (
                    <Board />
                  ) : path === '/goal' ? (
                    <Goal />
                  ) : path === '/budget' ? (
                    <Budget />
                  ) : path === '/brief' ? (
                    <BriefStudio />
                  ) : inPlan ? (
                    <Plan mode={path === '/plan/year' ? 'year' : 'month'} />
                  ) : (
                    <Today />
                  )}
                </div>
              </main>
              {settings && <Preferences close={() => open(false)} />}
              {modal === 'capture' ? (
                <EditSheet close={close} />
              ) : modal === 'result' ? (
                <ResultEditor onClose={close} />
              ) : modal === 'week' || modal === 'monthReview' ? (
                <ReviewForm
                  p={span(s.date, modal === 'week' ? 'week' : 'month')}
                  date={s.date}
                  close={close}
                />
              ) : modal ? (
                <CommandBar mode={modal} gate={gate} introduce={!introduced} onClose={close} />
              ) : null}
            </div>
          </ImportProvider>
        </PlanProvider>
      </RecallProvider>
    </ToolsContext.Provider>
  )
}
