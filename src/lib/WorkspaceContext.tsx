import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  fetchCalendarEvents,
  fetchGmailMessages,
  WorkspaceAuthError,
  type LiveCalendarEvent,
  type LiveGmailMessage,
} from './workspace'
import { deviceTimeZone } from '@/ui/format'
import { clearAccessToken, refreshWorkspaceAccessToken, subscribeAccessToken } from './firebase'

export interface WorkspaceServiceState<T> {
  items: T[]
  loading: boolean
  error: string | null
  needsReauth: boolean
  lastSyncedAt: string | null
  refresh: () => Promise<void>
}

export interface LiveWorkspaceValue {
  calendar: WorkspaceServiceState<LiveCalendarEvent>
  gmail: WorkspaceServiceState<LiveGmailMessage>
  unreadOnly: boolean
  setUnreadOnly: (value: boolean) => void
  reconnect: () => Promise<void>
  reconnecting: boolean
  connected: boolean
  refreshAll: () => Promise<void>
}

const WorkspaceContext = createContext<LiveWorkspaceValue | null>(null)

export function useLiveWorkspace(): LiveWorkspaceValue {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) throw new Error('useLiveWorkspace must be used inside LiveWorkspaceProvider')
  return ctx
}

export function LiveWorkspaceProvider({
  initialToken,
  children,
}: {
  initialToken: string | null
  children: ReactNode
}) {
  const [token, setToken] = useState<string | null>(initialToken)
  const [reconnecting, setReconnecting] = useState(false)
  const [unreadOnly, setUnreadOnly] = useState(false)

  const [calItems, setCalItems] = useState<LiveCalendarEvent[]>([])
  const [calLoading, setCalLoading] = useState(Boolean(initialToken))
  const [calError, setCalError] = useState<string | null>(null)
  const [calNeedsReauth, setCalNeedsReauth] = useState(!initialToken)
  const [calSyncedAt, setCalSyncedAt] = useState<string | null>(null)

  const [mailItems, setMailItems] = useState<LiveGmailMessage[]>([])
  const [mailLoading, setMailLoading] = useState(Boolean(initialToken))
  const [mailError, setMailError] = useState<string | null>(null)
  const [mailNeedsReauth, setMailNeedsReauth] = useState(!initialToken)
  const [mailSyncedAt, setMailSyncedAt] = useState<string | null>(null)

  const calAbort = useRef<AbortController | null>(null)
  const mailAbort = useRef<AbortController | null>(null)

  useEffect(() => {
    setToken(initialToken)
  }, [initialToken])

  useEffect(() => {
    return subscribeAccessToken((next) => {
      setToken(next)
      if (!next) {
        setCalItems([])
        setMailItems([])
        setCalNeedsReauth(true)
        setMailNeedsReauth(true)
      }
    })
  }, [])

  const loadCalendar = useCallback(
    async (activeToken?: string | null) => {
      const useToken = activeToken ?? token
      if (!useToken) {
        setCalLoading(false)
        setCalNeedsReauth(true)
        return
      }
      calAbort.current?.abort()
      const controller = new AbortController()
      calAbort.current = controller
      setCalLoading(true)
      setCalError(null)
      setCalNeedsReauth(false)
      try {
        const now = new Date()
        const start = new Date(now)
        start.setDate(now.getDate() - 1)
        start.setHours(0, 0, 0, 0)
        const end = new Date(now)
        end.setDate(now.getDate() + 14)
        end.setHours(23, 59, 59, 999)
        const events = await fetchCalendarEvents(
          useToken,
          start.toISOString(),
          end.toISOString(),
          deviceTimeZone(),
          controller.signal,
        )
        if (controller.signal.aborted) return
        setCalItems(events)
        setCalSyncedAt(new Date().toISOString())
      } catch (err) {
        if (controller.signal.aborted) return
        if (err instanceof WorkspaceAuthError) {
          clearAccessToken()
          setCalNeedsReauth(true)
          setCalError(err.message)
        } else {
          setCalError(err instanceof Error ? err.message : 'Unable to load Google Calendar.')
        }
      } finally {
        if (!controller.signal.aborted) setCalLoading(false)
      }
    },
    [token],
  )

  const loadGmail = useCallback(
    async (activeToken?: string | null, unreadFlag?: boolean) => {
      const useToken = activeToken ?? token
      if (!useToken) {
        setMailLoading(false)
        setMailNeedsReauth(true)
        return
      }
      mailAbort.current?.abort()
      const controller = new AbortController()
      mailAbort.current = controller
      setMailLoading(true)
      setMailError(null)
      setMailNeedsReauth(false)
      try {
        const messages = await fetchGmailMessages(useToken, {
          maxResults: 15,
          unreadOnly: unreadFlag ?? unreadOnly,
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        setMailItems(messages)
        setMailSyncedAt(new Date().toISOString())
      } catch (err) {
        if (controller.signal.aborted) return
        if (err instanceof WorkspaceAuthError) {
          clearAccessToken()
          setMailNeedsReauth(true)
          setMailError(err.message)
        } else {
          setMailError(err instanceof Error ? err.message : 'Unable to load Gmail inbox.')
        }
      } finally {
        if (!controller.signal.aborted) setMailLoading(false)
      }
    },
    [token, unreadOnly],
  )

  const refreshAll = useCallback(async () => {
    await Promise.all([loadCalendar(), loadGmail()])
  }, [loadCalendar, loadGmail])

  const reconnect = useCallback(async () => {
    setReconnecting(true)
    try {
      const nextToken = await refreshWorkspaceAccessToken()
      setToken(nextToken)
      await Promise.all([loadCalendar(nextToken), loadGmail(nextToken, unreadOnly)])
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Reconnect was cancelled. Please try again.'
      setCalError(msg)
      setMailError(msg)
    } finally {
      setReconnecting(false)
    }
  }, [loadCalendar, loadGmail, unreadOnly])

  useEffect(() => {
    if (!token) return
    void loadCalendar(token)
  }, [token, loadCalendar])

  useEffect(() => {
    if (!token) return
    void loadGmail(token, unreadOnly)
  }, [token, unreadOnly, loadGmail])

  useEffect(() => {
    return () => {
      calAbort.current?.abort()
      mailAbort.current?.abort()
    }
  }, [])

  return (
    <WorkspaceContext.Provider
      value={{
        calendar: {
          items: calItems,
          loading: calLoading,
          error: calError,
          needsReauth: calNeedsReauth,
          lastSyncedAt: calSyncedAt,
          refresh: () => loadCalendar(),
        },
        gmail: {
          items: mailItems,
          loading: mailLoading,
          error: mailError,
          needsReauth: mailNeedsReauth,
          lastSyncedAt: mailSyncedAt,
          refresh: () => loadGmail(),
        },
        unreadOnly,
        setUnreadOnly,
        reconnect,
        reconnecting,
        connected: Boolean(token) && !calNeedsReauth && !mailNeedsReauth,
        refreshAll,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  )
}
