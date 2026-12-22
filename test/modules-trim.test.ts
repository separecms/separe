// TES-888: migration 101_modules_trim, run as the migration runner runs it (as written on SQLite, untranslated on
// Postgres), on the switches a server of an earlier release stored. Six names leave the Modules page and each stored
// switch keeps its effect in the setting that owns it now:
//   - preview_links off (for the server, the organization or the project): the project's Who can share is "nobody";
//     on: the default, editors.
//   - client_details on for the server: the server's forms and security areas are on (a stored false stays false); an
//     organization or a project that had it off turns both areas off.
//   - magic_link on: the sign-in method; reach_probe on: Site address › serve the probe.
//   - type_locks and calendar are core: a stored false means nothing any more.
// Then the names are gone from every stored switch map, and a file from before (an archive's settings) reads the same.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { ENGINE, migrationSql } from './engines.ts'
import { magicLinkEnabled, SIGN_IN_KEY } from '../src/auth/sign-in-methods.ts'
import { serveProbeView } from '../src/setup/reach-check.ts'
import { effectiveClientDetails } from '../src/client-details/settings.ts'
import { previewLinkSettings } from '../src/preview-links/settings.ts'
import { previewLinks } from '../src/preview-links/service.ts'
import { prepareSettingsPatch } from '../src/content/project-settings.ts'
import { resolveAccess } from '../src/auth/permissions.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())

