// 0.93 (TES-482): GROQ-lite's `separe::now()`, the current time in the project's time zone (EvalEnv.timeZone, from the
// project's settings.timeZone). Formulas and rollup conditions compile `now()` to it (src/schema/computed.ts), so a
// formula's "today" (`string::split(now(), "T")[0]`) changes at the project's midnight, not at midnight UTC.
// Docs: docs/reference/groq-lite.md#separe-functions, docs/guides/notion-style-pages/connected-pages.md#formulas.

const formats = new Map<string, Intl.DateTimeFormat | null>()

function formatFor(tz: string): Intl.DateTimeFormat | null {
  let f = formats.get(tz)
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    } catch { f = null }
    if (formats.size > 500) formats.clear()
    formats.set(tz, f)
  }
  return f
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/**
 * An ISO 8601 instant written in a time zone, with its offset: `2026-11-25T00:30:00.000+01:00` in Europe/Bratislava
 * for `2026-11-24T23:30:00.000Z`. Without a zone, in UTC, with an unknown zone or a value that is not a date: the
 * value as it is (`…Z`).
 */
export function isoInZone(iso: string, tz: string | null | undefined): string {
  if (!tz || tz === 'UTC' || tz === 'Etc/UTC') return iso
  const t = Date.parse(iso)
  const f = formatFor(tz)
  if (!f || Number.isNaN(t)) return iso
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]))
  const ms = new Date(t).getUTCMilliseconds()
  const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second), ms)
  const offset = Math.round((local - t) / 60_000)
  const a = Math.abs(offset)
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.${pad(ms, 3)}${offset < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`
}
