// 0.34 (N1, TES-365): the demo seed gives Project › Activity a believable history.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { App } from '../src/server/context.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-activity-seed-'))
after(() => rmSync(dir, { recursive: true, force: true }))

test('seed: Studio editors, an MCP agent, an automation, a plugin, denied and failed attempts, a bulk publish', async () => {
  // The copy of a seeded demo holds the seed's activity, as the database `separe seed` leaves behind.
  const { app, seeded: { project } } = await seededDemo({ dataDir: dir, secondOrganization: false })
  const s = app.activity.store
  const count = (q: Parameters<typeof s.count>[1]) => s.count({ projectId: project.id }, q)
  const dims = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { in: v.split(','), not: [] }]))
  for (const via of ['studio', 'mcp', 'automation', 'plugin', 'cli', 'api']) assert.ok(count(dims({ via })) > 0, via)
  assert.ok(count(dims({ outcome: 'denied' })) >= 2)
  assert.ok(count(dims({ outcome: 'failed' })) >= 1)
  assert.ok(count(dims({ action: 'document.published', targetType: 'documents' })) >= 1)
  assert.ok(count(dims({ category: 'media' })) >= 3)
  const edited = s.page({ projectId: project.id }, dims({ action: 'document.edited', via: 'studio' }), { from: null, to: null }, { offset: 0, pageSize: 1, sort: 'time', order: 'desc' }).events[0]
  assert.ok(edited.count > 1 && edited.firstTs, 'coalesced editing sessions')
  const newest = s.page({ projectId: project.id }, {}, { from: null, to: null }, { offset: 0, pageSize: 1, sort: 'time', order: 'desc' }).events[0]
  assert.ok(newest.ts <= new Date().toISOString(), 'nothing in the future')
  // 0.121 (H): the owner's agent connection: an agent for a person, one request folded, a failed call with its message
  // and hint, a denial with a redacted argument, and an event of the server itself.
  const forOwner = s.page({ projectId: project.id }, dims({ actorKind: 'agent', actor: newestOwner(app, project.id) }), { from: null, to: null }, { offset: 0, pageSize: 50, sort: 'time', order: 'desc' }).events
  assert.ok(forOwner.length >= 4 && forOwner.every((e) => e.actor.onBehalfOf?.name), 'agent events for the owner, with the name')
  const grouped = s.pageByRequest({ projectId: project.id }, dims({ actor: newestOwner(app, project.id) }), { from: null, to: null }, { offset: 0, pageSize: 500, sort: 'time', order: 'desc' }).events
  const pub = grouped.find((e) => e.requestId === 'demo-req-publish')!
  assert.equal(pub.action, 'document.published')
  assert.equal(pub.folded?.[0].action, 'mcp.tool')
  const failed = forOwner.find((e) => e.outcome === 'failed')!
  assert.equal(failed.details?.tool, 'call_api')
  assert.ok(failed.details?.message && failed.details?.hint)
  assert.match(failed.summary, /^Tried to call PATCH \/v1\/projects\/.+\/i18n: /)
  // TES-856: an agent's Studio-only call (creating a token), its secret argument redacted.
  assert.ok(forOwner.some((e) => e.outcome === 'denied' && e.details?.error === 'studio_only' && (e.details?.args as { body?: Record<string, unknown> })?.body?.currentPassword === '[redacted]'))
  assert.ok(count(dims({ actorKind: 'system' })) >= 1, 'a job of the server itself')
})

const newestOwner = (app: App, pid: string) => app.admin.members(pid).find((m) => m.role === 'owner')?.id ?? ''
