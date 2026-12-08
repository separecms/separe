#!/usr/bin/env node
// TES-453: an MCP agent's main walk, end to end over Streamable HTTP against a seeded Separe server: the private
// handbook (Notion-style pages: tree, read, search, properties, icon and cover, saved views), creating, editing and
// moving pages, a regular document drafted by the agent and published by a person, "Ask before publishing", private
// types, type and dataset scopes, dry runs and confirmations, form submissions only with the grant, OAuth, and a hint
// on every error. It plays the person (sign-in, consent screen, approvals, publishing) over the HTTP API, and at the end
// removes what the run made (its documents, tokens and OAuth connection), so several runs can share one server.
// The core tool list is the default; the views and form submissions are in the toolsets "pages" and "forms" (called by
// name). test/mcp-smoke-tools.test.ts checks that every tool it calls exists, without running it.
//
//   node scripts/mcp-smoke.mjs                        seeds and starts its own server (scripts/serve-seeded.ts) on a free port
//   node scripts/mcp-smoke.mjs --server server.json   a server started with serve-seeded.ts --out server.json (seeded: it
//                                                     reads the demo handbook and the seed's tokens and admin)
//   node scripts/mcp-smoke.mjs --sdk <dir>            the official MCP TypeScript SDK client, installed in <dir>
//                                                     (npm install @modelcontextprotocol/sdk there; never a repo dependency)
//   --verbose                                         print every tool call and its result
//
// Without --sdk it speaks the protocol itself (fetch, no dependencies). Exit code 0 when every check passed.
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values: opt } = parseArgs({ options: { server: { type: 'string' }, sdk: { type: 'string' }, verbose: { type: 'boolean', default: false } } })
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// ------------------------------------------------------------------ result bookkeeping
let failed = 0, passed = 0
const errors = [] // every error envelope an agent saw: [where, error]
function check(name, ok, detail) {
  if (ok) { passed++; console.log(`ok   ${name}`) } else { failed++; console.log(`FAIL ${name}${detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}`}`) }
  return !!ok
}
// A walk that throws (a tool or a result shape that changed) is a failure with its stack, and the server still stops.
process.on('uncaughtException', (e) => {
  console.log(`FAIL the walk stopped: ${e?.stack ?? e}\n\n${passed} passed, ${failed + 1} failed`)
  stopServer().finally(() => process.exit(1))
})

// ------------------------------------------------------------------ the server
let server = null, info, stopServer = async () => {}
if (opt.server) info = JSON.parse(readFileSync(opt.server, 'utf8'))
else {
  const dir = mkdtempSync(join(tmpdir(), 'separe-mcp-smoke-'))
  const out = join(dir, 'server.json')
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(root, 'scripts/serve-seeded.ts'), '--data-dir', join(dir, 'data'), '--out', out], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, SEPARE_HOST: '127.0.0.1' } })
  const exited = new Promise((r) => server.once('exit', r))
  stopServer = async () => { try { server.kill('SIGTERM') } catch { /* gone */ } await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) }
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => stopServer().finally(() => process.exit(130)))
  process.on('exit', () => { try { server.kill('SIGKILL') } catch { /* gone */ } }) // a crash of the walk never leaves the server running
  for (let i = 0; i < 600 && !existsSync(out); i++) await new Promise((r) => setTimeout(r, 200))
  if (!existsSync(out)) { console.error('The seeded server did not start'); process.exit(1) }
  info = JSON.parse(readFileSync(out, 'utf8'))
}
const base = info.url.replace(/\/$/, '')
const pid = info.projectId
const run = randomBytes(3).toString('hex') // ids of this run, so a shared server can take several runs
console.log(`Separe ${base} (project ${pid}), client: ${opt.sdk ? 'official MCP SDK' : 'built-in'}`)

// ------------------------------------------------------------------ the person (Studio session over HTTP)
async function signIn(admin) {
  const r = await fetch(`${base}/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(admin) })
  if (!r.ok) throw new Error(`sign-in failed: ${r.status}`)
  const cookie = r.headers.get('set-cookie').split(';')[0]
  const { csrfToken } = await r.json()
  return async (method, path, body) => {
    const res = await fetch(`${base}${path}`, { method, redirect: 'manual', headers: { cookie, 'x-csrf-token': csrfToken, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await res.text()
    let json; try { json = JSON.parse(text) } catch { json = text }
    return { status: res.status, json, headers: res.headers }
  }
}
const person = await signIn(info.admin)

// ------------------------------------------------------------------ MCP clients
const sdk = opt.sdk ? {
  Client: (await import(pathToFileURL(join(resolve(opt.sdk), 'node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js')).href)).Client,
  Transport: (await import(pathToFileURL(join(resolve(opt.sdk), 'node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js')).href)).StreamableHTTPClientTransport,
  auth: await import(pathToFileURL(join(resolve(opt.sdk), 'node_modules/@modelcontextprotocol/sdk/dist/esm/client/auth.js')).href),
} : null

/** A connected MCP client: { instructions, tools(), call(name, args) → { ok, data, error }, rpc(method, params), close() }. */
async function connect(label, { token, toolsets, authProvider } = {}) {
  const url = new URL(`${base}/mcp${toolsets ? `?toolsets=${toolsets}` : ''}`)
  let c
  if (sdk) {
    const client = new sdk.Client({ name: 'separe-mcp-smoke', version: '1' })
    const transport = new sdk.Transport(url, authProvider ? { authProvider } : { requestInit: { headers: { authorization: `Bearer ${token}` } } })
    await client.connect(transport)
    c = {
      instructions: client.getInstructions() ?? '',
      tools: async () => (await client.listTools()).tools,
      raw: async (name, args) => client.callTool({ name, arguments: args }),
      rpc: async (method, params) => method === 'resources/list' ? client.listResources(params) : method === 'resources/read' ? client.readResource(params) : client.request({ method, params }, (await import(pathToFileURL(join(resolve(opt.sdk), 'node_modules/@modelcontextprotocol/sdk/dist/esm/types.js')).href)).ResultSchema),
      close: () => client.close(),
    }
  } else {
    let id = 0
    const post = async (method, params) => {
      const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) })
      const j = await res.json()
      if (j.error) throw Object.assign(new Error(`MCP error ${j.error.code}: ${j.error.message}`), { rpc: j.error })
      return j.result
    }
    const init = await post('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'separe-mcp-smoke', version: '1' } })
    await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })
    c = { instructions: init.instructions ?? '', tools: async () => (await post('tools/list', {})).tools, raw: (name, args) => post('tools/call', { name, arguments: args }), rpc: post, close: async () => {} }
  }
  c.names = async () => (await c.tools()).map((t) => t.name)
  c.call = async (name, args = {}) => {
    let r
    try { r = await c.raw(name, args) } catch (e) {
      // A JSON-RPC error (a tool this credential does not have: -32602 unknown_tool) is an error the agent acts on too.
      const rpc = e.rpc ?? (typeof e.code === 'number' ? { code: e.code, message: e.message, data: e.data } : null)
      if (!rpc) throw e
      if (opt.verbose) console.log(`  · ${label} ${name} ${JSON.stringify(args).slice(0, 200)} → JSON-RPC ${rpc.code} ${rpc.message}`)
      const error = { code: rpc.data?.code, message: rpc.message, hint: rpc.data?.hint, rpc: rpc.code }
      errors.push([`${label} ${name}`, error])
      return { ok: false, error }
    }
    const text = r.content?.[0]?.text ?? ''
    let data; try { data = JSON.parse(text) } catch { data = text }
    if (opt.verbose) console.log(`  · ${label} ${name} ${JSON.stringify(args).slice(0, 200)} → ${r.isError ? 'error' : 'ok'} ${text.slice(0, 400).replace(/\n\s*/g, ' ')}`)
    if (r.isError) { errors.push([`${label} ${name}`, data?.error]); return { ok: false, error: data?.error ?? { message: text } } }
    return { ok: true, data }
  }
  return c
}
const hasHint = (e) => typeof e?.hint === 'string' && e.hint.length > 0

