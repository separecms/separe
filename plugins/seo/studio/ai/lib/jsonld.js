// Answer-engine structured data: FAQPage, HowTo, Person/Organization entities and the Article that links them.
// Pure ES module. Output is a JSON-LD array; `jsonLdScript` serializes it safely for a <script> tag.
import { isObj, isPortableText, localized, oneLine, plainText } from './text.js'

const loc = (v, o) => localized(v, o.lang, o)
const text = (v, o) => { const x = loc(v, o); return oneLine(isPortableText(x) ? plainText(x) : typeof x === 'string' ? x : '') }
const urls = (v) => (Array.isArray(v) ? v : []).filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u))

/** FAQPage from a `geoFaq` value; null when it has no answered question. */
export function faqJsonLd(faq, o = {}) {
  const items = (Array.isArray(faq?.items) ? faq.items : []).filter(isObj)
    .map((i) => ({ q: text(i.question, o), a: text(i.answer, o) })).filter((i) => i.q && i.a)
  if (!items.length) return null
  return { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: items.map((i) => ({ '@type': 'Question', name: i.q, acceptedAnswer: { '@type': 'Answer', text: i.a } })) }
}

/** HowTo from a `geoHowTo` value; null without steps. `imageUrl(image)` resolves step images (optional). */
export function howToJsonLd(howTo, o = {}) {
  const steps = (Array.isArray(howTo?.steps) ? howTo.steps : []).filter(isObj)
    .map((s) => ({ name: text(s.name, o), text: text(s.text, o), image: s.image && o.imageUrl ? o.imageUrl(s.image) : null }))
    .filter((s) => s.name || s.text)
  if (!steps.length) return null
  const name = text(howTo.name, o) || o.title || 'How to'
  return {
    '@context': 'https://schema.org', '@type': 'HowTo', name,
    ...(text(howTo.description, o) ? { description: text(howTo.description, o) } : {}),
    ...(typeof howTo.totalTime === 'string' && /^P/.test(howTo.totalTime) ? { totalTime: howTo.totalTime } : {}),
    step: steps.map((s, i) => ({ '@type': 'HowToStep', position: i + 1, ...(s.name ? { name: s.name } : {}), text: s.text || s.name, ...(s.image ? { image: s.image } : {}) })),
  }
}

/**
 * Person or Organization from an entity: a `geoEntity` object (`{ kind, name, jobTitle, url, sameAs, knowsAbout }`) or a
 * document with those fields at the top level or under `entity`.
 */
export function entityJsonLd(source, o = {}) {
  if (!isObj(source)) return null
  const e = isObj(source.entity) ? { ...source, ...source.entity } : source
  const name = text(e.name, o) || text(e.title, o)
  if (!name) return null
  const kind = e.kind === 'organization' ? 'Organization' : 'Person'
  const sameAs = urls(e.sameAs)
  const knowsAbout = (Array.isArray(e.knowsAbout) ? e.knowsAbout : []).map((k) => text(k, o)).filter(Boolean)
  return {
    '@type': kind, name,
    ...(kind === 'Person' && text(e.jobTitle, o) ? { jobTitle: text(e.jobTitle, o) } : {}),
    ...(typeof e.url === 'string' && /^https?:\/\//i.test(e.url) ? { url: e.url } : o.url ? { url: o.url } : {}),
    ...(sameAs.length ? { sameAs } : {}),
    ...(knowsAbout.length ? { knowsAbout } : {}),
  }
}

/** TES-569: the schema.org property of a byline role: editing → editor, every other role but author → contributor. */
export const creditProperty = (role) => (role === 'editing' ? 'editor' : 'contributor')

/**
 * The JSON-LD array for a page: an Article (headline, dates, author, publisher, description) plus FAQPage and HowTo
 * when the document has them. `faqs`/`howTos` are the values found in the document. TES-569: `authors` (entities in
 * byline order) become `author` (one Person, or an array of them); `credits` ({ role, entity }) become `editor` (role
 * editing) and `contributor` (photos, contributor and a project's own roles). `author` (one entity) still works.
 */
export function pageJsonLd({ title, url, summary, datePublished, dateModified, author, authors, credits = [], publisher, lang, faqs = [], howTos = [], type = 'Article' }, o = {}) {
  const out = []
  const people = (authors ?? (author ? [author] : [])).map((a) => entityJsonLd(a, o)).filter(Boolean)
  const authorLd = people.length > 1 ? people : people[0] ?? null
  const roles = {}
  for (const c of credits) {
    const e = entityJsonLd(c?.entity, o)
    if (e) (roles[creditProperty(c.role)] ??= []).push(e)
  }
  const one = (list) => (list.length === 1 ? list[0] : list)
  // A ready node (SEO's site identity with its @id) is used as is; a plain entity becomes an Organization.
  const publisherLd = publisher ? (typeof publisher['@type'] === 'string' ? publisher : entityJsonLd({ kind: 'organization', ...publisher }, o)) : null
  if (title) {
    out.push({
      '@context': 'https://schema.org', '@type': type, headline: title.slice(0, 110),
      ...(url ? { url, mainEntityOfPage: url } : {}),
      ...(summary ? { description: summary, abstract: summary } : {}),
      ...(datePublished ? { datePublished } : {}),
      ...(dateModified ? { dateModified } : {}),
      ...(lang ? { inLanguage: lang } : {}),
      ...(authorLd ? { author: authorLd } : {}),
      ...(roles.editor ? { editor: one(roles.editor) } : {}),
      ...(roles.contributor ? { contributor: one(roles.contributor) } : {}),
      ...(publisherLd ? { publisher: publisherLd } : {}),
    })
  }
  for (const f of faqs) { const x = faqJsonLd(f, o); if (x) out.push(x) }
  for (const h of howTos) { const x = howToJsonLd(h, { ...o, title }); if (x) out.push(x) }
  return out
}

/** Serialize JSON-LD for `<script type="application/ld+json">`: `<`, `>` and `&` are escaped so it cannot close the tag. */
export function jsonLdScript(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

/** Every `geoFaq` / `geoHowTo` value in a document (top level, inside arrays of sections, one level of objects). */
export function findAnswerBlocks(doc) {
  const faqs = []
  const howTos = []
  const visit = (v, depth) => {
    if (depth > 4 || v === null || typeof v !== 'object') return
    if (Array.isArray(v)) { for (const x of v) visit(x, depth + 1); return }
    if (v._type === 'geoFaq') { faqs.push(v); return }
    if (v._type === 'geoHowTo') { howTos.push(v); return }
    for (const [k, x] of Object.entries(v)) if (!k.startsWith('_')) visit(x, depth + 1)
  }
  visit(doc, 0)
  return { faqs, howTos }
}
