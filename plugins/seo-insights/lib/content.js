// Content insights without a Google account: the prominent words of a document, related documents, and internal link
// suggestions both ways (Yoast Premium's "Insights" and "Internal linking suggestions", on the published site).
// Pure functions plus the corpus cache; the routes give them documents read with the caller's access.

const STOP = {
  en: 'a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each even few for from further get got had has have having he her here hers herself him himself his how however i if in into is it its itself just let like many may me might more most much must my myself no nor not now of off often on once one only or other our ours ourselves out over own same say says she should since so some still such than that the their theirs them themselves then there these they this those though through thus to too under until up upon us use used using very via was way we well were what when where which while who whom whose why will with within without would yet you your yours yourself yourselves new also make made many every get one two three first',
  sk: 'a aby aj ak ako ale alebo and ani ano asi až bez bude budem budeme budete budú by bol bola boli bolo byť cez či čo do ho i ich im iné iný ja je jeho jej ich jemu ju k kam kde keď kto ku lebo len ma má máte medzi mi mňa mne mnou môj môže my na nad nám nás náš naše ne nech nie niečo nič o od on ona oni ono pod podľa po pre pred pri s sa seba si sme so som ste sú ta tak tam tá táto teda ten tento tie tiež to toho tom tomu toto tu tú ty tým už v vám vás váš viac vo však všetko z za zo že',
  cs: 'a aby aj ale ani ano asi až bez bude budou by byl byla byli bylo být co či do ho i jak jako je jeho jej jejich jen jsem jsme jsou jste k kde když která které kteří který ku má mají máte me mezi mi mít mně mnou můj může my na nad nám nás náš ne nebo než nic o od on ona oni ono pak po pod podle pro před při s se si so své své ta tak také tam tato ten tento tím to toho tom tomu toto tu ty už v vám vás váš ve více však všechno z za ze že',
  de: 'aber alle als also am an auch auf aus bei bin bis bist da damit dann das dass dein deine dem den der des dich die dir doch du durch ein eine einem einen einer eines er es für hat hatte ich ihr ihre im in ist ja jetzt kann kein keine man mein mich mir mit muss nach nicht noch nur ob oder ohne sein seine sich sie sind so über um und uns unser unter vom von vor war was weil wenn wer wie wir wird wo zu zum zur',
}
const stops = Object.fromEntries(Object.entries(STOP).map(([k, v]) => [k, new Set(v.split(' '))]))
const stopwordsFor = (lang) => stops[String(lang ?? 'en').slice(0, 2).toLowerCase()] ?? stops.en

const SKIP_KEYS = new Set(['slug', 'seo', 'url', 'href', 'link', 'links', 'color', 'icon', 'style', 'variant', 'layout', 'align', 'code'])
const TITLE_KEYS = new Set(['title', 'name', 'heading', 'headline', 'question', 'label', 'caption'])

