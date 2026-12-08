// TES-750: a datetime without a time zone is read in the server's zone; the write says so (HTTP, upsert, MCP, CLI).
import '../src/cli/local-server.ts' // the CLI's local path runs the server in-process
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHttpApp } from '../src/server/http.ts'
import { handleMcp } from '../src/mcp/server.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { documentsCli } from '../sdk/cli/documents.ts'
import { zonelessDates } from '../src/content/zoneless-dates.ts'
import { hostedApp, seedProject, tmp } from './dataops-helpers.ts'

const dir = tmp('zoneless')
after(() => rmSync(dir, { recursive: true, force: true }))
const app = hostedApp(dir)
const { project } = await seedProject(app)
app.schemas.save(project.id, { types: [...(app.schemas.get(project.id).def.types as unknown[]), {
  name: 'event', type: 'document', fields: [
    { name: 'title', type: 'string' }, { name: 'startsAt', type: 'datetime' }, { name: 'day', type: 'date' }, { name: 'note', type: 'string' },
    { name: 'localStart', type: 'datetime', localized: true },
    { name: 'slots', type: 'array', of: [{ type: 'object', name: 'slot', fields: [{ name: 'at', type: 'datetime' }] }] },
  ] }] } as never, { via: 'code', author: 'test', force: true })
const http = createHttpApp(app)
app.admin.createUser({ email: 'root@cms.test', passwordHash: 'x', isInstanceAdmin: true }) // the CLI's local path runs as the instance admin
const editor = app.admin.createToken({ projectId: project.id, label: 'ed', permissions: ['content:read', 'content:write'] }).secret
const reader = app.admin.createToken({ projectId: project.id, label: 'rd', permissions: ['content:read'] }).secret
const call = async (path: string, token: string, body: unknown) => {
  const r = await http.request(`http://cms.test${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, json: await r.json() as any }
}
const zoneless = (v: any) => (v.warnings as any[]).filter((w) => w.code === 'datetime_without_zone')

test('candidates: zone-less times and local dates; not Z, offsets, zone names or ISO days', () => {
  const found = zonelessDates({ a: '2026-11-06T10:00', b: '2026-11-06 10:00:00', c: 'Nov 6 2026 10:00', d: '2026-11-06T10:00:00Z', e: '2026-11-06T10:00:00+01:00', f: '2026-11-06T10:00-0500',
    g: '2026-11-06', h: 'Fri, 06 Nov 2026 10:00:00 GMT', i: 'Nov 6 2026 10:00 EST', j: 'Hello', k: 'x'.repeat(100), _createdAt: '2026-11-06T10:00' })
  assert.deepEqual(found.map((x) => x.segs[0]).sort(), ['a', 'b', 'c'])
})

test('HTTP mutate: a warning at the path, in the dry run and the real run; offsets, Z, dates and strings have none', async () => {
  const doc = { _id: 'drafts.ev-1', _type: 'event', title: 'Launch', startsAt: '2026-11-06T10:00', day: '2026-11-06T10:00', note: '2026-11-06 10:00',
    localStart: '2026-11-06 18:30', slots: [{ _key: 'k1', _type: 'slot', at: '2026-11-06T11:00:00' }, { _key: 'k2', _type: 'slot', at: '2026-11-06T12:00:00Z' }] }
  for (const dryRun of [true, false]) {
    const r = await call(`/p/${project.id}/v1/data/mutate/production`, editor, { mutations: [{ createOrReplace: doc }], dryRun, returnDocuments: true })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    const v = r.json.validation.find((x: any) => x.id === 'drafts.ev-1')
    assert.equal(v.valid, true)
    const w = zoneless(v)
    assert.deepEqual(w.map((x: any) => x.path).sort(), ['localStart.en', 'slots[0].at', 'startsAt'])
    const slot = w.find((x: any) => x.path === 'slots[0].at')
    assert.equal(slot.keyedPath, 'slots[_key=="k1"].at')
    assert.equal(slot.level, 'warning')
    assert.equal(slot.received, '2026-11-06T11:00:00')
    assert.match(slot.message, /no time zone.*server's zone/)
    assert.match(slot.hint, /offset or Z/)
  }
  // Values with a zone, and a value stored before (already UTC), give no warning.
  const clean = await call(`/p/${project.id}/v1/data/mutate/production`, editor, { mutations: [{ createOrReplace: { _id: 'drafts.ev-2', _type: 'event', startsAt: '2026-11-06T10:00:00+01:00', localStart: { en: '2026-11-06T10:00:00Z' } } }, { patch: { id: 'drafts.ev-1', set: { title: 'Renamed' } } }], dryRun: true })
  assert.equal(clean.status, 200, JSON.stringify(clean.json))
  for (const v of clean.json.validation) assert.deepEqual(zoneless(v), [], v.id)
  // A reader cannot write at all.
  assert.equal((await call(`/p/${project.id}/v1/data/mutate/production`, reader, { mutations: [{ createOrReplace: { ...doc, _id: 'drafts.ev-9' } }], dryRun: true })).status, 403)
})

test('upsert rows and MCP create_document report it too', async () => {
  const up = await call(`/p/${project.id}/v1/data/upsert/production`, editor, { type: 'event', documents: [{ _id: 'ev-up', title: 'x', startsAt: '2026-11-06 10:00' }], dryRun: true })
  assert.equal(up.status, 200, JSON.stringify(up.json))
  assert.deepEqual(up.json.rows[0].warnings.map((x: any) => [x.code, x.path]), [['datetime_without_zone', 'startsAt']])
  const token = app.admin.createToken({ projectId: project.id, label: 'mcp', permissions: ['admin'] }).token
  const acc = resolveAccess({ kind: 'token', token }, project.id, () => undefined)
  const r = await handleMcp(app, acc, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_document', arguments: { type: 'event', id: 'ev-mcp', attributes: { startsAt: '2026-11-06T10:00' }, dryRun: true } } }, { toolsets: 'all' }) as any
  assert.ok(!r.json.result.isError, r.json.result.content[0].text)
  const data = JSON.parse(r.json.result.content[0].text)
  assert.deepEqual(zoneless(data.validation[0]).map((w: any) => w.path), ['startsAt'])
})

test('the CLI prints the warning with its hint', async () => {
  writeFileSync(join(dir, 'ev.json'), JSON.stringify({ _id: 'drafts.ev-cli', _type: 'event', startsAt: '2026-11-06 10:00' }))
  const out: string[] = [], err: string[] = []
  const code = await documentsCli(['create', 'ev.json', '--dry-run', '--project', project.id, '--dataset', 'production'], (l) => out.push(l), { app, cwd: dir, error: (l) => err.push(l) })
  assert.equal(code, 0, err.join('\n'))
  const text = out.join('\n')
  assert.match(text, /drafts\.ev-cli {2}startsAt {2}datetime_without_zone: "2026-11-06 10:00" has no time zone/)
  assert.match(text, /hint: Send the time with an offset or Z/)
})
