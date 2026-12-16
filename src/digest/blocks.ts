// TES-819: what a digest section shows: email-safe blocks the template renders as HTML, plain text and Markdown (for
// chats later). A source (a dashboard widget's `digest` adapter, or the held notifications of the personal digest)
// returns blocks; `normalizeSection` bounds whatever it returns (a plugin's adapter included), so no source can make
// an email that clips in Gmail or carries a link that is not http(s).
//
//   list    items with a label, a line and a link (up to 20; `more` counts the rest)
//   counts  up to 6 numbers, each with the change against the period before (a fraction, 0.25 = +25 %)
//   rows    label and value pairs
//   text    an admin's paragraph: a small Markdown subset (paragraphs, - lists, **bold**, [links](https://…))
import { isObj } from '../lib/json.ts'
import { safeLink } from '../email/templates.ts'

export interface DigestListItem { label?: string; text: string; url?: string | null }
export type DigestBlock =
  | { kind: 'list'; items: DigestListItem[]; more?: number }
  | { kind: 'counts'; counts: { label: string; value: number; change?: number | null }[] }
  | { kind: 'rows'; rows: { label: string; value: string }[] }
  | { kind: 'text'; markdown: string }

/** What a source returns for one recipient and period. `empty`: nothing happened (the digest skips a recipient whose every section is empty). */
export interface DigestSectionOut {
  empty: boolean
  blocks: DigestBlock[]
  /** A note (the Text section): shown whenever the digest goes out, but it never makes a digest worth sending. */
  note?: boolean
  /** Where the whole section lives in the Studio. */
  link?: { label: string; url: string } | null
}

/** A section as the template draws it: a heading, then its blocks. */
export interface DigestSectionView { title: string | null; blocks: DigestBlock[]; link?: { label: string; url: string } | null }

export const MAX_LIST_ITEMS = 20
const MAX_COUNTS = 6
const MAX_ROWS = 12
const MAX_TEXT = 4000

const line = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const link = (v: unknown) => (typeof v === 'string' && v ? safeLink(v) : null)

/** Bound a source's answer: unknown blocks dropped, texts cut, lists and counts capped, links checked. */
export function normalizeSection(v: unknown): DigestSectionOut {
  if (!isObj(v)) return { empty: true, blocks: [] }
  const blocks: DigestBlock[] = []
  for (const b of Array.isArray(v.blocks) ? v.blocks.slice(0, 4) : []) {
    if (!isObj(b)) continue
    if (b.kind === 'list' && Array.isArray(b.items)) {
      const items = b.items.filter(isObj).map((i) => ({ ...(i.label ? { label: line(i.label, 120) } : {}), text: line(i.text, 300), url: link(i.url) })).filter((i) => i.text)
      const more = Math.max(0, Math.floor(Number(b.more) || 0)) + Math.max(0, items.length - MAX_LIST_ITEMS)
      if (items.length) blocks.push({ kind: 'list', items: items.slice(0, MAX_LIST_ITEMS), ...(more ? { more } : {}) })
    } else if (b.kind === 'counts' && Array.isArray(b.counts)) {
      const counts = b.counts.filter(isObj).filter((c) => Number.isFinite(Number(c.value))).slice(0, MAX_COUNTS)
        .map((c) => ({ label: line(c.label, 60), value: Number(c.value), ...(typeof c.change === 'number' && Number.isFinite(c.change) ? { change: c.change } : {}) }))
      if (counts.length) blocks.push({ kind: 'counts', counts })
    } else if (b.kind === 'rows' && Array.isArray(b.rows)) {
      const rows = b.rows.filter(isObj).map((r) => ({ label: line(r.label, 80), value: line(r.value, 300) })).filter((r) => r.label && r.value).slice(0, MAX_ROWS)
      if (rows.length) blocks.push({ kind: 'rows', rows })
    } else if (b.kind === 'text' && typeof b.markdown === 'string' && b.markdown.trim()) {
      blocks.push({ kind: 'text', markdown: b.markdown.replace(/\r\n?/g, '\n').slice(0, MAX_TEXT) })
    }
  }
  const l = isObj(v.link) && link(v.link.url) ? { label: line(v.link.label, 60) || 'Open', url: link(v.link.url)! } : null
  return { empty: v.empty === true || !blocks.length, blocks, ...(v.note === true ? { note: true } : {}), ...(l ? { link: l } : {}) }
}

/** A count's change as "+25 %" / "−10 %" (null when there was nothing before). */
export function changeText(change: number | null | undefined): string | null {
  if (typeof change !== 'number' || !Number.isFinite(change)) return null
  const pct = Math.round(change * 100)
  return pct === 0 ? '±0 %' : `${pct > 0 ? '+' : '−'}${Math.abs(pct)} %`
}

