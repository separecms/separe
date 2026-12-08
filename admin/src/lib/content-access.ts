// TES-484: "How to get this content". For a document, a list, a database view or a taxonomy: how a website or an agent
// reads exactly that, with the right dataset, perspective, language, site and token kind. The GROQ, the HTTP URL, curl,
// the `separe` client, the Next.js helpers (separeFetch, defineLive, resolveRoute) and the MCP tool calls.
// Pure functions: no React, no network, so test/content-access.test.ts runs this file under plain Node (relative
// imports only). The list query comes from the Query tool's builder (screens/query/builder.ts).
import { defaultState, fieldsOf, generate, str, titleField, type BuilderContext, type FieldLike, type SchemaLike } from '../screens/query/builder.ts'
import { playgroundSearch } from './playground.ts'

export type AccessPerspective = 'published' | 'drafts' | `release:${string}`
/** `public`: no token; `token`: a read token (content:read); `grant`: a read token whose type scope names this type (types.read). */
export type AccessKind = 'public' | 'token' | 'grant'

export interface AccessType {
  name: string
  title?: string
  visibility?: 'public' | 'private'
  perDocumentVisibility?: boolean
  i18n?: 'field' | 'document'
  /** Site-scoped (documents carry `_sites`). */
  siteScoped?: boolean
  /** Notion-style page (editor.mode "document") or a page tree: agents read it with get_document { format: "text" }. */
  page?: boolean
  taxonomy?: boolean
  fields?: FieldLike[]
}

export interface AccessProject {
  pid: string
  dataset: string
  datasetPrivate: boolean
  /** The project API, `<address>/p/<pid>/v1` (or the project host `https://<pid>.<base>/v1`). */
  apiUrl: string
  /** The client's `apiHost`: the server origin (or the project hosts' base with `useProjectHostname`). */
  apiHost: string
  useProjectHostname?: boolean
  /** The instance API's origin (views' rows route): `<address>`. */
  origin: string
  schema: SchemaLike
  locales: { id: string; title?: string }[]
  defaultLocale: string
  /** Document types the Studio user can read (the builder's type list). */
  readableTypes: string[]
}

export interface DocumentUrl { lang: string; url: string; path: string; fallback?: boolean }

export type AccessTarget =
  | {
    kind: 'document'; id: string
    /** Which version: the published one, the draft, or the version in a release. */
    version: 'published' | 'draft' | { release: string; title?: string }
    /** The document is private (its own `_visibility`, else the type's default). */
    private?: boolean
    /** Document-level translations: the document's own language. */
    lang?: string
    /** The current slug, when the type has a plain `slug` field. */
    slug?: string
    /** Published URLs on the website, per language. */
    urls?: DocumentUrl[]
  }
  | { kind: 'list'; title?: string; /** A structure list's own GROQ filter. */ filter?: string | null; params?: Record<string, unknown> }
  | { kind: 'view'; id: string; name: string; /** The GROQ the view runs (rows route `groq`). */ groq?: { query: string; params: Record<string, unknown>; exact: boolean; dynamic?: true } }
  | { kind: 'taxonomy'; hierarchical?: boolean }

export interface AccessInput {
  project: AccessProject
  type: AccessType
  target: AccessTarget
  /** Language for localized fields and document-level translations. */
  lang: string
  /** The Studio's site switcher (site-scoped types). */
  site?: string | null
}

export interface AccessQuery {
  id: 'detail' | 'list' | 'view' | 'terms'
  label: string
  /** For non-developers: what this query returns. */
  description: string
  query: string
  params: Record<string, unknown>
  perspective: AccessPerspective
  /** GET URL that runs it. */
  url: string
  /** Query tool search string (`?query=…&params=…&perspective=…`). */
  playground: string
}

export interface Snippet { id: string; label: string; lang: string; code: string; note?: string }

export interface ContentAccess {
  perspective: AccessPerspective
  access: {
    kind: AccessKind
    title: string
    /** Plain words: who can read it and why. */
    explain: string
    /** Why a token is needed (dataset private, drafts, release, private type or document). */
    reasons: string[]
    /** `types: { read: ["*", "post"] }` for `grant` (C15: a token reads private content of the types its read list names). */
    grant?: string
    /** The environment variable the snippets read the token from (null: no token). */
    tokenEnv: string | null
  }
  /** One plain sentence: "Your website asks Separe for this post with…". */
  summary: string
  queries: AccessQuery[]
  snippets: { next: Snippet[]; js: Snippet[]; http: Snippet[]; mcp: Snippet[] }
  urls: DocumentUrl[]
  notes: string[]
}

