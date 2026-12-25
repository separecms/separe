// Documents to Markdown for agents (the page Markdown at <page>.md and llms-full.txt): YAML front matter, the title,
// the summary and the body. Portable Text goes through the SDK's converter (sdk/portable-text.js, published as separe/portable-text; TES-327);
// this module adds what AI visibility needs: front matter, FAQ and how-to blocks, and which fields of a document are body text.
import { escapeMarkdown, toMarkdown } from '../../../sdk/portable-text.js'
import { markdownSerializers } from '../../../sdk/portable-text-blocks.js'
import { isObj, isPortableText, localized, oneLine, plainText } from '../studio/ai/lib/text.js'

export { escapeMarkdown }

/** Block objects without a serializer: their `text`, `caption` or `title` when they have one, else nothing. */
const textOf = (b) => {
  for (const k of ['text', 'caption', 'title']) if (typeof b[k] === 'string' && b[k].trim()) return escapeMarkdown(b[k].trim())
  return ''
}

/** Portable Text to Markdown with the plugin's link resolver (`linkUrl`), serializers (`types`) and the text fallback. */
// 0.30: the article blocks (gallery, code, table, embed) use the SDK's serializers (separe/portable-text-blocks) unless
// the caller passes its own.
export const portableTextToMarkdown = (blocks, opts = {}) => toMarkdown(blocks, { types: { ...markdownSerializers, ...opts.types }, linkUrl: opts.linkUrl, unknownType: textOf })

/** A YAML front matter block. Values are strings, numbers, booleans or string arrays; empty ones are left out. */
export function frontMatter(data) {
  const lines = ['---']
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue
    if (Array.isArray(v)) { lines.push(`${k}:`); for (const x of v) lines.push(`  - ${JSON.stringify(String(x))}`) }
    else lines.push(`${k}: ${typeof v === 'string' ? JSON.stringify(oneLine(v)) : String(v)}`)
  }
  lines.push('---')
  return lines.join('\n')
}

/** FAQ (`geoFaq`: `{ title?, items: [{ question, answer }] }`) as Markdown. */
export function faqToMarkdown(faq, opts = {}) {
  const items = (Array.isArray(faq?.items) ? faq.items : []).filter((i) => isObj(i) && loc(i.question, opts))
  if (!items.length) return ''
  const title = loc(faq.title, opts) || 'Frequently asked questions'
  return [`## ${escapeMarkdown(title)}`, ...items.map((i) => `### ${escapeMarkdown(oneLine(loc(i.question, opts)))}\n\n${richText(loc(i.answer, opts), opts)}`)].join('\n\n')
}

/** How-to (`geoHowTo`: `{ name, description?, totalTime?, steps: [{ name, text }] }`) as Markdown. */
export function howToToMarkdown(howTo, opts = {}) {
  const steps = (Array.isArray(howTo?.steps) ? howTo.steps : []).filter((s) => isObj(s) && (loc(s.name, opts) || loc(s.text, opts)))
  if (!steps.length) return ''
  const name = loc(howTo.name, opts) || 'How to'
  const head = [`## ${escapeMarkdown(name)}`]
  const desc = loc(howTo.description, opts)
  if (desc) head.push(richText(desc, opts))
  if (howTo.totalTime) head.push(`_Time: ${escapeMarkdown(howTo.totalTime)}_`)
  const list = steps.map((s, i) => {
    const n = loc(s.name, opts)
    const t = plainText(loc(s.text, opts))
    return `${i + 1}. ${n ? `**${escapeMarkdown(oneLine(n))}**` : ''}${n && t ? ': ' : ''}${escapeMarkdown(oneLine(t))}`
  })
  return [...head, list.join('\n')].join('\n\n')
}

const loc = (v, opts) => localized(v, opts.lang, opts)
const richText = (v, opts) => (isPortableText(v) ? portableTextToMarkdown(v, opts) : escapeMarkdown(String(v ?? '').trim()))

const SKIP = new Set(['slug', 'seo', 'geo'])

