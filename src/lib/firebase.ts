import { initializeApp, getApps } from 'firebase/app'
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  type User,
} from 'firebase/auth'
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore'
import firebaseConfig from '../../firebase-applet-config.json'

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig)

export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId)
export const auth = getAuth(app)

export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.events.readonly',
] as const

const provider = new GoogleAuthProvider()
for (const scope of WORKSPACE_SCOPES) {
  provider.addScope(scope)
}
provider.setCustomParameters({ prompt: 'select_account' })

// In-memory only: OAuth access token is never persisted to localStorage or sessionStorage.
let isSigningIn = false
let cachedAccessToken: string | null = null
let tokenListeners = new Set<(token: string | null) => void>()

function emitToken(token: string | null) {
  for (const listener of tokenListeners) listener(token)
}

export function subscribeAccessToken(listener: (token: string | null) => void): () => void {
  tokenListeners.add(listener)
  return () => {
    tokenListeners.delete(listener)
  }
}

export function initAuth(
  onAuthSuccess?: (user: User, token: string | null) => void,
  onAuthFailure?: () => void,
) {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken)
      } else if (!isSigningIn) {
        cachedAccessToken = null
        emitToken(null)
        onAuthFailure?.()
      }
    } else {
      cachedAccessToken = null
      emitToken(null)
      if (!isSigningIn) onAuthFailure?.()
    }
  })
}

export async function googleSignIn(): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningIn = true
    const result = await signInWithPopup(auth, provider)
    const credential = GoogleAuthProvider.credentialFromResult(result)
    if (!credential?.accessToken) {
      throw new Error('Could not obtain Google Workspace access token. Please try signing in again.')
    }
    cachedAccessToken = credential.accessToken
    emitToken(cachedAccessToken)
    return { user: result.user, accessToken: cachedAccessToken }
  } finally {
    isSigningIn = false
  }
}

export async function refreshWorkspaceAccessToken(): Promise<string> {
  const result = await googleSignIn()
  return result.accessToken
}

export function getAccessToken(): string | null {
  return cachedAccessToken
}

export function clearAccessToken(): void {
  cachedAccessToken = null
  emitToken(null)
}

export async function logout(): Promise<void> {
  cachedAccessToken = null
  emitToken(null)
  await auth.signOut()
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'))
    return true
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Firestore appears offline. Please check Firebase configuration.')
      return false
    }
    // Permission denied on nonexistent test doc proves live connectivity.
    return true
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string
  operationType: OperationType
  path: string | null
  authInfo: {
    userId?: string | null
    email?: string | null
    emailVerified?: boolean | null
    isAnonymous?: boolean | null
    tenantId?: string | null
    providerInfo?: {
      providerId?: string | null
      email?: string | null
    }[]
  }
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo))
  throw new Error(JSON.stringify(errInfo))
}
