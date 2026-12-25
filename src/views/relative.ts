// TES-487: dynamic filter values of database views, resolved when the rows are read.
//   - "@me": the caller (a person's user id; a token acting for a person: that person). Person fields and properties.
//   - "@today", "@today+7d", "@today-30d": a day relative to today, in the project's time zone. Date and datetime fields
//     with the comparison operators (a datetime compares with the start of that day).
//   - `within` periods: today, yesterday, tomorrow, this_week, last_week, next_week, this_month, last_month, next_month,
//     this_year, last_N_days (the N days up to and including today), next_N_days (today and the N days after it).
//     Weeks start on Monday.
//   - TES-522: "@page": the page a linked view sits in (the rows request's `page`). Reference fields (one or a list),
//     and inverse relations.
// Pure apart from the clock and Intl, so the Studio's labels (admin/src/screens/pages/model.ts) match these rules.

export const ME = '@me'
/** TES-522: the page a linked view sits in, resolved from the rows request's `page` (src/views/service.ts). */
export const PAGE = '@page'
export const RELATIVE_DAY = /^@today(?:([+-])(\d{1,4})d)?$/
export const PERIODS = ['today', 'yesterday', 'tomorrow', 'this_week', 'last_week', 'next_week', 'this_month', 'last_month', 'next_month', 'this_year'] as const
const N_DAYS = /^(last|next)_(\d{1,4})_days$/

/** Is this a `within` period ("this_week", "last_30_days")? */
export const isPeriod = (v: unknown): v is string => typeof v === 'string' && ((PERIODS as readonly string[]).includes(v) || (N_DAYS.test(v) && Number(N_DAYS.exec(v)![2]) >= 1))

/** Is this a relative day ("@today", "@today-30d")? */
export const isRelativeDay = (v: unknown): v is string => typeof v === 'string' && RELATIVE_DAY.test(v)

/**
 * One formatter per time zone: making one costs far more than using it, and the calendar formats a date per document.
 * Zone names come from requests too (any upper or lower case), so the number kept is limited.
 */
function zoneFormatters(make: (tz: string) => Intl.DateTimeFormat): (tz: string) => Intl.DateTimeFormat {
  const kept = new Map<string, Intl.DateTimeFormat>()
  return (tz) => {
    let f = kept.get(tz)
    if (!f) {
      f = make(tz) // throws for an unknown zone: nothing is kept
      if (kept.size >= 200) kept.clear()
      kept.set(tz, f)
    }
    return f
  }
}
const dayFormat = zoneFormatters((tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }))
const clockFormat = zoneFormatters((tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }))

/** Today's date (YYYY-MM-DD) in a time zone. */
export function localToday(now: number, tz: string): string {
  try { return dayFormat(tz).format(new Date(now)) }
  catch { return new Date(now).toISOString().slice(0, 10) }
}

/** A date plus days (calendar arithmetic, no time zone). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/** The day "@today±Nd" names. */
export function relativeDay(v: string, today: string): string {
  const m = RELATIVE_DAY.exec(v)!
  return m[1] ? addDays(today, (m[1] === '-' ? -1 : 1) * Number(m[2])) : today
}

/** A `within` period as days [from, to) (the end is exclusive). */
export function periodRange(period: string, today: string): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number)
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7 // Monday 0
  const monday = addDays(today, -dow)
  const month = (dy: number, dm: number) => new Date(Date.UTC(y + dy, m - 1 + dm, 1)).toISOString().slice(0, 10)
  const n = N_DAYS.exec(period)
  if (n) {
    const days = Number(n[2])
    return n[1] === 'last' ? { from: addDays(today, -(days - 1)), to: addDays(today, 1) } : { from: today, to: addDays(today, days + 1) }
  }
  switch (period) {
    case 'today': return { from: today, to: addDays(today, 1) }
    case 'yesterday': return { from: addDays(today, -1), to: today }
    case 'tomorrow': return { from: addDays(today, 1), to: addDays(today, 2) }
    case 'this_week': return { from: monday, to: addDays(monday, 7) }
    case 'last_week': return { from: addDays(monday, -7), to: monday }
    case 'next_week': return { from: addDays(monday, 7), to: addDays(monday, 14) }
    case 'this_month': return { from: month(0, 0), to: month(0, 1) }
    case 'last_month': return { from: month(0, -1), to: month(0, 0) }
    case 'next_month': return { from: month(0, 1), to: month(0, 2) }
    case 'this_year': return { from: `${y}-01-01`, to: `${y + 1}-01-01` }
    default: throw new Error(`Unknown period ${period}`)
  }
}

/** The instant a day starts in a time zone, as an ISO date-time (datetime fields compare with it). */
export function dayStart(date: string, tz: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const guess = Date.UTC(y, m - 1, d)
  // The zone's offset at that moment, from its wall clock (twice, for days that change the offset).
  const offset = (t: number) => {
    try {
      const p = Object.fromEntries(clockFormat(tz).formatToParts(new Date(t)).map((x) => [x.type, x.value]))
      return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second)) - t
    } catch { return 0 }
  }
  let t = guess - offset(guess)
  t = guess - offset(t)
  return new Date(t).toISOString()
}
