// Content analysis in the style of Yoast SEO, with our own small engine (Yoast's analyser is GPL-3; nothing is copied).
// One function powers the Studio panel, the validators, the MCP tools and the site audit:
//
//   analyze(doc, { options, locale, url, otherKeyphrases, siteHosts, assetAlts, site, isHome, featuredImage, card, authorship, dates, now }) →
//
// `card` is the Share images card for the document's type ({ prefer, template }), or null without one. `noPicture`: the
// dataset is private, so its pages name no share picture and nothing asks for one.
//     { score, readabilityScore, rating, checks: [{ id, group, status, message, fix?, path? }], suggestions: [set ops] }
//
// status: "good" | "improve" | "problem" (traffic lights). English gets the language-specific readability checks
// (transition words, passive voice, Flesch reading ease); other languages get the language-neutral ones.
import { issuesIn } from './links.js'
import { extract, textPath } from './extract.js'

export { textPath }
import { VERTICAL_PRESETS, descriptionFor, presetJsonLd, titleFor } from './meta.js'
import { resolveSettings } from './settings.js'
import { EMPTY_SITE } from './site.js'
import { clampWords, containsPhrase, countPhrase, fleschReadingEase, localized, normalizeSpace, pixelWidth, sentences, words } from './text.js'

const TRANSITIONS = ['accordingly', 'additionally', 'afterward', 'also', 'although', 'besides', 'because', 'but', 'consequently', 'conversely', 'finally', 'first', 'firstly', 'for example', 'for instance', 'furthermore', 'hence', 'however', 'in addition', 'in contrast', 'in fact', 'in short', 'indeed', 'instead', 'likewise', 'meanwhile', 'moreover', 'nevertheless', 'next', 'nonetheless', 'otherwise', 'rather', 'second', 'secondly', 'similarly', 'since', 'so', 'still', 'subsequently', 'then', 'therefore', 'thus', 'to summarize', 'ultimately', 'whereas', 'while', 'yet']
const BE = /\b(am|is|are|was|were|be|been|being|get|gets|got|gotten)\b/i
const PARTICIPLE = /\b\w+(ed|en)\b|\b(made|done|built|written|seen|known|given|taken|found|held|kept|left|meant|paid|put|read|said|sent|set|shown|sold|told|thought|understood|won)\b/i

const SCORE = { good: 1, improve: 0.5, problem: 0 }
const avg = (list) => (list.length ? Math.round((list.reduce((n, c) => n + SCORE[c.status], 0) / list.length) * 100) : 100)
export const ratingOf = (score) => (score >= 70 ? 'good' : score >= 40 ? 'ok' : 'bad')

/**
 * The title as search engines will show it, through the same cascade as the website (meta.js titleFor): the meta title,
 * else the document title through the type or site template (the homepage: `{siteName} – {tagline}`). `opts.site` is
 * the site defaults (siteDefaults()), `opts.isHome` whether the document is a front page.
 */
export function effectiveTitle(x, _settings, opts = {}) {
  const t = titleFor({ x, isHome: !!opts.isHome, site: opts.site ?? EMPTY_SITE })
  return { text: t.text, from: t.source?.level === 'document' && /\.metaTitle(\.[^.]+)?$/.test(t.source.field) ? 'seo' : t.text ? (t.source?.level === 'document' ? 'title' : 'template') : null, source: t.source }
}
export function effectiveDescription(x, settings, opts = {}) {
  const d = descriptionFor({ x, isHome: !!opts.isHome, site: opts.site ?? EMPTY_SITE, max: settings.descriptionMax })
  const s = d.source
  return { text: d.text, from: !s ? null : s.level === 'site' ? 'default' : /\.metaDescription(\.[^.]+)?$/.test(s.field) ? 'seo' : x.summary.path && s.field === x.summary.path ? s.field : 'body', source: s }
}

