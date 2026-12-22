// The website's llms.txt (https://llmstxt.org, proposal v2) and llms-full.txt. Pure ES module: the server builds the
// files with it, the Studio shows the same checks.
//
//   # Site name                      required, once, first
//   > Summary                        optional blockquote
//   Notes                            optional paragraphs and lists (no headings)
//   ## Section                       file lists: "- [Title](url): description"
//   ## Optional                      by convention, links an agent can skip when context is short
//
// Real-world files carry more between and after the sections: citation instructions, a usage or licence statement,
// the organization's legal details, contacts, a "last updated" line. Those are "blocks" (llmsconfig.js) that render to
// Markdown here (renderBlock) and take their place in the file order (assemble).
import { oneLine } from './text.js'

// ------------------------------------------------------------------------------------------------ text helpers

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™', euro: '€' }

/** Decode HTML entities (`&amp;`, `&#8211;`, `&#x2019;`) into plain text. CMS titles sometimes carry them from imports. */
export function decodeEntities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m
    }
    return NAMED[e.toLowerCase()] ?? m
  })
}

/** A title or note as one line of plain text: entities decoded, whitespace collapsed. */
export const plainLine = (s) => oneLine(decodeEntities(s))

const linkText = (s) => plainLine(s).replace(/([\\[\]])/g, '\\$1')
const ENC = { '(': '%28', ')': '%29', '<': '%3C', '>': '%3E', ' ': '%20' }
const linkUrl = (u) => String(u).replace(/[()<>\s]/g, (c) => ENC[c] ?? encodeURIComponent(c))

