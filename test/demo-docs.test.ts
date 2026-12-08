// 0.43: docs/getting-started/demo.md (with its parts in docs/getting-started/demo/, TES-721) describes what the seed
// creates. This test seeds a fresh instance and fails when the pages miss a seeded document type, dataset, organization, project, site, language or login, so the page keeps up
// with the seed. It also checks that the short demo password signs in (the 10-character minimum is for people setting
// a password, not for the seed).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHttpApp } from '../src/server/http.ts'
import { DEMO_ADMIN, DEMO_ACME_ADMIN } from '../src/cli/seed.ts'
import { DEMO_TEAM, DEMO_LOGINS, DEMO_INVITES, DEMO_ACME_PEOPLE } from '../src/cli/seed/people.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const PAGE = 'docs/getting-started/demo.md'
const PARTS = join(import.meta.dirname, '..', 'docs/getting-started/demo')
// The page and its parts: a mention on any of them counts.
const doc = [readFileSync(join(import.meta.dirname, '..', PAGE), 'utf8'), ...readdirSync(PARTS).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(PARTS, f), 'utf8'))].join('\n')

const dir = mkdtempSync(join(tmpdir(), 'separe-demo-docs-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const realFetch = globalThis.fetch
globalThis.fetch = (async () => { throw new Error('no network in the seed') }) as typeof fetch
after(() => { globalThis.fetch = realFetch })

// localhost, as in a local demo: the default organization then becomes "Demo organization"
// seed() as `separe seed` and the e2e server call it: with Acme Agency, the second organization.
const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://localhost:4400' })
const pid = seeded.project.id

/** Fails with one message that names everything missing and what to do. */
function expectMentioned(what: string, needles: string[]) {
  const missing = needles.filter((n) => !doc.includes(n))
  assert.deepEqual(missing, [], `${PAGE} and its parts do not mention these ${what}: ${missing.join(', ')}. The seed (src/cli/seed.ts) changed: update ${PAGE} or the part in docs/getting-started/demo/.`)
}

test('the demo page names every document type the seed deploys', () => {
  const types = app.admin.schema(pid).definition.types.filter((t) => t.type === 'document').map((t) => t.name)
  assert.ok(types.length >= 10, `${types.length} document types`)
  expectMentioned('document types', types.map((t) => `\`${t}\``))
})

test('the demo page names every dataset, organization, project, site and language', () => {
  expectMentioned('datasets', app.admin.datasets(pid).map((d) => `\`${d.name}\``))
  const orgs = [...new Set(app.admin.listProjects().map((p) => app.project(p.id).organizationId))].map((id) => app.identity.orgs.get(id)!)
  assert.equal(orgs.length, 2, 'the demo organization and Acme Agency (the e2e server\'s second organization)')
  expectMentioned('organizations', orgs.flatMap((o) => [o.name, `\`${o.slug}\``]))
  expectMentioned('projects', app.admin.listProjects().map((p) => p.name))
  const settings = app.admin.project(pid)!.settings as { sites: { id: string; name: string; url: string }[]; i18n: { languages: { id: string; title: string; tag: string }[] } }
  expectMentioned('sites', settings.sites.flatMap((s) => [`\`${s.id}\``, s.name, s.url]))
  expectMentioned('languages', settings.i18n.languages.flatMap((l) => [`\`${l.id}\``, l.title, l.tag]))
})

test('the demo page has the logins, and they sign in', async () => {
  assert.deepEqual(seeded.admin, { email: DEMO_ADMIN.email, password: DEMO_ADMIN.password })
  assert.equal(seeded.organizations.acme?.admin.email, DEMO_ACME_ADMIN.email)
  expectMentioned('logins', [`\`${DEMO_ADMIN.email}\``, `\`${DEMO_ACME_ADMIN.email}\``, `password \`${DEMO_ADMIN.password}\``, ...[...DEMO_TEAM, ...DEMO_INVITES, ...DEMO_ACME_PEOPLE].map((p) => `\`${p.email}\``)])
  assert.match(doc, /before the server is reachable from the internet/, 'the page warns that the demo password is for local demos only')
  const http = createHttpApp(app)
  for (const login of [DEMO_ADMIN, DEMO_ACME_ADMIN, ...[...DEMO_LOGINS, ...DEMO_ACME_PEOPLE].map((p) => ({ email: p.email, password: DEMO_ADMIN.password }))]) {
    const res = await http.request('http://localhost:4400/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(login) })
    assert.equal(res.status, 200, `${login.email} / ${login.password} signs in: ${await res.text()}`)
  }
})
