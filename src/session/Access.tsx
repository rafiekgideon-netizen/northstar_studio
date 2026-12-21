'use client'
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import type { User } from 'firebase/auth'
import { CalendarDays, Cloud, Mail } from 'lucide-react'
import { Wordmark } from '@/ui/PillarIcon'
import { googleSignIn, initAuth, logout, testConnection } from '@/lib/firebase'
import { LiveWorkspaceProvider } from '@/lib/WorkspaceContext'
import {
  ensureUserProfile,
  loadCloudWorkspace,
  type LoadedCloudWorkspace,
} from '@/lib/cloud-sync'
import { openDurable, type DurableRepository } from './durable'
import { cleanupTemporaryDatabases } from '@/features/recovery/temporary'
import { deviceTimeZone, localTime, timeZoneLabel } from '@/ui/format'
import { describeAuthError } from './access-errors'

export type AccountInfo = {
  uid: string
  email: string
  displayName: string
  photoURL: string
}

export type AccessActions = {
  account: AccountInfo | null
  cloudInitial: LoadedCloudWorkspace | null
  connect: () => void
  signOut: () => void
}

function GoogleMark() {
  return (
    <svg
      version="1.1"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      width="20"
      height="20"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
      <path fill="none" d="M0 0h48v48H0z" />
    </svg>
  )
}

function LiveClockLine() {
  const [now, setNow] = useState(() => new Date().toISOString())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date().toISOString()), 1000)
    return () => clearInterval(id)
  }, [])
  return (
    <span className="mono auth-clock">
      {new Date(now).toLocaleDateString(undefined, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: deviceTimeZone(),
      })}{' '}
      · {localTime(now)} {timeZoneLabel(now)}
    </span>
  )
}

