import { useSyncExternalStore } from 'react'

export type Route = '/' | '/goal' | '/plan' | '/plan/month' | '/plan/year' | '/budget' | '/board' | '/brief'

const NAV_EVENT = 'northstar:navigate'
let patched = false
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function normalizePath(pathname: string): string {
  if (['/goal/', '/plan/', '/plan/month/', '/plan/year/', '/budget/', '/board/', '/brief/'].includes(pathname)) {
    return pathname.slice(0, -1)
  }
  return pathname || '/'
}

function ensureHistoryPatched() {
  if (patched || typeof window === 'undefined') return
  patched = true
  const rawPush = history.pushState.bind(history)
  const rawReplace = history.replaceState.bind(history)
  history.pushState = function (...args: Parameters<History['pushState']>) {
    rawPush(...args)
    window.dispatchEvent(new Event(NAV_EVENT))
  }
  history.replaceState = function (...args: Parameters<History['replaceState']>) {
    rawReplace(...args)
    window.dispatchEvent(new Event(NAV_EVENT))
  }
  window.addEventListener('popstate', emit)
  window.addEventListener(NAV_EVENT, emit)
}

function subscribe(listener: () => void) {
  ensureHistoryPatched()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function usePathname(): string {
  return useSyncExternalStore(
    subscribe,
    () => normalizePath(window.location.pathname),
    () => '/',
  )
}

let retiring = false
let callbacks: (() => void)[] = []

export function retireLayer() {
  if (retiring || !history.state?.layer) return
  retiring = true
  function finished() {
    window.removeEventListener('popstate', finished)
    clearTimeout(id)
    queueMicrotask(() => {
      retiring = false
      const work = callbacks
      callbacks = []
      work.forEach((run) => run())
    })
  }
  const id = window.setTimeout(finished, 600)
  window.addEventListener('popstate', finished)
  history.back()
}

export function layerRetiring() {
  return retiring
}

export function afterLayer(run: () => void) {
  if (retiring) callbacks.push(run)
  else if (history.state?.layer && document.querySelector('dialog[open]')) {
    window.setTimeout(() => {
      if (retiring) callbacks.push(run)
      else run()
    }, 0)
  } else run()
}

export function navigate(path: Route) {
  afterLayer(() => {
    if (window.location.pathname !== path) {
      ensureHistoryPatched()
      history.pushState(null, '', path)
    }
  })
}
