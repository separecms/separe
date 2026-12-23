// Built-in documentation for the Studio's Help page. Reads the Markdown in docs/ (and the top-level project files the
// docs index links to) at request time, so the help always matches the installed version.
//   GET /v1/docs                    navigation: sections and pages from docs/README.md, plus the version
//   GET /v1/docs/page?path=<p>      one page: { path, title, markdown, headings, updated }
//                                   (markdown without the front matter; updated is its YYYY-MM-DD date, null when absent;
//                                   a moved page, docs/redirects.json, answers with its new path and redirectedFrom)
//   GET /v1/docs/search?q=<text>    matching sections across all pages: [{ path, title, heading, anchor, snippet, score }]
//   GET /v1/docs/asset?path=<p>     an image referenced by a page (png, jpg, gif, svg, webp)
// Paths are relative to docs/ ("guides/studio.md"); top-level files use "../CHANGELOG.md". Any signed-in user may read.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, normalize, extname, posix } from 'node:path'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { VERSION } from '../../version.ts'
import { headingSlug, markdownHeadings, docFrontMatter } from '../../lib/markdown.ts'
import { ROOT, type Http, type Helpers, queryInt } from './shared.ts'

const DOCS = join(ROOT, 'docs')
/**
 * Top-level files the docs link to and the Help page may show. TES-470: never TODO.md (the open work, security
 * decisions included) or anything under internal/: only files meant for readers of the repository.
 */
const TOP_LEVEL = new Set(['README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md', 'LICENSING.md', 'TRADEMARKS.md', 'CLA.md'])
const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp' }

/** `group`: the `###` heading the page is listed under inside its section (docs/README.md), if any. */
export interface DocPageRef { path: string; title: string; summary: string; group?: string }
export interface DocSection { id: string; title: string; pages: DocPageRef[] }
export interface DocHeading { depth: number; text: string; anchor: string }

/**
 * TES-721: pages that moved to another folder. docs/redirects.json maps an old path to the page's path now
 * ({ "self-hosting/automations.md": "guides/automations.md" }); a reader that asks for the old path gets that page.
 * Entries for a section ("<path>#<anchor>") record where a moved section went; the links check reads them, and they
 * are not returned here.
 */
const REDIRECTS = join(DOCS, 'redirects.json')
export function docRedirects(): Record<string, string> {
  const text = read(REDIRECTS)
  if (!text) return {}
  try {
    const r = JSON.parse(text)
    return r && typeof r === 'object' && !Array.isArray(r) ? Object.fromEntries(Object.entries(r).filter(([k, v]) => typeof v === 'string' && !k.includes('#'))) as Record<string, string> : {}
  } catch { return {} }
}

/**
 * Resolves a docs-relative path to a file inside docs/ or an allowed top-level file; null when it is outside. A page
 * that moved (docs/redirects.json) resolves to its new path, with `redirectedFrom` the path asked for.
 */
export function resolveDocPath(path: string, exts = ['.md'], follow = true): { file: string; path: string; redirectedFrom?: string } | null {
  if (typeof path !== 'string' || !path || path.includes('\0') || path.startsWith('/')) return null
  const rel = posix.normalize(path.replace(/\\/g, '/'))
  if (!exts.includes(extname(rel).toLowerCase())) return null
  if (rel.startsWith('../brand/') && exts.some((e) => e in IMAGE_TYPES)) {
    // Brand assets (logo, app icon) may be shown on documentation pages.
    const file = normalize(join(ROOT, rel.slice(3)))
    return file.startsWith(join(ROOT, 'brand') + '/') && !rel.slice(9).includes('/') ? { file, path: rel } : null
  }
  if (rel.startsWith('../')) {
    const top = rel.slice(3)
    if (!TOP_LEVEL.has(top)) return null
    return { file: join(ROOT, top), path: rel }
  }
  if (rel.startsWith('..')) return null
  const file = normalize(join(DOCS, rel))
  if (!file.startsWith(DOCS + '/')) return null
  if (follow && extname(rel).toLowerCase() === '.md' && !existsSync(file)) {
    const to = docRedirects()[rel]
    const moved = to ? resolveDocPath(to, exts, false) : null
    if (moved && existsSync(moved.file)) return { ...moved, redirectedFrom: rel }
  }
  return { file, path: rel }
}

