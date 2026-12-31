// A stand-in for Google, for tests and demos: the service account key `mock` (only with NODE_ENV=test or
// SEPARE_SEO_INSIGHTS_MOCK=1) answers the token, sites and searchAnalytics.query calls with made-up but stable numbers
// for the project's own published pages. Every code path after the HTTP call is the real one.
import { createHash } from 'node:crypto'
import { expectedCtr } from './insights.js'
import { hostOf, originOf } from './urls.js'

export const MOCK_KEY = 'mock'

export function mockAllowed() {
  const v = process.env.SEPARE_SEO_INSIGHTS_MOCK
  return process.env.NODE_ENV === 'test' || v === '1' || v === 'true'
}

const DAY = 86_400_000
const seedOf = (s) => createHash('sha256').update(s).digest().readUInt32BE(0)
const dayNo = (iso) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY)
const isoOf = (n) => new Date(n * DAY).toISOString().slice(0, 10)

/** The made-up search data of one page: per day, per query `[query, clicks, impressions, position]`. */
export function mockPage(url, todayNo) {
  const seed = seedOf(url)
  const slug = decodeURIComponent(new URL(url).pathname).split('/').filter(Boolean).pop() ?? 'home'
  const words = slug.replace(/[-_]+/g, ' ').trim() || 'home'
  const kind = seed % 6 // 0 decaying, 1 growing, 2 low CTR, 3 page two, else steady
  const base = 4 + (seed % 120)
  const position = kind === 3 ? 11 + (seed % 70) / 10 : 1.5 + (seed % 60) / 10
  const queries = [[words, 0.6, 0], [`${words} guide`, 0.3, 1.5], [`best ${words.split(' ')[0]}`, 0.1, 3]]
  return (day) => {
    const age = todayNo - day
    const trend = kind === 0 ? (age < 31 ? 0.35 : 1) : kind === 1 ? 1 + Math.max(0, 91 - age) / 120 : 1
    const wave = 1 + 0.25 * Math.sin((day + seed) / 3)
    return queries.map(([q, share, offset]) => {
      const impressions = Math.round(base * share * wave * trend)
      const pos = position + offset
      const ctr = expectedCtr(pos) * (kind === 2 ? 0.2 : 0.9 + (seed % 5) / 20)
      return [q, Math.round(impressions * ctr), impressions, pos]
    })
  }
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** A fetch() for one plugin context: Google's endpoints over the project's routed pages. */
export function mockFetch(ctx, { now = Date.now } = {}) {
  const pagesOf = () => {
    const out = []
    for (const s of ctx.routes?.sites() ?? []) {
      let offset = 0
      for (let i = 0; i < 5; i++) {
        const page = ctx.routes.list({ site: s.id, limit: 1000, offset })
        for (const r of page.items) if (/^https?:/.test(r.url)) out.push(r.url)
        if (page.next === null) break
        offset = page.next
      }
    }
    return [...new Set(out)].slice(0, 400)
  }
  return async (url, init = {}) => {
    const u = new URL(url)
    if (u.hostname === 'oauth2.googleapis.com') return json(200, { access_token: 'mock-token', expires_in: 3600, token_type: 'Bearer' })
    const path = decodeURIComponent(u.pathname.replace(/^\/webmasters\/v3/, ''))
    if (path === '/sites') {
      const hosts = new Set(pagesOf().map(hostOf).concat((ctx.routes?.sites() ?? []).map((s) => hostOf(s.url))).filter(Boolean))
      return json(200, { siteEntry: [...hosts].map((h) => ({ siteUrl: `sc-domain:${h}`, permissionLevel: 'siteFullUser' })) })
    }
    const m = /^\/sites\/(.+)\/searchAnalytics\/query$/.exec(path)
    if (!m) return json(404, { error: { code: 404, message: 'Not found' } })
    const property = m[1]
    const req = JSON.parse(String(init.body ?? '{}'))
    const today = Math.floor(now() / DAY)
    const from = dayNo(req.startDate), to = dayNo(req.endDate)
    const dims = req.dimensions ?? []
    const groups = new Map()
    for (const page of pagesOf()) {
      if (property.startsWith('sc-domain:') ? !hostOf(page)?.endsWith(property.slice(10).replace(/^www\./, '')) : !page.startsWith(property.replace(/\/$/, '')) && originOf(page) !== originOf(property)) continue
      if ((req.dimensionFilterGroups ?? []).some((g) => (g.filters ?? []).some((f) => f.dimension === 'page' && f.operator === 'excludingRegex' && new RegExp(f.expression).test(page)))) continue
      const daily = mockPage(page, today)
      for (let d = from; d <= Math.min(to, today - 2); d++) {
        for (const [q, clicks, impressions, pos] of daily(d)) {
          if (!impressions) continue
          const keys = dims.map((k) => (k === 'page' ? page : k === 'query' ? q : k === 'date' ? isoOf(d) : ''))
          const id = keys.join('\u0000')
          const g = groups.get(id) ?? { keys, clicks: 0, impressions: 0, ps: 0 }
          g.clicks += clicks; g.impressions += impressions; g.ps += pos * impressions
          groups.set(id, g)
        }
      }
    }
    const rows = [...groups.values()].map((g) => ({ keys: g.keys, clicks: g.clicks, impressions: g.impressions, ctr: g.impressions ? g.clicks / g.impressions : 0, position: g.impressions ? g.ps / g.impressions : 0 }))
    if (dims[0] === 'date') rows.sort((a, b) => (a.keys[0] < b.keys[0] ? -1 : 1))
    else rows.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
    const start = req.startRow ?? 0
    return json(200, { rows: rows.slice(start, start + (req.rowLimit ?? 1000)), responseAggregationType: 'byPage' })
  }
}