/** A number for people: 1 234, 12.5 k. */
export const countText = (n: number) => (Math.abs(n) >= 10_000 ? `${(n / 1000).toFixed(Math.abs(n) >= 100_000 ? 0 : 1)} k` : Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(2))

// ------------------------------------------------------------------------------------------------ the text subset

/** A text block's paragraphs: each a run of plain text, bold and links; `- ` lines are list items. */
export type TextRun = { text: string; bold?: boolean; url?: string | null }
export type TextPara = { list: boolean; runs: TextRun[] }
/** Parse the Markdown subset of a text block (anything else stays as written, as text). */
export function textParas(markdown: string): TextPara[] {
  const out: TextPara[] = []
  for (const chunk of markdown.split(/\n{2,}/)) {
    const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean)
    if (!lines.length) continue
    if (lines.every((l) => /^[-*] /.test(l))) for (const l of lines) out.push({ list: true, runs: runs(l.slice(2)) })
    else out.push({ list: false, runs: runs(lines.map((l) => l.replace(/^#{1,6}\s+/, '')).join(' ')) })
  }
  return out
}
function runs(s: string): TextRun[] {
  const out: TextRun[] = []
  const re = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g
  let at = 0
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > at) out.push({ text: s.slice(at, m.index) })
    if (m[1]) out.push({ text: m[1], bold: true })
    else out.push({ text: m[2], url: safeLink(m[3]) })
    at = m.index + m[0].length
  }
  if (at < s.length) out.push({ text: s.slice(at) })
  return out
}

// ------------------------------------------------------------------------------------------------ text and Markdown

/** A section as plain text lines (the email's text part). */
export function sectionText(s: DigestSectionView): string[] {
  const out: string[] = []
  if (s.title) out.push(s.title.toUpperCase(), '')
  for (const b of s.blocks) {
    if (b.kind === 'list') {
      for (const i of b.items) { out.push(`${i.label ? `${i.label}: ` : ''}${i.text}`); if (i.url) out.push(`Open: ${i.url}`); out.push('') }
      if (b.more) out.push(`And ${b.more} more.`, '')
    } else if (b.kind === 'counts') {
      out.push(...b.counts.map((c) => `${c.label}: ${countText(c.value)}${changeText(c.change) ? ` (${changeText(c.change)})` : ''}`), '')
    } else if (b.kind === 'rows') {
      out.push(...b.rows.map((r) => `${r.label}: ${r.value}`), '')
    } else {
      for (const p of textParas(b.markdown)) out.push(`${p.list ? '- ' : ''}${p.runs.map((r) => (r.url ? `${r.text} (${r.url})` : r.text)).join('')}`, ...(p.list ? [] : ['']))
      if (out[out.length - 1] !== '') out.push('')
    }
  }
  if (s.link) out.push(`${s.link.label}: ${s.link.url}`, '')
  return out
}

const mdEscape = (s: string) => s.replace(/([\\`*_[\]<>|])/g, '\\$1')
/** A whole digest as Markdown (previews for agents, and chats later). */
export function digestMarkdown(o: { heading: string; intro?: string | null; sections: DigestSectionView[] }): string {
  const out = [`# ${mdEscape(o.heading)}`, '']
  if (o.intro) out.push(mdEscape(o.intro), '')
  for (const s of o.sections) {
    if (s.title) out.push(`## ${mdEscape(s.title)}`, '')
    for (const b of s.blocks) {
      if (b.kind === 'list') {
        out.push(...b.items.map((i) => `- ${i.label ? `${mdEscape(i.label)}: ` : ''}${i.url ? `[${mdEscape(i.text)}](${i.url})` : mdEscape(i.text)}`))
        if (b.more) out.push(`- and ${b.more} more`)
      } else if (b.kind === 'counts') out.push(b.counts.map((c) => `**${countText(c.value)}** ${mdEscape(c.label)}${changeText(c.change) ? ` (${changeText(c.change)})` : ''}`).join(' · '))
      else if (b.kind === 'rows') out.push(...b.rows.map((r) => `- ${mdEscape(r.label)}: ${mdEscape(r.value)}`))
      else out.push(...textParas(b.markdown).map((p) => `${p.list ? '- ' : ''}${p.runs.map((r) => (r.url ? `[${mdEscape(r.text)}](${r.url})` : r.bold ? `**${mdEscape(r.text)}**` : mdEscape(r.text))).join('')}`))
      out.push('')
    }
    if (s.link) out.push(`[${mdEscape(s.link.label)}](${s.link.url})`, '')
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}