/** C15: the type scope a read token needs to read the private content of a type. */
const typesGrant = (name: string) => `types: { read: ["*", ${str(name)}] }`

export const TOKEN_ENV = 'SEPARE_READ_TOKEN'
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/

/** The perspective a version is read in. */
export function perspectiveOf(target: AccessTarget): AccessPerspective {
  if (target.kind !== 'document') return 'published'
  const v = target.version
  return v === 'published' ? 'published' : v === 'draft' ? 'drafts' : `release:${v.release}`
}

/** Who can read it: no token, a read token, or a read token granted this private type. Never a write token. */
export function accessOf(input: Pick<AccessInput, 'project' | 'type' | 'target'>): ContentAccess['access'] {
  const { project, type, target } = input
  const perspective = perspectiveOf(target)
  const typePrivate = type.visibility === 'private'
  const docPrivate = target.kind === 'document' ? (target.private ?? typePrivate) : typePrivate
  const label = type.title || type.name
  const reasons: string[] = []
  if (docPrivate) reasons.push(target.kind === 'document' && !typePrivate ? 'This document is private.' : `${label} is a private type.`)
  if (project.datasetPrivate) reasons.push(`The dataset “${project.dataset}” is private.`)
  if (perspective === 'drafts') reasons.push('Drafts are never public.')
  else if (perspective !== 'published') reasons.push('Versions in a release are not public until the release is published.')
  if (target.kind === 'view') reasons.push('The rows route of a view always needs a token, also on a public dataset (the GROQ below does not).')
  const grant = typesGrant(type.name)
  if (docPrivate) return {
    kind: 'grant', reasons, grant, tokenEnv: TOKEN_ENV,
    title: 'Private: needs a token granted this type',
    explain: `Only signed-in team members and tokens granted the private type “${type.name}” can read it. Your website's ordinary read token gets nothing (a 404 page, or null in a query). Use a server-side read token whose type scope names “${type.name}” (types.read), and never show its answers to visitors who should not see them.`,
  }
  const needs = project.datasetPrivate || perspective !== 'published'
  if (needs) return {
    kind: 'token', reasons, tokenEnv: TOKEN_ENV,
    title: 'Needs a read token',
    explain: 'Your website reads it with a read token (content:read, the role viewer), kept on the server. Visitors never see the token.',
  }
  return {
    kind: 'public', reasons, tokenEnv: null,
    title: 'Public: no token needed',
    explain: 'Anyone can read the published version: your website, search engines and agents, without a token. Answers can be cached by a CDN.',
  }
}

// ---------------------------------------------------------------- queries

const localizedTop = (type: AccessType) => (type.fields ?? []).filter((f) => f.localized && f.name && IDENT.test(f.name))
const slugFieldOf = (type: AccessType) => (type.fields ?? []).find((f) => f.type === 'slug' && f.name && IDENT.test(f.name))

/** The detail query: the document by id, localized fields in one language. */
function detailQuery(input: AccessInput): { query: string; params: Record<string, unknown> } {
  const { type, target } = input
  const id = target.kind === 'document' ? target.id : ''
  const loc = localizedTop(type)
  const proj = loc.length ? `{\n  ...,\n  ${loc.map((f) => `${str(f.name!)}: separe::locale(${f.name}, $lang)`).join(',\n  ')}\n}` : ''
  const params: Record<string, unknown> = { id }
  if (loc.length) params.lang = input.lang
  return { query: `*[_type == ${str(type.name)} && _id == $id][0]${proj ? ` ${proj}` : ''}`, params }
}

/** Extra conditions every list of the type needs: document language, site, a structure filter. */
function listConditions(input: AccessInput, params: Record<string, unknown>): string[] {
  const { type, target, project } = input
  const out: string[] = []
  if (type.i18n === 'document' && project.locales.length > 1) { out.push('_lang == $lang'); params.lang = input.lang }
  if (type.siteScoped && input.site) { out.push('$site in _sites'); params.site = input.site }
  if (target.kind === 'list' && target.filter) { out.push(`(${target.filter})`); Object.assign(params, target.params ?? {}) }
  if (type.taxonomy) out.push('!defined(mergedInto)')
  return out
}