const db = app.admin.db as unknown as { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): any }; worker?: { call(m: string, a: unknown[]): unknown }; changed?(): void }
function migrate() {
  const sql = migrationSql(ENGINE, '101_modules_trim.sql')
  if (ENGINE === 'postgres') { db.worker!.call('exec', [sql]); db.changed?.() } else db.exec(sql)
}
const raw = (key: string) => (db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value
const setMeta = (key: string, v: unknown) => (v === null ? app.admin.settings.delete(key) : app.admin.settings.set(key, v))
const settingsOf = (table: 'projects' | 'organizations', id: string) => JSON.parse((db.prepare(`SELECT settings AS v FROM ${table} WHERE id = ?`).get(id) as { v: string }).v)
const setSettings = (table: 'projects' | 'organizations', id: string, s: unknown) => db.prepare(`UPDATE ${table} SET settings = ? WHERE id = ?`).run(JSON.stringify(s), id)
const oid = app.admin.project(pid)!.organizationId!
let second = ''

test('setup: a second project in the same organization', async () => {
  const r = await call('POST', '/v1/projects', { body: { name: 'Second' } })
  assert.equal(r.status, 201, r.text)
  second = r.json.project.id
})

test(`101_modules_trim: switches that were on keep their effect in their new home (${ENGINE})`, () => {
  setMeta('instance.modules', { calendar: false, type_locks: false, preview_links: true, magic_link: true, reach_probe: true, client_details: true, analytics: true })
  setMeta('clientDetails', { security: false, ip: 'hashed' })
  setMeta(SIGN_IN_KEY, null)
  setMeta('instance.site_address.serve_probe', null)
  setSettings('projects', pid, { ...settingsOf('projects', pid), modules: { preview_links: false, client_details: false, calendar: false, notes: true }, previewLinks: { retentionDays: 10 } })
  setSettings('projects', second, { ...settingsOf('projects', second), modules: { type_locks: false } })
  migrate()

  // Preview links: the project that had them off shares nothing; the other keeps the default.
  assert.deepEqual(settingsOf('projects', pid).previewLinks, { retentionDays: 10, share: 'nobody' })
  assert.equal(previewLinkSettings(app, pid).share, 'nobody')
  assert.equal(previewLinkSettings(app, second).share, 'editors')
  const owner = (projectId: string) => resolveAccess({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, projectId, () => 'owner')
  assert.equal(previewLinks(app).shareRefusal(app.admin.project(second)!, owner(second)), null)
  assert.equal(previewLinks(app).shareRefusal(app.admin.project(pid)!, owner(pid))?.code, 'preview_sharing_not_allowed')
  // Client details: the server's areas on, its own stored false kept; the project that had the module off has both off.
  assert.deepEqual(JSON.parse(raw('clientDetails')!), { forms: true, security: false, ip: 'hashed' })
  assert.deepEqual(effectiveClientDetails(app, { projectId: second }), { forms: true, security: false, ip: 'hashed', retentionDays: 90 })
  assert.deepEqual([effectiveClientDetails(app, { projectId: pid }).forms, settingsOf('projects', pid).clientDetails], [false, { forms: false, security: false }])
  // The magic link and the probe.
  assert.equal(magicLinkEnabled(app), true)
  assert.equal(serveProbeView(app).enabled, true)
  // The names are gone from every map; other modules stay.
  assert.deepEqual(JSON.parse(raw('instance.modules')!), { analytics: true })
  assert.deepEqual(settingsOf('projects', pid).modules, { notes: true })
  assert.equal(settingsOf('projects', second).modules, undefined, 'an emptied map goes')
})

test(`101_modules_trim: an organization's off reaches its projects; switches that were off stay off (${ENGINE})`, () => {
  for (const p of [pid, second]) { const { previewLinks: _p, clientDetails: _c, modules: _m, ...rest } = settingsOf('projects', p); setSettings('projects', p, rest) }
  setMeta('instance.modules', { preview_links: true, client_details: true })
  setMeta('clientDetails', null)
  setMeta(SIGN_IN_KEY, { password: true })
  setMeta('instance.site_address.serve_probe', null)
  const org = settingsOf('organizations', oid)
  setSettings('organizations', oid, { ...org, modules: { preview_links: false, client_details: false } })
  migrate()
  for (const p of [pid, second]) assert.equal(previewLinkSettings(app, p).share, 'nobody', p)
  assert.deepEqual(JSON.parse(raw('clientDetails')!), { forms: true, security: true }, 'the server row is made when it had none')
  assert.deepEqual(settingsOf('organizations', oid).clientDetails, { forms: false, security: false })
  assert.equal(effectiveClientDetails(app, { projectId: pid }).forms, false)
  assert.equal(settingsOf('organizations', oid).modules, undefined)
  assert.equal(raw('instance.modules'), undefined, 'an emptied server map goes')

  // Everything off or never set: the magic link and the probe stay off, nobody shares, no area records.
  setSettings('organizations', oid, org)
  for (const p of [pid, second]) { const { previewLinks: _p, ...rest } = settingsOf('projects', p); setSettings('projects', p, rest) }
  setMeta('instance.modules', { magic_link: false, reach_probe: false, client_details: false })
  setMeta('clientDetails', { forms: true, ip: 'none' })
  migrate()
  assert.equal(magicLinkEnabled(app), false)
  assert.deepEqual(JSON.parse(raw(SIGN_IN_KEY)!), { password: true })
  assert.equal(serveProbeView(app).enabled, false)
  assert.deepEqual(JSON.parse(raw('clientDetails')!), { ip: 'none' }, 'the server areas go back to their default, off')
  for (const p of [pid, second]) assert.equal(previewLinkSettings(app, p).share, 'nobody', `${p}: preview links were off by default`)
  setMeta('clientDetails', null)
})

test('a settings file from before (an archive, a snapshot): the old project switches read as the settings that own them now', () => {
  const { patch } = prepareSettingsPatch(app.admin.project(pid)!.settings, { modules: { preview_links: false, client_details: false, type_locks: false, notes: true }, previewLinks: { releases: false } } as never)
  assert.deepEqual((patch as any).modules, { 'workspace.notes': true })
  assert.deepEqual((patch as any).previewLinks, { releases: false, share: 'nobody' })
  assert.deepEqual((patch as any).clientDetails, { forms: false, security: false })
  const only = prepareSettingsPatch(app.admin.project(pid)!.settings, { modules: { calendar: false } } as never).patch as any
  assert.equal(only.modules, null, 'nothing left: the map goes')
})
