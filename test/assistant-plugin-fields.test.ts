// TES-1000: a schema proposal may use the types a plugin brings: the SEO fields are one field of the plugin's type `seo`,
// so a page type that Craft or the assistant proposes has them, as one the Studio's builder makes. The plugin's own
// types stay unchangeable, and without the plugin the type does not exist.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { applyOps, buildSchemaProposal, type SchemaOp } from '../src/ai/schema-change.ts'
import { resolveAccess } from '../src/auth/permissions.ts'

const h = await securityHarness({}, { rich: true })
after(() => h.cleanup())
const page = { op: 'add_type', type: 'landing', title: 'Landing pages', fields: [{ title: 'Title', name: 'title', kind: 'text', required: true }, { title: 'SEO', name: 'seo', kind: 'group', to: ['seo'] }] } as unknown as SchemaOp

test('a proposed type has the SEO fields of the plugin', async () => {
  const owner = await h.member('owner@seo.test', 'owner')
  const access = resolveAccess({ kind: 'user', user: owner.user as never }, h.pid, () => 'owner')
  const { card } = await buildSchemaProposal(h.app, access, { ops: [page] })
  assert.deepEqual(card.problems, [])
  assert.match(card.types[0].code!, /name: 'seo', title: 'SEO', type: 'seo'/)
  await assert.rejects(buildSchemaProposal(h.app, access, { ops: [{ op: 'update_type', type: 'seo', title: 'Mine' } as unknown as SchemaOp] }), /comes from the plugin/)
})

test('without the plugin there is no such group', () => {
  assert.throws(() => applyOps([], [page]), /no reusable group named seo/)
})
