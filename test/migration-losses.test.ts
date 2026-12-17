// TES-744: silent losses a tester found migrating a WordPress export and a Markdown folder: the promotion left the
// redirects behind, a redirect from /?p=123 took over the home page, Markdown constructs were flattened without a word,
// non-ASCII slugs were refused, and the term import answered 200 when it wrote nothing.
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { dataops } from '../src/dataops/service.ts'
import { createHttpApp } from '../src/server/http.ts'
import { handleMcp } from '../src/mcp/server.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { systemCtx } from '../src/dataops/core.ts'
import { compileRedirects, matchRedirect, checkRedirect } from '../sdk/i18n.js'
import { hostedApp, seedProject, tmp } from './dataops-helpers.ts'
import type { App } from '../src/server/context.ts'

const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

async function setup(prefix: string) {
  const app = hostedApp(mk(prefix))
  const { project, imageId } = await seedProject(app)
  const http = createHttpApp(app)
  const admin = app.admin.createToken({ projectId: project.id, label: 'admin', permissions: ['admin'] }).secret
  const editor = app.admin.createToken({ projectId: project.id, label: 'ed', permissions: ['content:read', 'content:write', 'content:publish'] }).secret
  // A project admin in the Studio: promotions and restores are a person's (TES-856: a token's promotion waits for
  // approval, a token's restore is Studio only).
  const padmin = app.admin.createUser({ email: 'padmin@test.dev', name: 'PA', passwordHash: 'x', status: 'active' })
  app.admin.setMember(project.id, padmin.id, 'admin')
  const owner = app.admin.createSession(padmin.id)
  const call = async (method: string, path: string, token: string | null | typeof owner, body?: unknown) => {
    const auth: Record<string, string> = typeof token === 'string' ? { authorization: `Bearer ${token}` } : token ? { cookie: `separe_session=${token.cookie}`, 'x-csrf-token': token.csrf } : {}
    const r = await http.request(`http://cms.test${path}`, {
      method, headers: { ...auth, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const text = await r.text()
    let json: any
    try { json = JSON.parse(text) } catch { json = text }
    return { status: r.status, json }
  }
  const mcpToken = app.admin.createToken({ projectId: project.id, label: 'mcp', permissions: ['admin'] }).token
  const mcp = async (name: string, args: unknown) => {
    const acc = resolveAccess({ kind: 'token', token: mcpToken }, project.id, () => undefined)
    const r = await handleMcp(app, acc, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { toolsets: 'all' }) as any
    return { error: !!r.json.result.isError, data: JSON.parse(r.json.result.content[0].text) }
  }
  const resolvePath = async (path: string, dataset = 'production') => (await call('GET', `/p/${project.id}/v1/routes/${dataset}/resolve?site=main&path=${encodeURIComponent(path)}`, admin)).json
  return { app, project, imageId, http, admin, owner, editor, call, mcp, resolvePath }
}

const redirectsOf = (app: App, pid: string, ds: string) => app.redirects.list(pid, app.admin.dataset(pid, ds)!.id)

// ------------------------------------------------------------------ 1. promote carries the redirects
describe('promote carries the managed redirects (TES-744)', () => {
  test('dry run and real run merge the source redirects, keep the target\'s own, report conflicts and drafts left behind', async () => {
    const { app, project, admin, owner, editor, call, mcp, resolvePath } = await setup('promote-redirects')
    const base = (ds: string) => `/v1/projects/${project.id}/redirects/${ds}`
    // The migration guide imports the redirects into the staging dataset.
    let r = await call('POST', `${base('staging')}/import`, admin, { csv: 'from,to,status\n/2024/05/hello-world/,/blog/hello,301\n/?p=101,/blog/hello,301\n/same,/blog/same,301\n/conflict,/blog/new,301' })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    // Production has its own redirect, the same one, and one with another destination.
    r = await call('POST', `${base('production')}/import`, admin, { csv: 'from,to,status\n/own,/blog/own,301\n/same,/blog/same,301\n/conflict,/blog/old,301' })
    assert.equal(r.status, 200)
    // A draft in staging stays there with mode "published".
    app.content.mutate(systemCtx(app, project, app.dataset(project, 'staging'), 'test'), [{ createOrReplace: { _id: 'drafts.post-wip', _type: 'post', title: 'WIP', _sites: ['main'], _lang: 'en' } }])

    assert.equal((await call('POST', `/v1/projects/${project.id}/datasets/staging/promote`, editor, { to: 'production', dryRun: true })).status, 403, 'promote needs admin')
    const dry = (await call('POST', `/v1/projects/${project.id}/datasets/staging/promote`, owner, { to: 'production', dryRun: true })).json
    assert.equal(dry.dryRun, true)
    assert.equal(dry.draftsLeft, 1)
    assert.deepEqual({ carried: dry.redirects.carried, created: dry.redirects.created, updated: dry.redirects.updated, unchanged: dry.redirects.unchanged, kept: dry.redirects.kept },
      { carried: true, created: 2, updated: 1, unchanged: 1, kept: 1 })
    assert.equal(dry.redirects.conflicts.length, 1)
    assert.deepEqual(dry.redirects.conflicts[0], { from: '/conflict', target: { to: '/blog/old', status: 301, enabled: true, auto: false }, source: { to: '/blog/new', status: 301, enabled: true } })
    assert.equal(redirectsOf(app, project.id, 'production').length, 3, 'a dry run writes nothing')

    // MCP: the same report.
    const viaMcp = await mcp('promote_dataset', { dataset: 'staging', target: 'production', dryRun: true })
    assert.equal(viaMcp.error, false, JSON.stringify(viaMcp.data))
    assert.equal(viaMcp.data.redirects.created, 2)
    assert.equal(viaMcp.data.draftsLeft, 1)

    const real = (await call('POST', `/v1/projects/${project.id}/datasets/staging/promote`, owner, { to: 'production' })).json
    assert.equal(real.dryRun, false)
    assert.equal(real.redirects.created, 2)
    assert.equal(real.redirects.updated, 1)
    const after = redirectsOf(app, project.id, 'production')
    assert.equal(after.length, 5)
    assert.equal(after.find((x) => x.from === '/own')?.to, '/blog/own', 'the target keeps its own redirect')
    assert.equal(after.find((x) => x.from === '/conflict')?.to, '/blog/new', 'the source wins a conflict')
    // The old URLs answer with the redirect in production now.
    assert.equal((await resolvePath('/2024/05/hello-world/')).redirect, '/blog/hello')
    assert.equal((await resolvePath('/?p=101')).redirect, '/blog/hello')
    // A second promotion changes nothing.
    const again = (await call('POST', `/v1/projects/${project.id}/datasets/staging/promote`, owner, { to: 'production', dryRun: true })).json
    assert.deepEqual([again.redirects.created, again.redirects.updated, again.redirects.unchanged], [0, 0, 4])
  })

  test('TES-750: restoring the promotion\'s safety snapshot puts the target\'s redirects back', async () => {
    const { app, project, admin, owner, editor, call, resolvePath } = await setup('promote-redirects-undo')
    const base = (ds: string) => `/v1/projects/${project.id}/redirects/${ds}`
    await call('POST', `${base('staging')}/import`, admin, { csv: 'from,to,status\n/2024/05/hello-world/,/blog/hello,301\n/conflict,/blog/new,301' })
    await call('POST', `${base('production')}/import`, admin, { csv: 'from,to,status\n/own,/blog/own,301\n/conflict,/blog/old,301' })
    const before = redirectsOf(app, project.id, 'production').map((r) => ({ id: r.id, from: r.from, to: r.to })).sort((a, b) => a.from.localeCompare(b.from))
    const real = (await call('POST', `/v1/projects/${project.id}/datasets/staging/promote`, owner, { to: 'production' })).json
    assert.ok(real.safetySnapshot)
    assert.equal(redirectsOf(app, project.id, 'production').length, 3)
    assert.equal((await resolvePath('/2024/05/hello-world/')).redirect, '/blog/hello')

    const restore = (body: Record<string, unknown>, token: string | typeof owner = owner) => call('POST', `/v1/projects/${project.id}/snapshots/${real.safetySnapshot}/restore`, token, { datasets: ['production'], schema: false, ...body })
    assert.equal((await restore({ dryRun: true }, editor)).status, 403, 'a restore needs admin')
    assert.equal((await restore({}, admin)).json.error?.code, 'studio_only', 'an admin token never restores (Studio only)')
    // The dry run says what it would do with the redirects and writes nothing.
    const dry = (await restore({ dryRun: true })).json
    assert.deepEqual(dry.datasets[0].redirects, { restored: 1, removed: 1, unchanged: 1 })
    assert.equal(redirectsOf(app, project.id, 'production').length, 3)
    // redirects: false leaves them as they are.
    const kept = await restore({ redirects: false })
    assert.equal(kept.status, 200, JSON.stringify(kept.json))
    assert.equal(kept.json.datasets[0].redirects, undefined)
    assert.equal(redirectsOf(app, project.id, 'production').length, 3)
    // The restore puts them back as they were before the promotion, with their ids.
    const done = (await restore({})).json
    assert.deepEqual(done.datasets[0].redirects, { restored: 1, removed: 1, unchanged: 1 })
    assert.deepEqual(redirectsOf(app, project.id, 'production').map((r) => ({ id: r.id, from: r.from, to: r.to })).sort((a, b) => a.from.localeCompare(b.from)), before)
    assert.equal((await resolvePath('/2024/05/hello-world/')).redirect, undefined, 'the promoted redirect is gone')
    assert.equal((await resolvePath('/conflict')).redirect, '/blog/old')

    // A snapshot of production restored into staging (mapDatasets) brings production's redirects there under new ids.
    const snap = await dataops(app).snapshots.create(project.id, { datasets: ['production'] })
    const mapped = (await call('POST', `/v1/projects/${project.id}/snapshots/${snap.id}/restore`, owner, { datasets: ['production'], schema: false, mapDatasets: { production: 'staging' } })).json
    assert.equal(mapped.datasets[0].dataset, 'staging')
    const staging = redirectsOf(app, project.id, 'staging')
    assert.deepEqual(staging.map((r) => r.from).sort(), ['/conflict', '/own'])
    assert.ok(staging.every((r) => !before.some((b) => b.id === r.id)), 'ids another dataset uses are not taken')
    assert.equal(redirectsOf(app, project.id, 'production').length, 2, 'production keeps its redirects')
    // Restoring selected documents leaves the redirects alone.
    const sel = (await call('POST', `/v1/projects/${project.id}/snapshots/${real.safetySnapshot}/restore`, owner, { datasets: ['production'], ids: ['post-s'], dryRun: true })).json
    assert.equal(sel.datasets[0].redirects, undefined)
  })

  test('ids and redirects: false leave the redirects and say how many; a loop fails before any document is written', async () => {
    const { app, project, admin, owner, call } = await setup('promote-redirects-off')
    const base = (ds: string) => `/v1/projects/${project.id}/redirects/${ds}`
    await call('POST', `${base('staging')}/import`, admin, { csv: 'from,to\n/a,/b\n/c,/d' })
    let r = (await call('POST', `/v1/projects/${project.id}/datasets/staging/promote`, owner, { to: 'production', ids: ['post-s'], dryRun: true })).json
    assert.equal(r.redirects.carried, false)
    assert.equal(r.redirects.reason, 'ids')
    assert.equal(r.redirects.left, 2)
    assert.match(r.redirects.hint, /redirects/)
    r = (await call('POST', `/v1/projects/${project.id}/datasets/staging/promote`, owner, { to: 'production', redirects: false })).json
    assert.equal(r.redirects.carried, false)
    assert.equal(r.redirects.reason, 'off')
    assert.equal(redirectsOf(app, project.id, 'production').length, 0)
    // A loop between the two datasets' redirects: 409 redirect_loop, in the dry run and the real run, and no document moves.
    await call('POST', `${base('production')}/import`, admin, { csv: 'from,to\n/b,/a' })
    const before = app.content.view(app.dataset(project, 'production'), 'raw').byType('post').length
    for (const dryRun of [true, false]) {
      const res = await call('POST', `/v1/projects/${project.id}/datasets/staging/promote`, owner, { to: 'production', dryRun })
      assert.equal(res.status, 409, JSON.stringify(res.json))
      assert.equal(res.json.error.code, 'redirect_loop')
    }
    assert.equal(app.content.view(app.dataset(project, 'production'), 'raw').byType('post').length, before)
    // The service (the CLI's local path) reports the same.
    const svc = await dataops(app).promote(project.id, 'staging', 'production', { dryRun: true, author: 't', redirects: false })
    assert.equal(svc.redirects.carried, false)
  })
})

// ------------------------------------------------------------------ 2. a redirect source with a query
describe('redirect sources with a query match that query only (TES-744)', () => {
  test('sdk: /?p=101 matches only that request; the home page and other ids are untouched', () => {
    const c = compileRedirects([{ id: 'a', from: '/?p=101', to: '/blog/hello' }, { id: 'b', from: '/?p=102', to: '/blog/two' }, { id: 'c', from: '/old', to: '/new' }])
    assert.equal(matchRedirect(c, { path: '/' }), null)
    assert.equal(matchRedirect(c, { path: '/?p=999' }), null)
    assert.deepEqual(matchRedirect(c, { path: '/?p=101' }), { to: '/blog/hello', status: 308, id: 'a' })
    assert.equal(matchRedirect(c, { path: '/?utm_source=x&p=102' })?.to, '/blog/two?utm_source=x', 'other parameters are kept, the matched one is not')
    assert.equal(matchRedirect(c, { path: '/old?x=1' })?.to, '/new?x=1')
    // A query source wins over the same path without one.
    const d = compileRedirects([{ id: 'p', from: '/archive', to: '/blog' }, { id: 'q', from: '/archive?cat=3', to: '/blog/news' }])
    assert.equal(matchRedirect(d, { path: '/archive?cat=3' })?.id, 'q')
    assert.equal(matchRedirect(d, { path: '/archive?cat=4' })?.id, 'p')
    // /?p=1 → / is not a redirect to itself; a fragment is refused.
    assert.deepEqual(checkRedirect({ from: '/?p=1', to: '/' }), [])
    assert.equal(checkRedirect({ from: '/?p=1', to: '/?p=1' })[0].message, 'A redirect cannot point at itself')
    assert.match(checkRedirect({ from: '/old#top', to: '/new' })[0].message, /#/)
  })

  test('HTTP create, import, patch, duplicates and the resolver; MCP update_redirects', async () => {
    const { app, project, admin, editor, call, mcp, resolvePath } = await setup('query-redirects')
    const base = `/v1/projects/${project.id}/redirects/production`
    // Import: two WordPress ids are two redirects (they were "duplicates" of / before).
    let r = await call('POST', `${base}/import`, editor, { csv: 'from,to,status\n/?p=101,/blog/hello,301\n/?p=102,/blog/two,301', dryRun: true })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.equal(r.json.created, 2)
    r = await call('POST', `${base}/import`, editor, { csv: 'from,to,status\n/?p=101,/blog/hello,301\n/?p=102,/blog/two,301' })
    assert.equal(r.json.created, 2)
    // The same source again is the same redirect (merge: unchanged), and a create of it is redirect_exists.
    r = await call('POST', base, editor, { from: '/?p=101', to: '/blog/other' })
    assert.equal(r.status, 409)
    assert.equal(r.json.error.code, 'redirect_exists')
    // A redirect of / itself is another redirect.
    assert.equal((await call('POST', base, editor, { from: '/home-old', to: '/' })).status, 201)
    // A fragment is refused in create, import and patch.
    r = await call('POST', base, editor, { from: '/old#x', to: '/new' })
    assert.equal(r.status, 422)
    assert.equal(r.json.error.code, 'invalid_redirect')
    r = await call('POST', `${base}/import`, editor, { redirects: [{ from: '/old#x', to: '/new' }] })
    assert.equal(r.status, 422)
    const id = redirectsOf(app, project.id, 'production').find((x) => x.from === '/?p=102')!.id
    r = await call('PATCH', `${base}/${id}`, editor, { from: '/?p=103#x' })
    assert.equal(r.status, 422)
    r = await call('PATCH', `${base}/${id}`, editor, { from: '/?p=103' })
    assert.equal(r.status, 200)

    // The resolver: the home page is not hijacked.
    const home = await resolvePath('/')
    assert.notEqual(home.reason, 'redirect')
    assert.equal((await resolvePath('/?p=101')).redirect, '/blog/hello')
    assert.equal((await resolvePath('/?p=999')).reason === 'redirect', false)
    assert.equal((await resolvePath('/?p=103')).redirect, '/blog/two')
    // The routing snapshot for the proxy carries the query.
    const cfg = (await call('GET', `/p/${project.id}/v1/routes/production/config?site=main`, admin)).json
    assert.ok(JSON.stringify(cfg).includes('/?p=101'))
    // A reader cannot write redirects.
    const reader = app.admin.createToken({ projectId: project.id, label: 'r', permissions: ['content:read'] }).secret
    assert.equal((await call('POST', base, reader, { from: '/?p=200', to: '/x' })).status, 403)

    // MCP: the same rules.
    const ok = await mcp('update_redirects', { upsert: [{ from: '/?page_id=7', to: '/about' }] })
    assert.equal(ok.error, false, JSON.stringify(ok.data))
    const bad = await mcp('update_redirects', { upsert: [{ from: '/about#team', to: '/team' }] })
    assert.equal(bad.error, true)
    assert.equal((await resolvePath('/?page_id=7')).redirect, '/about')
  })
})

// ------------------------------------------------------------------ 3. Markdown that stays text is reported
const TESTER_MD = [
  '# Brewing', '', 'Intro with <https://example.org/autolink>.', '',
  '```js', 'const ratio = 60 / 1000 // grams per ml', '', 'console.log(`ratio: ${ratio}`)', '```', '',
  '| Method | Dose | Time |', '|--------|-----:|------|', '| V60 | 15 g | 2:30 |', '',
  '![Brewing diagram](../images/diagram.png "The pour")', '', '---', '', '<div class="note">Raw HTML</div>', '',
].join('\n')

describe('Markdown in rich text: code and tables become blocks, the rest is reported (TES-744)', () => {
  async function withArticle(prefix: string) {
    const s = await setup(prefix)
    const schema = { types: [...(s.app.schemas.get(s.project.id).def.types as unknown[]),
      { name: 'article', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'code' }, { type: 'table' }, { type: 'image' }, { type: 'divider' }] }] }] }
    s.app.schemas.save(s.project.id, schema as never, { via: 'code', author: 'test', force: true })
    return s
  }

  test('a field with only blocks: fenced code keeps its line breaks, and every flattened construct is a markdown_flattened warning (dry run, real run)', async () => {
    const { project, editor, call } = await withArticle('md-plain')
    for (const dryRun of [true, false]) {
      const r = await call('POST', `/p/${project.id}/v1/data/mutate/production`, editor, { mutations: [{ createOrReplace: { _id: 'drafts.md-1', _type: 'post', title: 'Brewing', body: TESTER_MD } }], dryRun, returnDocuments: true })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      const v = r.json.validation.find((x: any) => x.id === 'drafts.md-1')
      assert.equal(v.valid, true)
      const flat = v.warnings.filter((w: any) => w.code === 'markdown_flattened')
      assert.deepEqual(flat.map((w: any) => w.received).sort(), ['code block', 'horizontal rule', 'html', 'image', 'table'])
      for (const w of flat) { assert.match(w.path, /^body\[\d+\]$/); assert.match(w.keyedPath, /^body\[_key=="/); assert.ok(w.hint) }
      if (dryRun) {
        const body = r.json.documents.find((d: any) => d._id === 'drafts.md-1').body
        const code = body.find((b: any) => b.children?.[0]?.marks?.includes('code'))
        assert.equal(code.children[0].text, 'const ratio = 60 / 1000 // grams per ml\n\nconsole.log(`ratio: ${ratio}`)', 'line breaks and backticks kept')
        const intro = body.find((b: any) => b.children?.some((c: any) => c.text === 'https://example.org/autolink'))
        assert.equal(intro.markDefs[0].href, 'https://example.org/autolink', 'an autolink is a link')
      }
    }
  })

  test('a field with code, table and divider members gets those blocks; MCP create_document reports the rest', async () => {
    const { project, editor, call, mcp } = await withArticle('md-blocks')
    const r = await call('POST', `/p/${project.id}/v1/data/mutate/production`, editor, { mutations: [{ createOrReplace: { _id: 'drafts.a-1', _type: 'article', title: 'Brewing', body: TESTER_MD } }], dryRun: true })
    const body = r.json.documents.find((d: any) => d._id === 'drafts.a-1').body
    const code = body.find((b: any) => b._type === 'code')
    assert.deepEqual({ code: code.code, language: code.language }, { code: 'const ratio = 60 / 1000 // grams per ml\n\nconsole.log(`ratio: ${ratio}`)', language: 'javascript' })
    const table = body.find((b: any) => b._type === 'table')
    assert.equal(table.headerRow, true)
    assert.deepEqual(table.rows.map((x: any) => x.cells), [['Method', 'Dose', 'Time'], ['V60', '15 g', '2:30']])
    assert.ok(body.some((b: any) => b._type === 'divider'))
    const flat = r.json.validation[0].warnings.filter((w: any) => w.code === 'markdown_flattened').map((w: any) => w.received).sort()
    assert.deepEqual(flat, ['html', 'image'])
    // A Markdown string sent in an array with blocks is converted (and reported) the same way.
    const viaMcp = await mcp('create_document', { type: 'article', id: 'a-2', attributes: { title: 'x', body: ['Text', '<p>An HTML paragraph</p>'] }, dryRun: true })
    assert.equal(viaMcp.error, false, JSON.stringify(viaMcp.data))
    const w = viaMcp.data.validation[0].warnings.filter((x: any) => x.code === 'markdown_flattened')
    assert.equal(w.length, 1)
    assert.equal(w[0].received, 'html')
    // The upsert route reports them per row (dry run).
    const up = await call('POST', `/p/${project.id}/v1/data/upsert/production`, editor, { type: 'article', documents: [{ _id: 'a-up', title: 'x', body: '| a | b |\n|---|---|\n| 1 | 2 |\n\n<em>x</em>' }], dryRun: true })
    assert.equal(up.status, 200, JSON.stringify(up.json))
    assert.deepEqual(up.json.rows[0].warnings.map((x: any) => x.code), ['markdown_flattened'])
    // Plain Markdown with nothing flattened has no warning.
    const clean = await call('POST', `/p/${project.id}/v1/data/mutate/production`, editor, { mutations: [{ createOrReplace: { _id: 'drafts.a-3', _type: 'article', title: 'x', body: '## Hi\n\n- one\n- two\n\n`Array<string>` and **bold**' } }], dryRun: true })
    assert.deepEqual(clean.json.validation[0].warnings.filter((x: any) => x.code === 'markdown_flattened'), [])
    // A writer without content:write is refused before any conversion.
    const reader = (await setup('md-reader'))
    const rt = reader.app.admin.createToken({ projectId: reader.project.id, label: 'r', permissions: ['content:read'] }).secret
    assert.equal((await reader.call('POST', `/p/${reader.project.id}/v1/data/mutate/production`, rt, { mutations: [{ createOrReplace: { _id: 'drafts.z', _type: 'post', title: 'x', body: TESTER_MD } }] })).status, 403)
  })

  test('the new patterns stay linear on hostile input', async () => {
    const { markdownToBlocks, collectMarkdownNotes } = await import('../src/content/markdown.ts')
    for (const bad of ['![' .repeat(20_000), '{{<'.repeat(20_000), '[^'.repeat(20_000), '<a '.repeat(20_000), '|'.repeat(20_000) + '\n' + '|-'.repeat(20_000) + 'x']) {
      const t = Date.now()
      collectMarkdownNotes(() => markdownToBlocks(bad))
      assert.ok(Date.now() - t < 1500, `slow on ${bad.slice(0, 6)}…`)
    }
  })
})

// ------------------------------------------------------------------ 4. slugs in any script
describe('slugs in any script keep their URLs (TES-744)', () => {
  test('write: Cyrillic, Greek and accented slugs are valid, NFC-normalized and unique; punctuation is refused with a hint', async () => {
    const { project, editor, call } = await setup('slugs-write')
    const write = (id: string, slug: unknown, dryRun = false) => call('POST', `/p/${project.id}/v1/data/mutate/production`, editor, { mutations: [{ createOrReplace: { _id: id, _type: 'post', title: id, slug, _sites: ['main'], _lang: 'en' } }], dryRun, returnDocuments: true })
    for (const [id, slug] of [['p-ru', 'добрый-день'], ['p-el', 'καλημέρα'], ['p-sk', 'čerešňa'], ['p-hi', 'नमस्ते'], ['p-ascii', 'Hello_World/2']] as const) {
      const r = await write(id, slug)
      assert.equal(r.status, 200, `${slug}: ${JSON.stringify(r.json)}`)
    }
    // NFD input is stored NFC, so it is the same slug as an NFC one (unique per type).
    const nfd = 'čerešňa'.normalize('NFD')
    const dup = await write('p-sk-2', nfd, true)
    assert.equal(dup.status, 422)
    assert.equal(dup.json.error.details[0].code, 'unique')
    const stored = (await write('p-sk-3', { _type: 'slug', current: 'jahoda'.normalize('NFD') + '-' + 'č'.normalize('NFD') }, true)).json.documents[0].slug.current
    assert.equal(stored, 'jahoda-č'.normalize('NFC'))
    // Spaces and punctuation are still refused; the message names the character set and the hint a redirect.
    const bad = await write('p-bad', 'hello world!')
    assert.equal(bad.status, 422)
    const issue = bad.json.error.details.find((d: any) => d.path === 'slug.current')
    assert.match(issue.message, /letters \(of any script\)/)
    assert.match(issue.hint, /redirect/)
  })

  test('resolve: the percent-encoded URL, the decoded one and an NFD spelling find the document; sitemaps and redirects use the encoded path', async () => {
    const { app, project, admin, call, resolvePath } = await setup('slugs-resolve')
    const i18n = app.project(project.id).settings.i18n
    app.admin.updateProject(project.id, { settings: { i18n: { ...i18n, permalinks: { post: { pattern: '/blog/{slug}' } } } } as never })
    const ctx = systemCtx(app, app.project(project.id), app.dataset(app.project(project.id), 'production'), 'test')
    app.content.mutate(ctx, [{ createOrReplace: { _id: 'p-ru', _type: 'post', title: 'Привет', slug: 'добрый-день', _sites: ['main'], _lang: 'en' } },
      { createOrReplace: { _id: 'p-sk', _type: 'post', title: 'Čerešňa', slug: 'čerešňa', _sites: ['main'], _lang: 'en' } }])
    const encoded = `/blog/${encodeURIComponent('добрый-день')}`
    for (const path of [encoded, '/blog/добрый-день', encoded.toLowerCase()]) {
      const r = await resolvePath(path)
      assert.equal(r.status, 200, `${path}: ${JSON.stringify(r)}`) // lower-case escapes are the same URL
      assert.equal(r.id, 'p-ru'); assert.equal(r.path, encoded); assert.deepEqual(r.segments, ['blog', 'добрый-день'])
    }
    const nfd = await resolvePath(`/blog/${encodeURIComponent('čerešňa'.normalize('NFD'))}`)
    assert.equal(nfd.status, 200)
    assert.equal(nfd.id, 'p-sk')
    // The sitemap lists the encoded URL.
    const sm = await call('GET', `/p/${project.id}/v1/routes/production/sitemap.xml?site=main`, admin)
    assert.equal(sm.status, 200)
    assert.ok(String(sm.json).includes(encoded), String(sm.json).slice(0, 400))
    // An old URL redirected to the new slug resolves, from the encoded and the decoded spelling.
    assert.equal((await call('POST', `/v1/projects/${project.id}/redirects/production`, admin, { from: '/2023/добрый-день/', to: encoded })).status, 201)
    assert.equal((await resolvePath(`/2023/${encodeURIComponent('добрый-день')}/`)).redirect, encoded)
    assert.equal((await resolvePath('/2023/добрый-день/')).redirect, encoded)
  })
})

// ------------------------------------------------------------------ 5. the term import does not look like a success when it wrote nothing
describe('term import (TES-744)', () => {
  async function withTags(prefix: string) {
    const s = await setup(prefix)
    const schema = { types: [...(s.app.schemas.get(s.project.id).def.types as unknown[]), { name: 'tag', type: 'document', title: 'Tag', taxonomy: {}, fields: [] }] }
    s.app.schemas.save(s.project.id, schema as never, { via: 'code', author: 'test', force: true })
    const url = `/p/${s.project.id}/v1/taxonomies/production/tag/import`
    return { ...s, url, terms: () => s.app.content.view(s.app.dataset(s.project, 'production'), 'raw').byType('tag') }
  }

  test('a real run with a bad row is 422 terms_import_failed with the report; a dry run stays a 200 preview; skipErrors writes the rest', async () => {
    const { editor, call, url, terms } = await withTags('terms-errors')
    const csv = 'code,title,order\ncoffee,Coffee,1\ntea,Tea,soon'
    const dry = await call('POST', url, editor, { csv, dryRun: true })
    assert.equal(dry.status, 200)
    assert.equal(dry.json.dryRun, true)
    assert.equal(dry.json.errors.length, 1)
    const real = await call('POST', url, editor, { csv })
    assert.equal(real.status, 422, JSON.stringify(real.json))
    assert.equal(real.json.error.code, 'terms_import_failed')
    assert.equal(real.json.error.details.dryRun, false)
    assert.equal(real.json.error.details.written, 0)
    assert.equal(real.json.error.details.errors[0].row, 3)
    assert.ok(real.json.error.hint)
    assert.equal(terms().length, 0, 'nothing was written')
    const skip = await call('POST', url, editor, { csv, skipErrors: true })
    assert.equal(skip.status, 200)
    assert.equal(skip.json.created, 1)
  })

  test('a frozen dataset answers 409 dataset_frozen (real and dry run, HTTP and MCP); a reader gets 403', async () => {
    const { app, project, admin, call, url, mcp } = await withTags('terms-frozen')
    const readerTok = app.admin.createToken({ projectId: project.id, label: 'r', permissions: ['content:read'] }).secret
    assert.equal((await call('POST', url, readerTok, { csv: 'title\nCoffee' })).status, 403)
    assert.equal((await call('PATCH', `/v1/projects/${project.id}/datasets/production`, admin, { frozen: true, note: 'cutover' })).status, 200)
    for (const dryRun of [false, true]) {
      const r = await call('POST', url, admin, { csv: 'title\nCoffee', dryRun })
      assert.equal(r.status, 409, JSON.stringify(r.json))
      assert.equal(r.json.error.code, 'dataset_frozen')
    }
    const viaMcp = await mcp('upsert_terms', { taxonomy: 'tag', terms: [{ title: 'Coffee' }] })
    assert.equal(viaMcp.error, true)
    assert.match(JSON.stringify(viaMcp.data), /dataset_frozen/)
  })

  test('a CSV with only titles matches the existing terms by their generated slug', async () => {
    const { editor, call, url, terms } = await withTags('terms-title')
    assert.equal((await call('POST', url, editor, { csv: 'title\nCoffee\nGreen Tea' })).json.created, 2)
    const again = await call('POST', url, editor, { csv: 'title\nCoffee\nGreen Tea\nCocoa' })
    assert.equal(again.status, 200, JSON.stringify(again.json))
    assert.deepEqual([again.json.created, again.json.unchanged], [1, 2])
    assert.equal(terms().length, 3)
    // A term slug in another script is kept (lower-cased), not emptied by the ASCII slugifier.
    const ru = await call('POST', url, editor, { csv: 'slug,title\nЧай,Чай' })
    assert.equal(ru.status, 200, JSON.stringify(ru.json))
    assert.ok(terms().some((t: any) => t.slug?.current === 'чай'))
  })
})

// ------------------------------------------------------------------ 6. the verification queries of the migration guide
describe('the migration guide\'s verification queries (TES-744)', () => {
  test('links to the old domain are found in markDefs; the alt-text check counts the asset\'s altText', async () => {
    const { app, project, admin, call, imageId } = await setup('verify-queries')
    const ctx = systemCtx(app, app.project(project.id), app.dataset(app.project(project.id), 'production'), 'test')
    app.content.mutate(ctx, [
      { createOrReplace: { _id: 'post-text', _type: 'post', title: 'Mentions', body: 'The Old Blog old-blog.invalid in text only.', _sites: ['main'], _lang: 'en' } },
      { createOrReplace: { _id: 'post-link', _type: 'post', title: 'Links', body: 'See [the old post](https://old-blog.invalid/2023/01/deleted-post/).', _sites: ['main'], _lang: 'en' } },
      { createOrReplace: { _id: 'post-img', _type: 'post', title: 'Image', mainImage: imageId, _sites: ['main'], _lang: 'en' } },
    ])
    const q = async (query: string) => (await call('POST', `/p/${project.id}/v1/data/query/production`, admin, { query })).json.result
    // The guide's query: hrefs in markDefs.
    assert.deepEqual(await q('*[_type == "post" && count(body[].markDefs[href match "*old-blog.invalid*"]) > 0]._id'), ['post-link'])
    // The skill's alt-text check counts an image whose asset has altText as fine.
    assert.equal(await q('count(*[_type == "post" && defined(mainImage) && !defined(mainImage.alt) && !defined(mainImage.asset->altText)])'), 0)
    // The HTTP form of the image checks.
    const missing = await call('GET', `/p/${project.id}/v1/assets/production?alt=missing`, admin)
    assert.equal(missing.status, 200, JSON.stringify(missing.json))
    assert.ok(!JSON.stringify(missing.json).includes(imageId))
    assert.equal((await call('GET', `/p/${project.id}/v1/assets/production?usage=unused`, admin)).status, 200)
  })
})
