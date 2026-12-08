// TES-730: a schedule in words. The lists show "Every day at 03:00" and keep the expression in the
// title; an expression these shapes do not cover is shown as it is.
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const int = (s: string, min: number, max: number) => (/^\d+$/.test(s) && +s >= min && +s <= max ? +s : null)
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
const every = (n: number, unit: string) => (n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`)
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/** "0 3 * * *" → "Every day at 03:00"; null when the expression is not one of the common shapes. `zone` follows a time of day ("… at 03:00 UTC"). */
export function cronWords(expr: string | undefined | null, zone?: string): string | null {
  const words = toWords(expr)
  return words && zone && / at \d\d:\d\d$/.test(words) ? `${words} ${zone}` : words
}

function toWords(expr: string | undefined | null): string | null {
  const e = (expr ?? '').trim()
  const interval = /^@every (\d+)(m|h|d)$/.exec(e)
  if (interval) return every(+interval[1], { m: 'minute', h: 'hour', d: 'day' }[interval[2] as 'm' | 'h' | 'd'])
  const named: Record<string, string> = { '@hourly': 'Every hour', '@daily': 'Every day at 00:00', '@midnight': 'Every day at 00:00', '@weekly': 'Every Sunday at 00:00', '@monthly': 'On the 1st of every month at 00:00' }
  if (named[e]) return named[e]
  const f = e.split(/\s+/)
  if (f.length !== 5) return null
  const [min, hour, dom, month, dow] = f
  if (month !== '*') return null
  const stepMin = /^\*\/(\d+)$/.exec(min)
  if (stepMin && hour === '*' && dom === '*' && dow === '*') return every(+stepMin[1], 'minute')
  const m = int(min, 0, 59)
  if (m === null) return null
  const stepHour = /^\*\/(\d+)$/.exec(hour)
  if (dom === '*' && dow === '*' && (hour === '*' || stepHour)) {
    const n = stepHour ? +stepHour[1] : 1
    return m === 0 ? every(n, 'hour') : `${every(n, 'hour')} at :${String(m).padStart(2, '0')}`
  }
  const h = int(hour, 0, 23)
  if (h === null) return null
  const at = `at ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  if (dom === '*' && dow === '*') return `Every day ${at}`
  if (dom === '*') {
    if (dow === '1-5') return `Every weekday ${at}`
    if (dow === '0,6' || dow === '6,0' || dow === '6,7') return `Every weekend day ${at}`
    const days = dow.split(',').map((d) => int(d, 0, 7))
    if (days.some((d) => d === null)) return null
    return `Every ${list(days.map((d) => DAYS[d! % 7]))} ${at}`
  }
  if (dow === '*') {
    const d = int(dom, 1, 31)
    return d === null ? null : `On the ${ordinal(d)} of every month ${at}`
  }
  return null
}
