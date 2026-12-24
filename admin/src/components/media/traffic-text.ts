// TES-983: what a file's Traffic tab and Analytics › Media both say. Apart from the components that draw charts, so nothing
// loads the chart library for a sentence.
import { formatDate } from '@/lib/time'

/** What the numbers are: the requests a cache answered never came here. */
export const countsNote = (mediaHost: string | null): string => {
  let host = mediaHost
  try { host = mediaHost && new URL(mediaHost).host } catch { /* shown as configured */ }
  return host ? `Files are served through ${host}. What a CDN there or a browser answers from its cache never reaches Separe, so these numbers are only a part of the traffic.`
    : 'Counts the requests that reached Separe. A browser or a CDN answers repeats from its cache, so a file is shown more often than this.'
}
/** A UTC day of the traffic, whatever the time zone of the reader. */
export const utcDay = (t: number, long: boolean) => formatDate(t, { timeZone: 'UTC', month: 'short', day: 'numeric', ...(long ? { weekday: 'short', year: 'numeric' } : {}) })