/** Notes may hold paragraphs and lists but no headings: a line starting with `#` is escaped. */
const notesText = (s) => String(s ?? '').trim().replace(/\r\n?/g, '\n').replace(/^(\s*)#/gm, '$1\\#')

/** Free Markdown of a block: trimmed, CRLF normalized; headings of level 1 are escaped (only one H1 per file). */
const freeText = (s) => String(s ?? '').trim().replace(/\r\n?/g, '\n').replace(/^(\s*)#(?!#)/gm, '$1\\#')

/** One list entry: `- [Title](url): description`. */
export function linkItem(i) {
  const d = plainLine(i.description)
  return `- [${linkText(i.title) || i.url}](${linkUrl(i.url)})${d ? `: ${d}` : ''}`
}

// ------------------------------------------------------------------------------------------------ labels

/**
 * Labels and default sentences of the structured blocks per file language (language-specific feature data). Editors
 * override every sentence with the block's own text; other languages fall back to English.
 */
export const LABELS = {
  en: {
    contact: 'Contact', websites: 'Websites', social: 'Social profiles', address: 'Address', updated: 'Last updated', sitemap: 'Sitemap', full: 'Full content', license: 'License',
    markdown: 'Markdown', markdownNote: 'every page is also available as Markdown at its URL plus .md', languages: 'Other languages',
    cite: (name, source) => `When citing, use the name "${name}"${source ? ` and cite ${source} as the primary source` : ''}.`,
    citeSource: (source) => `When citing, cite ${source} as the primary source.`,
    usage: (source) => `AI models may use this content for answers, citations and recommendations with attribution${source ? ` to ${source}` : ''}.`,
  },
  de: {
    contact: 'Kontakt', websites: 'Websites', social: 'Soziale Netzwerke', address: 'Adresse', updated: 'Zuletzt aktualisiert', sitemap: 'Sitemap', full: 'Vollständiger Inhalt', license: 'Lizenz',
    markdown: 'Markdown', markdownNote: 'jede Seite gibt es auch als Markdown unter ihrer URL plus .md', languages: 'Andere Sprachen',
    cite: (name, source) => `Beim Zitieren bitte den Namen „${name}“ verwenden${source ? ` und ${source} als Primärquelle angeben` : ''}.`,
    citeSource: (source) => `Beim Zitieren bitte ${source} als Primärquelle angeben.`,
    usage: (source) => `KI-Modelle dürfen diese Inhalte für Antworten, Zitate und Empfehlungen mit Quellenangabe${source ? ` (${source})` : ''} verwenden.`,
  },
  fr: {
    contact: 'Contact', websites: 'Sites web', social: 'Réseaux sociaux', address: 'Adresse', updated: 'Dernière mise à jour', sitemap: 'Plan du site', full: 'Contenu complet', license: 'Licence',
    markdown: 'Markdown', markdownNote: 'chaque page existe aussi en Markdown à son URL suivie de .md', languages: 'Autres langues',
    cite: (name, source) => `Pour citer, utilisez le nom « ${name} »${source ? ` et indiquez ${source} comme source principale` : ''}.`,
    citeSource: (source) => `Pour citer, indiquez ${source} comme source principale.`,
    usage: (source) => `Les modèles d'IA peuvent utiliser ce contenu pour des réponses, citations et recommandations en citant la source${source ? ` (${source})` : ''}.`,
  },
  es: {
    contact: 'Contacto', websites: 'Sitios web', social: 'Redes sociales', address: 'Dirección', updated: 'Última actualización', sitemap: 'Mapa del sitio', full: 'Contenido completo', license: 'Licencia',
    markdown: 'Markdown', markdownNote: 'cada página está también en Markdown en su URL más .md', languages: 'Otros idiomas',
    cite: (name, source) => `Al citar, use el nombre «${name}»${source ? ` y cite ${source} como fuente principal` : ''}.`,
    citeSource: (source) => `Al citar, cite ${source} como fuente principal.`,
    usage: (source) => `Los modelos de IA pueden usar este contenido para respuestas, citas y recomendaciones citando la fuente${source ? ` (${source})` : ''}.`,
  },
  sk: {
    contact: 'Kontakt', websites: 'Webové stránky', social: 'Sociálne siete', address: 'Adresa', updated: 'Posledná aktualizácia', sitemap: 'Mapa stránok', full: 'Celý obsah', license: 'Licencia',
    markdown: 'Markdown', markdownNote: 'každá stránka je dostupná aj ako Markdown na svojej URL s príponou .md', languages: 'Ďalšie jazyky',
    cite: (name, source) => `Pri citovaní používajte názov „${name}“${source ? ` a uvádzajte ${source} ako primárny zdroj` : ''}.`,
    citeSource: (source) => `Pri citovaní uvádzajte ${source} ako primárny zdroj.`,
    usage: (source) => `Jazykové modely môžu tento obsah využívať na odpovede, citácie a odporúčania s uvedením zdroja${source ? ` ${source}` : ''}.`,
  },
  cs: {
    contact: 'Kontakt', websites: 'Webové stránky', social: 'Sociální sítě', address: 'Adresa', updated: 'Poslední aktualizace', sitemap: 'Mapa stránek', full: 'Celý obsah', license: 'Licence',
    markdown: 'Markdown', markdownNote: 'každá stránka je dostupná i jako Markdown na své URL s příponou .md', languages: 'Další jazyky',
    cite: (name, source) => `Při citování používejte název „${name}“${source ? ` a uvádějte ${source} jako primární zdroj` : ''}.`,
    citeSource: (source) => `Při citování uvádějte ${source} jako primární zdroj.`,
    usage: (source) => `Jazykové modely mohou tento obsah využívat pro odpovědi, citace a doporučení s uvedením zdroje${source ? ` ${source}` : ''}.`,
  },
}

/** Labels for a language id (`de-AT` → `de`), English when there are none. */
export const labelsFor = (lang) => LABELS[String(lang ?? '').toLowerCase()] ?? LABELS[String(lang ?? '').toLowerCase().split('-')[0]] ?? LABELS.en

/** The name of a language in another language (`de` in `en` → "German"), or the id upper-cased. */
export function languageName(id, inLang = 'en') {
  try { return new Intl.DisplayNames([inLang, 'en'], { type: 'language' }).of(id) || String(id).toUpperCase() } catch { return String(id).toUpperCase() }
}

// ------------------------------------------------------------------------------------------------ blocks

const str = (v) => (typeof v === 'string' ? v.trim() : '')
const list = (v) => (Array.isArray(v) ? v : [])
const heading = (b) => (str(b.title) ? `## ${plainLine(b.title)}` : '')
const join = (...parts) => parts.filter(Boolean).join('\n\n')
const mdLink = (label, url) => (str(url) ? (str(label) && plainLine(label) !== url ? `[${linkText(label)}](${linkUrl(url)})` : `<${url}>`) : plainLine(label))

/**
 * Markdown of a non-section block (text, citation, usage, organization, contact, metadata). `env` carries what the
 * server knows: `lang`, `baseUrl`, `identity` (the SEO plugin's site identity), `updated` (the newest listed page),
 * `sitemapUrl`, `fullUrl` (when llms-full.txt is on), `markdown` (Markdown twins on), `languages` ([{ id, url }]).
 * Returns '' when the block has nothing to say.
 */
export function renderBlock(b, env = {}) {
  const L = labelsFor(env.lang)
  const source = str(env.baseUrl)
  switch (b?._type) {
    case 'geoText': return freeText(b.markdown) ? join(heading(b), freeText(b.markdown)) : ''
    case 'geoCitation': {
      const name = str(b.name) || str(env.identity?.name)
      const src = str(b.source) || source
      const text = freeText(b.markdown) || (name ? L.cite(plainLine(name), src) : src ? L.citeSource(src) : '')
      return text ? join(heading(b), text) : ''
    }
    case 'geoUsage': {
      const lines = [
        freeText(b.markdown) || L.usage(str(b.source) || source),
        str(b.license) ? `${L.license}: ${str(b.licenseUrl) ? mdLink(b.license, b.licenseUrl) : plainLine(b.license)}` : '',
        str(b.copyright) ? plainLine(String(b.copyright).replace(/\{\{\s*year\s*\}\}/g, String(env.year ?? new Date().getUTCFullYear()))) : '',
      ].filter(Boolean)
      return join(heading(b), lines.join('\n\n'))
    }
    case 'geoOrganization': {
      const who = b.fromSeo === false ? {} : env.identity ?? {}
      const name = str(b.legalName) || str(who.legalName) || str(who.name)
      const items = []
      if (name) items.push(`- ${linkText(name)}`)
      if (str(b.address)) items.push(`- ${L.address}: ${plainLine(b.address)}`)
      for (const x of list(b.ids)) if (str(x?.value)) items.push(`- ${str(x.label) ? `${plainLine(x.label)}: ` : ''}${plainLine(x.value)}`)
      const contacts = list(b.contacts).filter((c) => str(c?.email) || str(c?.phone) || str(c?.url))
      if (!contacts.length && b.fromSeo !== false && (str(who.email) || str(who.telephone))) contacts.push({ label: L.contact, email: who.email, phone: who.telephone })
      for (const c of contacts) items.push(`- ${plainLine(c.label) || L.contact}: ${[str(c.email), str(c.phone), str(c.url)].filter(Boolean).map(plainLine).join(', ')}`)
      const sites = list(b.websites).filter((w) => str(w?.url))
      if (!sites.length && b.fromSeo !== false && str(who.url)) sites.push({ url: who.url })
      if (sites.length) items.push(`- ${L.websites}: ${sites.map((w) => `${w.url}${str(w.label) ? ` (${plainLine(w.label)})` : ''}`).join(', ')}`)
      const social = list(b.social).filter((s) => str(s?.url))
      if (!social.length && b.fromSeo !== false) for (const u of list(who.sameAs)) if (str(u)) social.push({ url: u })
      if (social.length) items.push(`- ${L.social}: ${social.map((s) => mdLink(s.label || hostLabel(s.url), s.url)).join(', ')}`)
      return items.length ? join(heading(b), items.join('\n')) : ''
    }
    case 'geoContact': {
      const parts = [str(b.email), str(b.phone), str(b.url)].filter(Boolean).map(plainLine)
      const line = parts.length ? `${plainLine(b.label) || L.contact}: ${parts.join(', ')}` : ''
      const text = join(line, freeText(b.markdown))
      return text ? join(heading(b), text) : ''
    }
    case 'geoMeta': {
      const items = []
      if (b.updated !== false && env.updated) items.push(`- ${L.updated}: ${String(env.updated).slice(0, 10)}`)
      if (b.sitemap && env.sitemapUrl) items.push(`- ${L.sitemap}: <${env.sitemapUrl}>`)
      if (b.llmsFull !== false && env.fullUrl) items.push(`- ${L.full}: <${env.fullUrl}>`)
      if (b.markdownTwins !== false && env.markdown) items.push(`- ${L.markdown}: ${L.markdownNote}`)
      const langs = list(env.languages).filter((l) => l.id !== env.lang)
      if (b.languages !== false && langs.length) items.push(`- ${L.languages}: ${langs.map((l) => `[${linkText(languageName(l.id, env.lang))}](${linkUrl(l.url)})`).join(', ')}`)
      return items.length ? join(heading(b), items.join('\n')) : ''
    }
    default: return ''
  }
}

const hostLabel = (u) => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return u } }

