import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore'
import { db } from './firebase'

export type AIBriefTone = 'crisp' | 'coaching' | 'executive'
export type AIBriefDepth = 'fast' | 'balanced'

export interface AIBriefSections {
  overdue: boolean
  calendar: boolean
  inbox: boolean
  revenue: boolean
  budget: boolean
}

export interface SavedBriefEntry {
  id: string
  createdAt: string
  dateKey: string
  latencyMs: number
  model: string
  tone: AIBriefTone
  headline: string
  overdueSummary: string
  meetingsSummary: string
  inboxSummary: string
  revenueSummary: string
  budgetSummary?: string
  nextSteps: string[]
  grounding: {
    overdueCount: number
    calendarCount: number
    gmailCount: number
  }
}

export interface AIConfig {
  tone: AIBriefTone
  depth: AIBriefDepth
  includeSections: AIBriefSections
  customFocus: string
  history: SavedBriefEntry[]
}

export const DEFAULT_AI_CONFIG: AIConfig = {
  tone: 'crisp',
  depth: 'fast',
  includeSections: {
    overdue: true,
    calendar: true,
    inbox: true,
    revenue: true,
    budget: true,
  },
  customFocus: '',
  history: [],
}

function cacheKey(uid: string) {
  return `northstar_ai_config_${uid}`
}

export function normalizeAIConfig(raw: unknown): AIConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_AI_CONFIG
  const obj = raw as Record<string, unknown>
  const tone: AIBriefTone =
    obj.tone === 'coaching' || obj.tone === 'executive' ? obj.tone : 'crisp'
  const depth: AIBriefDepth = obj.depth === 'balanced' ? 'balanced' : 'fast'
  const sec = (obj.includeSections && typeof obj.includeSections === 'object'
    ? obj.includeSections
    : {}) as Record<string, unknown>
  const customFocus = typeof obj.customFocus === 'string' ? obj.customFocus.slice(0, 300) : ''
  const history = Array.isArray(obj.history)
    ? obj.history
        .filter((item): item is SavedBriefEntry => Boolean(item && typeof item === 'object' && typeof (item as SavedBriefEntry).id === 'string'))
        .slice(0, 10)
    : []
  return {
    tone,
    depth,
    includeSections: {
      overdue: sec.overdue !== false,
      calendar: sec.calendar !== false,
      inbox: sec.inbox !== false,
      revenue: sec.revenue !== false,
      budget: sec.budget !== false,
    },
    customFocus,
    history,
  }
}

export function readCachedAIConfig(uid: string | null): AIConfig {
  if (!uid || typeof window === 'undefined') return DEFAULT_AI_CONFIG
  try {
    const raw = window.localStorage.getItem(cacheKey(uid))
    if (!raw) return DEFAULT_AI_CONFIG
    return normalizeAIConfig(JSON.parse(raw))
  } catch {
    return DEFAULT_AI_CONFIG
  }
}

export async function loadAIConfigFromCloud(uid: string): Promise<AIConfig> {
  try {
    const ref = doc(db, 'users', uid, 'sections', 'aiConfig')
    const snap = await getDoc(ref)
    if (!snap.exists()) return readCachedAIConfig(uid)
    const data = snap.data() as { payload?: unknown }
    const normalized = normalizeAIConfig(data?.payload)
    try {
      window.localStorage.setItem(cacheKey(uid), JSON.stringify(normalized))
    } catch {
      // ignore quota error
    }
    return normalized
  } catch {
    return readCachedAIConfig(uid)
  }
}

export async function saveAIConfigToCloud(uid: string, config: AIConfig): Promise<void> {
  const safe: AIConfig = {
    ...config,
    customFocus: config.customFocus.slice(0, 300),
    history: config.history.slice(0, 10),
  }
  try {
    window.localStorage.setItem(cacheKey(uid), JSON.stringify(safe))
  } catch {
    // ignore quota error
  }
  const ref = doc(db, 'users', uid, 'sections', 'aiConfig')
  await setDoc(ref, {
    ownerUid: uid,
    sectionKey: 'aiConfig',
    payload: safe,
    revision: Date.now(),
    updatedAt: serverTimestamp(),
  })
}
