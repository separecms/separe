// Citation readiness: can an answer engine quote this page and credit it? Pure checks over a document plus a few
// facts only the server knows (its URL, the author entity, robots and firewall). Used by the `seo.citationReady`
// validator (document only), the "AI readiness" panel (live document + server facts) and the seo_ai_audit MCP tool.
import { findAnswerBlocks } from './jsonld.js'
import { isObj, isPortableText, localized, oneLine, pick, plainText, wordCount, words } from './text.js'

export const SUMMARY_MAX_WORDS = 60
/** Fields used as the summary when the summary field is empty. */
export const SUMMARY_FALLBACKS = ['excerpt', 'description']

const FILLER = /^(in this (article|post|guide|page)|this (article|post|guide|page)|we will|we'll|let's|have you ever|welcome)\b/i

/** Every Portable Text array in a document (top level and inside sections), in order. */
export function portableTexts(doc, lang, opts) {
  const out = []
  const visit = (v, depth) => {
    v = localized(v, lang, opts)
    if (depth > 4 || v === null || typeof v !== 'object') return
    if (isPortableText(v)) { out.push(v); return }
    if (Array.isArray(v)) { for (const x of v) visit(x, depth + 1); return }
    for (const [k, x] of Object.entries(v)) if (!k.startsWith('_') && k !== 'seo') visit(x, depth + 1)
  }
  visit(doc, 0)
  return out
}