export function analyze(doc, ctx = {}) {
  const locale = ctx.locale ?? 'en'
  const settings = ctx.settings ?? resolveSettings(ctx.options ?? {}, ctx.site)
  // 0.44 (TES-421): the texts in `locale` (per language in field-level types); `defaultLocale`, `fallbacks` and
  // `perLanguage` as in extract(). Paths of per-language texts carry the locale (`seo.metaTitle.sk`).
  const x = extract(doc, { seoField: settings.seoField, locale, defaultLocale: ctx.defaultLocale, fallbacks: ctx.fallbacks, perLanguage: ctx.perLanguage, titleField: ctx.titleField })
  const seoPath = x.seoPath
  const tp = (name) => textPath(x, name)
  const checks = []
  const add = (group, id, status, message, extra = {}) => checks.push({ id, group, status, message, ...extra })
  const lang = String(locale).toLowerCase().split(/[-_]/)[0]

  // ---------------------------------------------------------------- meta
  const site = ctx.site ?? EMPTY_SITE
  const home = { site, isHome: !!ctx.isHome, featured: ctx.featuredImage ?? null, card: ctx.card ?? null, noPicture: !!ctx.noPicture }
  const title = effectiveTitle(x, settings, home)
  const tpx = pixelWidth(title.text, 20)
  if (!title.text) add('seo', 'title-length', 'problem', 'There is no SEO title and no document title.', { fix: 'Write an SEO title of 50–60 characters.', path: tp('metaTitle') })
  else if (tpx > settings.titleWidthPx) add('seo', 'title-length', 'improve', `The SEO title is ${tpx} px wide; search results cut it after ${settings.titleWidthPx} px.`, { fix: 'Shorten the SEO title.', path: tp('metaTitle') })
  else if (tpx < settings.titleWidthPx * 0.45) add('seo', 'title-length', 'improve', `The SEO title is short (${tpx} of ${settings.titleWidthPx} px).`, { fix: 'Use the space: add what the page offers or your brand.', path: tp('metaTitle') })
  else add('seo', 'title-length', 'good', `The SEO title has a good width (${tpx} of ${settings.titleWidthPx} px)${title.from === 'template' ? (ctx.isHome ? ', from the site name and tagline' : ', from the title template') : ''}.`)

  const desc = effectiveDescription(x, settings, home)
  const dl = [...desc.text].length
  if (!x.metaDescription) add('seo', 'description-length', desc.text ? 'improve' : 'problem', desc.text ? `There is no meta description; search engines may use "${desc.text.slice(0, 40)}…" or pick text from the page.` : 'There is no meta description.', { fix: `Write a meta description of ${settings.descriptionMin}–${settings.descriptionMax} characters.`, path: tp('metaDescription') })
  else if (dl < settings.descriptionMin) add('seo', 'description-length', 'improve', `The meta description is short (${dl} characters).`, { fix: `Aim for ${settings.descriptionMin}–${settings.descriptionMax} characters.`, path: tp('metaDescription') })
  else if (dl > settings.descriptionMax) add('seo', 'description-length', 'improve', `The meta description is long (${dl} characters); it will be cut.`, { fix: `Keep it under ${settings.descriptionMax} characters.`, path: tp('metaDescription') })
  else add('seo', 'description-length', 'good', `The meta description has a good length (${dl} characters).`)

  // ---------------------------------------------------------------- keyphrase
  const kp = x.keyphrase
  if (settings.keyphrase) {
    if (!kp) add('seo', 'keyphrase', 'improve', 'No focus keyphrase is set.', { fix: 'Set the search phrase you want this page to rank for.', path: tp('focusKeyphrase') })
    else {
      const phrases = [kp, ...x.synonyms]
      const anyIn = (t) => phrases.some((p) => containsPhrase(t, p))
      const n = words(kp).length
      add('seo', 'keyphrase-length', n <= 4 ? 'good' : 'improve', n <= 4 ? `The keyphrase has ${n} word${n === 1 ? '' : 's'}.` : `The keyphrase is long (${n} words).`, n > 4 ? { fix: 'Use at most four content words.', path: tp('focusKeyphrase') } : {})
      add('seo', 'keyphrase-title', anyIn(title.text) ? 'good' : 'improve', anyIn(title.text) ? 'The SEO title contains the keyphrase.' : 'The SEO title does not contain the keyphrase.', anyIn(title.text) ? {} : { fix: 'Put the keyphrase in the SEO title, near the start.', path: tp('metaTitle') })
      add('seo', 'keyphrase-description', anyIn(desc.text) ? 'good' : 'improve', anyIn(desc.text) ? 'The meta description contains the keyphrase.' : 'The meta description does not contain the keyphrase.', anyIn(desc.text) ? {} : { fix: 'Use the keyphrase in the meta description.', path: tp('metaDescription') })
      if (x.slug || doc?.slug !== undefined) add('seo', 'keyphrase-slug', anyIn(x.slug.replace(/[-_/]/g, ' ')) ? 'good' : 'improve', anyIn(x.slug.replace(/[-_/]/g, ' ')) ? 'The slug contains the keyphrase.' : 'The slug does not contain the keyphrase.', anyIn(x.slug.replace(/[-_/]/g, ' ')) ? {} : { fix: 'Use the keyphrase words in the slug (only before the page is public: changing a URL adds a redirect).', path: 'slug' })
      if (x.hasBody) {
        const intro = x.paragraphs[0]?.text ?? ''
        add('seo', 'keyphrase-intro', anyIn(intro) ? 'good' : 'improve', anyIn(intro) ? 'The first paragraph contains the keyphrase.' : 'The keyphrase is not in the first paragraph.', anyIn(intro) ? {} : { fix: 'Mention the keyphrase in the introduction.', path: x.paragraphs[0]?.path })
        const subs = x.headings.filter((h) => h.level >= 2 && h.level <= 3)
        if (subs.length) add('seo', 'keyphrase-subheading', subs.some((h) => anyIn(h.text)) ? 'good' : 'improve', subs.some((h) => anyIn(h.text)) ? 'A subheading contains the keyphrase.' : 'No H2 or H3 subheading contains the keyphrase.', subs.some((h) => anyIn(h.text)) ? {} : { fix: 'Use the keyphrase (or a synonym) in a subheading.', path: subs[0].path })
        const total = words(x.text).length
        if (total >= 100) {
          const hits = phrases.reduce((s, p) => s + countPhrase(x.text, p), 0)
          const density = Math.round((hits * words(kp).length / total) * 1000) / 10
          if (density > 3) add('seo', 'keyphrase-density', 'problem', `The keyphrase appears ${hits} times (${density}%), which reads as keyword stuffing.`, { fix: 'Use it less often; write for people.' })
          else if (density < 0.5) add('seo', 'keyphrase-density', 'improve', `The keyphrase appears ${hits} time${hits === 1 ? '' : 's'} (${density}%).`, { fix: 'Use the keyphrase or synonyms a few more times (0.5–3%).' })
          else add('seo', 'keyphrase-density', 'good', `Keyphrase density is ${density}% (${hits} times).`)
        }
      }
      // Per language (0.44): another document's keyphrase in the same language (or one without a language) competes.
      const others = (ctx.otherKeyphrases ?? []).filter((o) => o.id !== x.id && o.keyphrase && (!o.lang || o.lang === locale) && o.keyphrase.trim().toLowerCase() === kp.toLowerCase())
      if (ctx.otherKeyphrases) add('seo', 'keyphrase-unique', others.length ? 'problem' : 'good', others.length ? `The keyphrase is already the focus of ${others.length} other document${others.length === 1 ? '' : 's'} (${others.slice(0, 3).map((o) => o.title || o.id).join(', ')}).` : 'The keyphrase is not used on another document.', others.length ? { fix: 'Pick a different keyphrase so pages do not compete.', path: tp('focusKeyphrase'), documents: others.map((o) => o.id) } : {})
    }
  }

  // ---------------------------------------------------------------- body: length, links, images
  if (x.hasBody) {
    const total = words(x.text).length
    const min = settings.minWords
    add('seo', 'text-length', total >= min ? 'good' : total >= min * 0.66 ? 'improve' : 'problem', `The text has ${total} words${total >= min ? '' : `; aim for at least ${min}`}.`, total >= min ? {} : { fix: 'Add useful detail: answer the questions the page raises.' })
    const internal = x.links.filter((l) => l.ref || isInternal(l.href, ctx.siteHosts))
    const external = x.links.filter((l) => !l.ref && !isInternal(l.href, ctx.siteHosts))
    add('seo', 'links-internal', internal.length ? 'good' : 'improve', internal.length ? `${internal.length} internal link${internal.length === 1 ? '' : 's'}.` : 'No internal links.', internal.length ? {} : { fix: 'Link to related pages of this site.' })
    add('seo', 'links-external', external.length ? 'good' : 'improve', external.length ? `${external.length} outbound link${external.length === 1 ? '' : 's'}.` : 'No outbound links.', external.length ? {} : { fix: 'Link to a source that backs your claims.' })
    if (settings.externalNofollow && external.length) {
      const followed = external.filter((l) => !l.nofollow)
      if (followed.length) add('seo', 'links-nofollow', 'improve', `${followed.length} outbound link${followed.length === 1 ? ' is' : 's are'} followed; this project asks for rel="nofollow".`, { fix: 'Mark outbound links nofollow.', path: followed[0].path })
    }
  }
  // TES-563: links that lead nowhere or go through a redirect (the server's findings, for the links still on the page).
  if (ctx.linkIssues?.length) {
    const { dead, redirected } = issuesIn(doc, ctx.linkIssues, { seoField: settings.seoField })
    const names = (list) => [...new Set(list.map((i) => i.at.text || i.href || i.ref))].slice(0, 3).map((t) => `“${t}”`).join(', ')
    if (dead.length) add('seo', 'links-broken', 'problem', `${dead.length} link${dead.length === 1 ? ' leads' : 's lead'} nowhere: ${names(dead)}.`, { fix: 'Link to a page that exists, or remove the link. SEO › Links says what is wrong with each.', path: dead[0].at.path })
    if (redirected.length) add('seo', 'links-redirected', 'improve', `${redirected.length} link${redirected.length === 1 ? ' goes' : 's go'} through a redirect: ${names(redirected)}.`, { fix: 'Link to the new address.', path: redirected[0].at.path })
  }
  const alts = ctx.assetAlts ?? {}
  const images = x.images.map((i) => ({ ...i, alt: i.alt || alts[i.ref] || '' }))
  const missing = images.filter((i) => !i.alt)
  if (images.length) add('seo', 'image-alt', missing.length ? 'problem' : 'good', missing.length ? `${missing.length} of ${images.length} image${images.length === 1 ? '' : 's'} have no alt text.` : (images.length === 1 ? 'The image has alt text.' : `All ${images.length} images have alt text.`), missing.length ? { fix: 'Describe each image in its alt text (run_agent_action "altText" can draft them).', path: missing[0].path, paths: missing.map((i) => i.path) } : {})
  else if (x.hasBody) add('seo', 'image-alt', 'improve', 'The page has no images.', { fix: 'Add an image with alt text that shows the topic.' })

  // ---------------------------------------------------------------- canonical, robots, sharing
  if (x.canonical) {
    if (!/^https?:\/\/[^\s/]+/.test(x.canonical)) add('seo', 'canonical', 'problem', `The canonical URL "${x.canonical}" is not absolute.`, { fix: 'Use a full https:// URL, or leave it empty to use the page URL.', path: tp('canonical') })
    else if (ctx.url && stripSlash(x.canonical) !== stripSlash(ctx.url)) add('seo', 'canonical', 'improve', `The canonical URL points to another page (${x.canonical}); this page is left out of the sitemap.`, { fix: 'Leave canonical empty unless this page duplicates another one.', path: tp('canonical') })
    else add('seo', 'canonical', 'good', 'The canonical URL is this page.')
  }
  if (x.robots.noIndex) add('seo', 'noindex', 'improve', 'This page asks search engines not to index it (noindex).', { fix: 'Turn noIndex off if the page should be found.', path: `${seoPath}.noIndex` })
  // The share image through the same order as the website (meta.js resolvePage); the message names where it comes from.
  const share = shareImageSource(x, images, { featured: ctx.featuredImage, site, isHome: !!ctx.isHome, card: ctx.card ?? null })
  if (!ctx.noPicture) add('seo', 'social-image', share ? 'good' : 'improve', share ? share.message : 'There is no share image for social networks.',
    share ? { source: share.source } : { fix: ctx.featuredImage ? 'Set the featured image, or an Open Graph image (1200 × 630 px) in the SEO fields.' : 'Set an Open Graph image (1200 × 630 px), or a default share image in the site settings.', path: ctx.featuredImage || `${seoPath}.ogImage` })
  for (const [i, j] of (Array.isArray(x.seo.jsonLd) ? x.seo.jsonLd : []).entries()) {
    if (j?.preset === 'Custom' || (j?.json && !VERTICAL_PRESETS.includes(j?.preset))) {
      try { JSON.parse(j.json ?? '') } catch { add('seo', 'jsonld', 'problem', `Structured data ${i + 1} is not valid JSON.`, { fix: 'Fix the JSON-LD (validate it at validator.schema.org).', path: `${seoPath}.jsonLd[${i}].json` }) }
    } else if (VERTICAL_PRESETS.includes(j?.preset)) {
      // TES-589: the same object the website gets (meta.js presetJsonLd), checked against Google's required and
      // recommended properties. Only gaps are reported, like the Custom preset's JSON check.
      const node = presetJsonLd(j, { doc, x, site, meta: { title: title.text, description: desc.text, canonical: ctx.url ?? null }, locale, origin: originOf(ctx.url), dates: ctx.dates, paywallSelectors: settings.paywallSelectors })
      // TES-558: the byline's authors are the `author` check's (below); an article preset only reports them for types without one.
      const gaps = presetGaps(j.preset, node, { doc, item: j, now: ctx.now, authored: !!ctx.authorship?.field, imaged: x.images.length > 0 })
      const at = `${seoPath}.jsonLd[${i}]`
      const label = `Structured data ${i + 1} (${j.preset})`
      if (gaps.required.length) add('seo', 'jsonld', 'problem', `${label} is missing ${listOf(gaps.required.map((g) => g.property))}. ${WHY[j.preset]}`, { fix: `Set ${gaps.required.map((g) => g.hint).join('; ')}.`, path: `${at}.${gaps.required[0].field}`, preset: j.preset, missing: gaps.required.map((g) => g.property) })
      if (gaps.expired) add('seo', 'jsonld', 'problem', `${label} has expired (validThrough ${gaps.expired}): Google asks for expired job postings to be removed.`, { fix: 'Unpublish the posting, or move validThrough when it is still open.', path: `${at}.validThrough`, preset: j.preset })
      if (gaps.recommended.length) add('seo', 'jsonld', 'improve', `${label} has no ${listOf(gaps.recommended.map((g) => g.property))} (recommended).`,{ fix: `Set ${gaps.recommended.map((g) => g.hint).join('; ')}.`, path: `${at}.${gaps.recommended[0].field}`, preset: j.preset, missing: gaps.recommended.map((g) => g.property) })
      // TES-558: values that are there but wrong (a rating without a count, a review without an author, two variants with one SKU).
      for (const w of gaps.invalid) add('seo', 'jsonld', w.level === 'improve' ? 'improve' : 'problem', `${label}: ${w.message}`, { fix: w.fix, path: `${at}.${w.field}`, preset: j.preset })
    }
  }

  // ---------------------------------------------------------------- paywalled content and the news sitemap (TES-558)
  if (doc?.isAccessibleForFree === false && !settings.paywallSelectors?.length) {
    add('seo', 'paywall', 'improve', 'This page is marked as not free to read (isAccessibleForFree is false), but the SEO settings name no CSS class for the paywalled section, so the markup cannot say which part is paywalled.',
      { fix: 'Set the class your website wraps the paywalled part in: Settings › Modules & plugins › SEO › Structured data › Paywalled section class, or update_plugin_settings { plugin: "seo", section: "structured", values: { paywallSelector: ".paywall" } } (admin).', path: 'isAccessibleForFree' })
  }
  if (settings.news?.types?.includes(x.type)) {
    const field = ctx.dates?.published || 'publishedAt'
    const raw = localized(doc?.[field], locale) ?? doc?.publishedAt
    if (!Number.isFinite(Date.parse(String(raw ?? '')))) add('seo', 'news-sitemap', 'improve', `This type is in the Google News sitemap, but the page has no publication date (${field}), so the news sitemap leaves it out.`, { fix: `Set ${field}; publishing fills it when the type keeps publishing dates (options.dates.published).`, path: field })
  }

  // ---------------------------------------------------------------- authorship (TES-688)
  // E-E-A-T: a page of a type with authors (a byline or an author reference) names who wrote it. `ctx.authorship` comes
  // from authorFacts() over the core's reading of authorship; types without an authorship field get no check.
  const by = ctx.authorship
  if (by?.field) {
    const where = by.title ? `${by.title} ("${by.field}")` : `"${by.field}"`
    add('seo', 'author', by.authors ? 'good' : 'improve', by.authors ? (by.authors === 1 ? 'An author is named.' : `${by.authors} authors are named.`) : 'No author is named.',
      by.authors ? {} : { fix: `Add a person with the role Author to ${where}: search engines and answer engines weigh who wrote a page.`, path: by.field })
  }

  // ---------------------------------------------------------------- readability
  if (settings.readability !== 'off' && x.hasBody) {
    const h1 = x.headings.filter((h) => h.level === 1)
    add('readability', 'single-h1', h1.length ? 'problem' : 'good', h1.length ? `The body has ${h1.length} H1 heading${h1.length === 1 ? '' : 's'}; the title is the page's H1.` : 'The body has no extra H1.', h1.length ? { fix: 'Use H2 for sections.', path: h1[0].path } : {})
    let prev = 1
    const skipped = x.headings.find((h) => { const bad = h.level > prev + 1; prev = h.level; return bad })
    if (x.headings.length) add('readability', 'heading-order', skipped ? 'improve' : 'good', skipped ? `Heading levels skip from H${x.headings[x.headings.indexOf(skipped) - 1]?.level ?? 1} to H${skipped.level} ("${skipped.text.slice(0, 40)}").` : 'Headings are in order.', skipped ? { fix: 'Do not skip heading levels.', path: skipped.path } : {})
    let run = 0
    let longRun = 0
    for (const b of [...x.paragraphs.map((p) => ({ ...p, h: false })), ...x.headings.map((h) => ({ ...h, h: true }))].sort((a, b) => a.order - b.order)) {
      if (b.h) run = 0
      else { run += words(b.text).length; longRun = Math.max(longRun, run) }
    }
    if (words(x.text).length > 300) add('readability', 'subheadings', longRun > 300 ? 'improve' : 'good', longRun > 300 ? `A section runs ${longRun} words without a subheading.` : 'Subheadings break up the text.', longRun > 300 ? { fix: 'Add a subheading at least every 300 words.' } : {})
    const longParas = x.paragraphs.filter((p) => !p.list && words(p.text).length > 150)
    add('readability', 'paragraph-length', longParas.length ? 'improve' : 'good', longParas.length ? `${longParas.length} paragraph${longParas.length === 1 ? ' is' : 's are'} longer than 150 words.` : 'Paragraphs are short.', longParas.length ? { fix: 'Split long paragraphs.', path: longParas[0].path } : {})
    const all = x.paragraphs.flatMap((p) => sentences(p.text))
    if (all.length >= 3) {
      const long = all.filter((s) => words(s).length > 20)
      const share = Math.round((long.length / all.length) * 100)
      add('readability', 'sentence-length', share > 25 ? 'improve' : 'good', `${share}% of sentences have more than 20 words${share > 25 ? ' (aim for at most 25%)' : ''}.`, share > 25 ? { fix: 'Shorten long sentences.' } : {})
      const starts = all.map((s) => words(s)[0])
      let same = 1
      let worst = 1
      for (let i = 1; i < starts.length; i++) { same = starts[i] === starts[i - 1] ? same + 1 : 1; worst = Math.max(worst, same) }
      if (worst >= 3) add('readability', 'sentence-starts', 'improve', `${worst} sentences in a row start with the same word.`, { fix: 'Vary how sentences begin.' })
      if (lang === 'en') {
        const passive = all.filter((s) => BE.test(s) && PARTICIPLE.test(s.replace(BE, ''))).length
        const pShare = Math.round((passive / all.length) * 100)
        add('readability', 'passive-voice', pShare > 10 ? 'improve' : 'good', `${pShare}% of sentences use the passive voice${pShare > 10 ? ' (aim for at most 10%)' : ''}.`, pShare > 10 ? { fix: 'Prefer active sentences: who does what.' } : {})
        const trans = all.filter((s) => { const t = ` ${words(s).join(' ')} `; return TRANSITIONS.some((w) => t.includes(` ${w} `)) }).length
        const tShare = Math.round((trans / all.length) * 100)
        add('readability', 'transition-words', tShare >= 30 ? 'good' : tShare >= 20 ? 'improve' : 'problem', `${tShare}% of sentences contain a transition word${tShare >= 30 ? '' : ' (aim for 30%)'}.`, tShare >= 30 ? {} : { fix: 'Connect ideas with words like "however", "because", "for example".' })
        const fre = fleschReadingEase(x.paragraphs.map((p) => p.text).join(' '))
        if (fre !== null) add('readability', 'flesch', fre >= 60 ? 'good' : fre >= 50 ? 'improve' : 'problem', `Flesch reading ease is ${fre} (${fre >= 60 ? 'easy to read' : fre >= 50 ? 'fairly difficult' : 'difficult'}).`, fre >= 60 ? {} : { fix: 'Use shorter sentences and simpler words.' })
      }
    }
  }

  const seo = checks.filter((c) => c.group === 'seo')
  const readability = checks.filter((c) => c.group === 'readability')
  const score = avg(seo)
  return {
    id: x.id, type: x.type, locale, score, rating: ratingOf(score), readabilityScore: readability.length ? avg(readability) : null,
    readabilityRating: readability.length ? ratingOf(avg(readability)) : null, languageChecks: lang === 'en',
    title: { text: title.text, px: tpx, max: settings.titleWidthPx, from: title.from },
    description: { text: desc.text, chars: dl, min: settings.descriptionMin, max: settings.descriptionMax, from: desc.from },
    keyphrase: kp || null, robots: x.robots, checks, suggestions: suggest(x, settings, doc, home),
  }
}

