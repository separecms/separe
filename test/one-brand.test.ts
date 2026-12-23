// TES-959: one brand. The name and logo of emails and the logo of share cards are the project's Brand. Migration
// 143_one_brand moves a stored email name to the Brand (both engines); what cannot move stays in force until a person
// removes it.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { closeEngines, engines, migrationSql } from './engines.ts'
import { applyPatch, withDefaults } from '../src/email/settings.ts'
import { BRAND_NAME_MAX } from '../src/branding/brand.ts'

after(closeEngines)
type Db = { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): any }; worker?: { call(m: string, a: unknown[]): unknown }; changed?(): void }
const NOW = '2026-12-01T08:00:00.000Z'
const j = JSON.stringify

for (const e of engines()) {
  test(`${e.name}: 143_one_brand moves an email name to a project without a brand name, and keeps every other value`, { skip: e.skip }, () => {
    const db = e.open() as unknown as Db
    const run = (sql: string, ...a: unknown[]) => db.prepare(sql).run(...a)
    run('INSERT INTO organizations (id, name, slug, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', 'org_1', 'Org', 'org-1', j({ brand: { name: 'Org brand' } }), NOW, NOW)
    const logo = 'https://cdn.example.com/logo.png'
    const email = (name: unknown) => ({ provider: 'inherit', branding: { name, logoUrl: logo, accentColor: '#112233', footer: 'Žltá 1' }, rateLimitPerHour: 7 })
    // [project settings, stored email settings, brand after, email name after]
    const cases: Record<string, [object, unknown, unknown, unknown]> = {
      moves: [{ keep: 1 }, email('Žltý kôň & Co'), { name: 'Žltý kôň & Co' }, undefined],
      images: [{ brand: { logo: 'AAAAAAAAAAAAAAAAAAAAAAAA.svg' } }, email(' Acme '), { logo: 'AAAAAAAAAAAAAAAAAAAAAAAA.svg', name: 'Acme' }, undefined],
      nullbrand: [{ brand: null }, email('Acme'), { name: 'Acme' }, undefined],
      fits: [{}, email('x'.repeat(BRAND_NAME_MAX)), { name: 'x'.repeat(BRAND_NAME_MAX) }, undefined],
      long: [{}, email('x'.repeat(BRAND_NAME_MAX + 1)), undefined, 'x'.repeat(BRAND_NAME_MAX + 1)],
      emoji: [{}, email('🚀'.repeat(13)), undefined, '🚀'.repeat(13)], // 26 UTF-16 units: the Brand would refuse it
      other: [{ brand: { name: 'Studio name' } }, email('Mail name'), { name: 'Studio name' }, 'Mail name'],
      same: [{ brand: { name: 'Acme' } }, email('Acme'), { name: 'Acme' }, undefined],
      none: [{}, email(null), undefined, undefined],
      nobranding: [{}, { provider: 'inherit' }, undefined, undefined],
    }
    for (const [id, [settings, mail]] of Object.entries(cases)) {
      run('INSERT INTO projects (id, name, organization_id, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', id, id, 'org_1', j(settings), NOW, NOW)
      run('INSERT INTO email_settings (project_id, settings, updated_at) VALUES (?, ?, ?)', id, j(mail), NOW)
    }
    run('INSERT INTO projects (id, name, organization_id, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', 'nomail', 'nomail', 'org_1', '{}', NOW, NOW)
    const sql = migrationSql(e.name, '143_one_brand.sql')
    for (let i = 0; i < 2; i++) { // a second run changes nothing
      if (e.name === 'postgres') { db.worker!.call('exec', [sql]); db.changed?.() } else db.exec(sql)
      for (const [id, [before, mail, brand, name]] of Object.entries(cases)) {
        const settings = JSON.parse(db.prepare('SELECT settings FROM projects WHERE id = ?').get(id).settings)
        assert.deepEqual(settings.brand ?? undefined, brand, `${id}: brand`)
        const { brand: _b, ...rest } = settings, { brand: _c, ...was } = before as Record<string, unknown>
        assert.deepEqual(rest, was, `${id}: the other project settings`)
        const stored = JSON.parse(db.prepare('SELECT settings FROM email_settings WHERE project_id = ?').get(id).settings)
        assert.equal(stored.branding?.name ?? undefined, name, `${id}: email name`)
        const { name: _n, ...look } = (mail as any).branding ?? {}, { name: _m, ...now } = stored.branding ?? {}
        assert.deepEqual(now, look, `${id}: the logo address, colour and footer stay`)
        assert.equal(stored.rateLimitPerHour, (mail as any).rateLimitPerHour)
      }
      assert.equal(db.prepare('SELECT settings FROM projects WHERE id = ?').get('nomail').settings, '{}')
    }
  })
}

test('email settings: a stored name or logo address can be sent back and removed, never set', () => {
  const field = (body: unknown, from = withDefaults({})) => { try { applyPatch(from, body); return null } catch (e: any) { return `${e.code} ${e.details?.field}` } }
  assert.deepEqual(withDefaults({ branding: { name: null, logoUrl: null, accentColor: '#112233' } }).branding, { accentColor: '#112233', footer: null })
  assert.equal(field({ branding: { name: 'Acme' } }), 'invalid_email_settings branding.name')
  assert.equal(field({ branding: { logoUrl: 'https://x.test/l.png' } }), 'invalid_email_settings branding.logoUrl')
  assert.equal(field({ branding: { name: null, logoUrl: null } }), null)
  const old = withDefaults({ branding: { name: 'A name longer than the Brand allows', logoUrl: 'https://x.test/l.png', footer: 'F' } })
  assert.deepEqual(applyPatch(old, { branding: { ...old.branding, footer: 'G' } }).settings.branding, { ...old.branding, footer: 'G' })
  assert.deepEqual(applyPatch(old, { rateLimitPerHour: 5 }).settings.branding, old.branding, 'another change keeps them')
  assert.equal(field({ branding: { name: 'Another' } }, old), 'invalid_email_settings branding.name')
  assert.deepEqual(applyPatch(old, { branding: { name: null } }).settings.branding, { accentColor: null, logoUrl: 'https://x.test/l.png', footer: 'F' })
  assert.deepEqual(applyPatch(old, { branding: { name: null, logoUrl: null } }).settings.branding, { accentColor: null, footer: 'F' })
})