export function Access({
  children,
  content: Content,
}: {
  children: ReactNode
  content: ComponentType<{ personal: DurableRepository; actions: AccessActions; children: ReactNode }>
}) {
  const [isCheckingAuth, setIsCheckingAuth] = useState(true)
  const [needsAuth, setNeedsAuth] = useState(true)
  const [isLoggingIn, setIsLoggingIn] = useState(false)
  const [isHydrating, setIsHydrating] = useState(false)
  const [authNotice, setAuthNotice] = useState<string | null>(null)
  const [user, setUser] = useState<User | null>(null)
  const [accessToken, setAccessToken] = useState<string | null>(null)
  const [repo, setRepo] = useState<DurableRepository | null>(null)
  const [cloudInitial, setCloudInitial] = useState<LoadedCloudWorkspace | null>(null)
  const currentRepo = useRef<DurableRepository | null>(null)
  const hydratingUid = useRef<string | null>(null)

  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light'
      ? 'light'
      : 'dark',
  )

  useEffect(() => {
    if (typeof document === 'undefined') return
    const syncTheme = () => {
      setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')
    }
    syncTheme()
    const observer = new MutationObserver(syncTheme)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    void testConnection()
    void cleanupTemporaryDatabases()
    const unsubscribe = initAuth(
      (signedInUser, token) => {
        setUser(signedInUser)
        setAccessToken(token)
        setNeedsAuth(false)
        setIsCheckingAuth(false)
      },
      () => {
        currentRepo.current?.close()
        currentRepo.current = null
        hydratingUid.current = null
        setRepo(null)
        setCloudInitial(null)
        setUser(null)
        setAccessToken(null)
        setNeedsAuth(true)
        setIsCheckingAuth(false)
      },
    )
    return () => {
      unsubscribe()
      currentRepo.current?.close()
    }
  }, [])

  useEffect(() => {
    if (needsAuth || !user) return
    if (hydratingUid.current === user.uid && repo) return
    let active = true
    hydratingUid.current = user.uid
    setIsHydrating(true)
    setAuthNotice(null)

    async function hydrate(signedInUser: User) {
      try {
        const localRepo = await openDurable(undefined, false)
        await ensureUserProfile(signedInUser.uid, {
          email: signedInUser.email,
          displayName: signedInUser.displayName,
          theme: localRepo.preferences.theme,
          haptics: localRepo.preferences.haptics,
          capacity: localRepo.getSnapshot().capacity,
        })
        const loaded = await loadCloudWorkspace(signedInUser.uid)
        if (!active) {
          localRepo.close()
          return
        }
        currentRepo.current?.close()
        currentRepo.current = localRepo
        setCloudInitial(loaded)
        setRepo(localRepo)
      } catch (err) {
        if (!active) return
        console.error('Workspace hydration failed:', err)
        // Still let the user into their local cache if cloud read fails transiently.
        try {
          const fallbackRepo = await openDurable(undefined, false)
          if (!active) {
            fallbackRepo.close()
            return
          }
          currentRepo.current?.close()
          currentRepo.current = fallbackRepo
          setCloudInitial(null)
          setRepo(fallbackRepo)
        } catch {
          setAuthNotice('Unable to open planner storage. Allow site storage and try again.')
        }
      } finally {
        if (active) setIsHydrating(false)
      }
    }

    void hydrate(user)
    return () => {
      active = false
    }
  }, [needsAuth, user]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleLogin = async () => {
    setIsLoggingIn(true)
    setAuthNotice(null)
    try {
      const result = await googleSignIn()
      setUser(result.user)
      setAccessToken(result.accessToken)
      setNeedsAuth(false)
      setIsCheckingAuth(false)
    } catch (err) {
      console.error('Google sign-in failed:', err)
      setAuthNotice(describeAuthError(err))
    } finally {
      setIsLoggingIn(false)
    }
  }

  const handleSignOut = async () => {
    hydratingUid.current = null
    currentRepo.current?.close()
    currentRepo.current = null
    setRepo(null)
    setCloudInitial(null)
    setAccessToken(null)
    setUser(null)
    setNeedsAuth(true)
    setAuthNotice(null)
    await logout()
  }

  const handleConnect = () => {
    void handleLogin()
  }

  if (isCheckingAuth || (!needsAuth && (isHydrating || !repo))) {
    return (
      <main className="auth-shell">
        <div className="auth-card auth-loading">
          <Wordmark theme={theme} />
          <div className="auth-skeleton-block" aria-hidden="true" />
          <p className="muted" role="status">
            {isCheckingAuth ? 'Checking Google session…' : 'Syncing your planner…'}
          </p>
        </div>
      </main>
    )
  }

  if (needsAuth || !user || !repo) {
    return (
      <main className="auth-shell">
        <section className="auth-card stack" aria-label="Sign in to NORTHSTAR 27">
          <div className="auth-head">
            <Wordmark theme={theme} />
            <LiveClockLine />
          </div>
          <div className="stack">
            <h1>Your live day, synced.</h1>
            <p className="auth-lead">
              Sign in with Google to bring your real inbox, calendar schedule, recurring revenue goals, and
              NODE daily briefs together across every device.
            </p>
          </div>
          <ul className="auth-features">
            <li>
              <Mail size={18} aria-hidden />
              <div>
                <strong>Gmail highlights (read-only)</strong>
                <span>Recent messages and unread priorities inside Today and NODE.</span>
              </div>
            </li>
            <li>
              <CalendarDays size={18} aria-hidden />
              <div>
                <strong>Google Calendar schedule (read-only)</strong>
                <span>Upcoming events converted automatically to your local timezone.</span>
              </div>
            </li>
            <li>
              <Cloud size={18} aria-hidden />
              <div>
                <strong>Cross-device cloud sync</strong>
                <span>Tasks, goals, budget, and preferences saved privately to your account.</span>
              </div>
            </li>
          </ul>
          {authNotice && (
            <p role="alert" className="account-notice">
              {authNotice}
            </p>
          )}
          <button
            type="button"
            className="gsi-material-button"
            disabled={isLoggingIn}
            onClick={() => void handleLogin()}
          >
            <div className="gsi-material-button-state" />
            <div className="gsi-material-button-content-wrapper">
              <div className="gsi-material-button-icon">
                <GoogleMark />
              </div>
              <span className="gsi-material-button-contents">
                {isLoggingIn ? 'Connecting…' : 'Sign in with Google'}
              </span>
            </div>
          </button>
          <p className="auth-footnote muted">
            Read-only access to Gmail and Google Calendar. NORTHSTAR 27 never sends emails or alters events.
          </p>
        </section>
      </main>
    )
  }

  const account: AccountInfo = {
    uid: user.uid,
    email: user.email || '',
    displayName: user.displayName || user.email || 'Google account',
    photoURL: user.photoURL || '',
  }

  return (
    <LiveWorkspaceProvider initialToken={accessToken}>
      <Content
        personal={repo}
        actions={{
          account,
          cloudInitial,
          connect: handleConnect,
          signOut: () => void handleSignOut(),
        }}
      >
        {children}
      </Content>
    </LiveWorkspaceProvider>
  )
}