/**
 * TES-688: the facts of the `author` check: `{ field, title?, authors }` (the field that holds the people, its title and
 * how many credits have the role "author"), or null for a type without an authorship field (no check). `authorship`
 * names the field (`ctx.schema.authorship(type)` on the server, `authorshipField(typeDef)` from @separecms/studio in the
 * Studio) and `credits` are the document's (`ctx.schema.authorsOf(doc)`, `authorsOf(doc, typeDef)`): the core's one
 * reading of authorship, so the editor, the audits and the AI visibility part agree on who wrote a page.
 */
export function authorFacts(authorship, credits) {
  if (!authorship?.field) return null
  return { field: authorship.field, ...(authorship.title ? { title: authorship.title } : {}), authors: (Array.isArray(credits) ? credits : []).filter((c) => c?.role === 'author').length }
}

/**
 * `set` operations an agent can apply with edit_document (dry run first): only empty SEO fields are filled, never
 * overwritten. Deterministic; for written-by-AI variants use run_agent_action "seo".
 */
export function suggest(x, settings, doc, home = {}) {
  const ops = []
  const base = x.seoPath
  if (!x.metaTitle && x.title.value) {
    const t = effectiveTitle(x, settings, home).text
    const fits = pixelWidth(t, 20) <= settings.titleWidthPx
    ops.push({ op: 'set', path: textPath(x, 'metaTitle'), value: fits ? t : x.title.value, reason: 'No SEO title: the document title' + (fits && t !== x.title.value ? ' through the title template' : '') })
  }
  if (!x.metaDescription) {
    const src = x.summary.value || x.paragraphs.map((p) => p.text).join(' ')
    if (src) ops.push({ op: 'set', path: textPath(x, 'metaDescription'), value: clampWords(src, settings.descriptionMax), reason: `No meta description: the ${x.summary.value ? x.summary.path : 'opening text'}, cut at ${settings.descriptionMax} characters` })
  }
  // A featured image is the share image already (0.43, TES-413): copying it into the SEO fields would only pin it.
  // So is a generated share card (TES-742): an image in seo.ogImage would replace it.
  const ogMissing = !home.card && !home.noPicture && !x.images.some((i) => i.inSeo) && !(home.featured && x.images.some((i) => i.path === home.featured))
  const main = x.images.find((i) => !i.inSeo && MAIN_IMAGES.includes(i.path))
  if (ogMissing && main && doc) ops.push({ op: 'set', path: `${base}.ogImage`, value: { _type: 'image', asset: { _type: 'reference', _ref: main.ref }, ...(main.alt ? { alt: main.alt } : {}) }, reason: `No share image: the ${main.path} image` })
  return ops
}