/** The list query, written by the Query tool's builder: newest first, ten results, id, title and slug. */
function listQuery(input: AccessInput): { query: string; params: Record<string, unknown> } {
  const { type, project } = input
  const ctx: BuilderContext = { schema: project.schema, locales: project.locales, defaultLocale: project.defaultLocale, types: project.readableTypes.includes(type.name) ? project.readableTypes : [...project.readableTypes, type.name] }
  const fields = fieldsOf(type.name, ctx)
  const state = defaultState(type.name, ctx, { lang: input.lang, params: true })
  const slug = slugFieldOf(type)
  const slugPath = slug && !slug.localized ? `${slug.name}.current` : null
  if (slugPath && fields.some((f) => f.path === slugPath)) state.pick.push({ field: slugPath })
  if (type.taxonomy) state.order = [{ field: 'order', dir: 'asc' }]
  const gen = generate(state, ctx)
  const params: Record<string, unknown> = { ...gen.params }
  const extra = listConditions(input, params)
  let query = gen.query
  const head = `*[_type == ${str(type.name)}]`
  if (extra.length && query.startsWith(head)) query = `*[_type == ${str(type.name)} && ${extra.join(' && ')}]${query.slice(head.length)}`
  // A localized slug: the builder leaves it out; add it in the chosen language.
  if (slug?.localized && query.endsWith('\n}')) {
    query = `${query.slice(0, -2)},\n  ${str(slug.name!)}: separe::locale(${slug.name}, $lang).current\n}`
    params.lang = input.lang
  }
  if (!titleField(fields) && !query.includes('{')) query += ' { _id }'
  return { query, params }
}

/** A GET URL of the project API's query endpoint. */
export function queryUrl(project: AccessProject, query: string, params: Record<string, unknown>, perspective: AccessPerspective): string {
  const qs = new URLSearchParams({ query })
  for (const [k, v] of Object.entries(params)) qs.set(`$${k}`, JSON.stringify(v))
  if (perspective !== 'published') qs.set('perspective', perspective)
  return `${project.apiUrl}/data/query/${encodeURIComponent(project.dataset)}?${qs.toString()}`
}

function makeQuery(input: AccessInput, id: AccessQuery['id'], label: string, description: string, q: { query: string; params: Record<string, unknown> }, perspective: AccessPerspective): AccessQuery {
  const params = JSON.stringify(q.params, null, 2)
  return {
    id, label, description, query: q.query, params: q.params, perspective, url: queryUrl(input.project, q.query, q.params, perspective),
    playground: playgroundSearch({ query: q.query, params: params === '{}' ? '' : params, perspective }),
  }
}

// ---------------------------------------------------------------- snippets

/** A string for a single-quoted shell argument. */
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
/** A JS template literal for a GROQ text (multi-line queries stay readable). */
const tpl = (s: string) => `\`${s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')}\``
/** A JS object literal with unquoted identifier keys. */
function jsObj(o: Record<string, unknown>, indent = ''): string {
  const entries = Object.entries(o)
  if (!entries.length) return '{}'
  const inner = entries.map(([k, v]) => `${IDENT.test(k) ? k : JSON.stringify(k)}: ${JSON.stringify(v)}`)
  const flat = `{ ${inner.join(', ')} }`
  return flat.length <= 72 ? flat : `{\n${inner.map((x) => `${indent}  ${x}`).join(',\n')}\n${indent}}`
}

/** `createClient({…})`; `withToken`: the client itself sends the read token (else it reads public content, cached). */
function clientConfig(input: AccessInput, access: ContentAccess['access'], perspective: AccessPerspective, withToken: boolean): string {
  const { project } = input
  const lines = [`  apiHost: ${JSON.stringify(project.apiHost)},`]
  if (project.useProjectHostname) lines.push('  useProjectHostname: true,')
  lines.push(`  projectId: ${JSON.stringify(project.pid)},`, `  dataset: ${JSON.stringify(project.dataset)},`, "  apiVersion: '2026-11-01',")
  if (!withToken) lines.push('  useCdn: true,')
  else lines.push(`  token: process.env.${access.tokenEnv}, // server only${access.kind === 'grant' ? `: a read token with ${access.grant}` : ': a read token (content:read)'}`)
  if (perspective !== 'published') lines.push(`  perspective: ${JSON.stringify(perspective)},`)
  return `createClient({\n${lines.join('\n')}\n})`
}

