// Small value helpers shared by the server and the Studio (WS-L): times, geopoints, editor widths.

/** Editor grid widths a field may take (`width`). */
export const FIELD_WIDTHS = ['1/4', '1/3', '1/2', '2/3', '3/4', 'full'] as const
export type FieldWidth = (typeof FIELD_WIDTHS)[number]

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/

/** True for "HH:mm" (and "HH:mm:ss" when `seconds` is allowed). */
export function isTime(v: unknown, seconds = true): v is string {
  if (typeof v !== 'string') return false
  const m = TIME_RE.exec(v)
  return !!m && (seconds || m[3] === undefined)
}

/** "9:5" → "09:05", "9:05 pm" → "21:05", "21:05:00" stays. Returns the input unchanged when it cannot be read. */
export function normalizeTime(v: unknown): unknown {
  if (typeof v !== 'string') return v
  const m = /^\s*(\d{1,2})(?::(\d{1,2}))?(?::(\d{1,2}))?\s*([ap]\.?m\.?)?\s*$/i.exec(v)
  if (!m) return v
  let h = Number(m[1])
  const min = Number(m[2] ?? 0)
  const s = m[3] === undefined ? undefined : Number(m[3])
  const ampm = m[4]?.toLowerCase().replace(/\./g, '')
  if (ampm) { if (h < 1 || h > 12) return v; h = (h % 12) + (ampm === 'pm' ? 12 : 0) }
  if (m[2] === undefined && !ampm) return v
  if (h > 23 || min > 59 || (s !== undefined && s > 59)) return v
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(h)}:${pad(min)}${s !== undefined ? `:${pad(s)}` : ''}`
}

const ISO_DAY = /^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})(?!\d)/
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

/**
 * TES-613: `Date.parse` that refuses days the calendar does not have. `Date.parse("2026-02-30")` rolls over to March 2;
 * this returns NaN for it, as for any string `Date.parse` cannot read. The check covers the ISO 8601 date part
 * ("YYYY-MM-DD…"), the format dates and datetimes are stored in.
 */
export function parseDate(v: string): number {
  const t = Date.parse(v)
  const m = ISO_DAY.exec(v)
  if (Number.isNaN(t) || !m) return t
  const y = Number(m[1]), month = Number(m[2]), day = Number(m[3])
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)
  const days = month === 2 && leap ? 29 : MONTH_DAYS[month - 1]
  return days !== undefined && day >= 1 && day <= days ? t : NaN
}

/** Minutes since midnight of a valid time string. */
export const timeMinutes = (v: string): number => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5))

/** "48.14, 17.11" or { latitude, longitude } / { lat, lon } / string numbers → a geopoint. Unreadable input is returned as is. */
export function normalizeGeopoint(v: unknown): unknown {
  if (typeof v === 'string') {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(v)
    return m ? { _type: 'geopoint', lat: Number(m[1]), lng: Number(m[2]) } : v
  }
  if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number')) return { _type: 'geopoint', lat: v[0], lng: v[1] }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return v
  const o = { ...(v as Record<string, unknown>) }
  const num = (x: unknown) => (typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x)) ? Number(x) : x)
  if (o.lat === undefined && o.latitude !== undefined) { o.lat = o.latitude; delete o.latitude }
  if (o.lng === undefined && o.lon !== undefined) { o.lng = o.lon; delete o.lon }
  if (o.lng === undefined && o.longitude !== undefined) { o.lng = o.longitude; delete o.longitude }
  for (const k of ['lat', 'lng', 'alt', 'zoom']) if (k in o) o[k] = num(o[k])
  o._type = 'geopoint'
  return o
}

/** TES-233: "1.5 MB", "820 KB", "512 B" (binary units, as upload limits are configured). */
export function formatBytes(n: number): string {
  if (n >= 1048576) return `${Math.round((n / 1048576) * 10) / 10} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

/**
 * 2026-12-02: how to upload a file, for every kind of caller: the HTTP route, the SDK and the MCP tool. `use` says what
 * to put in the field afterwards. Validation runs for HTTP, SDK, CLI and MCP writes alike, so a hint names all three.
 */
export function uploadHint(kind: 'image' | 'file', use = 'then reference its _id: { "_type": "reference", "_ref": "<asset id>" }'): string {
  return `Upload the ${kind} first (POST /p/<project>/v1/assets/${kind}s/<dataset>, client.assets.upload('${kind}', …), or the MCP tool upload_asset), ${use}`
}
