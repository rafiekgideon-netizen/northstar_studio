export class WorkspaceAuthError extends Error {
  constructor(message = 'Your Google session expired. Sign in again to refresh Gmail and Calendar.') {
    super(message)
    this.name = 'WorkspaceAuthError'
  }
}

export interface LiveCalendarEvent {
  id: string
  title: string
  startIso: string
  endIso: string
  allDay: boolean
  startDate: string // YYYY-MM-DD in device timezone
  endDate: string // YYYY-MM-DD in device timezone
  location: string
  description: string
  hangoutLink: string
  htmlLink: string
  attendeeCount: number
  status: string
  organizerEmail: string
}

export interface LiveGmailMessage {
  id: string
  threadId: string
  from: string
  fromEmail: string
  subject: string
  snippet: string
  bodyText: string
  receivedAt: string // ISO string
  unread: boolean
  labels: string[]
}

function parseFromHeader(raw: string): { name: string; email: string } {
  const cleaned = raw.trim()
  const match = /^(.*)<([^>]+)>\s*$/.exec(cleaned)
  if (match) {
    const name = match[1].replace(/^["']|["']$/g, '').trim()
    const email = match[2].trim()
    return { name: name || email, email }
  }
  return { name: cleaned || 'Unknown sender', email: cleaned }
}

function decodeBase64Url(input: string): string {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  } catch {
    return ''
  }
}

type GmailPayloadPart = {
  mimeType?: string
  body?: { data?: string }
  parts?: GmailPayloadPart[]
}

function extractPlainText(part?: GmailPayloadPart): string {
  if (!part) return ''
  if (part.mimeType === 'text/plain' && part.body?.data) {
    return decodeBase64Url(part.body.data).trim()
  }
  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      const text = extractPlainText(child)
      if (text) return text
    }
  }
  if (!part.mimeType?.includes('html') && part.body?.data) {
    return decodeBase64Url(part.body.data).trim()
  }
  return ''
}

function isoDateInZone(isoOrDate: string, timeZone: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDate)) return isoOrDate
  const d = new Date(isoOrDate)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
}

export async function fetchCalendarEvents(
  accessToken: string,
  startIso: string,
  endIso: string,
  timeZone: string,
  signal?: AbortSignal,
): Promise<LiveCalendarEvent[]> {
  const params = new URLSearchParams({
    singleEvents: 'true',
    orderBy: 'startTime',
    timeMin: startIso,
    timeMax: endIso,
    maxResults: '50',
    timeZone,
  })
  const res = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal,
    },
  )
  if (res.status === 401 || res.status === 403) {
    throw new WorkspaceAuthError('Google Calendar access expired or was not granted. Please reconnect.')
  }
  if (!res.ok) {
    throw new Error(`Could not load Google Calendar events (${res.status}).`)
  }
  const data = (await res.json()) as {
    items?: Array<{
      id?: string
      summary?: string
      description?: string
      location?: string
      status?: string
      htmlLink?: string
      hangoutLink?: string
      organizer?: { email?: string }
      attendees?: Array<{ email?: string }>
      start?: { date?: string; dateTime?: string }
      end?: { date?: string; dateTime?: string }
    }>
  }
  const items = Array.isArray(data.items) ? data.items : []
  return items
    .filter((item) => item.id && item.status !== 'cancelled' && (item.start?.dateTime || item.start?.date))
    .map((item) => {
      const allDay = Boolean(item.start?.date && !item.start?.dateTime)
      const startIsoVal = item.start?.dateTime || `${item.start?.date}T00:00:00`
      const endIsoVal = item.end?.dateTime || item.end?.date || startIsoVal
      const startDate = allDay ? item.start!.date! : isoDateInZone(startIsoVal, timeZone)
      let endDate = allDay ? item.end?.date || startDate : isoDateInZone(endIsoVal, timeZone)
      // Google Calendar all-day end dates are exclusive.
      if (allDay && endDate && endDate > startDate) {
        const prev = new Date(`${endDate}T12:00:00Z`)
        prev.setUTCDate(prev.getUTCDate() - 1)
        endDate = prev.toISOString().slice(0, 10)
      }
      return {
        id: item.id!,
        title: (item.summary || 'Untitled event').trim(),
        startIso: startIsoVal,
        endIso: endIsoVal,
        allDay,
        startDate,
        endDate: endDate || startDate,
        location: (item.location || '').trim(),
        description: (item.description || '').slice(0, 600).trim(),
        hangoutLink: item.hangoutLink || '',
        htmlLink: item.htmlLink || '',
        attendeeCount: Array.isArray(item.attendees) ? item.attendees.length : 0,
        status: item.status || 'confirmed',
        organizerEmail: item.organizer?.email || '',
      }
    })
}

export async function fetchGmailMessages(
  accessToken: string,
  options: { maxResults?: number; unreadOnly?: boolean; signal?: AbortSignal } = {},
): Promise<LiveGmailMessage[]> {
  const maxResults = options.maxResults ?? 15
  const q = options.unreadOnly ? 'in:inbox is:unread' : 'in:inbox'
  const listParams = new URLSearchParams({
    q,
    maxResults: String(maxResults),
  })
  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?${listParams.toString()}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: options.signal,
    },
  )
  if (listRes.status === 401 || listRes.status === 403) {
    throw new WorkspaceAuthError('Gmail access expired or was not granted. Please reconnect.')
  }
  if (!listRes.ok) {
    throw new Error(`Could not load Gmail inbox (${listRes.status}).`)
  }
  const listData = (await listRes.json()) as { messages?: Array<{ id: string; threadId: string }> }
  const stubs = Array.isArray(listData.messages) ? listData.messages.slice(0, maxResults) : []
  if (!stubs.length) return []

  const detailed = await Promise.all(
    stubs.map(async (stub): Promise<LiveGmailMessage | null> => {
      try {
        const res = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(stub.id)}?format=full`,
          {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: options.signal,
          },
        )
        if (res.status === 401 || res.status === 403) {
          throw new WorkspaceAuthError('Gmail access expired or was not granted. Please reconnect.')
        }
        if (!res.ok) return null
        const msg = (await res.json()) as {
          id?: string
          threadId?: string
          snippet?: string
          internalDate?: string
          labelIds?: string[]
          payload?: GmailPayloadPart & {
            headers?: Array<{ name?: string; value?: string }>
          }
        }
        const headers = msg.payload?.headers ?? []
        const header = (name: string) =>
          headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? ''
        const parsedFrom = parseFromHeader(header('From'))
        const internalMs = Number(msg.internalDate)
        const receivedAt = Number.isFinite(internalMs) && internalMs > 0
          ? new Date(internalMs).toISOString()
          : new Date().toISOString()
        const rawBody = extractPlainText(msg.payload)
        const bodyText = rawBody ? rawBody.slice(0, 2400) : (msg.snippet || '').trim()
        const labels = Array.isArray(msg.labelIds) ? msg.labelIds : []
        return {
          id: msg.id || stub.id,
          threadId: msg.threadId || stub.threadId,
          from: parsedFrom.name,
          fromEmail: parsedFrom.email,
          subject: header('Subject').trim() || '(No subject)',
          snippet: (msg.snippet || '').trim(),
          bodyText,
          receivedAt,
          unread: labels.includes('UNREAD'),
          labels,
        }
      } catch (err) {
        if (err instanceof WorkspaceAuthError) throw err
        return null
      }
    }),
  )

  return detailed.filter((m): m is LiveGmailMessage => m !== null)
}
