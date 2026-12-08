// TES-526: the MCP server refuses unknown top-level arguments. A tool whose inputSchema is a closed object
// (additionalProperties: false) answers 400 invalid_arguments with the unknown names and a hint that lists its own;
// open schemas (plugin tools without additionalProperties: false) and nested values (a mutation's document, call_api's
// body) are not checked. Every tool call the docs and the agent skills show uses only arguments the tool declares.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import './all-modules.ts' // every module on: every first-party tool is listed
import { createHttpApp } from '../src/server/http.ts'
import { checkUnknownArgs } from '../src/mcp/registry.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const ROOT = resolve(import.meta.dirname, '..')
const dir = mkdtempSync(join(tmpdir(), 'separe-mcp-args-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const { app, seeded: { project: { id: pid } } } = await seededDemo({ dataDir: dir, secondOrganization: false })
const http = createHttpApp(app)
const admin = app.admin.createToken({ projectId: pid, label: 'Agent', permissions: ['admin'] as never })

let rpcId = 0
const rpc = async (method: string, params?: unknown) => {
  const r = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${admin.secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) })
  return await r.json() as any
}
const call = async (name: string, args: Record<string, unknown>) => {
  const r = (await rpc('tools/call', { name, arguments: args })).result
  const data = JSON.parse(r.content[0].text)
  return { ok: !r.isError, data: r.isError ? data.error : data }
}
type Listed = { name: string; inputSchema: { properties?: Record<string, unknown>; additionalProperties?: unknown } }
const listed: Listed[] = (await rpc('tools/list')).result.tools
const byName = new Map(listed.map((t) => [t.name, t]))

test('an unknown top-level argument is refused with the tool\'s known fields in the hint', async () => {
  const r = await call('get_document', { id: 'x', perspectiv: 'drafts' })
  assert.equal(r.ok, false)
  assert.equal(r.data.code, 'invalid_arguments')
  assert.deepEqual(r.data.details.unknown, ['perspectiv'])
  assert.equal(r.data.details.tool, 'get_document')
  assert.ok(r.data.details.known.includes('id'))
  assert.match(r.data.message, /unknown argument "perspectiv"/)
  assert.match(r.data.hint, /get_document takes "id"/)
  assert.match(r.data.hint, /Remove "perspectiv"/)
  // An argument a tool no longer has is refused too, never silently ignored (the 0.71 case: minMs).
  const removed = await call('list_analytics_requests', { minMs: 500 })
  assert.equal(removed.data.code, 'invalid_arguments', JSON.stringify(removed.data))
  assert.deepEqual(removed.data.details.unknown, ['minMs'])
  // Nothing ran: a write tool with a stray argument saves nothing.
  const write = await call('create_document', { type: 'post', id: 'tes-526', attributes: { title: 'x' }, publish: true })
  assert.deepEqual(write.data.details?.unknown, ['publish'])
  assert.equal((await call('get_document', { id: 'drafts.tes-526' })).data.documents?.length ?? 0, 0)
})

test('the order of checks: a missing required argument and dryRun on a tool without one are named first', async () => {
  const missing = await call('get_document', { nope: 1 })
  assert.equal(missing.data.code, 'invalid_arguments')
  assert.deepEqual(missing.data.details.missing, ['id'])
  const dry = await call('whoami', { dryRun: true })
  assert.equal(dry.data.code, 'dry_run_unsupported')
})