const MAIN_IMAGES = ['mainImage', 'image', 'cover', 'heroImage', 'featuredImage']

/**
 * 0.43 (TES-413): where the share image comes from, in the website's order: the SEO share image → the type's featured
 * image → a main image by name (mainImage, image, cover, heroImage, featuredImage) → the type's default → the site's.
 * The Share images card (`card`) comes after the SEO share image, or after the document's images with `prefer: "image"`.
 * `{ source, message }` (source: seo | card | featured | main | type | site), or null when there is none.
 */
export function shareImageSource(x, images, { featured = null, site = EMPTY_SITE, isHome = false, card = null } = {}) {
  const at = (path) => images.find((i) => i.path === path)
  if (at(`${x.seoPath}.ogImage`)) return { source: 'seo', path: `${x.seoPath}.ogImage`, message: 'The share image is the one set in the SEO fields (Open Graph image).' }
  // TES-742: the Share images card (`card`: the type gets cards), as on the website (meta.js applyCard): after
  // seo.ogImage, or after the document's own images when the type prefers them (options.og.prefer: "image").
  const generated = card ? { source: 'card', message: `The generated share card is the share image (Share images${card.template ? ` › ${card.template} template` : ''}).` } : null
  if (generated && card.prefer !== 'image') return generated
  if (featured && at(featured)) return { source: 'featured', path: featured, message: `The featured image${featured === 'featuredImage' ? '' : ` (${featured})`} is the share image.` }
  const main = MAIN_IMAGES.find((k) => k !== featured && at(k))
  if (main) return { source: 'main', path: main, message: `The ${main} image is the share image (found by its name; no featured image or SEO share image is set).` }
  if (generated) return generated
  if (!isHome && site.types?.[x.type]?.image) return { source: 'type', message: 'The content type\'s default share image is used (site settings).' }
  if (site.image) return { source: 'site', message: 'The site\'s default share image is used.' }
  return null
}

