// The headings of a list of edits: Today, Yesterday, the rest of the last seven days, and before that. Days are the reader's.
const DAY = 86_400_000
const startOfDay = (t: number) => new Date(t).setHours(0, 0, 0, 0)

/** The items (newest first) under their headings, without the empty ones. */
export function recentDays<T extends { updatedAt: string }>(items: T[], now = Date.now()): { label: string; items: T[] }[] {
  const today = startOfDay(now)
  // Rounded: a day is 23 or 25 hours long when the clocks change.
  const label = (iso: string) => {
    const days = Math.round((today - startOfDay(Date.parse(iso))) / DAY)
    return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'Last 7 days' : 'Earlier'
  }
  const out: { label: string; items: T[] }[] = []
  for (const it of items) {
    const l = label(it.updatedAt)
    if (out.at(-1)?.label === l) out.at(-1)!.items.push(it)
    else out.push({ label: l, items: [it] })
  }
  return out
}