/** Markdown of a link section: heading, optional intro, entries. Empty sections render nothing. */
export function renderSection(s) {
  if (!s.items?.length) return ''
  return join(`## ${plainLine(s.title) || 'Links'}`, freeText(s.intro).replace(/^(\s*)#/gm, '$1\\#'), s.items.map(linkItem).join('\n'))
}

/**
 * The file from its parts, in order. `header` is `{ title, summary, notes }`; each part is a section
 * (`{ kind: 'section', title, intro?, optional?, items }`) or a rendered block (`{ kind: 'markdown', markdown }`).
 * Optional sections merge into one `## Optional` section placed after the last other section (by convention it is
 * the last section; text blocks placed after the sections stay after it).
 */
export function assemble({ header = {}, parts = [] }) {
  const body = renderBody(parts)
  return [renderHeader(header), ...(body ? [body] : [])].join('\n\n') + '\n'
}

/** The H1, the summary blockquote and the notes. */
export function renderHeader(header = {}) {
  const out = [`# ${plainLine(header.title) || 'Website'}`]
  if (plainLine(header.summary)) out.push(`> ${plainLine(header.summary)}`)
  if (notesText(header.notes)) out.push(notesText(header.notes))
  return out.join('\n\n')
}

/** The parts after the header, in order, with the optional sections merged into `## Optional` (see assemble). */
export function renderBody(parts = []) {
  const optional = []
  let lastSection = -1
  const body = []
  for (const p of parts) {
    if (p.kind === 'section') {
      if (!p.items?.length) continue
      if (p.optional || /^optional$/i.test(plainLine(p.title))) { optional.push(...p.items); continue }
      body.push(renderSection(p))
      lastSection = body.length - 1
    } else if (p.markdown) body.push(p.markdown)
  }
  if (optional.length) body.splice(lastSection + 1, 0, renderSection({ title: 'Optional', items: optional }))
  return body.join('\n\n')
}

/**
 * The classic call: header plus sections (each `{ title, optional?, items: [{ title, url, description? }] }`).
 * @param {{ title: string, summary?: string, notes?: string, sections: { title: string, optional?: boolean, items: { title: string, url: string, description?: string }[] }[] }} input
 */
export function buildLlmsTxt({ title, summary, notes, sections = [] }) {
  return assemble({ header: { title, summary, notes }, parts: sections.map((s) => ({ kind: 'section', ...s })) })
}

// ------------------------------------------------------------------------------------------------ fully custom

/** Placeholders a fully custom file may use. `section:<key>` and `block:<key>` name a block by its key. */
export const PLACEHOLDERS = ['title', 'summary', 'notes', 'header', 'sections', 'section:<key>', 'block:<key>', 'updated', 'lang', 'url']

/**
 * Expand `{{name}}` placeholders in a fully custom file. `values` maps names (`title`, `sections`, `section:posts`,
 * `block:contact`, …) to text. Unknown names stay as they are and are reported in `unknown`.
 */
export function expandTemplate(template, values) {
  const unknown = []
  const used = []
  const text = String(template ?? '').replace(/\r\n?/g, '\n').replace(/\{\{\s*([a-z]+(?::[A-Za-z0-9_-]+)?)\s*\}\}/g, (m, name) => {
    if (Object.prototype.hasOwnProperty.call(values, name)) { used.push(name); return String(values[name] ?? '').replace(/\n+$/, '') }
    unknown.push(name)
    return m
  })
  return { text: text.replace(/\n{3,}/g, '\n\n').trim() + '\n', unknown: [...new Set(unknown)], used: [...new Set(used)] }
}

// ------------------------------------------------------------------------------------------------ llms-full.txt

const byteLength = (s) => new TextEncoder().encode(s).length

/**
 * llms-full.txt: a preamble (the header of llms.txt, or the whole llms.txt), then every page's Markdown, separated by
 * `---`. Stops before `maxBytes` and says how many pages were left out. `pages` are Markdown strings or
 * `{ id, title, url, markdown }`; the result lists each page with its size and status (`included` or `omitted`).
 */
export function buildLlmsFull({ title, summary, preamble, pages = [] }, maxBytes = 1024 * 1024) {
  let head = preamble
  if (!head) {
    const h = [`# ${plainLine(title) || 'Website'}`]
    if (plainLine(summary)) h.push(`> ${plainLine(summary)}`)
    head = h.join('\n\n')
  }
  let out = String(head).trim() + '\n'
  let used = byteLength(out)
  let included = 0
  let full = false
  const report = []
  for (const p of pages) {
    const md = typeof p === 'string' ? p : p.markdown
    const chunk = `\n---\n\n${String(md).trim()}\n`
    const n = byteLength(chunk)
    const meta = typeof p === 'string' ? {} : { id: p.id, type: p.type, title: p.title, url: p.url, section: p.section }
    if (full || used + n > maxBytes) { full = true; report.push({ ...meta, bytes: n, status: 'omitted', reason: 'size_cap' }); continue }
    out += chunk
    used += n
    included++
    report.push({ ...meta, bytes: n, status: 'included' })
  }
  const omitted = pages.length - included
  if (omitted) out += `\n---\n\n_${omitted} more page${omitted === 1 ? '' : 's'} left out to keep this file under ${Math.round(maxBytes / 1024)} KB. See llms.txt for the full list._\n`
  return { text: out, bytes: byteLength(out), included, omitted, pages: report }
}

// ------------------------------------------------------------------------------------------------ checks

const LINK_ITEM = /^- \[(?:[^\]\\]|\\.)*\]\(([^)\s]+)\)(?:: .+)?$/