/** Why a vertical preset's required properties matter (the first sentence of its `jsonld` problem). */
const WHY = {
  JobPosting: 'Google job search ignores incomplete postings.',
  Product: 'Google shows product results only with a name and an offer, a rating or a review.',
  ProductGroup: 'Google reads variants only from a group with a name, an ID and its variants.',
  RealEstateListing: 'Search engines cannot tell what is offered, for how much and where.',
  RealEstateAgent: 'Google reads a local business by its name, address and phone.',
}
const gap = (property, field, hint) => ({ property, field, hint })

/**
 * TES-589: what a vertical preset's JSON-LD (`node`, from presetJsonLd()) lacks. `required`: what Google requires
 * (JobPosting: title, description, datePosted, hiringOrganization, and jobLocation unless the job is remote, then
 * applicantLocationRequirements) or what the markup is pointless without (RealEstateListing: name, the price and
 * currency unless the price is on request, the address or map location; RealEstateAgent: name, address, telephone). `recommended`:
 * Google's recommended properties (JobPosting: validThrough, employmentType, baseSalary, identifier; RealEstateListing:
 * datePosted). `expired`: the validThrough of a job posting that has passed (`now`: a time, default the current one).
 * Each gap is `{ property, field, hint }`: `field` is the `seoJsonLd` field to set. TES-558: NewsArticle and
 * LiveBlogPosting report Google's recommended Article properties (`authored`: the type has a byline, whose own check
 * reports missing authors); Product needs a name and one of offers, aggregateRating or review; ProductGroup a name, a
 * productGroupID and variants. `invalid` lists values that are there but wrong (`{ field, message, fix, level? }`):
 * ratings without a count or off their scale, reviews without an author or rating, variants without a unique ID.
 */