/** The text of a document: title-like strings, sentences and Portable Text, in one language. */
export function documentText(doc, { lang, locales = [] } = {}) {
  const title = []
  const body = []
  const isLocaleMap = (v) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0 && Object.keys(v).every((k) => locales.includes(k))
  const walk = (v, key, depth) => {
    if (v == null || depth > 8) return
    if (typeof v === 'string') {
      if (TITLE_KEYS.has(key) && depth <= 1) title.push(v)
      else if (/\s/.test(v.trim()) && !/^(https?:|\/|#|mailto:)/.test(v)) body.push(v)
      return
    }
    if (Array.isArray(v)) { for (const x of v) walk(x, key, depth + 1); return }
    if (typeof v !== 'object') return
    if (v._type === 'block') { body.push((v.children ?? []).map((c) => c?.text ?? '').join('')); return }
    if (isLocaleMap(v)) { walk(v[lang] ?? Object.values(v)[0], key, depth); return }
    for (const [k, x] of Object.entries(v)) if (!k.startsWith('_') && !SKIP_KEYS.has(k)) walk(x, k, depth + 1)
  }
  walk(doc, '', 0)
  return { title: title.join(' '), body: body.join('\n') }
}

/** Lower-case words of at least three letters, without stopwords and numbers. */
export function words(text, lang) {
  const stop = stopwordsFor(lang)
  return (String(text).toLocaleLowerCase().normalize('NFC').match(/\p{L}[\p{L}\p{N}'’-]*/gu) ?? [])
    .map((w) => w.replace(/['’-]+$/, ''))
    .filter((w) => w.length >= 3 && !stop.has(w))
}

/** Term counts: title words count three times, like a heading does for a reader. */
export function termCounts(doc, opts = {}) {
  const t = documentText(doc, opts)
  const counts = new Map()
  for (const w of words(t.title, opts.lang)) counts.set(w, (counts.get(w) ?? 0) + 3)
  for (const w of words(t.body, opts.lang)) counts.set(w, (counts.get(w) ?? 0) + 1)
  return counts
}

/** The most prominent words: `[{ word, count }]`, at most `limit`. */
export function prominentWords(counts, limit = 10) {
  return [...counts.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, limit).map(([word, count]) => ({ word, count }))
}

/** Every document id a document links to: references (not assets) and internal hrefs resolved with `hrefToId`. */
export function outgoingLinks(doc, hrefToId) {
  const out = new Set()
  const walk = (v, depth) => {
    if (v == null || typeof v !== 'object' || depth > 12) return
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return }
    if (typeof v._ref === 'string' && !/^(image|file)-/.test(v._ref)) out.add(v._ref.replace(/^drafts\./, ''))
    if (typeof v.href === 'string' && hrefToId) { const id = hrefToId(v.href); if (id) out.add(id) }
    for (const [k, x] of Object.entries(v)) if (k !== 'asset') walk(x, depth + 1)
  }
  walk(doc, 0)
  if (doc?._id) out.delete(String(doc._id).replace(/^drafts\./, ''))
  return out
}

/** A unit-length tf-idf vector over the top terms. */
export function vectorOf(counts, idf, size = 25) {
  const weighted = [...counts.entries()].map(([w, n]) => [w, (1 + Math.log(n)) * (idf.get(w) ?? 1)]).sort((a, b) => b[1] - a[1]).slice(0, size)
  const norm = Math.sqrt(weighted.reduce((a, [, x]) => a + x * x, 0)) || 1
  return new Map(weighted.map(([w, x]) => [w, x / norm]))
}

export function similarity(a, b) {
  let s = 0
  const [small, big] = a.size < b.size ? [a, b] : [b, a]
  for (const [w, x] of small) { const y = big.get(w); if (y) s += x * y }
  return s
}

/** Shared words of two vectors, strongest first. */
export const sharedWords = (a, b, limit = 4) => [...a.keys()].filter((w) => b.has(w)).sort((x, y) => a.get(y) * b.get(y) - a.get(x) * b.get(x)).slice(0, limit)

/**
 * A corpus being built from documents `{ id, type, lang, url, site, title, home, doc }`, one `add()` at a time: per document
 * its outgoing links (`hrefToId(href, site)`) and, for the first `compare` of them, its words. `done()` answers the corpus:
 * the vectors of the compared documents (the others have none), and how many documents link to each one.
 */
export function corpusBuilder({ locales = [], hrefToId, compare = Infinity } = {}) {
  const docs = new Map()
  const df = new Map()
  let compared = 0
  return {
    add(e) {
      const counts = compared < compare ? termCounts(e.doc, { lang: e.lang, locales }) : null
      if (counts) { compared++; for (const w of counts.keys()) df.set(w, (df.get(w) ?? 0) + 1) }
      const links = outgoingLinks(e.doc, hrefToId && ((href) => hrefToId(href, e.site)))
      docs.set(e.id, { id: e.id, type: e.type, lang: e.lang, url: e.url, site: e.site, title: e.title, home: e.home === true, counts, links: links.size ? links : NO_LINKS })
    },
    done: () => finish(docs, df, compared),
  }
}
const NO_LINKS = new Set()

/** The corpus of `entries` at once (corpusBuilder()). */
export function buildCorpus(entries, opts) {
  const b = corpusBuilder(opts)
  for (const e of entries) b.add(e)
  return b.done()
}

function finish(docs, df, compared) {
  const n = compared || 1
  const idf = new Map([...df.entries()].map(([w, d]) => [w, Math.log(1 + n / d)]))
  const inbound = new Map()
  for (const d of docs.values()) {
    if (d.counts) d.vector = vectorOf(d.counts, idf)
    // TES-471: the full term counts are only needed for the vector; a cached corpus keeps the 25-term vector only
    // (measured: 3,000 documents of 800 words, 143 MB with the counts, 9 MB without).
    delete d.counts
    for (const to of d.links) if (to !== d.id && docs.has(to)) inbound.set(to, (inbound.get(to) ?? 0) + 1)
  }
  return { docs, idf, inbound, size: docs.size, compared }
}

const MIN_SIMILARITY = 0.08

/**
 * Link suggestions for a document (its current version `doc`, which may be a draft): pages to link to, pages that
 * could link here, and the prominent words. Documents in another language are left out.
 */
export function linkSuggestions(corpus, doc, { id, lang, locales = [], hrefToId, limit = 8 } = {}) {
  const counts = termCounts(doc, { lang, locales })
  const vector = vectorOf(counts, corpus.idf)
  const links = outgoingLinks(doc, hrefToId)
  const scored = []
  for (const d of corpus.docs.values()) {
    if (!d.vector || d.id === id || (lang && d.lang && d.lang !== lang)) continue
    const score = similarity(vector, d.vector)
    if (score >= MIN_SIMILARITY) scored.push({ d, score })
  }
  scored.sort((a, b) => b.score - a.score)
  const row = ({ d, score }) => ({ id: d.id, type: d.type, title: d.title, url: d.url, lang: d.lang ?? null, score: Math.round(score * 100) / 100, shared: sharedWords(vector, d.vector) })
  const inboundIds = [...corpus.docs.values()].filter((d) => d.id !== id && d.links.has(id)).map((d) => d.id)
  return {
    words: prominentWords(counts),
    linkTo: scored.filter(({ d }) => !links.has(d.id)).slice(0, limit).map(row),
    linkFrom: scored.filter(({ d }) => !d.links.has(id)).slice(0, limit).map(row),
    linked: scored.filter(({ d }) => links.has(d.id)).length,
    inbound: inboundIds.length,
    inboundFrom: inboundIds.slice(0, 10),
    outbound: [...links].filter((x) => corpus.docs.has(x)).length,
    corpusSize: corpus.compared,
  }
}

/** Published pages no other page links to (the homepages excepted: of each site, in each language). */
export function orphans(corpus) {
  return [...corpus.docs.values()].filter((d) => !corpus.inbound.get(d.id) && !d.home && !/^https?:\/\/[^/]+\/?$/.test(d.url ?? ''))
}
