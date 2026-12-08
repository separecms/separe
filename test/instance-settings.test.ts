// TES-517 (B4): the one helper for instance settings in the `meta` table (src/store/settings.ts, `app.admin.settings`).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { settingFromRows } from '../src/store/settings.ts'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const settings = h.app.admin.settings

test('get, set and delete: JSON values, frozen and cached until meta changes', () => {
  assert.equal(settings.get('test.thing'), undefined)
  settings.set('test.thing', { a: 1, list: ['x'] })
  const v = settings.get<{ a: number; list: string[] }>('test.thing')!
  assert.deepEqual(v, { a: 1, list: ['x'] })
  assert.equal(settings.get('test.thing'), v, 'the same object until something changes')
  assert.throws(() => { v.list.push('y') }, TypeError, 'shared with the cache: frozen')
  settings.set('test.thing', { a: 2 })
  assert.deepEqual(settings.get('test.thing'), { a: 2 }, 'a write by this process is seen at once')
  settings.set('test.thing', null)
  assert.equal(settings.get('test.thing'), undefined)
  assert.equal(settings.raw('test.thing'), undefined)
  // Per-person rows are not part of the bulk read, and work the same.
  settings.set('onboarding:p:u', { dismissedAt: 'now' })
  assert.deepEqual(settings.get('onboarding:p:u'), { dismissedAt: 'now' })
  settings.delete('onboarding:p:u')
  assert.equal(settings.get('onboarding:p:u'), undefined)
})

test('text that is not JSON: raw reads it, get answers undefined', () => {
  settings.setRaw('test.raw', 'pending')
  assert.equal(settings.raw('test.raw'), 'pending')
  assert.equal(settings.get('test.raw'), undefined)
  settings.delete('test.raw')
})

test('compareAndSet: one caller wins; null means no row yet', () => {
  assert.equal(settings.compareAndSet('test.cas', null, 'a'), true)
  assert.equal(settings.compareAndSet('test.cas', null, 'b'), false)
  assert.equal(settings.compareAndSet('test.cas', 'x', 'b'), false)
  assert.equal(settings.compareAndSet('test.cas', 'a', 'b'), true)
  assert.equal(settings.raw('test.cas', { fresh: true }), 'b')
  assert.equal(settings.raw('test.cas'), 'b')
  settings.delete('test.cas')
})

test('settingFromRows reads a setting through a function that only runs SQL (the doctor)', () => {
  settings.set('test.rows', { url: 'https://cms.example.com' })
  const all = (sql: string, params: unknown[] = []) => h.app.admin.db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[]
  assert.deepEqual(settingFromRows(all, 'test.rows'), { url: 'https://cms.example.com' })
  assert.equal(settingFromRows(all, 'test.none'), undefined)
  assert.equal(settingFromRows(() => { throw new Error('no such table: meta') }, 'test.rows'), undefined)
  settings.delete('test.rows')
})
