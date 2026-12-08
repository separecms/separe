// Search performance math, without I/O: windows, changes, the expected CTR by position and the opportunities.
// A page's data is 13 weeks, oldest first, each `[clicks, impressions, positionSum]` where positionSum is the average
// position times the impressions (so weeks and pages add up into impression-weighted averages).

export const WEEKS = 13
export const DEFAULTS = { minImpressions: 100, decayPercent: 30 }

/**
 * Organic CTR by average position (desktop and mobile together), from published click-through studies
 * (Backlinko 2023, Advanced Web Ranking 2024). A yardstick for "low for its position", not a promise.
 */
const CTR = [0.276, 0.158, 0.11, 0.084, 0.063, 0.049, 0.039, 0.033, 0.027, 0.024]
export function expectedCtr(position) {
  const p = Number(position)
  if (!Number.isFinite(p) || p <= 0) return 0
  if (p <= 1) return CTR[0]
  if (p < 10) { const i = Math.floor(p) - 1; return CTR[i] + (CTR[i + 1] - CTR[i]) * (p - Math.floor(p)) }
  if (p <= 15) return 0.015
  if (p <= 20) return 0.01
  return 0.005
}

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d

/** Totals of week cells: `{ clicks, impressions, ctr, position }` (position null without impressions). */
export function metrics(cells) {
  let clicks = 0, impressions = 0, posSum = 0
  for (const c of cells) { clicks += c?.[0] ?? 0; impressions += c?.[1] ?? 0; posSum += c?.[2] ?? 0 }
  return { clicks, impressions, ctr: impressions ? round(clicks / impressions, 4) : 0, position: impressions ? round(posSum / impressions) : null }
}

/** Relative change in percent, or null when there is nothing to compare. */
export const change = (now, before) => (before ? round(((now - before) / before) * 100, 0) : null)

/** The last 28 days (4 weeks) against the 28 days before, and the 13-week trend. */
export function summarize(weeks) {
  const w = Array.isArray(weeks) ? weeks : []
  const current = metrics(w.slice(-4))
  const previous = metrics(w.slice(-8, -4))
  return {
    current, previous,
    change: {
      clicks: change(current.clicks, previous.clicks),
      impressions: change(current.impressions, previous.impressions),
      ctr: previous.ctr ? round((current.ctr - previous.ctr) * 100, 2) : null, // percentage points
      position: current.position !== null && previous.position !== null ? round(previous.position - current.position) : null, // up is better
    },
    trend: w.map((c) => ({ clicks: c[0], impressions: c[1], position: c[1] ? round(c[2] / c[1]) : null })),
  }
}

const pct = (n) => `${round(n * 100, 1)}%`
const settingsOf = (o = {}) => ({
  minImpressions: Number.isFinite(Number(o.minImpressions)) && Number(o.minImpressions) > 0 ? Number(o.minImpressions) : DEFAULTS.minImpressions,
  decayPercent: Number.isFinite(Number(o.decayPercent)) && Number(o.decayPercent) > 0 ? Math.min(95, Number(o.decayPercent)) : DEFAULTS.decayPercent,
})

/**
 * What to do about one page, most valuable first. `s` is a summary(), `topQuery` the page's best query.
 * Kinds: `low-ctr`, `almost-page-one`, `decaying`. `potential` estimates the clicks a month it could gain or win back.
 */
export function opportunities(s, { topQuery, settings } = {}) {
  const o = settingsOf(settings)
  const out = []
  const cur = s.current, prev = s.previous
  const q = topQuery ? ` for "${topQuery}"` : ''
  if (cur.impressions >= o.minImpressions && cur.position !== null && cur.position <= 10) {
    const expected = expectedCtr(cur.position)
    if (cur.ctr < expected / 2) {
      out.push({
        kind: 'low-ctr', title: 'Few clicks for its position',
        detail: `${pct(cur.ctr)} of ${cur.impressions.toLocaleString('en')} searchers click it at position ${cur.position}; pages there usually get about ${pct(expected)}.`,
        action: `Rewrite the SEO title and meta description${q}: say what the page gives, put the query near the start, and keep the title under about 60 characters.`,
        potential: Math.max(0, Math.round(cur.impressions * expected - cur.clicks)),
      })
    }
  }
  if (cur.impressions >= o.minImpressions && cur.position !== null && cur.position > 7.5 && cur.position <= 20) {
    out.push({
      kind: 'almost-page-one', title: 'Almost on page one',
      detail: `Average position ${cur.position} with ${cur.impressions.toLocaleString('en')} impressions in 28 days.`,
      action: `Improve the content${q}: answer the query fully, update facts, and link to this page from related pages (see link suggestions).`,
      potential: Math.max(0, Math.round(cur.impressions * expectedCtr(5) - cur.clicks)),
    })
  }
  if (prev.clicks >= 10 && cur.clicks <= prev.clicks * (1 - o.decayPercent / 100)) {
    out.push({
      kind: 'decaying', title: 'Losing clicks',
      detail: `${cur.clicks.toLocaleString('en')} clicks in the last 28 days, down ${Math.abs(change(cur.clicks, prev.clicks))}% from ${prev.clicks.toLocaleString('en')}.`,
      action: 'Refresh the page: check which queries dropped, update outdated parts, and compare it with the pages that now rank above it.',
      potential: prev.clicks - cur.clicks,
    })
  }
  return out.sort((a, b) => b.potential - a.potential)
}

export const OPPORTUNITY_KINDS = ['low-ctr', 'almost-page-one', 'decaying']

/** Is every word of the query in the title (case and accents ignored)? */
export function queryInTitle(query, title) {
  const norm = (s) => String(s ?? '').toLocaleLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  const words = norm(query).match(/[\p{L}\p{N}]+/gu) ?? []
  const t = norm(title)
  return words.every((w) => w.length < 3 || t.includes(w))
}

/** Combine the week cells of several pages (one document in several URLs). */
export function addWeeks(list) {
  const out = Array.from({ length: WEEKS }, () => [0, 0, 0])
  for (const weeks of list) for (let i = 0; i < WEEKS; i++) { const c = weeks?.[i]; if (c) { out[i][0] += c[0]; out[i][1] += c[1]; out[i][2] += c[2] } }
  return out
}
