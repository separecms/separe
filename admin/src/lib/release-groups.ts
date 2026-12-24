// The order of the Releases screen: what needs a person first, then what goes out by itself (the next one on top), what
// is planned and not scheduled, and what has no date. Published releases are by month.
import { monthYear } from './time.ts'

/** Whether an open release would publish: documents with errors, documents that only wait for a review. */
export interface ReleaseCheck { valid: boolean; invalid: number; reviews: number; error?: { code: string; message: string } }
/** What the order reads of a release (a structural subset of ReleaseRow, so this file stands alone and has unit tests). */
interface Row { state: string; releaseType: string; publishAt: string | null; publishedAt: string | null; updatedAt: string; waiting?: unknown; error?: unknown; check?: ReleaseCheck | null }
export interface ReleaseGroup<R> { key: string; label: string; hint?: string; releases: R[] }

const passed = (iso: string | null, now: number) => !!iso && Date.parse(iso) <= now
/** The planned time of a release that nobody scheduled is over. */
export const planPassed = (r: Pick<Row, 'state' | 'releaseType' | 'publishAt'>, now = Date.now()) => r.state === 'active' && r.releaseType === 'scheduled' && passed(r.publishAt, now)
/** Scheduled, but it would fail as it is. */
export const wouldFail = (r: Pick<Row, 'state' | 'check'>) => r.state === 'scheduled' && !!r.check && !r.check.valid

export function groupOpen<R extends Row>(rows: R[], now = Date.now()): ReleaseGroup<R>[] {
  const groups: ReleaseGroup<R>[] = [
    { key: 'attention', label: 'Needs attention', releases: [] },
    { key: 'scheduled', label: 'Scheduled', hint: 'Publish by themselves', releases: [] },
    { key: 'planned', label: 'Planned', hint: 'Have a date, wait to be scheduled', releases: [] },
    { key: 'undated', label: 'No date yet', releases: [] },
  ]
  const into = (key: string, r: R) => groups.find((g) => g.key === key)!.releases.push(r)
  for (const r of rows) {
    if (r.waiting || r.error || planPassed(r, now) || wouldFail(r)) into('attention', r)
    else if (r.state === 'scheduled') into('scheduled', r)
    else if (r.releaseType === 'scheduled' && r.publishAt) into('planned', r)
    else into('undated', r)
  }
  const at = (r: R) => (r.publishAt ? Date.parse(r.publishAt) : Infinity)
  for (const g of groups) g.releases.sort((a, b) => (g.key === 'undated' || at(a) === at(b) ? b.updatedAt.localeCompare(a.updatedAt) : at(a) - at(b)))
  return groups.filter((g) => g.releases.length)
}

/** Releases that went live, by the month they did, in the order they came. */
export function groupPublished<R extends Row>(rows: R[]): ReleaseGroup<R>[] {
  const out: ReleaseGroup<R>[] = []
  for (const r of rows) {
    const label = monthYear(r.publishedAt)
    if (out.at(-1)?.label === label) out.at(-1)!.releases.push(r)
    else out.push({ key: r.publishedAt?.slice(0, 7) ?? 'none', label, releases: [r] })
  }
  return out
}

const s = (n: number) => (n === 1 ? '' : 's')
export const documents = (n: number) => `${n} document${s(n)}`
/** "1 new, 2 changed, 1 taken offline"; '' for an empty release. */
export function contentsText(c: { new: number; changed: number; unpublish: number }): string {
  return [c.new && `${c.new} new`, c.changed && `${c.changed} changed`, c.unpublish && `${c.unpublish} taken offline`].filter(Boolean).join(', ')
}
/** Whether an open release can go live, in a few words. */
export function checkText(c: ReleaseCheck, count: number): { label: string; tone: 'ok' | 'bad' | 'violet' | 'muted' } {
  if (!count) return { label: 'Empty', tone: 'muted' }
  if (c.valid) return { label: 'Ready to publish', tone: 'ok' }
  if (c.invalid) return { label: `${documents(c.invalid)} with errors`, tone: 'bad' }
  if (c.reviews && !c.error) return { label: `${c.reviews} wait${c.reviews === 1 ? 's' : ''} for a review`, tone: 'violet' }
  return { label: 'Cannot publish', tone: 'bad' }
}
