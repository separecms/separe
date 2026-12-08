/**
 * TES-748: the locale of the Studio's formatted dates. The words stay English, but the order of day and month and the
 * 12- or 24-hour clock follow the browser, as its date and time inputs do, so one screen never shows the same moment in
 * two formats. An English browser keeps its own locale (en-US, en-GB, en-AU…); any other gets British English (day
 * first) when it uses a 24-hour clock, US English when it uses a 12-hour one.
 */
export const DATE_LOCALE = dateLocale(typeof navigator === 'undefined' ? undefined : navigator.language)
export function dateLocale(browser: string | undefined): string {
  if (!browser) return 'en-US'
  try {
    if (/^en(?:-|$)/i.test(browser)) return Intl.DateTimeFormat.supportedLocalesOf([browser])[0] ?? 'en-US'
    const cycle = new Intl.DateTimeFormat(browser, { hour: 'numeric' }).resolvedOptions().hourCycle
    return cycle === 'h11' || cycle === 'h12' ? 'en-US' : 'en-GB'
  } catch { return 'en-US' }
}
const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536e6], ['month', 2592e6], ['week', 6048e5], ['day', 864e5], ['hour', 36e5], ['minute', 6e4], ['second', 1e3]]
export function ago(iso?: string | null): string {
  if (!iso) return ''
  const diff = new Date(iso).getTime() - Date.now()
  if (Math.abs(diff) < 5e3) return 'just now'
  for (const [unit, ms] of UNITS) if (Math.abs(diff) >= ms || unit === 'second') return rtf.format(Math.round(diff / ms), unit)
  return ''
}
/** "in 25 s", "in 4 min": when something waiting happens (C4: a debounced webhook delivery). */
export function inTime(iso: string): string {
  const s = Math.max(1, Math.round((Date.parse(iso) - Date.now()) / 1000))
  return s < 90 ? `in ${s} s` : `in ${Math.round(s / 60)} min`
}
export const fullDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(DATE_LOCALE, { dateStyle: 'medium', timeStyle: 'short' }) : '')