function curl(project: AccessProject, q: { query: string; params: Record<string, unknown>; perspective: AccessPerspective }, access: ContentAccess['access']): string {
  const lines = [`curl -s -G ${shq(`${project.apiUrl}/data/query/${encodeURIComponent(project.dataset)}`)}`]
  if (access.tokenEnv) lines.push(`  -H "Authorization: Bearer $${access.tokenEnv}"`)
  lines.push(`  --data-urlencode ${shq(`query=${q.query.replace(/\s*\n\s*/g, ' ')}`)}`)
  for (const [k, v] of Object.entries(q.params)) lines.push(`  --data-urlencode ${shq(`$${k}=${JSON.stringify(v)}`)}`)
  if (q.perspective !== 'published') lines.push(`  --data-urlencode ${shq(`perspective=${q.perspective}`)}`)
  return lines.join(' \\\n')
}

const mcpCall = (name: string, args: Record<string, unknown>) => JSON.stringify({ name, arguments: args }, null, 2)

// ---------------------------------------------------------------- the whole answer

export function contentAccess(input: AccessInput): ContentAccess {
  const { project, type, target } = input
  const perspective = perspectiveOf(target)
  const access = accessOf(input)
  const label = (type.title || type.name).toLowerCase()
  const queries: AccessQuery[] = []
  const notes: string[] = []
  const snippets: ContentAccess['snippets'] = { next: [], js: [], http: [], mcp: [] }
  const ds = project.dataset
  const tokenComment = access.kind === 'grant' ? `// The client's token must have ${access.grant}.\n` : ''

  if (target.kind === 'document') {
    const d = makeQuery(input, 'detail', 'This document', `The ${perspective === 'published' ? 'published' : perspective === 'drafts' ? 'draft' : 'release'} version of this ${label}, by its id.`, detailQuery(input), perspective)
    queries.push(d)
    const l = listQuery(input)
    queries.push(makeQuery(input, 'list', `Every ${type.title || type.name}`, `The newest ten, with their id${l.query.includes('"title"') || /\btitle\b/.test(l.query) ? ', title' : ''}${slugFieldOf(type) ? ' and slug' : ''}.`, l, perspective))
  } else if (target.kind === 'list') {
    queries.push(makeQuery(input, 'list', target.title ? target.title : `Every ${type.title || type.name}`, 'The newest ten documents of this list, with their id and title. Change the slice [0...10] for more.', listQuery(input), perspective))
  } else if (target.kind === 'view') {
    if (target.groq) {
      queries.push(makeQuery(input, 'view', `The view “${target.name}”`, 'The rows of this view: its filter, sort and columns, the first page.', { query: target.groq.query, params: target.groq.params }, perspective))
      if (!target.groq.exact) notes.push('This view also filters by status, groups a board column or nests sub-pages, which GROQ alone does not do. The view tool (query_view) and the rows route return exactly what the Studio shows.')
      // TES-487: "Me" and dates relative to today are resolved when the view is read.
      if (target.groq.dynamic) notes.push('This view filters by “Me” or by dates relative to today. The parameters above hold their values for you, today: a website passes its own (a user id, today\'s date), while query_view and the rows route resolve them for whoever asks.')
    }
    queries.push(makeQuery(input, 'list', `Every ${type.title || type.name}`, 'The newest ten of this type, with their id and title.', listQuery(input), perspective))
  } else {
    queries.push(makeQuery(input, 'terms', `Every ${type.title || type.name} term`, `Every term in order, with its title in one language, slug${target.hierarchical ? ' and parent (build the tree in your app)' : ''}.`, termsQuery(input), perspective))
  }
  const main = queries[0]

  // Website URLs (documents with a URL pattern).
  const urls = target.kind === 'document' ? target.urls ?? [] : []

  // ---- Next.js
  const setup = `// lib/separe.ts (once per site)\nimport { createClient } from 'separe'\nimport { defineLive } from 'separe/next/live'\n\nexport const client = ${clientConfig(input, access, 'published', project.datasetPrivate || access.kind === 'grant')}\n\nexport const { separeFetch, resolveRoute, SepareLive } = defineLive({\n  client,\n  serverToken: process.env.${TOKEN_ENV}, // server only: drafts in draft mode\n})`
  snippets.next.push({ id: 'next-setup', label: 'lib/separe.ts', lang: 'ts', code: setup })
  const tags = target.kind === 'document' ? `, tags: [${JSON.stringify(`${type.name}:${target.id}`)}]` : ''
  const fetchCode = `${tokenComment}import { separeFetch } from '@/lib/separe'\n\nconst ${target.kind === 'document' ? 'doc' : 'items'} = await separeFetch({\n  query: ${tpl(main.query)},\n  params: ${jsObj(main.params, '  ')}${tags},\n})`
  snippets.next.push({
    id: 'next-fetch', label: 'separeFetch', lang: 'ts', code: fetchCode,
    note: perspective === 'published' ? undefined : perspective === 'drafts'
      ? 'separeFetch returns drafts only in draft mode (the Studio\'s preview), with the serverToken. Outside draft mode it returns the published version.'
      : 'In draft mode, pick this release in the Studio\'s preview: separeFetch then reads the release with the serverToken.',
  })
  if (target.kind === 'document' && urls.length) {
    const first = urls[0]
    snippets.next.push({
      id: 'next-route', label: 'resolveRoute', lang: 'tsx',
      code: `// app/[lang]/[[...path]]/page.tsx: this ${label} is at ${first.path}\nimport { resolveRoute } from '@/lib/separe'\n\nconst queries = { ${IDENT.test(type.name) ? type.name : JSON.stringify(type.name)}: ${tpl(detailQuery(input).query.replace(`_type == ${str(type.name)} && `, ''))} }\n\nexport default async function Page({ params }) {\n  const { route, doc } = await resolveRoute(await params, { queries }) // 404 and redirects included\n  return <article>{/* render doc */}</article>\n}`,
      note: 'resolveRoute finds the document behind the URL and passes $id, $lang and $site to your query.',
    })
  }

  // ---- JavaScript client
  snippets.js.push({
    id: 'js-fetch', label: 'separe client', lang: 'ts',
    code: `import { createClient } from 'separe'\n\nconst client = ${clientConfig(input, access, perspective, access.kind !== 'public')}\n\nconst result = await client.fetch(\n  ${tpl(main.query)},\n  ${jsObj(main.params, '  ')},\n)`,
  })
  if (target.kind === 'document') snippets.js.push({
    id: 'js-get', label: 'getDocument', lang: 'ts',
    code: `${tokenComment}const doc = await client.getDocument(${JSON.stringify(perspective === 'drafts' ? `drafts.${target.id}` : target.id)})`,
    note: perspective !== 'drafts' && perspective !== 'published' ? 'getDocument reads stored documents; a release version is read with the query above.' : undefined,
  })

  // ---- HTTP
  snippets.http.push({ id: 'http-curl', label: 'curl', lang: 'bash', code: curl(project, main, access) })
  if (target.kind === 'document' && (perspective === 'published' || perspective === 'drafts')) {
    const docId = perspective === 'drafts' ? `drafts.${target.id}` : target.id
    const url = `${project.apiUrl}/data/doc/${encodeURIComponent(ds)}/${encodeURIComponent(docId)}`
    snippets.http.push({ id: 'http-doc', label: 'The document by id', lang: 'bash', code: `curl -s ${shq(url)}${access.tokenEnv ? ` \\\n  -H "Authorization: Bearer $${access.tokenEnv}"` : ''}` })
  }
  if (target.kind === 'view') {
    const url = `${project.origin}/v1/projects/${encodeURIComponent(project.pid)}/datasets/${encodeURIComponent(ds)}/views/${encodeURIComponent(target.id)}/rows`
    snippets.http.push({
      id: 'http-view', label: 'The view’s rows', lang: 'bash',
      code: `curl -s -X POST ${shq(url)} \\\n  -H "Authorization: Bearer $${TOKEN_ENV}" \\\n  -H 'Content-Type: application/json' \\\n  -d ${shq(JSON.stringify({ perspective: 'published', lang: input.lang, limit: 50 }))}`,
      note: 'Rows exactly as the Studio shows them, with the next page\'s cursor. Needs a token with content:read.',
    })
  }

  // ---- MCP
  const mcpQueryArgs = { query: main.query.replace(/\s*\n\s*/g, ' '), ...(Object.keys(main.params).length ? { params: main.params } : {}), perspective, dataset: ds }
  if (target.kind === 'document') {
    if (type.page) snippets.mcp.push({ id: 'mcp-page-text', label: 'get_document (text)', lang: 'json', code: mcpCall('get_document', { id: target.id, format: 'text', dataset: ds }), note: 'The page as text: each field under its label, rich text as Markdown, with its breadcrumb and properties.' })
    snippets.mcp.push({ id: 'mcp-get-document', label: 'get_document', lang: 'json', code: mcpCall('get_document', { id: target.id, dataset: ds }), note: 'The current version (the draft over the published one), with validation and what references it.' })
    snippets.mcp.push({ id: 'mcp-query', label: 'query', lang: 'json', code: mcpCall('query', mcpQueryArgs) })
    if (urls.length) snippets.mcp.push({ id: 'mcp-urls', label: 'get_document_urls', lang: 'json', code: mcpCall('get_document_urls', { id: target.id, dataset: ds }) })
  } else if (target.kind === 'view') {
    snippets.mcp.push({ id: 'mcp-query-view', label: 'query_view', lang: 'json', code: mcpCall('query_view', { id: target.id, perspective: 'published', lang: input.lang, dataset: ds }), note: 'The rows of this view as the Studio shows them. Page with cursor.' })
    snippets.mcp.push({ id: 'mcp-query', label: 'query', lang: 'json', code: mcpCall('query', mcpQueryArgs) })
  } else if (target.kind === 'taxonomy') {
    snippets.mcp.push({ id: 'mcp-list-terms', label: 'list_terms', lang: 'json', code: mcpCall('list_terms', { taxonomy: type.name, dataset: ds }), note: 'The terms as a nested tree with ids, slugs and codes.' })
    snippets.mcp.push({ id: 'mcp-query', label: 'query', lang: 'json', code: mcpCall('query', mcpQueryArgs) })
  } else {
    snippets.mcp.push({ id: 'mcp-query', label: 'query', lang: 'json', code: mcpCall('query', mcpQueryArgs) })
  }

  // ---- notes
  if (type.perDocumentVisibility && type.visibility !== 'private' && target.kind !== 'document') notes.push(`Private documents of this type are left out for readers without a grant (${access.grant ?? typesGrant(type.name)}).`)
  if (target.kind === 'document' && target.private && urls.length === 0) notes.push('Private documents have no URL: the website answers 404 for them.')
  if (type.i18n === 'document' && project.locales.length > 1) notes.push(`Each language is its own document. ${target.kind === 'document' ? `This one is in “${target.lang ?? input.lang}”.` : `The list shows “${input.lang}”: change $lang for another language.`}`)
  else if (localizedTop(type).length && project.locales.length > 1) notes.push(`Localized fields hold every language. The queries pick “${input.lang}” with separe::locale(field, $lang).`)
  if (type.siteScoped && input.site) notes.push(`Only documents of the site “${input.site}” ($site).`)
  notes.push('Never put a write token in a website or a browser: reading needs only content:read.')

  const what = target.kind === 'document' ? `this ${label}` : target.kind === 'view' ? `the view “${target.name}”` : target.kind === 'taxonomy' ? `the ${label} terms` : `this list of ${label}`
  const how = access.kind === 'public' ? 'without a token' : access.kind === 'token' ? 'with a read token' : 'with a read token granted this private type'
  const summary = `Your website asks Separe for ${what} with the query below, ${how}. Agents use the MCP tools.`
  return { perspective, access, summary, queries, snippets, urls, notes }
}

function termsQuery(input: AccessInput): { query: string; params: Record<string, unknown> } {
  const { type, target } = input
  const hier = target.kind === 'taxonomy' && target.hierarchical
  const titleLoc = (type.fields ?? []).find((f) => f.name === 'title')?.localized !== false
  const title = titleLoc ? '"title": separe::locale(title, $lang)' : 'title'
  return {
    query: `*[_type == ${str(type.name)} && !defined(mergedInto)] | order(order asc) {\n  _id,\n  ${title},\n  "slug": slug.current,\n  code${hier ? ',\n  "parent": parent._ref' : ''}\n}`,
    params: titleLoc ? { lang: input.lang } : {},
  }
}
