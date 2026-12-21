import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
  onSnapshot,
  type Unsubscribe,
} from 'firebase/firestore'
import { db, handleFirestoreError, OperationType } from './firebase'
import type { Records, Session } from '@/session/model'
import type { Row } from '@/types/planner'
import { deviceTimeZone } from '@/ui/format'

export const SYNCED_COLLECTIONS = [
  'entries',
  'occurrences',
  'entryHistory',
  'commitments',
  'dayProtections',
  'focusSessions',
  'reviews',
  'plannerPrompts',
  'clients',
  'agreements',
  'goalResults',
  'monthlyTargets',
  'targetRevisions',
  'boardItems',
  'approvals',
  'budgetMonths',
  'incomePlans',
  'incomeReceipts',
  'budgetCategories',
  'allocations',
  'billRules',
  'bills',
  'expenses',
  'refunds',
  'reserveSnapshots',
  'reserveTransfers',
  'runwayScenarios',
] as const

export type SyncedCollectionKey = (typeof SYNCED_COLLECTIONS)[number]

export interface CloudProfile {
  ownerUid: string
  email?: string
  displayName?: string
  theme: 'dark' | 'light'
  haptics: boolean
  timeZone: string
  capacity: number | null
  syncRevision: number
}

export interface LoadedCloudWorkspace {
  profile: CloudProfile | null
  records: Partial<Records>
  finance: Session['finance'] | null
  layouts: Session['layouts'] | null
  reviewPlans: Session['reviewPlans'] | null
  itemDigests: Map<string, string>
  sectionDigests: Map<string, string>
}

// Firestore rejects `undefined` values anywhere in nested maps/arrays.
function stripUndefined<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((v) => (v === undefined ? null : stripUndefined(v))) as unknown as T
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) out[k] = stripUndefined(v)
  }
  return out as T
}

function stableDigest(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(Date.now())
  }
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_\-:.]/g, '_').slice(0, 96) || 'item'
}

function safeTimeZone(): string {
  const tz = deviceTimeZone().trim().slice(0, 64)
  return tz || 'UTC'
}

export async function ensureUserProfile(
  uid: string,
  meta: { email?: string | null; displayName?: string | null; theme: 'dark' | 'light'; haptics: boolean; capacity: number | null },
): Promise<CloudProfile> {
  const path = `users/${uid}`
  const ref = doc(db, 'users', uid)
  try {
    const snap = await getDoc(ref)
    if (snap.exists()) {
      return snap.data() as CloudProfile
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path)
  }

  const timeZone = safeTimeZone()
  const capacity = meta.capacity ?? null
  const profileData: Record<string, unknown> = {
    ownerUid: uid,
    theme: meta.theme,
    haptics: meta.haptics,
    timeZone,
    capacity,
    syncRevision: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }
  if (meta.email) profileData.email = meta.email.slice(0, 320)
  if (meta.displayName) profileData.displayName = meta.displayName.slice(0, 120)

  try {
    await setDoc(ref, profileData)
    return {
      ownerUid: uid,
      email: meta.email ?? undefined,
      displayName: meta.displayName ?? undefined,
      theme: meta.theme,
      haptics: meta.haptics,
      timeZone,
      capacity,
      syncRevision: 0,
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path)
  }
}

