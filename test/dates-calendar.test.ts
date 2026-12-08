// TES-613: date and datetime values name days the calendar has. `Date.parse` rolls "2026-02-30" over to March 2, so the
// date check stored it and the datetime normalization silently wrote March 2. Both now answer invalid_date and keep
// the value as written; real days, leap days and offsets work as before. Array items' visibility keys likewise.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'
import { parseDate } from '../src/schema/fields/shared/values.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-dates-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const owner = app.admin.createUser({ email: 'o@dates.test', passwordHash: 'x', isInstanceAdmin: true })
const project = app.admin.createProject({ name: 'Dates', ownerId: owner.id })
app.schemas.save(project.id, { types: [{ name: 'event', type: 'document', fields: [
  { name: 'day', type: 'date' }, { name: 'when', type: 'datetime' },
  { name: 'items', type: 'array', of: [{ type: 'object', name: 'item', fields: [{ name: 'label', type: 'string' }] }] },
] }] } as never, { via: 'code', author: owner.id, force: true })
const ctx: Ctx = { project: app.project(project.id), ds: app.dataset(app.project(project.id)), access: resolveAccess({ kind: 'user', user: owner }, project.id, () => 'owner') }

const write = (id: string, doc: Record<string, unknown>) => {
  const r = app.content.mutate(ctx, [{ createOrReplace: { _id: `drafts.${id}`, _type: 'event', ...doc } }])
  const errors = ((r.validation?.[0]?.errors ?? []) as { path: string; code: string }[]).map((e) => `${e.path}:${e.code}`)
  return { errors, stored: app.store.load(ctx.ds).get(`drafts.${id}`)! }
}

test('parseDate refuses days the calendar does not have', () => {
  for (const v of ['2026-02-30', '2026-02-29', '2026-04-31', '2026-00-10', '2026-02-00', '2026-02-30T10:00:00Z', 'nonsense']) assert.ok(Number.isNaN(parseDate(v)), v)
  for (const v of ['2024-02-29', '2000-02-29', '2026-12-31', '2026-02-28T23:30:00-05:00', '2026-01-01T24:00:00Z', 'Jan 5 2026']) assert.ok(!Number.isNaN(parseDate(v)), v)
  assert.ok(Number.isNaN(parseDate('1900-02-29')), '1900 is no leap year')
})

test('a date field refuses an impossible day', () => {
  const bad = write('d1', { day: '2026-02-30' })
  assert.deepEqual(bad.errors, ['day:invalid_date'])
  assert.equal(bad.stored.day, '2026-02-30', 'kept as written')
  assert.deepEqual(write('d2', { day: '2024-02-29' }).errors, [])
})

test('a datetime field keeps an impossible day as written and refuses it (it used to become March 2)', () => {
  const bad = write('t1', { when: '2026-02-30T10:00:00Z' })
  assert.deepEqual(bad.errors, ['when:invalid_date'])
  assert.equal(bad.stored.when, '2026-02-30T10:00:00Z')
  const ok = write('t2', { when: '2026-02-28T23:30:00-05:00' })
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.stored.when, '2026-03-01T04:30:00.000Z', 'real days are still normalized to UTC')
})

test('the SDK form check refuses an impossible day too (as the server does)', async () => {
  const { validateForm } = await import('../sdk/forms.js')
  const def = { name: 'signup', type: 'document', fields: [{ name: 'day', type: 'date' }] }
  assert.deepEqual(validateForm(def, { day: '2026-02-30' }).errors.map((e: { code: string }) => e.code), ['invalid_date'])
  assert.deepEqual(validateForm(def, { day: '2024-02-29' }).errors, [])
})

test('array item visibility keys refuse an impossible day', () => {
  const bad = write('v1', { items: [{ _key: 'a', _type: 'item', label: 'x', _visibleFrom: '2026-02-30T00:00:00Z' }] })
  assert.ok(bad.errors.some((e) => e.endsWith('_visibleFrom:invalid_date')), bad.errors.join(', '))
  assert.equal((bad.stored.items as { _visibleFrom: string }[])[0]._visibleFrom, '2026-02-30T00:00:00Z')
})
