import type { Session } from '@/session/model'
import { clock, money, prettyDate, deviceTimeZone } from '@/ui/format'
import { activeProtection, dayEntries, fields } from '../today/calendar'
import { gaps, target } from './planning'

export type LocalAnswer = {
  text: string
  cue: 'SUGGEST' | 'READY' | 'ERROR' | 'CLARIFY'
  action?: 'result' | 'ledger'
}

/** Narrow read-only intents. Leave commands, merchant names and financial filters to their parsers. */
function intent(text: string) {
  const q = text.trim().toLowerCase()
  if (
    /^(?:add|move|schedule|log|spend|spent|reallocate|transfer)\b/.test(q) ||
    /\b(?:spent|spend|spending|shopping) at\b/.test(q)
  )
    return null
  if (/\b(?:live ai|live model|previous session|remember my|remember this|what do you remember)\b/.test(q))
    return 'privacy'
  if (
    /^(?:did|has|was|is|have|can you confirm)\b/.test(q) &&
    /\b(?:expense|transaction|purchase)\b/.test(q) &&
    /\b(?:post(?:ed)?|save[ds]?|record(?:ed)?|go through|gone through)\b/.test(q)
  )
    return 'receipt'
  if (
    /\b(?:client|revenue|mrr|agreement)\b/.test(q) &&
    /\b(?:count|credit|signed|send|message|unpaid)\b/.test(q)
  )
    return 'result'
  if (/\bcall\b/.test(q) && /\b(?:fit|time for|room for)\b/.test(q)) return 'call'
  if (
    /\b(?:targets?|goal gaps?|annual goal)\b/.test(q) &&
    /\b(?:reach|left|gaps?|close|remaining|progress|need)\b/.test(q) &&
    !/\b(?:spent|spend|budget|bills?|groceries|salary)\b/.test(q)
  )
    return 'goals'
  return null
}

export function canAnswer(text: string) {
  return intent(text) !== null
}

function callWindow(s: Session, text: string): LocalAnswer {
  const day = prettyDate(s.date)
  const lengths = [...text.matchAll(/(?:^|\s)(\d{1,4})[\s‑–-]*(?:mins?|minutes?)\b/gi)]
  const minutes = Number(lengths[0]?.[1])
  if (!minutes || minutes > 1440 || lengths.length !== 1 || /\b(?:hours?|hrs?)\b/i.test(text))
    return {
      cue: 'CLARIFY',
      text: 'How many whole minutes would the call take? Include the length in your question.',
    }
  if (s.phase === 'review' || s.date < s.today || activeProtection(s))
    return { cue: 'READY', text: `${day} is closed or protected. Choose another day in Plan.` }
  if (
    /\b(?:tomorrow|yesterday|next week|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i.test(text) ||
    (/\btoday\b/i.test(text) && s.date !== s.today)
  )
    return {
      cue: 'CLARIFY',
      text: 'Which day should I check? Choose it in Plan and ask about the selected day.',
    }
  if (/\d+:\d+|\d\s*(?:am|pm)\b|\bafter dinner\b/i.test(text))
    return {
      cue: 'READY',
      text: 'I can check the gap after the last LAIS task. For a specific time, check the day in Plan.',
    }

  // The daily brief tracks agency tasks. Check the gap against *all* busy commitments.
  const blocks = dayEntries(s).flatMap((o) => {
    const t = o.timing
    if (o.ownerId !== s.ownerId || t.kind === 'undated') return []
    const f = fields(s, o)
    return [
      {
        start: t.kind === 'timed' && t.startDate === s.date ? t.startMinute : 0,
        end: t.kind === 'timed' && t.endDate === s.date ? t.endMinute : 1440,
        task: t.kind === 'timed' && f.action !== null,
        busy: f.busy,
        dinner: f.pillar === 'family' && /\bdinner\b/i.test(f.title),
      },
    ]
  })
  const start = blocks.reduce((end, b) => (b.task ? Math.max(end, b.end) : end), -1)
  if (start < 0) return { cue: 'READY', text: `There’s no timed LAIS task on ${day}. Check the day in Plan.` }
  if (s.date === s.today && Date.parse(s.now) > Date.parse(s.date + 'T00:00:00+02:00') + start * 60000)
    return {
      cue: 'READY',
      text: 'The end of the last LAIS task has passed. Check the remaining time in Plan.',
    }

  const next = blocks.filter((b) => b.busy && b.end > start).sort((a, b) => a.start - b.start)[0]
  const limit = next?.start ?? 1440
  const end = start + minutes
  if (end > limit)
    return {
      cue: 'READY',
      text: `A ${minutes}-minute call won’t fit immediately after the last LAIS task on ${day}. Check another slot in Plan.`,
    }
  if (/\bdinner\b/i.test(text) && !blocks.some((b) => b.dinner && b.start >= end))
    return {
      cue: 'READY',
      text: `I can’t verify a dinner time after the call on ${day}. Check your calendar first.`,
    }
  const spare = limit - end
  const boundary = next
    ? (next.dinner ? 'dinner' : 'the next commitment') + ' at ' + clock(limit)
    : 'midnight'
  return {
    cue: 'SUGGEST',
    text: `After the last LAIS task on ${day}, a call from ${clock(start)} to ${clock(end)} would leave ${spare} minute${spare === 1 ? '' : 's'} before ${boundary}. Nothing booked.`,
  }
}

function goalGaps(s: Session): LocalAnswer {
  if (s.phase === 'preview')
    return { cue: 'READY', text: 'The 2027 plan is open for preview. Paid results start in January.' }
  const { actual, t, mrr, clients } = gaps(s)
  const annual = target(s, '2027-12')
  const count = (n: number) => `${n} client${n === 1 ? '' : 's'}`
  const month = new Date(t.month + '-01T12:00:00Z').toLocaleDateString('en-ZA', {
    month: 'long',
    timeZone: deviceTimeZone(),
  })
  const revenueGap = Math.max(0, annual.mrrCents - actual.mrrCents)
  const clientGap = Math.max(0, annual.clients - actual.activeClients)
  return {
    cue: 'READY',
    text: `${month} gap · ${money(mrr)} and ${count(clients)}. Annual gap · ${money(revenueGap)} and ${count(clientGap)}. Paid MRR on ${prettyDate(actual.asOf)} was ${money(actual.mrrCents)} from ${count(actual.activeClients)}. Completing work changes neither paid results nor household cash.`,
  }
}

export function answer(s: Session, text: string): LocalAnswer | null {
  switch (intent(text)) {
    case 'call':
      return callWindow(s, text)
    case 'goals':
      return goalGaps(s)
    case 'privacy':
      return {
        cue: 'READY',
        text: s.demo
          ? 'Local uses rules and records in this tab. Reloading clears the session. I can’t retrieve statements from a previous session or contact a live AI. With Copy / Paste, you decide whether to share a redacted planning prompt.'
          : 'Local uses rules and your saved planner records on this device. Reloading clears the conversation and filters but keeps saved records. I can’t retrieve original statements or contact a live AI. With Copy / Paste, you choose whether to share a redacted planning prompt.',
      }
    case 'result':
      return {
        cue: 'READY',
        action: 'result',
        text: 'Use Log MRR once the agreement is signed and paid. Confirm the signature and first payment there. I can’t send messages to clients.',
      }
    case 'receipt':
      return {
        cue: 'ERROR',
        action: 'ledger',
        text: 'I can’t confirm whether that expense posted. Check the ledger for the date, amount and merchant before trying again.',
      }
    default:
      return null
  }
}