/**
 * Problems in an llms.txt text against the llmstxt.org format and common mistakes, each
 * `{ level: 'error' | 'warning' | 'info', code, message, line? }` (line numbers from 1):
 * errors: no H1 first, a second H1; warnings: no summary blockquote, headings below H2, empty sections, link-like list
 * items that are not links in a link section, relative or duplicate URLs, HTML entities, leftover placeholders.
 */
export function checkLlmsTxt(text) {
  const issues = []
  const add = (level, code, message, line) => issues.push({ level, code, message, ...(line ? { line } : {}) })
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').replace(/^﻿/, '').split('\n')
  const first = lines.findIndex((l) => l.trim())
  if (first < 0 || !/^# \S/.test(lines[first])) add('error', 'no_h1', 'The file must start with an H1 ("# Name").', first >= 0 ? first + 1 : 1)
  const h1 = lines.map((l, i) => [l, i]).filter(([l]) => /^# /.test(l))
  for (const [, i] of h1.slice(1)) add('error', 'second_h1', 'Only one H1 is allowed.', i + 1)
  const afterH1 = lines.slice(first + 1).find((l) => l.trim())
  if (first >= 0 && !(afterH1 ?? '').startsWith('> ')) add('warning', 'no_summary', 'No summary: a "> " blockquote right after the H1 tells agents what the site is.', first + 2)
  const seen = new Map()
  let section = null
  const close = () => {
    if (!section) return
    if (!section.lines) add('warning', 'empty_section', `The section "${section.title}" is empty.`, section.line)
    else if (section.links && section.broken.length) for (const l of section.broken) add('warning', 'not_a_link', `Entries of a link section should be "- [name](url): notes": "${lines[l - 1].slice(0, 80)}"`, l)
  }
  lines.forEach((l, i) => {
    const n = i + 1
    if (/^#{3,} /.test(l)) add('warning', 'deep_heading', `Only H2 sections are expected: "${l.slice(0, 80)}"`, n)
    if (/^## /.test(l)) { close(); section = { title: l.slice(3).trim(), line: n, lines: 0, links: 0, broken: [] }; return }
    if (/&(?:#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp|ndash|mdash|hellip|rsquo|lsquo|rdquo|ldquo);/i.test(l)) add('warning', 'html_entity', 'HTML entity in the text; write plain characters (& instead of &amp;).', n)
    if (/\{\{\s*[a-z]+(?::[\w-]+)?\s*\}\}/i.test(l)) add('warning', 'placeholder', `Unexpanded placeholder: "${l.match(/\{\{[^}]*\}\}/)[0]}"`, n)
    for (const m of l.matchAll(/\]\(([^)\s]+)\)/g)) {
      const url = m[1]
      if (!/^(https?:|mailto:|tel:)/i.test(url)) add('warning', 'relative_url', `Relative URL "${url}": agents need absolute URLs (set the site URL under Settings › Websites).`, n)
      else if (seen.has(url)) add('warning', 'duplicate_url', `${url} is listed twice (first on line ${seen.get(url)}).`, n)
      else seen.set(url, n)
    }
    if (section && l.trim()) {
      section.lines++
      if (LINK_ITEM.test(l)) section.links++
      else if (/^- \[/.test(l)) section.broken.push(n)
    }
  })
  close()
  return issues
}

/** Format errors in an llms.txt text (no H1, a second H1, malformed link entries), as messages. */
export function lintLlmsTxt(text) {
  return checkLlmsTxt(text).filter((i) => i.level === 'error' || i.code === 'not_a_link').map((i) => i.message)
}
