// TES-993: the Studio outside the allowed addresses (admin/src/lib/address-gate.ts, lib/api.ts). A refused request waits
// instead of failing and is sent again, once, when the address is allowed: no screen turns into an error, no save is lost.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { studioModule } from './studio-modules.ts'

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const refused = () => answer(403, { error: { code: 'address_not_allowed', message: 'no', details: { address: '198.51.100.20' } } })
const tick = () => new Promise((r) => setTimeout(r, 5))

test('a refused save waits, later requests are not sent, and everything goes on once the address is allowed', async (t) => {
  const { api } = await studioModule('lib/api')
  const { addressStore, allowAddress } = await studioModule('lib/address-gate')
  let inside = false
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    sent.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`.trim())
    return inside ? answer(200, { ok: url }) : refused()
  })
  const done: unknown[] = []
  const save = api('/v1/save', { method: 'POST', body: { title: 'typed on the train' } }).then((r: unknown) => done.push(r))
  await tick()
  assert.equal(addressStore.refused(), '198.51.100.20', 'the page names the address')
  const list = api('/v1/list').then((r: unknown) => done.push(r))
  await tick()
  assert.deepEqual([sent.length, done.length], [1, 0], 'the save waits; the list was not even sent')

  await assert.rejects(api('/v1/auth/status', { probe: true }), (e: { code?: string }) => e.code === 'address_not_allowed', '"Try again" asks, and hears no')
  assert.equal(addressStore.refused(), '198.51.100.20')

  inside = true
  const before = addressStore.returns()
  await api('/v1/auth/status', { probe: true })
  allowAddress()
  await Promise.all([save, list])
  assert.equal(addressStore.refused(), null)
  assert.equal(addressStore.returns(), before + 1, 'live streams start over')
  assert.equal(sent.filter((x) => x === 'POST /v1/save {"title":"typed on the train"}').length, 2, 'the save was refused once and stored once')
})

test('every other refusal is still an error for the caller', async (t) => {
  const { api } = await studioModule('lib/api')
  const { addressStore } = await studioModule('lib/address-gate')
  t.mock.method(globalThis, 'fetch', async () => answer(403, { error: { code: 'forbidden', message: 'no' } }))
  await assert.rejects(api('/v1/x'), (e: { code?: string }) => e.code === 'forbidden')
  assert.equal(addressStore.refused(), null)
})
