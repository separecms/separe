// Shared formatting for the Studio: sizes, shares and counted nouns. Organization quotas keep their decimal units
// (lib/quota.ts: storage quotas are entered in GB of 1,000,000,000 bytes).

/** "1.2 GB": bytes in binary units (1 KB = 1024 B) up to TB, '—' for nothing. */
export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024, i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

/** A share (0–1) as a whole percent, "42%"; '–' for nothing. */
export const pct = (x: number | null | undefined) => (x === null || x === undefined ? '–' : `${Math.round(x * 100)}%`)

/** "3 fields", "1 field": a count with its noun (`many` for irregular plurals). */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`
/** "a", "a and b", "a, b and c". */
export const andList = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/**
 * The initials of a person, the one rule of every avatar: the first and last word of the name ("Demo Admin" → "DA",
 * "Ann" → "A"), else of the email's local part ("jan.novak@…" → "JN"); '?' for nothing.
 */
export function initials(name?: string | null, email?: string | null): string {
  const n = name?.trim() ?? ''
  const base = n && !n.includes('@') ? n : (n || email || '').split('@')[0]
  const words = base.split(/[\s._-]+/).filter(Boolean)
  if (!words.length) return '?'
  return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : words[0][0]).toUpperCase()
}