// ================================================================== 1. the demo agent: handbook and documents
console.log('\n# Agent token (draft-only, granted the handbook and the form submissions), the default MCP URL')
const agent = await connect('agent', { token: info.tokens.agent })
check('initialize: the instructions describe the Notion-style handbook', /handbook/.test(agent.instructions) && /document-mode/.test(agent.instructions), agent.instructions.slice(0, 300))
// What tools/list must offer (test/mcp-smoke-tools.test.ts checks these lists against the tool catalog and the toolsets).
const CORE_LISTED = ['search_documents', 'get_document', 'get_page_tree', 'get_backlinks', 'move_page', 'call_tool', 'create_document', 'edit_document']
const MORE_TOOLSETS = 'core,pages,forms'
const TOOLSETS_LISTED = ['list_views', 'query_view', 'upsert_view', 'delete_view', 'list_submissions', 'get_document']
const listed = await agent.names()
check('tools/list (default URL, the core set) offers the page tree and the knowledge search', CORE_LISTED.every((n) => listed.includes(n)), listed)
check('tools/list offers drafting but not publishing (the token cannot publish)', listed.includes('create_document') && listed.includes('edit_document') && !listed.includes('publish'), listed)
// The views and the form submissions are in their toolsets: ?toolsets=core,pages,forms lists them next to the core set.
const agentSets = await connect('agent+pages', { token: info.tokens.agent, toolsets: MORE_TOOLSETS })
const setNames = await agentSets.names()
check(`tools/list ?toolsets=${MORE_TOOLSETS} adds the saved views and the form submissions`, TOOLSETS_LISTED.every((n) => setNames.includes(n)), setNames)
await agentSets.close()
const badSets = await fetch(`${base}/mcp?toolsets=core,pagez`, { method: 'POST', headers: { authorization: `Bearer ${info.tokens.agent}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) })
const badSetsBody = await badSets.json().catch(() => null)
check('?toolsets= with a name that is not a toolset: 400 unknown_toolset with a hint naming the closest', badSets.status === 400 && badSetsBody?.error?.data?.code === 'unknown_toolset' && /pages/.test(badSetsBody.error.data.hint ?? ''), badSetsBody)
const tools = await agent.tools()
check('every listed tool has a title and the four annotation hints', tools.every((t) => t.title && ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'].every((k) => typeof t.annotations?.[k] === 'boolean')), tools.filter((t) => !t.title).map((t) => t.name))
const res = await agent.rpc('resources/list', {})
check('resources/list has the schema and llms.txt', res.resources.some((r) => r.uri === 'separe://schema') && res.resources.some((r) => r.uri === 'separe://llms.txt'))
const docRes = await agent.rpc('resources/read', { uri: 'separe://doc/handbook-alt-text' })
check('resources/read separe://doc/<id> reads a private handbook page', /Alt text/.test(docRes.contents?.[0]?.text ?? ''))

const ctx = await agent.call('get_project_context', { setup: false })
check('get_project_context: draft-only permissions and the handbook among readable private types', ctx.ok && !ctx.data.permissions.includes('content:publish') && ctx.data.privateContent?.readable.includes('handbook'), ctx.data?.privateContent ?? ctx.error)

const tree = await agent.call('get_page_tree', { types: ['handbook'], depth: 2 })
const start = tree.data?.tree?.find((p) => p.id === 'handbook-start-here')
check('get_page_tree: the handbook\'s top pages, two levels, with paging', tree.ok && !!start && start.children?.length > 0 && tree.data.tree.every((p) => p.type === 'handbook') && tree.data.page === 1 && tree.data.total >= tree.data.tree.length, tree.error ?? tree.data)

// A page as text: get_document { format: "text" } (the renderer of the knowledge base).
const readPage = (client, id) => client.call('get_document', { id, format: 'text' })
const page = await readPage(agent, 'handbook-publishing')
const prop = (p, name) => p?.properties?.find((x) => x.name === name)
check('get_document { format: "text" }: text with breadcrumb, children and studioUrl', page.ok && page.data.children.length > 0 && /\/admin\/p\//.test(page.data.studioUrl) && /## body/.test(page.data.text), page.error)
check('get_document { format: "text" }: icon, cover and properties of a Notion-style page', page.data?.icon === '🚀' && /^(private-)?image-/.test(page.data?.cover?.asset ?? '') && prop(page.data, 'state')?.text === 'Current', { icon: page.data?.icon, cover: page.data?.cover, state: prop(page.data, 'state') })
check('get_document { format: "text" }: the type\'s fields as properties, a list and a rollup, by their titles in the text', Array.isArray(prop(page.data, 'audience')?.value) && prop(page.data, 'openTasks')?.kind === 'rollup' && /\nAudience: \w/.test(page.data?.text ?? '') && /\nOpen tasks: \d/.test(page.data?.text ?? ''), page.data?.properties?.map((p) => [p.name, p.kind, p.text]))

const found = await agent.call('search_documents', { knowledge: true, q: 'alt text' })
check('search_documents { knowledge }: finds the handbook page with its breadcrumb', found.ok && found.data.hits[0]?.id === 'handbook-alt-text' && found.data.hits[0].breadcrumb[0] === 'Images and media', found.data?.hits?.slice(0, 2) ?? found.error)

const views = await agent.call('list_views', { type: 'handbook' })
check('list_views (toolset pages, called by name on the core URL): the handbook\'s saved table and board views', views.ok && ['all-pages', 'by-state'].every((id) => views.data.views.some((v) => v.id === id)), views.error)
const board = await agent.call('query_view', { id: 'by-state' })
check('query_view: a board view returns rows and groups', board.ok && board.data.rows.length > 0 && board.data.groups?.length > 0, board.error)

// --- a new handbook page: create (dry run first), edit, move
const newId = `handbook-agent-${run}`
const attrs = { title: `Working with agents ${run}`, parent: 'handbook-publishing', icon: '🤖', state: 'review', tags: ['agents', 'mcp'], readingTime: 3, summary: 'How agents draft handbook pages.',
  priority: 'High', body: 'Agents write **drafts**. A person reviews and publishes.\n\n## Steps\n\n1. Draft\n2. Review\n3. Publish' }
const dry = await agent.call('create_document', { type: 'handbook', id: newId, attributes: attrs, dryRun: true })
check('create_document dryRun: validates without saving', dry.ok && dry.data.dryRun === true && (await agent.call('get_document', { id: newId })).ok === false, dry.error)
const created = await agent.call('create_document', { type: 'handbook', id: newId, attributes: attrs })
check('create_document: a handbook page draft with icon, properties and a Markdown body', created.ok && created.data.validation[0].valid, created.error ?? created.data?.validation)
const edited = await agent.call('edit_document', { id: newId, set: { state: 'current', related: ['handbook-review-and-approval'] } })
check('edit_document: sets a choice and a reference property', edited.ok && edited.data.validation[0].valid, edited.error)
const moveDry = await agent.call('move_page', { id: newId, parent: 'handbook-start-here', index: 0, dryRun: true })
check('move_page dryRun: previews the new order', moveDry.ok && moveDry.data.dryRun === true && moveDry.data.order[0] === newId, moveDry.error)
const moved = await agent.call('move_page', { id: newId, parent: 'handbook-start-here', index: 0 })
const under = await agent.call('get_page_tree', { root: 'handbook-start-here' })
check('move_page: the page is first under its new parent', moved.ok && under.data?.tree?.[0]?.id === newId, moved.error ?? under.data?.tree?.map((p) => p.id))
const mine = await readPage(agent, newId)
check('get_document { format: "text" }: the new page is a draft with its properties and new breadcrumb', mine.ok && mine.data.status === 'draft' && mine.data.breadcrumb[0] === 'Start here' && prop(mine.data, 'related')?.text === 'Review and approval' && prop(mine.data, 'priority')?.value === 'High', mine.error ?? mine.data)
const searched = await agent.call('search_documents', { knowledge: true, q: `agents ${run}` })
check('search_documents { knowledge }: finds the new draft page', searched.ok && searched.data.hits.some((h) => h.id === newId), searched.data?.hits)

// --- saved views: dry run, save, query, delete (needs confirm)
const viewId = `agent-${run}`
const viewDef = { id: viewId, type: 'handbook', name: 'Agent priorities', layout: 'table', columns: ['state', 'owner'], filter: [{ field: 'priority', op: '==', value: 'High' }] }
const vDry = await agent.call('upsert_view', { ...viewDef, dryRun: true })
check('upsert_view dryRun: checks the view', vDry.ok && vDry.data.dryRun === true, vDry.error)
const vBad = await agent.call('upsert_view', { ...viewDef, filter: [{ field: 'nope', op: '==', value: 1 }], dryRun: true })
check('upsert_view: an invalid filter is view_invalid with a hint', !vBad.ok && vBad.error.code === 'view_invalid' && hasHint(vBad.error), vBad.error)
await agent.call('upsert_view', viewDef)
const vRows = await agent.call('query_view', { id: viewId })
check('query_view: the saved view filters on the page\'s properties', vRows.ok && vRows.data.rows.some((r) => r._id === newId), vRows.error ?? vRows.data?.rows)
const vNoConfirm = await agent.call('delete_view', { id: viewId })
check('delete_view without confirm is refused with a hint', !vNoConfirm.ok && vNoConfirm.error.code === 'confirmation_required' && hasHint(vNoConfirm.error), vNoConfirm.error)
const vDel = await agent.call('delete_view', { id: viewId, confirm: true })
check('delete_view with confirm: true deletes it', vDel.ok && vDel.data.deleted === true, vDel.error)

// --- a regular document: the agent drafts, a person publishes
const postId = `agent-post-${run}`
const invalid = await agent.call('create_document', { type: 'post', id: postId, attributes: { excerpt: 'No title' } })
check('create_document (strict): an invalid draft is rejected with paths and a hint', !invalid.ok && invalid.error.code === 'validation_failed' && hasHint(invalid.error), invalid.error)
const post = await agent.call('create_document', { type: 'post', id: postId, attributes: { title: `Agents in the newsroom ${run}`, excerpt: 'How our agents draft posts.', author: 'ada-lovelace', body: 'Agents draft. **People publish.**' } })
check('create_document: a post draft', post.ok && post.data.results[0].id === `drafts.${postId}`, post.error)
const pub = await agent.call('publish', { ids: [postId] })
check('publish (unlisted, called by name) is refused with a hint: the token cannot publish', !pub.ok && pub.error.code === 'forbidden' && hasHint(pub.error), pub.error)
const human = await person('POST', `/p/${pid}/v1/data/actions/production`, { actions: [{ actionType: 'sanity.action.document.publish', publishedId: postId }] })
const live = await agent.call('query', { query: '*[_id == $id][0]{title}', params: { id: postId }, perspective: 'published' })
check('a person publishes the agent\'s draft; the agent sees it published', human.status === 200 && live.ok && !!live.data.result?.title, human.json)

// --- errors the agent can act on
const missing = await readPage(agent, `nope-${run}`)
check('get_document { format: "text" } of a missing page: not_found with a hint', !missing.ok && missing.error.code === 'not_found' && hasHint(missing.error), missing.error)
const missingDoc = await agent.call('get_document', { id: `nope-${run}` })
check('get_document of a missing document: not_found with a hint', !missingDoc.ok && hasHint(missingDoc.error), missingDoc.error)
const cycle = await agent.call('move_page', { id: 'handbook-publishing', parent: 'handbook-review-and-approval', dryRun: true })
check('move_page into its own sub-page is refused with a hint', !cycle.ok && hasHint(cycle.error), cycle.error)
const badQuery = await agent.call('query', { query: '*[_type == ' })
check('a broken query: query_parse_error with a hint', !badQuery.ok && badQuery.error.code === 'query_parse_error' && hasHint(badQuery.error), badQuery.error)
let unknown = null
try { await agent.raw('no_such_tool', {}) } catch (e) { unknown = { message: e.message, data: e.rpc?.data ?? e.data } }
check('an unknown tool is JSON-RPC -32602 with a hint', !!unknown && /-32602.*Unknown tool/.test(unknown.message) && hasHint(unknown.data), unknown)

// --- form submissions with the grant
const subs = await agent.call('list_submissions', {})
check('list_submissions: the granted token reads the form submissions', subs.ok && subs.data.forms?.some((f) => f.total > 0 || f.count > 0 || (f.submissions?.length ?? 0) > 0), subs.data?.forms?.slice(0, 2) ?? subs.error)
await agent.close()

// ================================================================== 2. the website's read token: no private types
console.log('\n# Website read token (no private grants)')
const reader = await connect('read', { token: info.tokens.read })
const rNames = await reader.names()
check('tools/list: read tools only', rNames.includes('get_document') && rNames.includes('search_documents') && !rNames.includes('create_document') && !rNames.includes('publish'), rNames)
const rPage = await readPage(reader, 'handbook-alt-text')
check('get_document { format: "text" } of a private handbook page: not_found with a hint', !rPage.ok && rPage.error.code === 'not_found' && hasHint(rPage.error), rPage.error)
const rSearch = await reader.call('search_documents', { knowledge: true, q: 'alt text' })
check('search_documents { knowledge }: no handbook hits', rSearch.ok && rSearch.data.hits.every((h) => h.type !== 'handbook'), rSearch.data?.hits)
const rTree = await reader.call('get_page_tree', { types: ['handbook'] })
check('get_page_tree of the handbook: empty, with a hint naming the private type', rTree.ok && rTree.data.tree.length === 0 && rTree.data.total === 0 && /handbook/.test(rTree.data.hint ?? ''), rTree.data)
const rSubs = await reader.call('list_submissions', {})
check('list_submissions: no forms without the grant (the tool is not this credential\'s: unknown_tool, or forbidden)', rSubs.ok ? (rSubs.data.forms ?? []).length === 0 : ['unknown_tool', 'forbidden'].includes(rSubs.error.code) && hasHint(rSubs.error), rSubs.data ?? rSubs.error)
const rWrite = await reader.call('create_document', { type: 'post', attributes: { title: 'x' } })
check('create_document: forbidden with a hint', !rWrite.ok && rWrite.error.code === 'forbidden' && hasHint(rWrite.error), rWrite.error)
await reader.close()

// ================================================================== 3. tokens a person creates: approval, type and dataset scopes
console.log('\n# Tokens with "Ask before publishing", a type scope and a dataset scope')
const madeTokens = [] // revoked at the end (section 5)
const mkToken = async (body) => { const r = await person('POST', `/v1/projects/${pid}/tokens`, body); if (r.status !== 201) throw new Error(`token: ${JSON.stringify(r.json)}`); madeTokens.push(r.json.token.id); return r.json.secret }
const editor = await connect('editor', { token: await mkToken({ label: `Smoke editor ${run}`, role: 'editor', types: { read: ['*', 'handbook'] }, policy: { requireApproval: ['content.publish'] } }) })
const eTools = await editor.tools()
check('Ask before publishing: publish is listed with the approval note', /approval/i.test(eTools.find((t) => t.name === 'publish')?.description ?? ''), eTools.find((t) => t.name === 'publish')?.description)
const eDry = await editor.call('publish', { ids: [newId], dryRun: true })
check('publish dryRun runs at once (no approval for a dry run)', eDry.ok && eDry.data.dryRun === true, eDry.error)
const eAsk = await editor.call('publish', { ids: [newId] })
check('publish waits for a person: approval_required with a hint', eAsk.ok && eAsk.data.status === 'approval_required' && hasHint(eAsk.data), eAsk.data ?? eAsk.error)
// The sibling order of a handbook page (two levels of the tree), to see that a held move changes nothing.
const siblingsOf = async (client, id) => { const t = (await client.call('get_page_tree', { types: ['handbook'], depth: 2 })).data?.tree ?? []; return [t, ...t.map((p) => p.children ?? [])].find((l) => l.some((p) => p.id === id))?.map((p) => p.id) }
const onboardingBefore = await siblingsOf(editor, 'handbook-onboarding')
const eMove = await editor.call('move_page', { id: 'handbook-onboarding', index: 2 })
check('move_page waits for a person too: it moves published pages', eMove.ok && eMove.data.status === 'approval_required', eMove.data ?? eMove.error)
const approved = eAsk.data?.approval ? await person('POST', `/v1/projects/${pid}/tasks/decide`, { ids: [`call:${eAsk.data.approval.id}`], decision: 'approve', comment: 'Looks good' }) : { status: 0 }
const nowLive = await readPage(editor, newId)
check('a person approves in Tasks: the page is published', approved.status === 200 && approved.json?.results?.[0]?.ok === true && nowLive.data?.status === 'published', approved.json ?? nowLive.data)
const rejected = eMove.data?.approval ? await person('POST', `/v1/projects/${pid}/tasks/decide`, { ids: [`call:${eMove.data.approval.id}`], decision: 'reject', comment: 'Keep the order' }) : { status: 0 }
const onboardingAfter = await siblingsOf(editor, 'handbook-onboarding')
check('a person rejects the held move in Tasks: the pages keep their order', rejected.status === 200 && rejected.json?.results?.[0]?.ok === true && onboardingBefore?.includes('handbook-onboarding') && onboardingBefore.indexOf('handbook-onboarding') !== 2 && JSON.stringify(onboardingBefore) === JSON.stringify(onboardingAfter), rejected.json ?? { onboardingBefore, onboardingAfter })
await editor.close()

const typed = await connect('posts-only', { token: await mkToken({ label: `Smoke posts only ${run}`, role: 'contributor', types: { write: ['post'] } }) })
const tHandbook = await typed.call('create_document', { type: 'handbook', attributes: { title: 'Not mine' } })
check('type scope: a handbook page is refused with a hint', !tHandbook.ok && hasHint(tHandbook.error), tHandbook.error)
const tPost = await typed.call('create_document', { type: 'post', attributes: { title: `Scoped ${run}`, author: 'ada-lovelace' }, dryRun: true })
check('type scope: a post is fine', tPost.ok, tPost.error)
await typed.close()

const scoped = await connect('production-only', { token: await mkToken({ label: `Smoke production only ${run}`, role: 'viewer', datasets: ['production'] }) })
const sStaging = await scoped.call('query', { query: 'count(*)', dataset: 'staging' })
check('dataset scope: another dataset is forbidden with a hint', !sStaging.ok && sStaging.error.code === 'forbidden' && hasHint(sStaging.error), sStaging.error)
await scoped.close()

const writeOnly = await connect('forms', { token: info.tokens.forms })
check('write-only website forms token: no MCP tools', (await writeOnly.names()).length === 0)
await writeOnly.close()

// ================================================================== 4. OAuth: discovery, registration, consent by a person, PKCE
console.log('\n# OAuth (a person approves the connection on the consent screen)')
const challenge = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) })
check('without credentials: 401 with WWW-Authenticate pointing at the metadata', challenge.status === 401 && /resource_metadata=/.test(challenge.headers.get('www-authenticate') ?? ''), challenge.headers.get('www-authenticate'))
const redirectUri = 'http://127.0.0.1:9/callback'
/** The person's part: open the authorization URL, approve on the consent screen; returns the code from the redirect. */
async function consent(authUrl) {
  const az = await fetch(authUrl, { redirect: 'manual' })
  const request = new URL(az.headers.get('location') ?? '', base).searchParams.get('request')
  const ok = await person('POST', `/v1/oauth/requests/${request}/approve`, { projectId: pid, permissions: ['content:read', 'content:write'] })
  if (ok.status !== 200) throw new Error(`consent: ${JSON.stringify(ok.json)}`)
  return new URL(ok.json.redirectTo).searchParams.get('code')
}
let oauth, oauthClientId // the connection is revoked at the end (section 5)
if (sdk) {
  let clientInfo, tokens, verifier, authUrl
  const provider = {
    get redirectUrl() { return redirectUri },
    get clientMetadata() { return { client_name: 'separe-mcp-smoke', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' } },
    clientInformation: () => clientInfo, saveClientInformation: (c) => { clientInfo = c }, tokens: () => tokens, saveTokens: (t) => { tokens = t },
    redirectToAuthorization: (u) => { authUrl = u }, saveCodeVerifier: (v) => { verifier = v }, codeVerifier: () => verifier,
  }
  const t = new sdk.Transport(new URL(`${base}/mcp`), { authProvider: provider })
  try { await new sdk.Client({ name: 'separe-mcp-smoke', version: '1' }).connect(t) } catch (e) { if (!(e instanceof sdk.auth.UnauthorizedError)) throw e }
  check('SDK: discovery and dynamic client registration lead to the authorization URL', !!authUrl && !!clientInfo?.client_id, authUrl?.href)
  await t.finishAuth(await consent(authUrl))
  check('SDK: the code is exchanged for tokens (PKCE)', !!tokens?.access_token && !!tokens?.refresh_token)
  oauthClientId = clientInfo?.client_id
  oauth = await connect('oauth', { authProvider: provider })
} else {
  const meta = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()
  const as = await (await fetch(`${meta.authorization_servers[0].replace(/\/$/, '')}/.well-known/oauth-authorization-server`)).json()
  const reg = await (await fetch(as.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'separe-mcp-smoke', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) })).json()
  const verifier = randomBytes(32).toString('base64url')
  const u = new URL(as.authorization_endpoint)
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirectUri, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: run, resource: `${base}/mcp`, scope: 'content:read content:write' })) u.searchParams.set(k, v)
  const code = await consent(u)
  const tok = await (await fetch(as.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: reg.client_id, code_verifier: verifier, resource: `${base}/mcp` }) })).json()
  check('discovery, registration, consent and the PKCE code exchange', !!tok.access_token, tok)
  oauthClientId = reg.client_id
  oauth = await connect('oauth', { token: tok.access_token })
}
const oCtx = await oauth.call('get_project_context', { setup: false })
check('OAuth connection: acts in the project with the approved permissions', oCtx.ok && oCtx.data.permissions.includes('content:write') && !oCtx.data.permissions.includes('content:publish'), oCtx.data?.permissions ?? oCtx.error)
check('OAuth connection: get_project_context names the private types it was not granted', oCtx.data?.privateContent?.notGranted?.includes('handbook'), oCtx.data?.privateContent)
const oSearch = await oauth.call('search_documents', { knowledge: true, q: 'alt text' })
check('OAuth connection without the grant: search_documents { knowledge } says how to get the handbook', oSearch.ok && oSearch.data.hits.length === 0 && /handbook/.test(oSearch.data.hint ?? ''), oSearch.data)
const oDraft = await oauth.call('create_document', { type: 'post', attributes: { title: `From OAuth ${run}`, author: 'ada-lovelace' }, dryRun: true })
check('OAuth connection: drafts a post (dry run)', oDraft.ok, oDraft.error)
await oauth.close()

// ================================================================== 5. clean-up: nothing of this run stays on the server
// The person deletes what the run made and revokes its credentials, so --server can point at a shared server.
console.log('\n# Clean-up (a person removes what this run made)')
const gone = await person('POST', `/p/${pid}/v1/data/mutate/production`, { mutations: [newId, postId].flatMap((id) => [{ delete: { id } }, { delete: { id: `drafts.${id}` } }]) })
const left = await person('POST', `/p/${pid}/v1/data/query/production`, { query: 'count(*[_id in $ids])', params: { ids: [newId, postId, `drafts.${newId}`, `drafts.${postId}`] }, perspective: 'raw' })
check('the run\'s handbook page and post are deleted', gone.status === 200 && left.json?.result === 0, gone.status === 200 ? left.json : gone.json)
const revoked = await Promise.all(madeTokens.map((id) => person('DELETE', `/v1/projects/${pid}/tokens/${id}`)))
check(`the run's ${madeTokens.length} project tokens are revoked`, madeTokens.length === 3 && revoked.every((r) => r.status === 200), revoked.map((r) => r.json))
const grants = (await person('GET', `/v1/projects/${pid}/oauth/grants`)).json?.grants ?? []
const ours = grants.filter((g) => g.client?.id === oauthClientId)
const ungranted = await Promise.all(ours.map((g) => person('DELETE', `/v1/projects/${pid}/oauth/grants/${g.id}`)))
check('the run\'s OAuth connection is revoked', !!oauthClientId && ours.length === 1 && ungranted.every((r) => r.status === 200), { oauthClientId, grants: grants.map((g) => g.client) })

// ================================================================== 6. every error had a hint
const noHint = errors.filter(([, e]) => !hasHint(e))
check(`every error result had a hint (${errors.length} errors seen)`, noHint.length === 0, noHint)

console.log(`\n${passed} passed, ${failed} failed`)
await stopServer()
process.exit(failed ? 1 : 0)
