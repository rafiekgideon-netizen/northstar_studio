'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'

type Launch = 'capture' | 'mrr' | 'expense'
type InstallEvent = Event & {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

type Availability = 'checking' | 'ready' | 'unsupported' | 'onlineOnly' | 'development' | 'different'
type Shell = {
  availability: Availability
  waiting: ServiceWorker | null
  install: InstallEvent | null
  installed: boolean
  demo: boolean
}

const initial: Shell = {
  availability: 'checking',
  waiting: null,
  install: null,
  installed: false,
  demo: false,
}

const statusText: Record<Availability, string> = {
  checking: 'Checking offline app…',
  ready: 'Ready offline',
  different: 'This tab and the offline app have different versions. Finish your edits, then reopen online.',
  unsupported: 'Offline launch unavailable in this browser',
  onlineOnly: 'Offline files are incomplete. Save your edits, then reopen the app while online.',
  development: 'Offline launch is available in production builds',
}

// This bridge carries only public PWA lifecycle events. It never owns session data.
let state = initial
const listeners = new Set<() => void>()
function publish(change: Partial<Shell>) {
  state = { ...state, ...change }
  for (const notify of listeners) notify()
}
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
  }
}
function useShell() {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => initial,
  )
}

function workerAPI(): ServiceWorkerContainer | undefined {
  try {
    return window.isSecureContext ? navigator.serviceWorker : undefined
  } catch {
    return undefined
  }
}

function register() {
  // Provider mounts this bridge only inside an opened personal database.
  publish({ availability: 'checking' })
  let embedded = false
  try {
    embedded = window.self !== window.top
  } catch {
    embedded = true
  }
  if (!import.meta.env.PROD || embedded) {
    publish({ availability: 'development' })
    return
  }
  const api = workerAPI()
  if (!api) {
    publish({ availability: 'unsupported' })
    return
  }

  return watch(api)
}

function watch(api: ServiceWorkerContainer) {
  const events = new AbortController()
  const { signal } = events
  let pending: MessagePort | undefined
  let timeout: number | undefined

  function check(repair = false) {
    pending?.close()
    clearTimeout(timeout)
    const worker = api.controller
    if (!worker || signal.aborted) return
    const expected = document.querySelector('meta[name="northstar-build"]')?.getAttribute('content')
    const channel = new MessageChannel()
    pending = channel.port1
    publish({ availability: 'checking' })
    function finish(availability: Availability) {
      channel.port1.close()
      if (signal.aborted || channel.port1 !== pending) return
      clearTimeout(timeout)
      pending = undefined
      if (worker === api.controller) publish({ availability })
    }
    timeout = window.setTimeout(() => finish('onlineOnly'), repair ? 60000 : 15000)
    channel.port1.onmessage = ({ data }) => {
      if (!expected || data?.build !== expected) finish('different')
      else finish(data?.ready === true ? 'ready' : 'onlineOnly')
    }
    try {
      worker.postMessage(repair ? 'REPAIR_RELEASE' : 'CHECK_RELEASE', [channel.port2])
    } catch {
      finish('onlineOnly')
    }
  }

  const standalone = window.matchMedia('(display-mode: standalone)')
  publish({ installed: standalone.matches })
  window.addEventListener(
    'beforeinstallprompt',
    (event) => {
      event.preventDefault()
      publish({ install: event as InstallEvent })
    },
    { signal },
  )
  window.addEventListener(
    'appinstalled',
    () => {
      publish({ install: null, installed: true })
    },
    { signal },
  )
  api.addEventListener(
    'controllerchange',
    () => {
      publish({ waiting: null })
      check()
    },
    { signal },
  )

  let watching: ServiceWorkerRegistration | undefined
  function observe(reg: ServiceWorkerRegistration) {
    if (signal.aborted) return
    const candidate = reg.installing
    if (candidate) {
      candidate.addEventListener(
        'statechange',
        () => {
          if (candidate.state === 'installed' && api.controller) publish({ waiting: candidate })
          if (candidate.state === 'redundant') {
            if (api.controller) check()
            else publish({ availability: 'onlineOnly' })
          }
        },
        { signal },
      )
    }
    if (reg.waiting && api.controller) publish({ waiting: reg.waiting })
  }

  async function connect() {
    try {
      const registration = await api.register('/sw.js', { scope: '/', updateViaCache: 'none' })
      if (signal.aborted) return
      if (registration !== watching) {
        registration.addEventListener('updatefound', () => observe(registration), { signal })
        watching = registration
      }
      observe(registration)
      if (api.controller) check()
      else if (!registration.active && !registration.installing && !registration.waiting)
        publish({ availability: 'onlineOnly' })
    } catch {
      if (signal.aborted) return
      if (api.controller) check()
      else publish({ availability: 'onlineOnly' })
    }
  }

  void connect()
  window.addEventListener('online', connect, { signal })
  window.addEventListener('northstar-check', () => check(), { signal })
  window.addEventListener('northstar-repair', () => {
    if (api.controller) check(true)
    else {
      publish({ availability: 'checking' })
      void connect()
    }
  }, { signal })
  return () => {
    events.abort()
    publish({ ...initial })
    clearTimeout(timeout)
    pending?.close()
  }
}

