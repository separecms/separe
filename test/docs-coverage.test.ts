// The parsers of scripts/check-docs-coverage.mjs (the "docs coverage" gate). Each test feeds a small source or
// Markdown snippet and checks what the gate would extract, including the cases that once produced false results.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  stripComments, callArgs, codeLiterals, errorHelpers, errorCodesIn, backtickedTokens, envVarsIn, mcpToolsIn, routesIn,
  expandBraces, documentedPaths, pathCovers, cliDocumented, navIds, toolHelp, runtimeSurface,
} from '../scripts/check-docs-coverage.mjs'

test('stripComments drops comments and blanks regex literals but keeps strings', () => {
  const src = "const a = 'x // not a comment' // gone\n/* block\n'quote' */ const re = /[^']+/g; const b = \"y\""
  const out = stripComments(src)
  assert.ok(out.includes("'x // not a comment'"))
  assert.ok(!out.includes('gone') && !out.includes("'quote'"))
  assert.ok(out.includes('"y"'), 'a quote inside a regex literal must not start a string')
  assert.equal(out.split('\n').length, src.split('\n').length, 'line count is kept')
})

test('callArgs splits top-level arguments across nesting and strings', () => {
  const src = "f(400, cond ? 'a' : 'b', `t, ${x}`, { hint: 'h, i' }, [1, 2])"
  assert.deepEqual(callArgs(src, 1), ['400', "cond ? 'a' : 'b'", '`t, ${x}`', "{ hint: 'h, i' }", '[1, 2]'])
})

test('codeLiterals returns result literals, not compared ones', () => {
  assert.deepEqual(codeLiterals("check === 'expired' ? 'url_expired' : 'invalid_signature'"), ['url_expired', 'invalid_signature'])
  assert.deepEqual(codeLiterals("j.error?.code ?? 'remote_error'"), ['remote_error'])
  assert.deepEqual(codeLiterals("typeof e?.code === 'string' ? e.code : 'request_failed'"), ['request_failed'])
  assert.deepEqual(codeLiterals("'Not A Code'"), [])
})

test('error codes: constructors, ternaries, helpers, QueryError, OAuthError and envelopes', () => {
  const src = `
    const fail = (status: number, code: string, message: string) => new SepareError(status, code, message)
    export const conflict = (code: string, message: string) => new SepareError(409, code, message)
    throw new SepareError(400, 'bad_input', 'x', { hint: 'use_this_instead' })
    throw new SepareError(p.kind === 'anonymous' ? 401 : 403, p.kind === 'anonymous' ? 'unauthorized' : 'human_required', 'm')
    throw fail(422, 'unknown_form', 'm')
    throw conflict('already_there', 'm')
    throw new QueryError('too slow', -1, 'query_too_expensive')
    throw new QueryError('parse error', 3)
    throw new OAuthError(400, 'invalid_grant', 'm')
    return { error: { code: 'credential_gone', message: 'm' } }
    // throw new SepareError(500, 'commented_out', 'm')
  `
  const helpers = errorHelpers(stripComments(src))
  assert.deepEqual(helpers.map((h) => [h.name, h.index, h.exported]), [['fail', 1, false], ['conflict', 0, true]])
  const codes = [...errorCodesIn(src, helpers)].sort()
  assert.deepEqual(codes, ['already_there', 'bad_input', 'credential_gone', 'human_required', 'invalid_grant', 'query_too_expensive', 'unauthorized', 'unknown_form'])
})

test('backtickedTokens splits code spans into tokens', () => {
  const t = backtickedTokens('Errors: `409 project_archived`, `agent_*`, `read_only_credential`, `tool_denied` and `a.b`.')
  for (const x of ['409', 'project_archived', 'agent_*', 'read_only_credential', 'tool_denied', 'a.b']) assert.ok(t.has(x), x)
  assert.ok(!t.has('Errors'))
})

