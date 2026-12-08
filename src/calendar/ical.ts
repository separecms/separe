// TES-501: the calendar as an iCalendar file (RFC 5545) for the private feeds. Pure: entries in, text out.
import type { CalendarEntry } from './service.ts'

const LABEL: Record<CalendarEntry['kind'], string> = { publish: 'Publish', unpublish: 'Unpublish', release: 'Release', planned: 'Planned', published: 'Published', embargo: 'Embargo ends' }

/** TEXT values: backslash, semicolon and comma escaped, line breaks as \n, control characters dropped. */
export const icalText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')

/** Content lines are at most 75 octets; longer ones continue on the next line after a space. */
export function foldLine(line: string): string {
  const out: string[] = []
  let cur = ''
  let bytes = 0
  for (const ch of line) {
    const n = Buffer.byteLength(ch)
    if (bytes + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0 }
    cur += ch
    bytes += n
  }
  out.push(cur)
  return out.join('\r\n ')
}

const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
const day = (d: string) => d.replace(/-/g, '')
const nextDay = (d: string) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd + 1)).toISOString().slice(0, 10) }

export interface IcalOptions {
  name: string
  /** A stable host part for UIDs (the project id). */
  uidDomain: string
  now?: string
  /** The Studio page of an entry (the event's URL), when there is one. */
  urlOf?: (e: CalendarEntry) => string | null
}

export function toIcal(entries: CalendarEntry[], o: IcalOptions): string {
  const now = stamp(o.now ?? new Date().toISOString())
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Separe//Publishing calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icalText(o.name)}`, `NAME:${icalText(o.name)}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
  ]
  for (const e of entries) {
    const url = o.urlOf?.(e) ?? null
    const about = [e.typeTitle, e.status !== 'published' && e.status !== 'planned' ? e.status : null, e.kind === 'release' && e.documentCount !== undefined ? `${e.documentCount} document${e.documentCount === 1 ? '' : 's'}` : null, e.error ? `Failed: ${e.error}` : null].filter(Boolean).join(' · ')
    lines.push('BEGIN:VEVENT', `UID:${icalText(e.id)}@${o.uidDomain}.separe`, `DTSTAMP:${now}`)
    if (e.allDay) lines.push(`DTSTART;VALUE=DATE:${day(e.date)}`, `DTEND;VALUE=DATE:${day(nextDay(e.date))}`)
    else lines.push(`DTSTART:${stamp(e.at)}`, `DTEND:${stamp(new Date(Date.parse(e.at) + 30 * 60000).toISOString())}`)
    lines.push(`SUMMARY:${icalText(`${LABEL[e.kind]}: ${e.title}`)}`)
    if (about) lines.push(`DESCRIPTION:${icalText(about)}`)
    if (url) lines.push(`URL:${url.replace(/[\r\n]/g, '')}`)
    lines.push(`CATEGORIES:${icalText(LABEL[e.kind])}`, `STATUS:${e.status === 'planned' ? 'TENTATIVE' : 'CONFIRMED'}`, 'TRANSP:TRANSPARENT', 'END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return lines.map(foldLine).join('\r\n') + '\r\n'
}