test('nested values and open schemas are not checked', async () => {
  // A mutation's document and call_api's body are passed through: only the top level is the tool's.
  const r = await call('mutate', { mutations: [{ createOrReplace: { _id: 'drafts.tes-526-nested', _type: 'post', title: 'x', anything: { deep: true } } }], dryRun: true })
  assert.notEqual(r.data.code, 'invalid_arguments', JSON.stringify(r.data))
  const api = await call('call_api', { method: 'GET', path: `/v1/projects/${pid}/retention`, query: { whatever: 'x' } })
  assert.ok(api.ok, JSON.stringify(api.data))
  // A schema without additionalProperties: false (a plugin tool that did not close it) stays open.
  assert.doesNotThrow(() => checkUnknownArgs({ name: 'p_open', inputSchema: { type: 'object', properties: { a: {} } } }, { a: 1, b: 2 }))
  assert.doesNotThrow(() => checkUnknownArgs({ name: 'p_any', inputSchema: { type: 'object', additionalProperties: true } }, { b: 2 }))
  assert.throws(() => checkUnknownArgs({ name: 'p_none', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }, { b: 2 }), /p_none: unknown argument "b"/)
})

test('every first-party tool has a closed inputSchema and accepts each argument it declares', () => {
  assert.ok(listed.length > 150, `${listed.length} tools listed`)
  const open = listed.filter((t) => t.inputSchema.additionalProperties !== false || !t.inputSchema.properties).map((t) => t.name)
  assert.deepEqual(open, [], 'first-party tools close their inputSchema (toolHelpers.obj)')
  for (const t of listed) {
    const args = Object.fromEntries(Object.keys(t.inputSchema.properties ?? {}).map((k) => [k, null]))
    assert.doesNotThrow(() => checkUnknownArgs(t, args), t.name)
  }
})

// ------------------------------------------------------------------------------------------ docs and skills examples

const mdFiles = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? mdFiles(join(d, e.name)) : e.name.endsWith('.md') ? [join(d, e.name)] : [])

/** The top-level keys of a `{ … }` literal as docs write it: `{ a, b?, "c": 1, d: { e } }` → a, b, c, d. */
function topKeys(braces: string): string[] {
  const keys: string[] = []
  let depth = 0
  let token = ''
  let expectKey = true
  for (const ch of braces) {
    if (ch === '{' || ch === '[' || ch === '(') { depth++; if (depth === 1) { expectKey = true; token = '' } continue }
    if (ch === '}' || ch === ']' || ch === ')') { depth--; if (depth === 0 && expectKey && token.trim()) keys.push(token.trim()); token = ''; continue }
    if (depth !== 1) continue
    if (ch === ',') { if (expectKey && token.trim()) keys.push(token.trim()); token = ''; expectKey = true; continue }
    if (ch === ':' && expectKey) { if (token.trim()) keys.push(token.trim()); token = ''; expectKey = false; continue }
    if (expectKey) token += ch
  }
  return keys.map((k) => k.replace(/^["']|["']$/g, '').replace(/\?$/, '').trim())
}

test('every tool call shown in the docs and skills uses only arguments the tool declares', () => {
  const files = [...mdFiles(join(ROOT, 'docs')).filter((f) => !f.includes('/releases/')), ...mdFiles(join(ROOT, 'skills'))]
  const problems: string[] = []
  let calls = 0
  for (const f of files) {
    const text = readFileSync(f, 'utf8')
    // `tool { … }` in inline code or a code block line; the braces are matched to their end.
    for (const m of text.matchAll(/\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\*{0,2}`?\s+`?\{/g)) {
      const tool = byName.get(m[1])
      if (!tool) continue
      const start = m.index! + m[0].length - 1
      let depth = 0
      let end = start
      for (; end < text.length; end++) {
        if (text[end] === '{') depth++
        else if (text[end] === '}' && --depth === 0) break
        if (text[end] === '\n' && text[end + 1] === '\n') break
      }
      if (depth !== 0) continue
      const keys = topKeys(text.slice(start, end + 1)).filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
      if (!keys.length) continue
      calls++
      const props = tool.inputSchema.properties ?? {}
      for (const k of keys) if (!(k in props) && k !== 'project') problems.push(`${relative(ROOT, f)}: ${m[1]} { ${k} } — ${m[1]} takes ${Object.keys(props).join(', ')}`)
    }
  }
  assert.ok(calls > 50, `${calls} tool calls found`)
  assert.deepEqual(problems, [])
})