const stripFences = (md: string) => md.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, (m) => m.replace(/[^\n]/g, ' '))
const plain = (s: string) => s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]/g, '').replace(/<[^>]+>/g, '').trim()

/** Headings with GitHub anchors (duplicates get -1, -2 …). */
export function headingsOf(md: string): DocHeading[] {
  return markdownHeadings(stripFences(md)).map((h) => ({ ...h, text: plain(h.text) }))
}

// ------------------------------------------------------------------ file cache (mtime-checked)
const cache = new Map<string, { mtime: number; text: string }>()
function read(file: string): string | null {
  if (!existsSync(file)) return null
  const mtime = statSync(file).mtimeMs
  const hit = cache.get(file)
  if (hit && hit.mtime === mtime) return hit.text
  const text = readFileSync(file, 'utf8')
  cache.set(file, { mtime, text })
  return text
}

/** A page split into its `updated` date (front matter) and the Markdown readers see; null when the file is missing. */
export function readDocPage(file: string): { updated: string | null; body: string } | null {
  const text = read(file)
  return text === null ? null : docFrontMatter(text)
}

/** Sections and pages from the tables in docs/README.md ("## Section" + "| [Title](path) | summary |" rows). */
export function docsIndex(): DocSection[] {
  const md = read(join(DOCS, 'README.md')) ?? ''
  const sections: DocSection[] = []
  let cur: DocSection | null = null
  let group: string | undefined
  for (const line of md.split('\n')) {
    const h = /^##\s+(.+)$/.exec(line)
    if (h) { cur = { id: headingSlug(h[1]), title: plain(h[1]), pages: [] }; sections.push(cur); group = undefined; continue }
    const g = /^###\s+(.+)$/.exec(line)
    if (g) { group = plain(g[1]); continue }
    const row = /^\|\s*\[([^\]]+)\]\(([^)#]+)\)[^|]*\|\s*(.*?)\s*\|\s*$/.exec(line)
    if (row && cur && resolveDocPath(row[2])) cur.pages.push({ path: posix.normalize(row[2]), title: plain(row[1]), summary: plain(row[3]), ...(group ? { group } : {}) })
  }
  const listed = new Set(sections.flatMap((s) => s.pages.map((p) => p.path)))
  // Pages that exist on disk but are missing from the index still show up, so nothing written is unreachable.
  const extra: DocPageRef[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(join(DOCS, dir)).sort()) {
      const rel = dir ? `${dir}/${name}` : name
      if (statSync(join(DOCS, rel)).isDirectory()) walk(rel)
      else if (name.endsWith('.md') && rel !== 'README.md' && !listed.has(rel) && !isReleaseNotes(rel)) extra.push({ path: rel, title: titleOf(read(join(DOCS, rel)) ?? '', rel), summary: '' })
    }
  }
  if (existsSync(DOCS)) walk('')
  if (extra.length) sections.push({ id: 'more', title: 'More', pages: extra })
  return sections.filter((s) => s.pages.length)
}