export function presetGaps(preset, node, { doc = null, item = {}, now, authored = false, imaged = false } = {}) {
  const n = node ?? {}
  const required = []
  const recommended = []
  const invalid = []
  let expired = null
  if (preset === 'JobPosting') {
    if (!n.title) required.push(gap('title', 'name', 'name (or a title on the document)'))
    if (!n.description) required.push(gap('description', 'description', 'description (or a body on the document)'))
    if (!n.datePosted) required.push(gap('datePosted', 'datePosted', 'datePosted (or a datePosted or publishedAt field on the document)'))
    if (!n.hiringOrganization?.name) required.push(gap('hiringOrganization', 'organization', 'organization (or the site name in the site settings)'))
    if (n.jobLocationType === 'TELECOMMUTE') {
      if (!n.applicantLocationRequirements) required.push(gap('applicantLocationRequirements', 'country', 'country: where remote applicants must live'))
    } else if (!n.jobLocation) required.push(gap('jobLocation', 'locality', 'locality and country (or a city and country on the document), or remote'))
    if (!n.validThrough) recommended.push(gap('validThrough', 'validThrough', 'validThrough: the last day to apply'))
    if (!n.employmentType) recommended.push(gap('employmentType', 'employmentType', 'employmentType, e.g. FULL_TIME'))
    if (!n.baseSalary) recommended.push(gap('baseSalary', 'salaryMin', 'salaryMin or salaryMax with priceCurrency'))
    if (!n.identifier) recommended.push(gap('identifier', 'identifier', 'identifier (or an externalId field on the document)'))
    const end = endOf(n.validThrough)
    const at = now === undefined ? Date.now() : typeof now === 'number' ? now : Date.parse(now)
    if (end !== undefined && end <= at) expired = n.validThrough
  } else if (preset === 'RealEstateListing') {
    if (!n.name) required.push(gap('name', 'name', 'name (or a title on the document)'))
    const onRequest = item?.price === undefined && doc?.priceOnRequest === true
    if (!onRequest && !n.offers?.price) required.push(gap('price', 'price', 'price (or a price field on the document)'))
    if (!onRequest && !n.offers?.priceCurrency) required.push(gap('priceCurrency', 'priceCurrency', 'priceCurrency, e.g. EUR (or a currency field on the document)'))
    if (!n.about?.address && !n.about?.geo) required.push(gap('address', 'address', 'address, locality and country (or an address or a map location on the document)'))
    if (!n.datePosted) recommended.push(gap('datePosted', 'datePosted', 'datePosted (or a datePosted or publishedAt field on the document)'))
  } else if (preset === 'RealEstateAgent') {
    if (!n.name) required.push(gap('name', 'name', 'name (or a name on the document)'))
    if (!n.address) required.push(gap('address', 'address', 'address, locality and country (or an address on the document)'))
    if (!n.telephone) required.push(gap('telephone', 'telephone', 'telephone (or a phone field on the document)'))
  } else if (preset === 'NewsArticle' || preset === 'LiveBlogPosting') {
    // Google's Article markup has no required properties; these are its recommended ones.
    if (!n.headline) recommended.push(gap('headline', 'name', 'name (or a title on the document)'))
    if (!n.image && !imaged) recommended.push(gap('image', 'name', 'a featured or main image on the document, or an SEO share image')) // the analysis has no asset URLs: an image on the page counts
    if (!n.datePublished) recommended.push(gap('datePublished', 'name', 'the document\'s published date (options.dates.published, or publishedAt)'))
    if (!n.author && !authored) recommended.push(gap('author', 'name', 'a byline or author field on the type, with the people who wrote it'))
    if (preset === 'LiveBlogPosting') {
      if (!n.coverageStartTime) recommended.push(gap('coverageStartTime', 'coverageStartTime', 'coverageStartTime: when the live coverage begins'))
      if (!n.liveBlogUpdate) recommended.push(gap('liveBlogUpdate', 'updatesField', `updates in the document's ${item?.updatesField || 'liveUpdates'} field (headline, text and time), or updatesField naming the field that has them`))
      const undated = (n.liveBlogUpdate ?? []).filter((u) => !u.datePublished).length
      if (undated) invalid.push({ field: 'updatesField', level: 'improve', message: `${undated} live update${undated === 1 ? ' has' : 's have'} no time.`, fix: 'Give every update its time (time, datePublished or publishedAt): readers and search engines order updates by it.' })
    }
  } else if (preset === 'Product' || preset === 'ProductGroup') {
    if (!n.name) required.push(gap('name', 'name', 'name (or a title on the document)'))
    if (preset === 'Product' && !n.offers && !n.aggregateRating && !n.review) required.push(gap('offers', 'price', 'a price (offers), a rating or a review'))
    if (preset === 'ProductGroup') {
      if (!n.productGroupID) required.push(gap('productGroupID', 'productGroupID', 'productGroupID: the parent SKU of the variants (or a productGroupID field on the document)'))
      if (!n.hasVariant) required.push(gap('hasVariant', 'variants', 'variants (or a variants field on the document) with a SKU or GTIN each'))
      else if (!n.variesBy) recommended.push(gap('variesBy', 'variesBy', 'variesBy, or color, size, material, pattern or suggestedGender on the variants'))
      if (!n.brand) recommended.push(gap('brand', 'brand', 'brand (or a brand field on the document)'))
      const variants = n.hasVariant ?? []
      const noId = variants.map((v, i) => (v.sku || v.gtin ? -1 : i)).filter((i) => i >= 0)
      if (noId.length) invalid.push({ field: 'variants', message: `variant${noId.length === 1 ? '' : 's'} ${listOf(noId.map((i) => String(i + 1)))} ${noId.length === 1 ? 'has' : 'have'} no SKU or GTIN; Google needs a unique ID per variant.`, fix: 'Give every variant its own sku (or gtin).' })
      const ids = variants.map((v) => v.sku || v.gtin).filter(Boolean)
      const twice = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))]
      if (twice.length) invalid.push({ field: 'variants', message: `variants share the ID ${listOf(twice.map((id) => `"${id}"`))}; each variant needs its own.`, fix: 'Make each variant\'s sku (or gtin) unique.' })
      const unpriced = variants.filter((v) => !v.offers?.price).length
      if (variants.length && unpriced) invalid.push({ field: 'variants', level: 'improve', message: `${unpriced} variant${unpriced === 1 ? ' has' : 's have'} no price.`, fix: 'Give each variant its price (and a currency), so Google can show it.' })
    }
    const r = n.aggregateRating
    if (r && r.ratingCount === undefined && r.reviewCount === undefined) invalid.push({ field: 'ratingCount', message: 'the rating has no number of ratings or reviews; Google needs one of them.', fix: 'Set ratingCount or reviewCount next to ratingValue.' })
    if (r && (r.ratingValue < (r.worstRating ?? 1) || r.ratingValue > (r.bestRating ?? 5))) invalid.push({ field: 'ratingValue', message: `the rating ${r.ratingValue} is outside its scale (${r.worstRating ?? 1} to ${r.bestRating ?? 5}).`, fix: 'Set bestRating to the top of your scale, or correct the value.' })
    const reviews = n.review ?? []
    const noAuthor = reviews.filter((v) => !v.author?.name).length
    if (noAuthor) invalid.push({ field: 'name', message: `${noAuthor} review${noAuthor === 1 ? ' has' : 's have'} no author; Google needs the reviewer's name.`, fix: 'Give each item of the document\'s reviews its author.' })
    const longName = reviews.filter((v) => (v.author?.name ?? '').length >= 100).length
    if (longName) invalid.push({ field: 'name', message: `${longName} review author name${longName === 1 ? ' is' : 's are'} 100 characters or longer; Google ignores them.`, fix: 'Use the reviewer\'s name, not a sentence.' })
    const noRating = reviews.filter((v) => v.reviewRating?.ratingValue === undefined).length
    if (noRating) invalid.push({ field: 'name', message: `${noRating} review${noRating === 1 ? ' has' : 's have'} no rating; Google needs each review's rating.`, fix: 'Give each item of the document\'s reviews its rating.' })
  }
  return { required, recommended, expired, invalid }
}

/** The end of a validThrough: a date lasts the whole day (UTC), a date and time is exact. Undefined when unreadable. */
function endOf(v) {
  if (typeof v !== 'string' || !v) return undefined
  const t = Date.parse(v)
  if (Number.isNaN(t)) return undefined
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? t + 86_400_000 : t
}
const listOf = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)
function originOf(url) { try { return url ? new URL(url).origin : '' } catch { return '' } }

const stripSlash = (u) => String(u).replace(/[?#].*$/, '').replace(/\/+$/, '')
function isInternal(href, hosts = []) {
  if (!href) return false
  if (href.startsWith('/') || href.startsWith('#') || href.startsWith('?')) return true
  try { return hosts.includes(new URL(href).host) } catch { return false }
}