/** Outbound links (absolute http(s) hrefs) in Portable Text. */
export function outboundLinks(texts, ownOrigin) {
  const links = new Set()
  for (const blocks of texts) for (const b of blocks) {
    for (const d of Array.isArray(b?.markDefs) ? b.markDefs : []) {
      const href = typeof d?.href === 'string' ? d.href : null
      if (href && /^https?:\/\//i.test(href) && (!ownOrigin || !href.startsWith(ownOrigin))) links.add(href)
    }
  }
  return [...links]
}

/** A statistic: a percentage, "3 million", "5x", or a grouped large number ("12,500"). Plain years do not count. */
const STAT = /\d+(?:[.,]\d+)?\s?(?:%|percent\b|per cent\b)|\b\d+(?:[.,]\d+)?\s?(?:million|billion|thousand|times|x)\b|\b\d{1,3}(?:,\d{3})+\b/i

/**
 * Run the checks. `facts` (all optional) come from the server: `{ url, markdownUrl, author: entity | null,
 * authorRef: boolean, authorBySeo: boolean, noindex, searchAllowed, firewallWarnings: [], now }`. Without a fact the
 * check is `skip`; `authorBySeo` (TES-688) skips a missing author that the SEO analysis reports.
 * Returns `{ score, ready, checks: [{ id, title, status: 'pass' | 'warn' | 'fail' | 'skip', message, fix?, path? }], suggestedPatch? }`.
 */
export function citationReadiness(doc, options = {}, facts = {}) {
  const o = { lang: options.lang, locales: options.locales ?? [], fallback: options.fallback }
  const summaryField = options.summaryField || 'summary'
  const publishedField = options.publishedField || 'publishedAt'
  // TES-569: the server names the field that holds the people (the type's byline or author field) in facts.authorField.
  const authorField = facts.authorField || options.authorField || 'author'
  const freshness = Number(options.freshnessMonths ?? 12)
  const now = facts.now ? new Date(facts.now) : new Date()
  const checks = []
  const add = (id, title, status, message, extra = {}) => checks.push({ id, title, status, message, ...extra })

  const texts = portableTexts(doc, o.lang, o)
  const body = texts.map(plainText).join('\n\n')
  const bodyWords = wordCount(body)

  // 1. Summary (TL;DR): present, short, answer-first.
  // The summary field, else an excerpt or description the site already has (llms.txt uses the same fallback).
  let summarySource = summaryField
  let summary = oneLine(plainText(pick(doc, summaryField, o.lang, o) ?? ''))
  for (const f of SUMMARY_FALLBACKS) {
    if (summary) break
    summary = oneLine(plainText(pick(doc, f, o.lang, o) ?? ''))
    summarySource = f
  }
  const from = summarySource !== summaryField ? ` (from "${summarySource}")` : ''
  let suggestedPatch
  if (!summary) {
    const paragraphs = texts.map((bl) => plainText(bl.filter((b) => !b?.style || b.style === 'normal'))).join('\n\n')
    const draft = draftSummary(paragraphs)
    add('summary', 'Summary (TL;DR)', 'fail', 'No summary. Answer engines quote a short, self-contained answer at the top of the page.', {
      path: summaryField, fix: `Write a ${SUMMARY_MAX_WORDS}-word answer-first summary in "${summaryField}" (the main point first, no "In this article").`,
    })
    if (draft) suggestedPatch = { set: { [summaryField]: draft }, note: `A first draft taken from the opening of the text. Review it; for a localized field set "${summaryField}.${o.lang}".` }
  } else if (wordCount(summary) > SUMMARY_MAX_WORDS) {
    add('summary', 'Summary (TL;DR)', 'warn', `The summary${from} has ${wordCount(summary)} words; keep it to ${SUMMARY_MAX_WORDS} or fewer.`, { path: summarySource, fix: 'Shorten the summary to the direct answer.' })
  } else if (FILLER.test(summary) || /\?$/.test(summary)) {
    add('summary', 'Summary (TL;DR)', 'warn', `The summary${from} does not start with the answer.`, { path: summarySource, fix: 'Start with the conclusion, e.g. "X costs Y because Z."' })
  } else add('summary', 'Summary (TL;DR)', 'pass', `${wordCount(summary)} words, answer-first${from}.`)

  // 2. Dates: published, modified, fresh.
  const published = pick(doc, publishedField, o.lang, o) ?? doc._createdAt
  const modified = doc._updatedAt ?? published
  if (!published) add('dates', 'Dates', 'warn', `No publication date ("${publishedField}").`, { path: publishedField, fix: `Set "${publishedField}" so answer engines can judge freshness.` })
  else {
    const age = monthsBetween(new Date(modified), now)
    if (Number.isFinite(age) && freshness > 0 && age > freshness) add('dates', 'Dates', 'warn', `Last updated ${Math.floor(age)} months ago (older than ${freshness}).`, { fix: 'Review the facts and update the page; the modified date follows.' })
    else add('dates', 'Dates', 'pass', `Published ${String(published).slice(0, 10)}, updated ${String(modified).slice(0, 10)}.`)
  }

  // 3. Author with an entity (url or sameAs profiles).
  const authorValue = doc[authorField]
  const hasAuthorRef = facts.authorRef ?? !!(authorValue && (authorValue._ref || (typeof authorValue === 'string' && authorValue) || (Array.isArray(authorValue) && authorValue.length)))
  // TES-688: with the SEO plugin on, its analysis reports the missing author of a type with authors (facts.authorBySeo).
  if (!hasAuthorRef && facts.authorBySeo) add('author', 'Named author', 'skip', 'No author yet: the SEO analysis reports it, with the field to fill.', { path: authorField })
  else if (!hasAuthorRef) add('author', 'Named author', 'warn', `No author ("${authorField}").`, { path: authorField, fix: 'Reference an author: answer engines weigh named, verifiable experts.' })
  else if (facts.author === undefined) add('author', 'Named author', 'pass', 'An author is set.')
  else if (!facts.author) add('author', 'Named author', 'warn', 'The author could not be read (deleted, unpublished or not public).', { path: authorField })
  else {
    const e = isObj(facts.author.entity) ? { ...facts.author, ...facts.author.entity } : facts.author
    const profiles = (Array.isArray(e.sameAs) ? e.sameAs.length : 0) + (e.url ? 1 : 0)
    if (!profiles) add('author', 'Named author', 'warn', `${oneLine(localized(e.name, o.lang, o) ?? 'The author')} has no profile links.`, { fix: 'Add the author\'s website or profiles (LinkedIn, ORCID, Wikipedia) as url / sameAs.' })
    else add('author', 'Named author', 'pass', `${oneLine(localized(e.name, o.lang, o) ?? 'Author')} with ${profiles} profile link${profiles === 1 ? '' : 's'}.`)
  }

  // 4. Sources: outbound links.
  const links = outboundLinks(texts, facts.origin)
  if (bodyWords < 50) add('sources', 'Sources', 'skip', 'Too little text to judge.')
  else if (!links.length) add('sources', 'Sources', 'warn', 'No outbound links to sources.', { fix: 'Link the studies, data or documentation your claims rest on.' })
  else add('sources', 'Sources', 'pass', `${links.length} outbound link${links.length === 1 ? '' : 's'}.`)

  // 5. Statistics with a source in the same paragraph.
  const unsourced = []
  for (const blocks of texts) for (const b of blocks) {
    if (b?._type !== 'block') continue
    const t = plainText([b])
    if (!STAT.test(t)) continue
    const linked = (b.markDefs ?? []).some((d) => typeof d?.href === 'string' && /^https?:/i.test(d.href))
    if (!linked) unsourced.push(words(t, 8))
  }
  if (unsourced.length) add('statistics', 'Statistics cite a source', 'warn', `${unsourced.length} paragraph${unsourced.length === 1 ? ' has' : 's have'} numbers without a link, e.g. "${unsourced[0]}".`, { fix: 'Link the source next to each statistic.' })
  else add('statistics', 'Statistics cite a source', bodyWords < 50 ? 'skip' : 'pass', bodyWords < 50 ? 'Too little text to judge.' : 'No unsourced numbers.')

  // 6. Question-style headings or a FAQ.
  const { faqs, howTos } = findAnswerBlocks(doc)
  const headings = texts.flatMap((bl) => bl.filter((b) => /^h[2-4]$/.test(b?.style ?? '')).map((b) => plainText([b])))
  const questions = headings.filter((hd) => /\?\s*$/.test(hd))
  if (faqs.length || questions.length) add('questions', 'Questions answered', 'pass', faqs.length ? `FAQ with ${faqs.reduce((n, f) => n + (f.items?.length ?? 0), 0)} question(s).` : `${questions.length} question heading(s).`)
  else add('questions', 'Questions answered', bodyWords < 150 ? 'skip' : 'warn', bodyWords < 150 ? 'Short page.' : 'No question-style headings and no FAQ.', bodyWords < 150 ? {} : { fix: 'Phrase some H2s as the questions people ask, or add a FAQ (type geoFaq).' })

  // 7. Lists, steps or tables on longer pages.
  const hasList = texts.some((bl) => bl.some((b) => b?.listItem)) || howTos.length > 0 || texts.some((bl) => bl.some((b) => b?._type === 'table'))
  if (bodyWords < 300) add('structure', 'Lists or steps', 'skip', 'Short page.')
  else add('structure', 'Lists or steps', hasList ? 'pass' : 'warn', hasList ? 'Has lists or steps.' : 'A long page without lists, steps or tables.', hasList ? {} : { fix: 'Break steps and comparisons into lists, a how-to (geoHowTo) or a table.' })

  // 8–10. Server facts: public URL and Markdown version, indexable, crawlable by AI search.
  if (facts.url === undefined) add('url', 'Public URL', 'skip', 'Checked on the server.')
  else if (!facts.url) add('url', 'Public URL', 'fail', 'The document has no public URL, so it cannot be cited.', { fix: 'Publish it and give its type a permalink (Settings › Languages & URLs).' })
  else add('url', 'Public URL', 'pass', facts.url)
  if (facts.markdownUrl !== undefined) add('markdown', 'Markdown version', facts.markdownUrl ? 'pass' : 'warn', facts.markdownUrl ? facts.markdownUrl : 'No Markdown version (the plugin option "markdown" is off or the page has no URL).')
  if (facts.noindex) add('indexable', 'Indexable', 'fail', 'The page is marked noindex, so it is also left out of llms.txt.', { fix: 'Remove noindex if the page should be found.' })
  if (facts.searchAllowed === false) add('crawlable', 'Open to AI search', 'fail', 'robots.txt disallows AI search crawlers.', { fix: 'Set the plugin option search: "allow".' })
  for (const w of facts.firewallWarnings ?? []) if (w.level === 'warning') add('crawlable', 'Open to AI search', 'fail', w.message, { fix: w.hint })

  const scored = checks.filter((c) => c.status !== 'skip')
  const points = scored.reduce((n, c) => n + (c.status === 'pass' ? 1 : c.status === 'warn' ? 0.5 : 0), 0)
  const score = scored.length ? Math.round((points / scored.length) * 100) : 0
  return { score, ready: !checks.some((c) => c.status === 'fail') && score >= 80, checks, ...(suggestedPatch ? { suggestedPatch } : {}) }
}

/** A first summary draft: the opening sentences of the text, at most SUMMARY_MAX_WORDS words. */
export function draftSummary(body) {
  const sentences = oneLine(body).match(/[^.!?]+[.!?]+/g) ?? (oneLine(body) ? [oneLine(body)] : [])
  let out = ''
  for (const s of sentences) {
    const next = `${out} ${s.trim()}`.trim()
    if (wordCount(next) > SUMMARY_MAX_WORDS) break
    out = next
  }
  return out || words(body, SUMMARY_MAX_WORDS)
}

function monthsBetween(a, b) {
  if (Number.isNaN(a.getTime())) return NaN
  return (b.getTime() - a.getTime()) / (30.44 * 24 * 3600 * 1000)
}

/** Issues for the `seo.citationReady` validator: failing and warning checks a document alone can show. */
export function readinessIssues(doc, options) {
  const r = citationReadiness(doc, options)
  return r.checks.filter((c) => (c.status === 'fail' || c.status === 'warn') && ['summary', 'dates', 'author', 'sources', 'statistics', 'questions', 'structure'].includes(c.id))
    .map((c) => ({ message: `Citation readiness: ${c.message}${c.fix ? ` ${c.fix}` : ''}`, level: 'warning' }))
}
