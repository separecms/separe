// TES-232: `displayFormat` for date and datetime fields. Patterns use Unicode/date-fns tokens ("d. M. yyyy",
// "dd/MM/yyyy HH:mm", "EEE d MMM yyyy, h:mm a"); text in single quotes is literal. PHP formats from ACF exports
// ("d/m/Y g:i a") are converted. Pure: shared by the server (ACF import) and the Studio (inputs and summaries).

const TOKENS = /'([^']*)'|yyyy|yy|MMMM|MMM|MM|M|dd|d|EEEE|EEE|HH|H|hh|h|mm|m|ss|s|a/g
const pad = (n: number, w = 2) => String(n).padStart(w, '0')

interface Parts { year: number; month: number; day: number; weekday: number; hour: number; minute: number; second: number }

/** Calendar parts of a stored value: a date ("2026-11-06") as written, a datetime in `timeZone` (default: local). */
function partsOf(value: string, kind: 'date' | 'datetime', timeZone?: string): Parts | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (kind === 'date' && m) {
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
    return { year, month, day, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(), hour: 0, minute: 0, second: 0 }
  }
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return null
  if (!timeZone) return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), weekday: d.getDay(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() }
  const f = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' })
    .formatToParts(d).map((p) => [p.type, p.value]))
  return { year: +f.year, month: +f.month, day: +f.day, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(f.weekday), hour: +f.hour % 24, minute: +f.minute, second: +f.second }
}

const names = (locale: string, opts: Intl.DateTimeFormatOptions, at: (i: number) => Date, n: number) => {
  const f = new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' })
  return Array.from({ length: n }, (_, i) => f.format(at(i)))
}

/**
 * Format a stored date/datetime with a display pattern. Returns null when the value cannot be read. `locale` picks
 * month and weekday names (default "en"); `timeZone` defaults to the runtime's local zone (datetimes only).
 */
export function formatDateValue(value: unknown, pattern: string, opts: { kind?: 'date' | 'datetime'; locale?: string; timeZone?: string } = {}): string | null {
  if (typeof value !== 'string' || !value) return null
  const p = partsOf(value, opts.kind ?? (value.length === 10 ? 'date' : 'datetime'), opts.timeZone)
  if (!p) return null
  const locale = opts.locale ?? 'en'
  const month = (style: 'long' | 'short') => names(locale, { month: style }, (i) => new Date(Date.UTC(2021, i, 1)), 12)[p.month - 1]
  const weekday = (style: 'long' | 'short') => names(locale, { weekday: style }, (i) => new Date(Date.UTC(2021, 0, 3 + i)), 7)[p.weekday] // 2021-01-03 was a Sunday
  const h12 = p.hour % 12 || 12
  return normalizeDisplayFormat(pattern).replace(TOKENS, (t, lit: string | undefined) => {
    if (lit !== undefined) return lit === '' ? "'" : lit
    switch (t) {
      case 'yyyy': return pad(p.year, 4)
      case 'yy': return pad(p.year % 100)
      case 'MMMM': return month('long')
      case 'MMM': return month('short')
      case 'MM': return pad(p.month)
      case 'M': return String(p.month)
      case 'dd': return pad(p.day)
      case 'd': return String(p.day)
      case 'EEEE': return weekday('long')
      case 'EEE': return weekday('short')
      case 'HH': return pad(p.hour)
      case 'H': return String(p.hour)
      case 'hh': return pad(h12)
      case 'h': return String(h12)
      case 'mm': return pad(p.minute)
      case 'm': return String(p.minute)
      case 'ss': return pad(p.second)
      case 's': return String(p.second)
      case 'a': return p.hour < 12 ? 'AM' : 'PM'
      default: return t
    }
  })
}

const PHP: Record<string, string> = {
  d: 'dd', j: 'd', D: 'EEE', l: 'EEEE', m: 'MM', n: 'M', M: 'MMM', F: 'MMMM', Y: 'yyyy', y: 'yy',
  a: 'a', A: 'a', g: 'h', G: 'H', h: 'hh', H: 'HH', i: 'mm', s: 'ss',
}

/** Convert a PHP date() format (ACF's display_format) into a display pattern. Unknown letters stay as literal text. */
export function phpDateFormatToPattern(php: string): string {
  let out = ''
  let literal = ''
  const flush = () => { if (literal) { out += `'${literal.replace(/'/g, "''")}'`; literal = '' } }
  for (let i = 0; i < php.length; i++) {
    const ch = php[i]
    if (ch === '\\' && i + 1 < php.length) { literal += php[++i]; continue }
    if (PHP[ch]) { flush(); out += PHP[ch]; continue }
    if (/[A-Za-z]/.test(ch)) { if (ch !== 'S') literal += ch; continue } // S (st/nd/rd) has no equivalent: dropped
    flush()
    out += ch
  }
  flush()
  return out
}

/** PHP formats ("d/m/Y", "F j, Y g:i a") are recognised by letters a Unicode pattern does not use. */
export function isPhpDateFormat(pattern: string): boolean {
  const bare = pattern.replace(/'[^']*'/g, '')
  const php = /[YjnFlgGAiDS\\]/.test(bare) || (/(?<!m)m(?!m)/.test(bare) && !/[hH]/.test(bare)) // "d/m/y": a lone m is a month
  return php && !/yyyy|MM|HH|mm|EEE/.test(bare)
}

/** The pattern to use for a field's `displayFormat` (PHP formats converted). */
function normalizeDisplayFormat(pattern: string): string {
  return isPhpDateFormat(pattern) ? phpDateFormatToPattern(pattern) : pattern
}