/** Markdown for one field value (Portable Text, FAQ, how-to, text, or a list of sections). */
export function valueToMarkdown(value, opts = {}, depth = 0) {
  const v = loc(value, opts)
  if (v === undefined || v === null || v === '') return ''
  if (isPortableText(v)) return portableTextToMarkdown(v, opts)
  if (isObj(v) && v._type === 'geoFaq') return faqToMarkdown(v, opts)
  if (isObj(v) && v._type === 'geoHowTo') return howToToMarkdown(v, opts)
  if (typeof v === 'string') return escapeMarkdown(v.trim())
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (depth > 3) return ''
  if (Array.isArray(v)) return v.map((x) => valueToMarkdown(x, opts, depth + 1)).filter(Boolean).join('\n\n')
  if (isObj(v)) {
    // A page-builder section or other object: its heading, then its rich text and longer text fields.
    if (v._type === 'reference' || v._ref || v._type === 'image' || v._type === 'file' || v.asset) return ''
    const parts = []
    const heading = loc(v.heading, opts) ?? loc(v.title, opts)
    if (typeof heading === 'string' && heading.trim()) parts.push(`## ${escapeMarkdown(oneLine(heading))}`)
    for (const [k, x] of Object.entries(v)) {
      if (k.startsWith('_') || k === 'heading' || k === 'title' || SKIP.has(k)) continue
      const lv = loc(x, opts)
      if (typeof lv === 'string' && !/^(text|body|content|description|summary|answer|subtitle|lead|intro)$/i.test(k)) continue
      const md = valueToMarkdown(lv, opts, depth + 1)
      if (md) parts.push(md)
    }
    return parts.join('\n\n')
  }
  return ''
}

const KIND_LABEL = { correction: 'Correction', update: 'Update', clarification: 'Clarification' }

/**
 * TES-567: a document's corrections log (options.corrections) as the page's last section, newest first: "- **Correction**
 * (2026-03-03): text". Empty when the log is.
 */
export function correctionsMarkdown(log) {
  const items = (Array.isArray(log) ? log : []).filter((c) => isObj(c) && typeof c.date === 'string' && Number.isFinite(Date.parse(c.date)) && typeof c.text === 'string' && c.text.trim())
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
  if (!items.length) return ''
  const lines = items.map((c) => `- **${KIND_LABEL[c.kind] ?? 'Correction'}** (${new Date(Date.parse(c.date)).toISOString().slice(0, 10)}): ${escapeMarkdown(oneLine(c.text))}`)
  return `\n## Corrections and updates\n\n${lines.join('\n')}\n`
}

/**
 * A document as Markdown with YAML front matter.
 * @param {object} doc
 * `byline` (TES-569): "By A and B. Photos: C." under the summary.
 * @param {{ lang: string, locales?: string[], fallback?: string, title?: string, summary?: string, byline?: string, fields?: string[],
 *   meta?: Record<string, unknown>, titleField?: string, summaryField?: string, skip?: string[],
 *   linkUrl?: (def: object) => string | null, types?: Record<string, (b: object) => string> }} opts
 */
export function documentToMarkdown(doc, opts) {
  const title = opts.title ?? plainText(loc(doc.title ?? doc.name, opts))
  const summary = opts.summary ?? ''
  const parts = [frontMatter({ title, ...(opts.meta ?? {}), summary })]
  if (title) parts.push(`# ${escapeMarkdown(oneLine(title))}`)
  if (summary) parts.push(`> ${escapeMarkdown(oneLine(summary))}`)
  if (opts.byline) parts.push(`_${escapeMarkdown(oneLine(opts.byline))}_`)
  const skip = new Set(['title', 'name', ...(opts.skip ?? [])])
  const keys = opts.fields?.length ? opts.fields : Object.keys(doc).filter((k) => !k.startsWith('_') && !skip.has(k) && !SKIP.has(k))
  for (const k of keys) {
    const raw = k.split('.').reduce((v, p) => (isObj(v) ? loc(v, opts)?.[p] : undefined), doc)
    const v = loc(raw, opts)
    // Without an explicit field list, short strings, numbers and switches are metadata (labels, colours), not body text.
    if (!opts.fields?.length && ['string', 'number', 'boolean'].includes(typeof v)) continue
    const md = valueToMarkdown(v, opts)
    if (md) parts.push(md)
  }
  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}