test('envVarsIn finds reads, not mentions in comments or prose', () => {
  const src = `
    // SEPARE_IN_COMMENT is only mentioned
    const a = process.env.SEPARE_PORT ?? process.env['SEPARE_HOST']
    const b = env.SEPARE_SMTP_URL, c = e.SEPARE_S3_BUCKET
    const d = envNum('SEPARE_AUTOMATION_MAX_STEPS', 1000)
    console.log(\`set SEPARE_IN_TEXT for the website\`)
  `
  assert.deepEqual([...envVarsIn(src)].sort(), ['SEPARE_AUTOMATION_MAX_STEPS', 'SEPARE_HOST', 'SEPARE_PORT', 'SEPARE_S3_BUCKET', 'SEPARE_SMTP_URL'])
})

test('mcpToolsIn finds tool objects and factory calls, not other names', () => {
  const src = `
    const serverInfo = { name: 'separe', title: 'Separe CMS', version }
    const group = { name: 'content.read' }
    const t = (name: string, title: string) => ({ name, title })
    return [
      { name: 'get_document', description: 'Read one document' },
      apiTool(tc, { name: 'prune_revisions', title: 'Prune', group: 'ops' }),
      t('list_releases', 'List releases'),
    ]
  `
  assert.deepEqual([...mcpToolsIn(src)].sort(), ['get_document', 'list_releases', 'prune_revisions'])
})

test('routesIn resolves mounts, template constants, on([...]) and path loops', () => {
  const src = `
    const P = '/v1/projects/:pid'
    const r = new Hono()
    r.get('/releases/:dataset', h)
    http.route('/p/:pid/:ver', r)
    http.post(\`\${P}/snapshots\`, h)
    http.on(['GET', 'HEAD'], \`\${P}/backup/store/*\`, h)
    for (const path of ['/oauth/register', '/oauth/token']) http.post(path, h)
    other.get('/not-mounted', h)
  `
  assert.deepEqual(routesIn(src).map((x) => `${x.method} ${x.path}`).sort(), [
    'GET /p/:pid/:ver/releases/:dataset', 'GET,HEAD /v1/projects/:pid/backup/store/*', 'POST /oauth/register', 'POST /oauth/token', 'POST /v1/projects/:pid/snapshots',
  ])
})

test('documentedPaths reads methods, braces, optional parts and query strings', () => {
  assert.deepEqual(expandBraces('/a/{x,y}[/:id]').sort(), ['/a/x', '/a/x/:id', '/a/y', '/a/y/:id'])
  const md = '| GET | `/v1/projects/:projectId/plugins[/:name]` | `GET /v1/auth/invite?ticket=` · `…/approve` · `/v1/{a,b}` · `content:read` |'
  assert.deepEqual(documentedPaths(md), ['/v1/projects/:projectId/plugins', '/v1/projects/:projectId/plugins/:name', '/v1/auth/invite', '…/approve', '/v1/a', '/v1/b'])
})

test('pathCovers: parameters, version segments, suffixes and wildcards', () => {
  assert.ok(pathCovers('/p/:projectId/v1/data/query/:dataset', '/p/:pid/:ver/data/query/:dataset'), 'route params match doc literals (v1)')
  assert.ok(!pathCovers('/v1/projects/:projectId/:thing', '/v1/projects/:pid/structure'), 'a doc param does not cover a route literal')
  assert.ok(!pathCovers('/v1/projects/:projectId', '/v1/projects/:pid/archive'), 'lengths must match without a wildcard')
  assert.ok(pathCovers('/plugins/<name>/…', '/plugins/:name/*'), 'a documented prefix plus wildcard covers what is below')
  assert.ok(pathCovers('/admin/*', '/admin/assets/x.js'))
  assert.ok(pathCovers('…/approve', '/v1/oauth/requests/:id/approve'))
  assert.ok(!pathCovers('…/search', '/files/private/:pid/:file'), 'a suffix needs literal segments to match literally')
  assert.ok(pathCovers('/v1/skills/:name/files/<path>', '/v1/skills/:name/files/*'))
  assert.ok(!pathCovers('/v1/projects/:projectId/backup/store', '/v1/projects/:pid/backup/store/*'))
})