export function useLaunchShortcut(open: (action: Launch) => void) {
  useEffect(() => {
    if (location.pathname !== '/' || location.hash || !/^\?launch=(capture|mrr|expense)$/.test(location.search)) return
    const action = new URLSearchParams(window.location.search).get('launch')
    if (action !== 'capture' && action !== 'mrr' && action !== 'expense') return
    // Consume before opening, so remount, Back and refresh cannot repeat it.
    window.history.replaceState(null, '', '/')
    open(action)
  }, [open])
}

function apply(worker: ServiceWorker) {
  // Activation only. Even a clean tab must never reload behind a form.
  worker.postMessage('ACTIVATE_ON_REQUEST')
}

export function ShellStatus() {
  const { availability, install, installed, waiting, demo } = useShell()
  useEffect(() => { window.dispatchEvent(new Event('northstar-check')) }, [])
  async function requestInstall() {
    if (!install) return
    publish({ install: null })
    try {
      await install.prompt()
      const choice = await install.userChoice
      if (choice.outcome === 'accepted') publish({ installed: true })
    } catch {
      // A dismissed or expired browser event falls back to manual instructions.
      publish({ install: null })
    }
  }
  return (
    <section aria-label="App availability" className="grid gap-2 app-availability">
      <p role="status" data-testid="offline-status">
        <strong>{statusText[availability]}</strong>
        {availability === 'ready' && (
          <span>
            {demo
              ? 'Sample changes clear when you reload.'
              : 'App files are on this device. Check sync and photo transfers separately. Reopening a linked planner requires a connection.'}
          </span>
        )}
      </p>
      {availability === 'onlineOnly' && (
        <button type="button" className="btn" onClick={() => window.dispatchEvent(new Event('northstar-repair'))}>
          Retry offline setup
        </button>
      )}
      {waiting && (
        <button type="button" className="btn" onClick={() => apply(waiting)}>
          Use update on next launch
        </button>
      )}
      {!installed &&
        availability !== 'development' &&
        (install ? (
          <button type="button" className="btn" onClick={requestInstall}>
            Install NORTHSTAR 27
          </button>
        ) : (
          <details>
            <summary className="cursor-pointer py-3">How to install</summary>
            <p><strong>Android</strong> · Choose Install app or Add to Home screen in the browser menu, if available.</p>
            <p><strong>Windows</strong> · Look for the install icon in the address bar.</p>
          </details>
        ))}
    </section>
  )
}

export default function Worker({ dirty, demo }: { dirty: boolean; demo: boolean }) {
  const { waiting } = useShell()
  const [dismissed, setDismissed] = useState<ServiceWorker | null>(null)
  useEffect(register, [])
  useEffect(() => publish({ demo }), [demo])
  if (!waiting || waiting === dismissed) return null
  return (
    <aside role="status" className="panel flex flex-wrap items-center gap-3 p-4" aria-label="App update">
      <p className="grow">
        Update ready. {dirty ? 'Sample edits clear on reload.' : 'Finish open drafts before reloading.'} This tab stays open.
      </p>
      <button className="btn" type="button" onClick={() => apply(waiting)}>
        Use update on next launch
      </button>
      <button className="btn" type="button" onClick={() => setDismissed(waiting)}>
        Later
      </button>
    </aside>
  )
}