export async function saveUserPreferences(
  uid: string,
  prefs: { theme: 'dark' | 'light'; haptics: boolean; capacity: number | null },
): Promise<void> {
  const path = `users/${uid}`
  const ref = doc(db, 'users', uid)
  const timeZone = safeTimeZone()
  const capacity = prefs.capacity ?? null
  try {
    const snap = await getDoc(ref)
    if (snap.exists()) {
      await setDoc(
        ref,
        {
          theme: prefs.theme,
          haptics: prefs.haptics,
          timeZone,
          capacity,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      )
    } else {
      await setDoc(ref, {
        ownerUid: uid,
        theme: prefs.theme,
        haptics: prefs.haptics,
        timeZone,
        capacity,
        syncRevision: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path)
  }
}

export async function loadCloudWorkspace(uid: string): Promise<LoadedCloudWorkspace> {
  const itemDigests = new Map<string, string>()
  const sectionDigests = new Map<string, string>()
  const records: Record<string, unknown[]> = {}
  let finance: Session['finance'] | null = null
  let layouts: Session['layouts'] | null = null
  let reviewPlans: Session['reviewPlans'] | null = null
  let profile: CloudProfile | null = null

  try {
    const profileSnap = await getDoc(doc(db, 'users', uid))
    if (profileSnap.exists()) {
      profile = profileSnap.data() as CloudProfile
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${uid}`)
  }

  try {
    const itemsQuery = query(
      collection(db, 'users', uid, 'items'),
      where('ownerUid', '==', uid),
      limit(1000),
    )
    const snap = await getDocs(itemsQuery)
    for (const d of snap.docs) {
      const data = d.data() as {
        collectionKey?: string
        itemId?: string
        payload?: Record<string, unknown>
        deleted?: boolean
      }
      if (!data.collectionKey || !data.payload) continue
      const key = data.collectionKey
      const cleanPayload = stripUndefined(data.payload)
      itemDigests.set(d.id, stableDigest({ payload: cleanPayload, deleted: Boolean(data.deleted) }))
      if (!records[key]) records[key] = []
      records[key].push(cleanPayload)
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${uid}/items`)
  }

  try {
    const secQuery = query(
      collection(db, 'users', uid, 'sections'),
      where('ownerUid', '==', uid),
      limit(10),
    )
    const snap = await getDocs(secQuery)
    for (const d of snap.docs) {
      const data = d.data() as { sectionKey?: string; payload?: Record<string, unknown> }
      if (!data.sectionKey || !data.payload) continue
      sectionDigests.set(data.sectionKey, stableDigest(data.payload))
      if (data.sectionKey === 'finance') finance = data.payload as unknown as Session['finance']
      if (data.sectionKey === 'layouts') layouts = data.payload as unknown as Session['layouts']
      if (data.sectionKey === 'reviewPlans') reviewPlans = data.payload as unknown as Session['reviewPlans']
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${uid}/sections`)
  }

  return {
    profile,
    records: records as Partial<Records>,
    finance,
    layouts,
    reviewPlans,
    itemDigests,
    sectionDigests,
  }
}

export async function pushCloudChanges(
  uid: string,
  session: Session,
  prevItemDigests: Map<string, string>,
  prevSectionDigests: Map<string, string>,
  nextSyncRevision: number,
): Promise<{ written: number; itemDigests: Map<string, string>; sectionDigests: Map<string, string> }> {
  const nextItemDigests = new Map(prevItemDigests)
  const nextSectionDigests = new Map(prevSectionDigests)
  const ops: Array<{ type: 'item' | 'section'; id: string; data: Record<string, unknown> }> = []

  const dataRecord = session.data as unknown as Record<string, Row[]>
  for (const collectionKey of SYNCED_COLLECTIONS) {
    const rows = dataRecord[collectionKey]
    if (!Array.isArray(rows)) continue
    for (const item of rows) {
      if (!item || typeof item.id !== 'string') continue
      // Normalize ownerUid inside synced payload so cross-device rehydration matches current user.
      const itemId = sanitizeId(item.id)
      const docId = `${collectionKey}__${itemId}`
      if (docId.length > 128) continue
      const payload = stripUndefined({ ...item, ownerId: uid })
      const deleted = Boolean(item.deletedAt)
      const digest = stableDigest({ payload, deleted })
      if (prevItemDigests.get(docId) === digest) continue
      nextItemDigests.set(docId, digest)
      ops.push({
        type: 'item',
        id: docId,
        data: {
          ownerUid: uid,
          collectionKey,
          itemId,
          payload,
          deleted,
          revision: typeof item.revision === 'number' ? item.revision : 1,
          updatedAt: serverTimestamp(),
        },
      })
    }
  }

  const sections: Array<{ key: 'finance' | 'layouts' | 'reviewPlans'; value: Record<string, unknown> }> = [
    { key: 'finance', value: stripUndefined(session.finance as unknown as Record<string, unknown>) },
    { key: 'layouts', value: stripUndefined(session.layouts as unknown as Record<string, unknown>) },
    { key: 'reviewPlans', value: stripUndefined(session.reviewPlans as unknown as Record<string, unknown>) },
  ]
  for (const sec of sections) {
    const keyCount = Object.keys(sec.value).length
    if (keyCount > 400) continue
    const digest = stableDigest(sec.value)
    if (prevSectionDigests.get(sec.key) === digest) continue
    nextSectionDigests.set(sec.key, digest)
    ops.push({
      type: 'section',
      id: sec.key,
      data: {
        ownerUid: uid,
        sectionKey: sec.key,
        payload: sec.value,
        revision: session.revision,
        updatedAt: serverTimestamp(),
      },
    })
  }

  if (!ops.length) {
    return { written: 0, itemDigests: nextItemDigests, sectionDigests: nextSectionDigests }
  }

  // Batch up to 400 writes per Firestore batch commit.
  try {
    for (let i = 0; i < ops.length; i += 400) {
      const slice = ops.slice(i, i + 400)
      const batch = writeBatch(db)
      for (const op of slice) {
        if (op.type === 'item') {
          batch.set(doc(db, 'users', uid, 'items', op.id), op.data)
        } else {
          batch.set(doc(db, 'users', uid, 'sections', op.id), op.data)
        }
      }
      if (i + 400 >= ops.length) {
        batch.update(doc(db, 'users', uid), {
          syncRevision: nextSyncRevision,
          timeZone: safeTimeZone(),
          capacity: session.capacity ?? null,
          updatedAt: serverTimestamp(),
        })
      }
      await batch.commit()
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}`)
  }

  return { written: ops.length, itemDigests: nextItemDigests, sectionDigests: nextSectionDigests }
}

export function subscribeProfileRevision(
  uid: string,
  onRevision: (profile: CloudProfile) => void,
): Unsubscribe {
  const path = `users/${uid}`
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => {
      if (!snap.exists()) return
      onRevision(snap.data() as CloudProfile)
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path)
      } catch {
        // Structured error already logged by handleFirestoreError; avoid uncaught snapshot exception.
      }
    },
  )
}