test('cliDocumented accepts "separe cmd sub" and "separe cmd a|sub|b"', () => {
  const md = 'npx separe schema diff|deploy|pull\nnpx separe firewall lists [update]\nnpx separe history status --project x'
  assert.ok(cliDocumented(md, 'schema', 'deploy'))
  assert.ok(cliDocumented(md, 'history', 'status'))
  assert.ok(cliDocumented(md, 'history'))
  assert.ok(!cliDocumented(md, 'history', 'prune'))
  assert.ok(!cliDocumented(md, 'schemas'), 'whole words only')
  // TES-381: server commands are written as npx separe-server <command>.
  const server = 'npx separe-server automations validate\nnpx separe-server email test --to me@acme.com'
  assert.ok(cliDocumented(server, 'automations', 'validate'))
  assert.ok(cliDocumented(server, 'email'))
  assert.ok(!cliDocumented(server, 'email', 'log'))
  assert.ok(!cliDocumented('npx separe-servers email test', 'email'), 'separe-server only')
})

test('Studio: NAV ids and TOOL_HELP entries', () => {
  const layout = "const NAV: X[] = [\n  { label: null, items: [{ id: '', label: 'Dashboard' }] },\n  { label: 'Content', items: [{ id: 'content' }, { id: 'releases', perm: 'content:read' }] },\n]\nconst other = { id: 'ignored' }"
  assert.deepEqual(navIds(layout), ['', 'content', 'releases'])
  const nav = "export const PROJECT_NAV: NavGroup[] = [\n  { label: null, items: [{ id: '', label: 'Dashboard', icon: X, hint: 'h' }] },\n  { label: 'Content', items: [\n    { id: 'inbox', perm: 'content:read' },\n  ] },\n]\nexport const SETTINGS_SECTIONS = [{ id: 'general' }]"
  assert.deepEqual(navIds(nav), ['', 'inbox'], 'lib/nav.ts (WS-D 0.12)')
  const v017 = "export const PRIMARY_NAV: NavItem[] = [\n  { id: 'content', label: 'Content' },\n  { id: 'inbox', perm: 'content:read', when: (p) => x },\n]\nexport const DEVELOPER_NAV: NavItem[] = [\n  { id: 'query' },\n]\nexport const DASHBOARD_NAV: NavItem = { id: 'dashboard', label: 'Dashboard' }\nexport const SETTINGS_SECTIONS = [{ id: 'general' }]"
  assert.deepEqual(navIds(v017), ['content', 'inbox', 'query', 'dashboard'], 'lib/nav.ts (0.17)')
  const sections = "export const PROJECT_NAV: NavItem[] = [\n  { id: 'content', label: 'Content', section: 'content' },\n  { id: 'schema', section: 'developer', when: (p) => x },\n]\nexport const DASHBOARD_NAV: NavItem = { id: 'dashboard', label: 'Dashboard', section: 'content' }\nexport const SETTINGS_SECTIONS = [{ id: 'general' }]"
  assert.deepEqual(navIds(sections), ['content', 'schema', 'dashboard'], 'lib/nav.ts (sidebar sections, 2026-11-16)')
  const help = "export const TOOL_HELP: Record<string, string> = {\n  '': 'guides/studio.md',\n  releases: 'guides/releases.md', // TES-010\n}\n"
  assert.deepEqual([...toolHelp(help)], [['', 'guides/studio.md'], ['releases', 'guides/releases.md']])
})

test('runtimeSurface reads the real route table and MCP catalog', async () => {
  const { routes, tools } = await runtimeSurface()
  const keys = new Set(routes.map((r) => `${r.method} ${r.path}`))
  // Routes registered through loops and computed paths, which a static parser misses
  for (const k of ['GET /v1/projects/:pid/analytics/overview', 'GET /v1/instance/firewall', 'POST /v1/projects/:pid/translation/review', 'POST /p/:pid/:ver/data/query/:dataset']) assert.ok(keys.has(k), k)
  assert.ok(![...keys].some((k) => k.startsWith('OPTIONS ') || k.startsWith('HEAD ')))
  const names = new Set(tools.map((t) => t.name))
  // Tools with computed names, run_agent_action (only with an LLM provider), and form and taxonomy tools (only with such types)
  for (const n of ['publish', 'unpublish', 'discard_draft', 'run_agent_action', 'list_releases', 'get_document_urls', 'list_submissions', 'merge_terms']) assert.ok(names.has(n), n)
  assert.ok(tools.find((t) => t.name === 'list_releases')!.file.endsWith('releases.ts'))
})