const titleOf = (md: string, path: string) => plain(/^#\s+(.+)$/m.exec(md)?.[1] ?? posix.basename(path, '.md'))

/**
 * The detailed notes of one release (docs/releases/<version>.md). docs/releases/README.md lists them, so they stay out
 * of the navigation's "More" section, but search finds them.
 */
export const isReleaseNotes = (rel: string) => /^releases\/\d[^/]*\.md$/.test(rel)
export function releaseNotesPages(): DocPageRef[] {
  const dir = join(DOCS, 'releases')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((n) => isReleaseNotes(`releases/${n}`)).map((n) => `releases/${n}`)
    .map((rel) => ({ path: rel, title: titleOf(read(join(DOCS, rel)) ?? '', rel), summary: '' }))
}

/** Every page the Help can show: the index, the release notes and docs/README.md itself. */
function allPages(): DocPageRef[] {
  const seen = new Set<string>()
  const out: DocPageRef[] = [{ path: 'README.md', title: 'Documentation', summary: '' }]
  for (const s of docsIndex()) for (const p of s.pages) if (!seen.has(p.path)) { seen.add(p.path); out.push(p) }
  for (const p of releaseNotesPages()) if (!seen.has(p.path)) { seen.add(p.path); out.push(p) }
  return out
}

// ------------------------------------------------------------------ search
interface Chunk { path: string; title: string; heading: string; anchor: string; text: string }
let chunkCache: { key: string; chunks: Chunk[] } | null = null

function chunks(): Chunk[] {
  const pages = allPages()
  const files = pages.map((p) => resolveDocPath(p.path)!).filter(Boolean)
  const key = files.map((f) => (existsSync(f.file) ? statSync(f.file).mtimeMs : 0)).join(',')
  if (chunkCache?.key === key) return chunkCache.chunks
  const out: Chunk[] = []
  for (const p of pages) {
    const md = readDocPage(resolveDocPath(p.path)!.file)?.body
    if (!md) continue
    const title = titleOf(md, p.path)
    const heads = headingsOf(md)
    // Split on headings outside code fences; heading i owns the text up to heading i+1.
    const masked = stripFences(md)
    const positions = [...masked.matchAll(/^#{1,6}\s+.+$/gm)].map((m) => m.index!)
    const parts = positions.length ? positions.map((pos, i) => [pos, positions[i + 1] ?? md.length]) : [[0, md.length]]
    parts.forEach(([a, b], i) => {
      const h = heads[i]
      const body = md.slice(a, b).replace(/^#{1,6}\s+.+$/m, '')
      out.push({ path: p.path, title, heading: h && h.depth > 1 ? h.text : '', anchor: h && h.depth > 1 ? h.anchor : '', text: body.replace(/```[^\n]*\n/g, '').replace(/\s+/g, ' ').trim() })
    })
  }
  chunkCache = { key, chunks: out }
  return out
}

export function searchDocs(q: string, limit = 25) {
  const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length > 1).slice(0, 8)
  if (!terms.length) return []
  const results = []
  for (const c of chunks()) {
    const title = c.title.toLowerCase(), heading = c.heading.toLowerCase(), text = c.text.toLowerCase()
    let score = 0
    let all = true
    for (const t of terms) {
      const inText = text.split(t).length - 1
      const hit = (title.includes(t) ? 6 : 0) + (heading.includes(t) ? 10 : 0) + Math.min(inText, 8)
      if (!hit) { all = false; break }
      score += hit
    }
    if (!all) continue
    if (heading.includes(q.toLowerCase()) || title.includes(q.toLowerCase())) score += 15
    const at = Math.max(0, text.indexOf(terms[0]))
    const start = Math.max(0, at - 60)
    const clean = (t: string) => plain(t).replace(/\|?\s*:?-{3,}:?\s*/g, ' ').replace(/\s*\|\s*/g, ' · ').replace(/^[\s·]+|[\s·]+$/g, '').replace(/\s{2,}/g, ' ')
    const snippet = (start ? '…' : '') + clean(c.text.slice(start, start + 220)) + (start + 220 < c.text.length ? '…' : '')
    results.push({ path: c.path, title: c.title, heading: c.heading, anchor: c.anchor, snippet, score })
  }
  return results.sort((a, b) => b.score - a.score).slice(0, limit)
}

// ------------------------------------------------------------------ routes
export function registerDocs(http: Http, app: { config: { publicUrl: string } }, h: Helpers) {
  // TES-875: one page of docs/ (or an image it shows), public like /llms.txt: the docs hold no project data. Only files
  // inside docs/ (publicDocFile); the firewall's limits for anonymous requests apply as on every public route.
  http.get('/llms/*', { fromAnywhere: true }, (c) => {
    let rel: string
    try { rel = decodeURIComponent(c.req.path.slice('/llms/'.length)) } catch { rel = '' }
    const r = publicDocFile(rel)
    const missing = () => new SepareError(404, 'not_found', `No documentation page "${rel.slice(0, 200)}"`, { hint: `${app.config.publicUrl}/llms.txt lists every page (${app.config.publicUrl}/llms/<path>.md)` })
    if (!r) throw missing()
    const headers = { 'Content-Type': r.type, 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff', ...(r.type === 'image/svg+xml' ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" } : {}) }
    if (extname(r.path) !== '.md') return new Response(readFileSync(r.file), { headers })
    const md = publicDocPage(app.config.publicUrl, r.path)
    if (md === null) throw missing()
    return new Response(md, { headers })
  })

  http.get('/v1/docs', (c) => {
    h.userOf(c)
    return c.json({ version: VERSION, sections: docsIndex() })
  })

  http.get('/v1/docs/page', (c) => {
    h.userOf(c)
    const r = resolveDocPath(c.req.query('path') ?? 'README.md')
    if (!r) throw badRequest('path must be a .md file inside docs/ (or ../CHANGELOG.md and the other top-level project files)')
    const page = readDocPage(r.file)
    if (page === null) throw new SepareError(404, 'not_found', `No documentation page "${r.path}"`)
    const markdown = page.body
    return c.json({ path: r.path, title: titleOf(markdown, r.path), markdown, headings: headingsOf(markdown), updated: page.updated, version: VERSION, ...(r.redirectedFrom ? { redirectedFrom: r.redirectedFrom } : {}) })
  })

  http.get('/v1/docs/search', (c) => {
    h.userOf(c)
    const q = (c.req.query('q') ?? '').slice(0, 200)
    return c.json({ results: searchDocs(q, queryInt(c.req.query('limit'), { def: 25, max: 50 })) })
  })

  http.get('/v1/docs/asset', (c) => {
    h.userOf(c)
    const r = resolveDocPath(c.req.query('path') ?? '', Object.keys(IMAGE_TYPES))
    if (!r || !existsSync(r.file)) throw new SepareError(404, 'not_found', 'No such documentation image')
    const type = IMAGE_TYPES[extname(r.file).toLowerCase()]
    const headers: Record<string, string> = { 'Content-Type': type, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' }
    if (type === 'image/svg+xml') headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'"
    return new Response(readFileSync(r.file), { headers })
  })
}

// ------------------------------------------------------------------ public docs for agents (llms.txt)
// TES-875: the docs hold no project data and ship with every server (the image, the repository, the npm package), like
// the skills of /v1/skills: agents read them before they sign in. /llms.txt is a slim index of http links,
// /llms/<path>.md one page (links rewritten to /llms/… addresses), /llms-full.txt the pages in one file.

/** A page of docs/ as served at /llms/<path>: only files inside docs/ (never "..", top-level files or internal notes). */
export function publicDocFile(rel: string): { file: string; path: string; type: string } | null {
  if (typeof rel !== 'string' || !rel || rel.length > 300 || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(rel)) return null
  if (rel.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return null
  const ext = extname(rel).toLowerCase()
  const type = ext === '.md' ? 'text/markdown; charset=utf-8' : IMAGE_TYPES[ext]
  if (!type) return null
  const r = resolveDocPath(rel, [ext])
  if (!r || r.path.startsWith('..') || !r.file.startsWith(DOCS + '/') || !existsSync(r.file) || !statSync(r.file).isFile()) return null
  return { file: r.file, path: r.path, type }
}

/** The public address of a docs page or image (/llms/<path>). */
export const llmsUrl = (publicUrl: string, path: string, anchor?: string) => `${publicUrl.replace(/\/$/, '')}/llms/${path}${anchor ? `#${anchor}` : ''}`

/** A file of the repository outside docs/ (CHANGELOG.md, CONTRIBUTING.md, …) in the source of this version. */
const repoUrl = (path: string, anchor?: string) => `https://github.com/separecms/separe/blob/v${VERSION}/${path}${anchor ? `#${anchor}` : ''}`

/**
 * Relative links of a page in docs/<dir> made absolute: `to(path, anchor)` for a target inside docs/; a link that leaves
 * docs/ (the top-level project files) points at the repository's copy of this version when `outside` is set, and stays
 * as written otherwise.
 */
function rewriteLinks(md: string, dir: string, to: (path: string, anchor?: string) => string, outside = false): string {
  return md.replace(/\]\((?![a-z][a-z0-9+.-]*:|#)([^)\s]+)\)/gi, (m, target: string) => {
    const [path, anchor] = target.split('#')
    const abs = posix.normalize(posix.join(dir, path))
    if (!abs.startsWith('..')) return `](${to(abs, anchor)})`
    const top = posix.normalize(posix.join('docs', abs))
    return outside && !top.startsWith('..') && !top.startsWith('internal/') ? `](${repoUrl(top, anchor)})` : m
  })
}

/** One docs page as Markdown for /llms/<path>.md, with its links as /llms/… addresses; null when it is missing. */
export function publicDocPage(publicUrl: string, rel: string): string | null {
  const r = publicDocFile(rel)
  if (!r || extname(r.path) !== '.md') return null
  const md = readDocPage(r.file)?.body
  return md === undefined ? null : rewriteLinks(md, posix.dirname(r.path), (path, anchor) => llmsUrl(publicUrl, path, anchor), true)
}

/** The pages of /llms.txt and /llms-full.txt: the docs index (docs/README.md) without the project's own section and the release notes. */
function llmsSections(): DocSection[] {
  return docsIndex().filter((s) => s.id !== 'project' && s.id !== 'more')
}
/** Sections whose pages /llms.txt lists with their summaries; the others list titles. */
const LLMS_START = new Set(['getting-started', 'ai-agents'])

/** The orientation lines that open /llms.txt and /llms-full.txt. */
function llmsHeader(publicUrl: string): string[] {
  const doc = (path: string) => llmsUrl(publicUrl, path)
  return [
    '# Separe',
    '',
    `> AI coding agents: to connect this server and set up a website, follow ${publicUrl}/llms/ai-coding-agents.md (the Quickstart for AI coding agents).`,
    '',
    '> Self-hosted headless CMS that works like Sanity. The schema is code (separe.config.ts with defineType / defineField, deployed with `npx separe schema deploy`), content is queried with GROQ-lite, editors use the Studio, and agents use the MCP server.',
    '',
    `- MCP server: ${publicUrl}/mcp (Bearer token or OAuth; without a browser, a project token: separe-server tokens create --project <id> --role developer). Start with get_project_context; the core tools (tools/list lists the ones your role may call: get_schema, query, get_document, create_document and edit_document write drafts, publish …); call_api runs any HTTP route of the project; toolsets add more (${publicUrl}/mcp?toolsets=core,forms; get_project_context names every toolset); ?project=<id> makes a project the connection's default (a website repository: npx separe agents mcp --scope project).`,
    `- Project guide: ${publicUrl}/p/<projectId>/v1/llms.txt (needs a token or a session, like the other project routes: the project's schema digest, GROQ-lite cheat sheet and write rules; over MCP: separe://<projectId>/llms.txt).`,
    `- Releases: ${doc('releases/README.md')} (the detailed notes of every version, newest first, with the complete migration steps of breaking changes).`,
    `- Ecosystem: ${doc('getting-started/ecosystem.md')} (repositories, packages, plugins, which agent uses MCP and server skills, which uses client skills in a website repository, versions).`,
    `- APIs: ${publicUrl}/v1 (projects, members, tokens, schema) and ${publicUrl}/p/<projectId>/v1/data/{query,mutate,actions}/<dataset>.`,
    '- Schema owner: new projects start "live" (the Studio and upsert_type edit the schema); the first `separe schema deploy` makes code the owner (no --takeover while nothing was modeled live). While code owns it, live schema tools (upsert_type, delete_type, add_field_member) answer 409 schema_managed_in_code; get_schema shows the owner.',
    '- Writes: agents write drafts; people publish (Inbox). Risky tools take dryRun; errors carry a hint.',
    '- People only: tokens, members and invitations, secrets and AI governance are changed in the Studio; some changes wait for a person\'s approval. An agent tells the user and gives them the Studio link from the error or the setup checklist.',
  ]
}

/**
 * 0.17 (WS-E), TES-875: the instance `/llms.txt`, a slim docs index like Sanity's: the orientation, then every page of
 * docs/README.md as an http link (/llms/<path>.md, public), with its one-line summary in the sections an agent starts
 * with and the title elsewhere. The skills list is appended by the caller; /llms-full.txt has the pages in full.
 */
export function instanceLlmsTxt(publicUrl: string): string {
  const lines: string[] = [
    ...llmsHeader(publicUrl),
    '',
    '## Docs',
    '',
    `Every page is Markdown at ${publicUrl}/llms/<path>.md, without signing in. The full index: ${llmsUrl(publicUrl, 'README.md')}. Over MCP: search_docs and read_docs.`,
  ]
  for (const s of llmsSections()) {
    lines.push('', `### ${s.title}`, '')
    for (const p of s.pages) {
      const title = `${p.group ? `${p.group}: ` : ''}${p.title}`
      lines.push(`- [${title}](${llmsUrl(publicUrl, p.path)})${LLMS_START.has(s.id) && p.summary ? `: ${p.summary}` : ''}`)
    }
  }
  lines.push('', '## Optional', '', `- [The documentation in one file](${publicUrl}/llms-full.txt): the full text of the pages above (the lists of error codes as links), for tools that load the whole documentation at once.`)
  return lines.join('\n') + '\n'
}

let fullCache: { key: string; text: string } | null = null
/** TES-904: the long lists /llms-full.txt links to instead of quoting: an agent looks one code up on its page. The overview (error-codes.md) stays: it says which page has a code. */
const LLMS_FULL_LINKED = 'reference/http-api/error-codes/'
/** TES-875: /llms-full.txt: the orientation, then the pages of the index in full, with /llms/… links. Built once per change of the files. */
export function instanceLlmsFull(publicUrl: string): string {
  const pages = llmsSections().flatMap((s) => s.pages).filter((p, i, all) => all.findIndex((x) => x.path === p.path) === i)
  const linked = pages.filter((p) => p.path.startsWith(LLMS_FULL_LINKED))
  const files = pages.filter((p) => !linked.includes(p)).map((p) => resolveDocPath(p.path)).filter((r): r is NonNullable<typeof r> => !!r)
  const key = `${publicUrl}|${files.map((f) => (existsSync(f.file) ? statSync(f.file).mtimeMs : 0)).join(',')}`
  if (fullCache?.key === key) return fullCache.text
  const parts = [[...llmsHeader(publicUrl), '', '## Not in this file', '', 'These pages are long lists to look one thing up in. Read them at their addresses:', '',
    ...linked.map((p) => `- [${p.title}](${llmsUrl(publicUrl, p.path)})${p.summary ? `: ${p.summary}` : ''}`)].join('\n')]
  for (const f of files) {
    const md = publicDocPage(publicUrl, f.path)
    if (md === null) continue
    parts.push(`<!-- ${llmsUrl(publicUrl, f.path)} -->\n\n${md.trim()}`)
  }
  fullCache = { key, text: parts.join('\n\n---\n\n') + '\n' }
  return fullCache.text
}

/**
 * TES-344: docs/getting-started/ai-coding-agents.md as served at /llms/ai-coding-agents.md: `<url>` is this server,
 * and relative links become /llms/… addresses (TES-875: public, like the page itself).
 */
export function agentQuickstart(publicUrl: string): string {
  const md = readDocPage(join(DOCS, 'getting-started', 'ai-coding-agents.md'))?.body ?? '# Quickstart: AI coding agents\n'
  return rewriteLinks(md.replaceAll('<url>', publicUrl), 'getting-started', (path, anchor) => llmsUrl(publicUrl, path, anchor), true)
}
