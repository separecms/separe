// TES-561: preview links (core since TES-888). The project's Who can share (nobody, editors, admins) on the routes and
// the MCP tool, with the denial cases; the management routes with a denial test per path; what a link reads and what it never reads (another document, a file it does not use, a private
// type, more than its creator); expiry, revoking, a deleted target, a creator who lost access; the public page, its
// headers, the wrong-link limit; the settings; activity; the MCP tools.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'

const trust = process.env.SEPARE_TRUSTED_PROXIES
const key = process.env.SEPARE_SECRET_KEY
process.env.SEPARE_TRUSTED_PROXIES = 'loopback' // in-process requests are loopback peers: X-Forwarded-For counts
delete process.env.SEPARE_SECRET_KEY // the first half runs on a server without a key: a link is shown once
const { securityHarness } = await import('./security-helpers.ts')
const { activityEvents } = await import('./activity-helpers.ts')
const { moduleForPath } = await import('../src/modules.ts')
const { previewLinks, PREVIEW_LINK_LIMITS } = await import('../src/preview-links/service.ts')
const { sha256 } = await import('../src/lib/ids.ts')

const h = await securityHarness()
const { app, call, pid } = h
after(() => {
  if (trust === undefined) delete process.env.SEPARE_TRUSTED_PROXIES; else process.env.SEPARE_TRUSTED_PROXIES = trust
  if (key === undefined) delete process.env.SEPARE_SECRET_KEY; else process.env.SEPARE_SECRET_KEY = key
  h.cleanup()
})

const V = `/v1/projects/${pid}`
const L = `${V}/preview-links`
const P = `/p/${pid}/v1`
const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })
const mutate = async (mutations: unknown[], dataset = 'production') => { const r = await call('POST', `${P}/data/mutate/${dataset}`, { body: { mutations } }); assert.equal(r.status, 200, r.text); return r.json }
const act = async (actions: unknown[]) => { const r = await call('POST', `${P}/data/actions/production`, { body: { actions } }); assert.equal(r.status, 200, r.text); return r.json }
let visitor = 0
/** Open a page as someone without a session, each call from another network unless `ip` is given. */
const open = (url: string, ip = `198.51.${++visitor % 250}.${(visitor * 7) % 250}`) => call('GET', url.replace('http://cms.test', ''), { anonymous: true, headers: { 'x-forwarded-for': ip } })
const secretOf = (url: string) => url.split('/preview/')[1]
const row = (id: string) => app.admin.db.prepare('SELECT * FROM preview_links WHERE id = ?').get(id) as Record<string, any>
const setRow = (id: string, col: string, v: unknown) => app.admin.db.prepare(`UPDATE preview_links SET ${col} = ? WHERE id = ?`).run(v as never, id)
const share = async (body: Record<string, unknown>, opts: Record<string, unknown> = {}) => {
  const r = await call('POST', L, { ...opts, body })
  assert.equal(r.status, 201, r.text)
  return r.json as { link: any; url: string; shownOnce: boolean }
}
const rpc = async (token: string, method: string, params?: unknown) =>
  (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json.result
const tool = async (token: string, name: string, args: unknown = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
}
const setShare = (share: string | null) => call('PATCH', `${L}/settings`, { body: { share } })

const SCHEMA = { types: [
  { name: 'person', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'bio', type: 'text' }] },
  { name: 'post', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'summary', type: 'text', localized: true },
    { name: 'cover', type: 'image' },
    { name: 'author', type: 'reference', to: [{ type: 'person' }] },
    { name: 'contact', type: 'reference', to: [{ type: 'lead' }], allowPrivateRef: true },
    { name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'post' }] }] },
    { name: 'publishedOn', type: 'date' },
    { name: 'secretNote', type: 'string', hidden: true },
    { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image' }] },
  ] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'name', type: 'string' }, { name: 'email', type: 'string' }] },
] }
const png = (color: string) => sharp({ create: { width: 4, height: 3, channels: 3, background: color } }).png().toBuffer()
const para = (k: string, text: string) => ({ _type: 'block', _key: k, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${k}s`, text, marks: [] }] })
let coverId = '', inlineId = '', unusedId = '', privateId = ''
let editor: Awaited<ReturnType<typeof h.member>>, viewer: typeof editor, contributor: typeof editor, pagesOnly: typeof editor

test('setup: content, files and members', async () => {
  const s = await call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(s.status, 200, s.text)
  const lang = await call('PATCH', `${V}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }], defaultLanguage: 'en' } } })
  assert.equal(lang.status, 200, lang.text)
  const up = async (color: string, q = '') => { const r = await call('POST', `${P}/assets/images/production${q}`, { raw: new Uint8Array(await png(color)) }); assert.equal(r.status, 201, r.text); return r.json.document._id as string }
  coverId = await up('#f00'); inlineId = await up('#0f0'); unusedId = await up('#00f'); privateId = await up('#ff0', '?private=1')
  await mutate([
    { create: { _id: 'ada', _type: 'person', name: 'Ada Author', bio: 'BIO-OF-ADA-NEVER-SHOWN' } },
    { create: { _id: 'lead1', _type: 'lead', name: 'LEAD-NAME-NEVER-SHOWN', email: 'lead@example.com' } },
    { create: { _id: 'other', _type: 'post', title: 'Other post', summary: { en: 'OTHER-SUMMARY-NEVER-SHOWN' } } },
    { create: { _id: 'story', _type: 'post', title: 'Published title', summary: { en: 'Published summary' } } },
    { create: { _id: 'drafts.story', _type: 'post', title: 'Draft <b>title</b>', summary: { en: 'English summary', sk: 'Slovenské zhrnutie' }, publishedOn: '2027-01-15', secretNote: 'HIDDEN-FIELD-VALUE',
      cover: { _type: 'image', asset: { _type: 'reference', _ref: coverId }, alt: 'A red cover' },
      author: { _type: 'reference', _ref: 'ada' }, contact: { _type: 'reference', _ref: 'lead1' }, related: [{ _type: 'reference', _key: 'r1', _ref: 'other' }],
      body: [para('a', 'First paragraph of the draft.'), { _type: 'image', _key: 'i', asset: { _type: 'reference', _ref: inlineId } }, para('b', '<script>alert(1)</script>')] } },
    { create: { _id: 'drafts.fresh', _type: 'post', title: 'Never published' } },
  ])
  editor = await h.member('editor@sec.test', 'editor')
  viewer = await h.member('viewer@sec.test', 'viewer')
  contributor = await h.member('contributor@sec.test', 'contributor')
  const role = await call('POST', `${V}/roles`, { body: { name: 'Posts only', permissions: ['content:read', 'content:write', 'preview:share'], types: { read: ['post'], write: ['post'] } } })
  assert.equal(role.status, 201, role.text)
  pagesOnly = await h.member('posts@sec.test', role.json.role.id)
})

// ------------------------------------------------------------------------------------------------ who can share
test('core: no module gates the routes, the tools are listed, editors share by default', async () => {
  assert.equal(moduleForPath(`${L}/plk_x`), null, 'no module gate')
  assert.equal(moduleForPath('/preview/abc'), null)
  const names = (await rpc(await h.token(['admin']), 'tools/list')).tools.map((t: any) => t.name)
  for (const n of ['create_preview_link', 'list_preview_links', 'update_preview_link', 'revoke_preview_links']) assert.ok(names.includes(n), n)
  const s = await call('GET', `${L}/settings`)
  assert.equal(s.status, 200, s.text)
  assert.deepEqual([s.json.effective.share, s.json.defaults.share, s.json.canShare], ['editors', 'editors', true])
  const bad = await setShare('everyone')
  assert.deepEqual([bad.status, bad.json.error.code], [400, 'invalid_preview_link_settings'])
})

let first: { link: any; url: string; shownOnce: boolean }
test('Who can share: nobody makes no links and opens none; admins only refuses an editor (route and MCP tool); editors again works', async () => {
  first = await share({ document: 'story', label: 'For the client' })
  const ok = await open(first.url)
  assert.equal(ok.status, 200, ok.text.slice(0, 300))
  const unknown = await open(`/preview/${'A'.repeat(43)}`)
  assert.equal(unknown.status, 404)
  // nobody: the page answers like a link that never existed; making one is refused to everyone, admins included
  assert.equal((await setShare('nobody')).status, 200)
  const gone = await open(first.url)
  assert.equal(gone.status, 404)
  assert.equal(gone.text.replace(/nonce="[^"]+"/, ''), unknown.text.replace(/nonce="[^"]+"/, ''), 'the same page as a link that never existed')
  const refused = await call('POST', L, { body: { document: 'story' } })
  assert.deepEqual([refused.status, refused.json.error.code, refused.json.error.details.share], [403, 'preview_sharing_not_allowed', 'nobody'], refused.text)
  assert.match(refused.json.error.hint, /Settings › Preview links/)
  assert.equal((await call('GET', `${L}/settings`)).json.canShare, false)
  assert.equal((await call('GET', L)).status, 200, 'links can still be listed and revoked')
  // admins: an editor (route and MCP tool) is refused, an admin shares
  assert.equal((await setShare('admins')).status, 200)
  assert.equal((await open(first.url)).status, 200, 'existing links open again')
  const byEditor = await call('POST', L, { ...as(editor), body: { document: 'story' } })
  assert.deepEqual([byEditor.status, byEditor.json.error.code, byEditor.json.error.details.share], [403, 'preview_sharing_not_allowed', 'admins'], byEditor.text)
  assert.equal((await call('GET', `${L}/settings`, as(editor))).json.canShare, false)
  const editorToken = await h.token(['content:read', 'content:write', 'preview:share'])
  const viaTool = await tool(editorToken, 'create_preview_link', { document: 'story' })
  assert.ok(viaTool.isError, 'the MCP tool is refused too')
  assert.match(JSON.stringify(viaTool.out), /preview_sharing_not_allowed/)
  const byAdmin = await call('POST', L, { body: { document: 'story', label: 'admin' } })
  assert.equal(byAdmin.status, 201, byAdmin.text)
  // an editor cannot change who shares
  const edit = await call('PATCH', `${L}/settings`, { ...as(editor), body: { share: 'editors' } })
  assert.equal(edit.status, 403, edit.text)
  // back to the default
  assert.equal((await setShare(null)).status, 200)
  assert.equal((await call('GET', `${L}/settings`, as(editor))).json.canShare, true)
  const again = await call('POST', L, { ...as(editor), body: { document: 'story' } })
  assert.equal(again.status, 201, again.text)
  assert.equal(row(first.link.id).open_count >= 1, true)
})

// ------------------------------------------------------------------------------------------------ creating
test('a link: 256 random bits, stored as a hash, shown once without SEPARE_SECRET_KEY', async () => {
  const secret = secretOf(first.url)
  assert.match(first.url, /^http:\/\/cms\.test\/preview\/[A-Za-z0-9_-]{43}$/)
  assert.equal(first.shownOnce, true)
  const r = row(first.link.id)
  assert.equal(r.token_hash, sha256(secret))
  assert.equal(r.token_sealed, null)
  assert.ok(!JSON.stringify(r).includes(secret), 'the secret is nowhere in the row')
  assert.equal(r.destination, 'cms')
  assert.deepEqual([first.link.target.kind, first.link.target.id, first.link.target.type, first.link.label, first.link.status], ['document', 'story', 'post', 'For the client', 'active'])
  const days = (Date.parse(first.link.expiresAt) - Date.now()) / 86400e3
  assert.ok(days > 6.99 && days < 7.01, 'the default expiry of 7 days')
  const again = (await call('GET', `${L}/${first.link.id}`)).json.link
  assert.deepEqual([again.url, again.urlState], [null, 'not_stored'])
  const other = await share({ document: 'drafts.story' })
  assert.notEqual(secretOf(other.url), secret)
  assert.equal(other.link.target.id, 'story', 'a draft id names the document')
  // Never in the activity log either.
  const ev = activityEvents(app, { projectId: pid, action: 'preview_link.created' })
  assert.ok(ev.length >= 2)
  assert.ok(!JSON.stringify(ev).includes(secret))
  assert.equal(ev[0].category, 'access')
})

test('creating: bad input, expiry within the maximum, unknown targets', async () => {
  const bad = async (body: Record<string, unknown>, code = 'invalid_preview_link', status = 400) => {
    const r = await call('POST', L, { body })
    assert.deepEqual([r.status, r.json.error?.code], [status, code], JSON.stringify(body))
    assert.ok(r.json.error.hint, 'a hint')
    return r.json.error
  }
  await bad({})
  await bad({ document: 'story', release: 'r1' })
  await bad({ document: 'story', nope: 1 })
  await bad({ document: 'story', destination: 'website' })
  await bad({ document: 'story', label: 'x'.repeat(121) })
  await bad({ document: 'story', label: 'two\nlines' })
  await bad({ document: 'story', expiresInDays: 0 })
  await bad({ document: 'story', expiresInDays: 1.5 })
  await bad({ document: 'story', expiresInDays: 2, expiresAt: new Date(Date.now() + 86400e3).toISOString() })
  await bad({ document: 'story', expiresAt: 'tomorrow' })
  await bad({ document: 'story', expiresAt: new Date(Date.now() - 1000).toISOString() })
  const long = await bad({ document: 'story', expiresInDays: 31 })
  assert.equal(long.details.maxExpiryDays, 30)
  await bad({ document: 'story', expiresAt: new Date(Date.now() + 40 * 86400e3).toISOString() })
  await bad({ document: 'nope' }, 'not_found', 404)
  await bad({ release: 'nope' }, 'release_not_found', 404)
  await bad({ document: 'lead1' }) // a private type is never shared
  const at = new Date(Date.now() + 3 * 86400e3).toISOString()
  assert.equal((await share({ document: 'story', expiresAt: at })).link.expiresAt, at)
  const d30 = await share({ document: 'fresh', expiresInDays: 30 })
  assert.ok(Date.parse(d30.link.expiresAt) > Date.now() + 29.9 * 86400e3)
})

test('who may share: preview:share in the dataset and read access to the document', async () => {
  for (const [who, m] of [['viewer', viewer], ['contributor', contributor]] as const) {
    for (const [method, p, body] of [['GET', L], ['POST', L, { document: 'story' }], ['GET', `${L}/settings`], ['POST', `${L}/revoke`, { ids: [first.link.id] }],
      ['GET', `${L}/${first.link.id}`], ['PATCH', `${L}/${first.link.id}`, { label: 'x' }], ['DELETE', `${L}/${first.link.id}`]] as const) {
      const r = await call(method, p, { ...as(m), ...(body ? { body } : {}) })
      assert.deepEqual([r.status, r.json.error?.code], [403, 'forbidden'], `${who} ${method} ${p}`)
    }
  }
  assert.equal((await open(first.url)).status, 200, 'nothing was revoked')
  // The settings: read with preview:share, changed by admins only.
  assert.equal((await call('GET', `${L}/settings`, as(editor))).status, 200)
  const denied = await call('PATCH', `${L}/settings`, { ...as(editor), body: { maxExpiryDays: 365 } })
  assert.deepEqual([denied.status, denied.json.error.code], [403, 'forbidden'])
  // Tokens: content:read alone is not enough.
  const reader = await h.token(['content:read'])
  assert.equal((await call('POST', L, { token: reader, body: { document: 'story' } })).status, 403)
  assert.equal((await call('GET', L, { token: reader })).status, 403)
  // TES-816: preview:share does not include content:read: alone it reads no document to share; with it, the token shares.
  assert.equal((await call('POST', L, { token: await h.token(['preview:share']), body: { document: 'story' } })).status, 403)
  assert.equal((await call('POST', L, { token: await h.token(['preview:share', 'content:read']), body: { document: 'story' } })).status, 201)
  const intake = await h.token(['content:create'], { types: { write: ['lead'] } })
  assert.equal((await call('POST', L, { token: intake, body: { document: 'story' } })).status, 403, 'a write-only token shares nothing')
  const anon = await call('POST', L, { anonymous: true, body: { document: 'story' } })
  assert.ok([401, 403].includes(anon.status))
  assert.equal((await call('GET', L, { anonymous: true })).status >= 401, true)
  // An editor shares, and sees the links of documents they read.
  const mine = await share({ document: 'story', label: 'From the editor' }, as(editor))
  assert.equal(mine.link.createdBy.userId, editor.user.id)
  assert.ok((await call('GET', L, as(editor))).json.links.some((l: any) => l.id === first.link.id))
})

test('dataset scope: a credential limited to one dataset shares and lists nothing in another', async () => {
  assert.equal((await call('POST', `${V}/datasets`, { body: { name: 'vault', visibility: 'private' } })).status, 201)
  await mutate([{ create: { _id: 'vdoc', _type: 'post', title: 'Vault post' } }], 'vault')
  const inVault = await share({ document: 'vdoc', dataset: 'vault' })
  const prodOnly = await h.token(['content:read', 'content:write', 'preview:share'], { datasets: ['production'] })
  const r = await call('POST', L, { token: prodOnly, body: { document: 'vdoc', dataset: 'vault' } })
  assert.deepEqual([r.status, r.json.error.code], [403, 'forbidden'])
  assert.equal((await call('GET', `${L}?dataset=vault`, { token: prodOnly })).status, 403)
  assert.ok(!(await call('GET', L, { token: prodOnly })).json.links.some((l: any) => l.id === inVault.link.id), 'not in the list of the whole project either')
  for (const [m, body] of [['GET'], ['PATCH', { label: 'x' }], ['DELETE']] as const) {
    const x = await call(m, `${L}/${inVault.link.id}`, { token: prodOnly, ...(body ? { body } : {}) })
    assert.deepEqual([x.status, x.json.error.code], [404, 'preview_link_not_found'], m)
  }
  assert.equal((await call('POST', `${L}/revoke`, { token: prodOnly, body: { ids: [inVault.link.id] } })).status, 404)
  assert.equal((await call('POST', L, { body: { document: 'vdoc', dataset: 'nope' } })).status, 404)
})

// ------------------------------------------------------------------------------------------------ the page
test('the page: the draft, read-only, escaped, with the headers of a private page', async () => {
  const r = await open(first.url)
  assert.equal(r.status, 200)
  const csp = r.headers.get('content-security-policy')!
  const nonce = /style-src 'nonce-([A-Za-z0-9_-]+)'/.exec(csp)?.[1]
  assert.ok(nonce, csp)
  assert.match(csp, /^default-src 'none';/)
  assert.match(csp, /frame-ancestors 'none'/)
  assert.match(csp, /form-action 'none'/)
  assert.doesNotMatch(csp, /script-src|unsafe-inline/)
  assert.ok(r.text.includes(`<style nonce="${nonce}">`))
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive') // TES-765: its own, stricter header stays whole
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
  assert.match(r.text, /<meta name="robots" content="noindex/)
  assert.doesNotMatch(r.text, /<script|<form|<input|<button|<iframe| style="|onclick=/i, 'no script, no form, no inline style')
  assert.doesNotMatch(r.text, /\/admin|\/v1\/|\/p\//, 'no way into the Studio or the API')
  // The draft, not the published version; the title escaped.
  assert.match(r.text, /<h1>Draft &lt;b&gt;title&lt;\/b&gt;<\/h1>/)
  assert.doesNotMatch(r.text, /Published title|Published summary/)
  assert.match(r.text, /Draft preview/)
  assert.match(r.text, /Unpublished changes/)
  assert.match(r.text, new RegExp(`valid until <time datetime="${first.link.expiresAt.replace(/[.]/g, '\\.')}"`))
  assert.match(r.text, /First paragraph of the draft\./)
  assert.match(r.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(r.text, /English summary/)
  assert.match(r.text, /Jan 15, 2027/) // TES-821: as the Studio writes it (no Accept-Language: en-US)
  assert.doesNotMatch(r.text, /HIDDEN-FIELD-VALUE|For the client/, 'a hidden field and the link\'s label are not shown')
  // Labels of the fields.
  for (const label of ['Summary', 'Cover', 'Author', 'Body', 'Published on']) assert.match(r.text, new RegExp(`<h2 class="label">${label}</h2>`), label)
  // A document that was never published.
  const fresh = await open((await share({ document: 'fresh' })).url)
  assert.match(fresh.text, /Draft, not published yet/)
})

test('what a link reads: its document, the titles it references and the files it uses, nothing else', async () => {
  const r = await open(first.url)
  // References: the title only.
  assert.match(r.text, /Ada Author/)
  assert.doesNotMatch(r.text, /BIO-OF-ADA-NEVER-SHOWN/)
  assert.match(r.text, /Other post/)
  assert.doesNotMatch(r.text, /OTHER-SUMMARY-NEVER-SHOWN/)
  // A private type: not even its title.
  assert.doesNotMatch(r.text, /LEAD-NAME-NEVER-SHOWN|lead@example\.com|lead1/)
  assert.match(r.text, /A linked document that is not part of this preview/)
  // Files: the two it uses.
  const hash = (id: string) => /([a-f0-9]{40})/.exec(id)![1]
  assert.ok(r.text.includes(hash(coverId)) && r.text.includes(hash(inlineId)), 'its cover and its inline image')
  assert.ok(!r.text.includes(hash(unusedId)) && !r.text.includes(hash(privateId)), 'no other file')
  assert.match(r.text, /alt="A red cover"/)
  // No other document through the link.
  const secret = secretOf(first.url)
  for (const path of [`/preview/${secret}/other`, `/preview/${secret}/lead1`, `/preview/${secret}/story`, `/preview/${secret}/ada`]) {
    const x = await open(path)
    assert.equal(x.status, 404, path)
    assert.doesNotMatch(x.text, /OTHER-SUMMARY|LEAD-NAME|Ada Author/)
  }
  // The secret opens nothing else on the server.
  for (const path of [`${P}/data/doc/production/story`, `${P}/data/query/production?query=*`, L]) {
    const x = await call('GET', path, { anonymous: true, headers: { authorization: `Bearer ${secret}` } })
    assert.ok(x.status === 401 || x.status === 403 || !JSON.stringify(x.json).includes('Draft'), path)
  }
})

test('a private dataset: the files of the shared document open through signed URLs, no other file does', async () => {
  const up = async (color: string) => { const r = await call('POST', `${P}/assets/images/vault`, { raw: new Uint8Array(await png(color)) }); assert.equal(r.status, 201, r.text); return r.json.document._id as string }
  const used = await up('#123456'), notUsed = await up('#654321')
  await mutate([{ patch: { id: 'vdoc', set: { cover: { _type: 'image', asset: { _type: 'reference', _ref: used } } } } }], 'vault')
  const link = await share({ document: 'vdoc', dataset: 'vault' })
  const r = await open(link.url)
  assert.equal(r.status, 200)
  const src = /<img src="([^"]+)"/.exec(r.text)?.[1].replace(/&amp;/g, '&')
  assert.ok(src, 'the cover is on the page')
  assert.match(src!, /[?&]sig=/, 'a signed URL')
  assert.ok(!r.text.includes(/([a-f0-9]{40})/.exec(notUsed)![1]), 'the other file of the dataset is not on the page')
  const file = await call('GET', src!, { anonymous: true })
  assert.equal(file.status, 200, 'the signed URL serves the file without a session')
  const plain = await call('GET', src!.split('?')[0], { anonymous: true })
  assert.ok(plain.status >= 400, 'and not without its signature')
})

test('languages: a localized document gets a switch, an untranslated field falls back with a note', async () => {
  const r = await open(first.url)
  assert.match(r.text, /<nav aria-label="Language">/)
  assert.match(r.text, /hreflang="sk"/)
  assert.match(r.text, /hreflang="en" aria-current="true"/)
  const sk = await open(`${first.url}?lang=sk`)
  assert.match(sk.text, /Slovenské zhrnutie/)
  assert.doesNotMatch(sk.text, /English summary/)
  assert.match(sk.text, /<html lang="sk"/)
  assert.match((await open(`${first.url}?lang=xx`)).text, /English summary/, 'an unknown language shows the default')
  await mutate([{ patch: { id: 'drafts.fresh', set: { summary: { en: 'Only English' } } } }])
  const fresh = await share({ document: 'fresh' })
  assert.match((await open(`${fresh.url}?lang=sk`)).text, /Only English[\s\S]*Not translated yet: shown in English\./)
  // A document without localized fields has no switch.
  const plain = await share({ document: 'ada' })
  assert.doesNotMatch((await open(plain.url)).text, /aria-label="Language"/)
})

test('a link never shows more than its creator reads', async () => {
  // A member who reads posts only: cannot share a person, and a link of theirs names no person.
  const no = await call('POST', L, { ...as(pagesOnly), body: { document: 'ada' } })
  assert.ok([403, 404].includes(no.status), String(no.status))
  const mine = await share({ document: 'story' }, as(pagesOnly))
  const r = await open(mine.url)
  assert.equal(r.status, 200)
  assert.match(r.text, /First paragraph of the draft\./)
  assert.doesNotMatch(r.text, /Ada Author/, 'the author is outside the creator\'s types')
  assert.match(r.text, /Other post/)
  // They see links of posts, never links of other types; and do not get someone else's URL.
  const adaLink = await share({ document: 'ada' })
  const list = (await call('GET', L, as(pagesOnly))).json.links as any[]
  assert.ok(list.some((l) => l.id === first.link.id))
  assert.ok(!list.some((l) => l.id === adaLink.link.id))
  for (const [m, body] of [['GET'], ['PATCH', { label: 'x' }], ['DELETE']] as const) {
    const x = await call(m, `${L}/${adaLink.link.id}`, { ...as(pagesOnly), ...(body ? { body } : {}) })
    assert.deepEqual([x.status, x.json.error.code], [404, 'preview_link_not_found'], m)
  }
  assert.equal((await call('POST', `${L}/revoke`, { ...as(pagesOnly), body: { ids: [mine.link.id, adaLink.link.id] } })).status, 404)
  assert.equal(row(mine.link.id).revoked_at, null, 'a bulk revoke with one foreign id changes nothing')
  // The role narrows later: the link follows at once.
  const roles = (await call('GET', `${V}/roles`)).json.roles as any[]
  const role = roles.find((x) => x.name === 'Posts only')
  const narrowed = await call('PATCH', `${V}/roles/${role.id}`, { body: { types: { read: ['person'], write: [] } } })
  assert.equal(narrowed.status, 200, narrowed.text)
  assert.equal((await open(mine.url)).status, 410, 'the creator no longer reads posts')
  assert.equal((await call('PATCH', `${V}/roles/${role.id}`, { body: { types: { read: ['post'], write: ['post'] } } })).status, 200)
  assert.equal((await open(mine.url)).status, 200)
})

test('a creator who leaves the project: their links stop, and say so in the list', async () => {
  const temp = await h.member('temp@sec.test', 'editor')
  const link = await share({ document: 'story', label: 'From a leaver' }, as(temp))
  assert.equal((await open(link.url)).status, 200)
  const out = await call('DELETE', `${V}/members/${temp.user.id}`, { body: { currentPassword: 'owner-password-1' } })
  assert.ok(out.status < 300, out.text)
  const gone = await open(link.url)
  assert.equal(gone.status, 410)
  assert.match(gone.text, /no longer available/)
  assert.equal((await call('GET', `${L}/${link.link.id}`)).json.link.status, 'suspended')
  assert.ok((await call('GET', `${L}?status=suspended`)).json.links.some((l: any) => l.id === link.link.id))
})

// ------------------------------------------------------------------------------------------------ life cycle
test('expired, extended, shortened, revoked', async () => {
  const link = await share({ document: 'story', label: 'Life cycle' })
  setRow(link.link.id, 'expires_at', new Date(Date.now() - 60_000).toISOString())
  const expired = await open(link.url)
  assert.equal(expired.status, 410)
  assert.match(expired.text, /This preview link has expired/)
  assert.doesNotMatch(expired.text, /Draft|story|First paragraph/, 'nothing of the document')
  assert.equal(expired.headers.get('cache-control'), 'no-store')
  assert.equal((await call('GET', `${L}/${link.link.id}`)).json.link.status, 'expired')
  // Extend: the same URL works again.
  const ext = await call('PATCH', `${L}/${link.link.id}`, { body: { expiresInDays: 2, label: 'Extended' } })
  assert.equal(ext.status, 200, ext.text)
  assert.deepEqual([ext.json.link.status, ext.json.link.label], ['active', 'Extended'])
  assert.equal((await open(link.url)).status, 200)
  // Shorten to within a day: "expiring".
  const soon = await call('PATCH', `${L}/${link.link.id}`, { body: { expiresAt: new Date(Date.now() + 3600e3).toISOString() } })
  assert.equal(soon.json.link.status, 'expiring')
  for (const body of [{ expiresInDays: 31 }, { expiresAt: 'x' }, { nope: 1 }, { label: 5 }]) {
    const r = await call('PATCH', `${L}/${link.link.id}`, { body })
    assert.deepEqual([r.status, r.json.error.code], [400, 'invalid_preview_link'], JSON.stringify(body))
  }
  assert.equal(activityEvents(app, { projectId: pid, action: 'preview_link.updated' }).length, 2)
  // Revoke.
  const rev = await call('DELETE', `${L}/${link.link.id}`)
  assert.equal(rev.status, 200, rev.text)
  assert.deepEqual([rev.json.link.status, rev.json.link.revokedReason], ['revoked', 'revoked'])
  const gone = await open(link.url)
  assert.equal(gone.status, 410)
  assert.match(gone.text, /no longer available/)
  assert.doesNotMatch(gone.text, /First paragraph/)
  const change = await call('PATCH', `${L}/${link.link.id}`, { body: { expiresInDays: 5 } })
  assert.deepEqual([change.status, change.json.error.code], [409, 'preview_link_revoked'])
  assert.equal((await call('DELETE', `${L}/${link.link.id}`)).status, 200, 'revoking twice is fine')
  assert.equal(activityEvents(app, { projectId: pid, action: 'preview_link.revoked' }).filter((e) => (e.details as any)?.linkId === link.link.id).length, 1)
  // Opens are counted on the link, not in the activity log.
  await new Promise((r) => setTimeout(r, 30))
  const counted = (await call('GET', `${L}/${link.link.id}`)).json.link
  assert.equal(counted.openCount, 1, 'only the page that showed the document counts')
  assert.ok(counted.lastOpenedAt)
  assert.equal(activityEvents(app, { projectId: pid, limit: 200 }).filter((e) => /open/.test(e.action)).length, 0)
})

test('unknown and malformed links look the same; many wrong links from one network are limited', async () => {
  const strip = (t: string) => t.replace(/nonce="[^"]+"/, '')
  const unknown = await open(`/preview/${'B'.repeat(43)}`)
  assert.equal(unknown.status, 404)
  assert.match(unknown.text, /This link does not work/)
  for (const bad of ['short', 'B'.repeat(44), `${'B'.repeat(42)}!`, `${'B'.repeat(43)}/doc`, 'plk_x']) {
    const r = await open(`/preview/${bad}`)
    assert.equal(r.status, 404, bad)
    assert.equal(strip(r.text), strip(unknown.text), bad)
    assert.equal(r.headers.get('cache-control'), 'no-store')
  }
  const ip = '203.0.113.9'
  for (let i = 0; i < 30; i++) assert.equal((await open(`/preview/${'C'.repeat(43)}`, ip)).status, 404, `wrong link ${i + 1}`)
  const limited = await open(`/preview/${'C'.repeat(43)}`, ip)
  assert.equal(limited.status, 429)
  assert.match(limited.text, /Too many attempts/)
  assert.equal((await open(`/preview/${'C'.repeat(43)}`, '203.0.113.200')).status, 404, 'another address is not limited')
  assert.equal((await open(first.url, ip)).status, 200, 'a link that exists still opens from that network')
})

test('deleting a document revokes its links', async () => {
  await mutate([{ create: { _id: 'temp', _type: 'post', title: 'Temporary' } }, { create: { _id: 'drafts.temp', _type: 'post', title: 'Temporary draft' } }])
  const link = await share({ document: 'temp' })
  // Discarding the draft keeps the document, and the link.
  await mutate([{ delete: { id: 'drafts.temp' } }])
  const pub = await open(link.url)
  assert.equal(pub.status, 200)
  assert.match(pub.text, /Published, no changes waiting/)
  await mutate([{ delete: { id: 'temp' } }])
  await new Promise((r) => setTimeout(r, 30))
  const gone = await open(link.url)
  assert.equal(gone.status, 410)
  const after = (await call('GET', `${L}/${link.link.id}`)).json.link
  assert.deepEqual([after.status, after.revokedReason], ['revoked', 'target_deleted'])
  const ev = activityEvents(app, { projectId: pid, action: 'preview_link.revoked' }).find((e) => (e.details as any)?.reason === 'target_deleted')
  assert.ok(ev, 'recorded')
  assert.match(ev!.summary, /it was deleted/)
})

// ------------------------------------------------------------------------------------------------ releases
let rel = ''
let relLink: { link: any; url: string }
test('a release: its documents as they will be, each openable; nothing outside it', async () => {
  rel = (await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Spring launch', releaseType: 'asap' } }])).releases[0].id
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'story', versionId: `versions.${rel}.story`, patch: { set: { title: 'Spring story' } } }])
  await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'newpost', versionId: `versions.${rel}.newpost`, document: { _type: 'post', title: 'Brand new', related: [{ _type: 'reference', _key: 'k', _ref: 'story' }] } }])
  await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'lead2', versionId: `versions.${rel}.lead2`, document: { _type: 'lead', name: 'LEAD-IN-RELEASE' } }])
  relLink = await share({ release: rel, label: 'Launch review' })
  assert.deepEqual([relLink.link.target.kind, relLink.link.target.id, relLink.link.target.title], ['release', rel, 'Spring launch'])
  const list = await open(relLink.url)
  assert.equal(list.status, 200, list.text.slice(0, 300))
  assert.match(list.text, /Release preview/)
  assert.match(list.text, /<h1>Spring launch<\/h1>/)
  assert.match(list.text, /Spring story/)
  assert.match(list.text, /Brand new/)
  assert.match(list.text, /2 documents/)
  assert.doesNotMatch(list.text, /LEAD-IN-RELEASE|lead2/, 'a private type in the release is left out')
  const secret = secretOf(relLink.url)
  const doc = await open(`/preview/${secret}/story`)
  assert.equal(doc.status, 200)
  assert.match(doc.text, /<h1>Spring story<\/h1>/)
  assert.match(doc.text, /Changed in this release/)
  assert.match(doc.text, /All documents of Spring launch/)
  const fresh = await open(`/preview/${secret}/newpost`)
  assert.match(fresh.text, /New in this release/)
  assert.match(fresh.text, new RegExp(`<a href="/preview/${secret}/story">Spring story</a>`), 'a reference to another document of the release links to its page, with its title in the release')
  for (const id of ['other', 'lead2', 'lead1', 'ada', 'fresh', 'nope']) assert.equal((await open(`/preview/${secret}/${id}`)).status, 404, id)
  assert.equal((await call('GET', `${L}?release=${rel}`)).json.links.length, 1)
  assert.equal((await call('GET', `${L}?document=story&release=${rel}`)).status, 400)
})

test('releases can be turned off in the settings: no new links, existing ones stop until it is on again', async () => {
  const off = await call('PATCH', `${L}/settings`, { body: { releases: false } })
  assert.equal(off.status, 200, off.text)
  const r = await call('POST', L, { body: { release: rel } })
  assert.deepEqual([r.status, r.json.error.code], [403, 'preview_releases_disabled'])
  assert.ok(r.json.error.hint)
  assert.equal((await open(relLink.url)).status, 410)
  assert.equal((await open(first.url)).status, 200, 'documents are still shared')
  assert.equal((await call('PATCH', `${L}/settings`, { body: { releases: null } })).json.effective.releases, true)
  assert.equal((await open(relLink.url)).status, 200)
})

test('deleting a release revokes its links', async () => {
  const other = (await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Dropped' } }])).releases[0].id
  const link = await share({ release: other })
  assert.equal((await open(link.url)).status, 200)
  await act([{ actionType: 'sanity.action.release.archive', releaseId: other }])
  assert.equal((await open(link.url)).status, 410, 'an archived release is no preview')
  await act([{ actionType: 'sanity.action.release.delete', releaseId: other }])
  const after = (await call('GET', `${L}/${link.link.id}`)).json.link
  assert.deepEqual([after.status, after.revokedReason], ['revoked', 'target_deleted'])
  assert.equal((await open(link.url)).status, 410)
})

// ------------------------------------------------------------------------------------------------ settings, lists, limits
test('settings: defaults, ranges, a dry run, activity; the maximum holds for new and changed links', async () => {
  const s = (await call('GET', `${L}/settings`)).json
  assert.deepEqual(s.effective, { share: 'editors', defaultExpiryDays: 7, maxExpiryDays: 30, releases: true, retentionDays: 30 })
  assert.deepEqual(s.settings, {})
  assert.deepEqual([s.canManage, s.canCopy], [true, false])
  for (const body of [{ maxExpiryDays: 0 }, { maxExpiryDays: 366 }, { defaultExpiryDays: 1.5 }, { releases: 'yes' }, { retentionDays: 0 }, { nope: 1 }, { defaultExpiryDays: 31 }, { defaultExpiryDays: 10, maxExpiryDays: 5 }]) {
    const r = await call('PATCH', `${L}/settings`, { body })
    assert.deepEqual([r.status, r.json.error.code], [400, 'invalid_preview_link_settings'], JSON.stringify(body))
    assert.ok(r.json.error.hint)
  }
  const dry = await call('PATCH', `${L}/settings`, { body: { maxExpiryDays: 3, dryRun: true } })
  assert.deepEqual([dry.json.dryRun, dry.json.effective.maxExpiryDays, dry.json.effective.defaultExpiryDays], [true, 3, 3])
  assert.equal((await call('GET', `${L}/settings`)).json.effective.maxExpiryDays, 30, 'a dry run saves nothing')
  const set = await call('PATCH', `${L}/settings`, { body: { defaultExpiryDays: 2, maxExpiryDays: 3 } })
  assert.equal(set.status, 200, set.text)
  assert.deepEqual(set.json.settings, { defaultExpiryDays: 2, maxExpiryDays: 3 })
  assert.equal(activityEvents(app, { projectId: pid, action: 'preview_link.settings_updated' }).length >= 1, true)
  const link = await share({ document: 'story' })
  const days = (Date.parse(link.link.expiresAt) - Date.now()) / 86400e3
  assert.ok(days > 1.99 && days < 2.01, 'the new default')
  assert.equal((await call('POST', L, { body: { document: 'story', expiresInDays: 4 } })).status, 400)
  assert.equal((await call('PATCH', `${L}/${first.link.id}`, { body: { expiresInDays: 4 } })).status, 400)
  assert.equal((await open(first.url)).status, 200, 'a link made before keeps its expiry')
  // The project route refuses the key, with the way to change it.
  const viaProject = await call('PATCH', V, { body: { settings: { previewLinks: { maxExpiryDays: 9 } } } })
  assert.equal(viaProject.status, 400)
  assert.match(viaProject.json.error.hint, /preview-links\/settings/)
  assert.equal((await call('PATCH', `${L}/settings`, { body: { defaultExpiryDays: null, maxExpiryDays: null } })).json.effective.maxExpiryDays, 30)
})

test('the list: filters, search, sorting, paging, bulk revoke', async () => {
  const all = (await call('GET', `${L}?pageSize=200`)).json
  assert.ok(all.total >= 8)
  assert.equal(all.canCopy, false)
  assert.equal((await call('GET', `${L}?document=story&pageSize=200`)).json.links.every((l: any) => l.target.id === 'story'), true)
  assert.equal((await call('GET', `${L}?document=drafts.story`)).json.total, (await call('GET', `${L}?document=story`)).json.total)
  assert.ok((await call('GET', `${L}?status=revoked`)).json.links.every((l: any) => l.status === 'revoked'))
  assert.ok((await call('GET', `${L}?status=active,expiring&pageSize=200`)).json.links.every((l: any) => ['active', 'expiring'].includes(l.status)))
  assert.equal((await call('GET', `${L}?status=nope`)).status, 400)
  assert.equal((await call('GET', `${L}?sort=nope`)).status, 400)
  assert.deepEqual((await call('GET', `${L}?q=launch%20review`)).json.links.map((l: any) => l.label), ['Launch review'])
  assert.ok((await call('GET', `${L}?q=spring`)).json.total >= 1, 'the target\'s title')
  const byExpiry = (await call('GET', `${L}?sort=expiresAt&order=asc&pageSize=200`)).json.links.map((l: any) => l.expiresAt)
  assert.deepEqual(byExpiry, [...byExpiry].sort())
  const paged = (await call('GET', `${L}?pageSize=2&page=2`)).json
  assert.deepEqual([paged.links.length, paged.page, paged.pageSize], [2, 2, 2])
  // Bulk revoke.
  const a = await share({ document: 'fresh', label: 'bulk a' }), b = await share({ document: 'fresh', label: 'bulk b' })
  for (const body of [{}, { ids: [] }, { ids: 'x' }, { ids: [1] }]) assert.equal((await call('POST', `${L}/revoke`, { body })).status, 400, JSON.stringify(body))
  const missing = await call('POST', `${L}/revoke`, { body: { ids: [a.link.id, 'plk_nope'] } })
  assert.deepEqual([missing.status, missing.json.error.code], [404, 'preview_link_not_found'])
  assert.equal((await open(a.url)).status, 200, 'nothing was revoked')
  const done = await call('POST', `${L}/revoke`, { body: { ids: [a.link.id, b.link.id] } })
  assert.deepEqual([done.status, done.json.revoked], [200, 2])
  assert.deepEqual([(await open(a.url)).status, (await open(b.url)).status], [410, 410])
})

test('limits: valid links per target; clean-up after the retention', async () => {
  await mutate([{ create: { _id: 'many', _type: 'post', title: 'Many links' } }])
  for (let i = 0; i < PREVIEW_LINK_LIMITS.perTarget; i++) await share({ document: 'many' })
  const r = await call('POST', L, { body: { document: 'many' } })
  assert.deepEqual([r.status, r.json.error.code], [409, 'too_many_preview_links'])
  assert.ok(r.json.error.hint)
  const ids = ((await call('GET', `${L}?document=many&pageSize=200`)).json.links as any[]).map((l) => l.id)
  assert.equal((await call('POST', `${L}/revoke`, { body: { ids } })).status, 200)
  assert.equal((await call('POST', L, { body: { document: 'many' } })).status, 201, 'revoked links do not count')
  // Clean-up: past the retention (30 days) rows are deleted; younger ones stay.
  const svc = previewLinks(app)
  const before = Number((app.admin.db.prepare('SELECT COUNT(*) AS n FROM preview_links').get() as any).n)
  assert.equal(svc.cleanUp(), 0)
  setRow(ids[0], 'revoked_at', new Date(Date.now() - 31 * 86400e3).toISOString())
  setRow(ids[1], 'revoked_at', new Date(Date.now() - 29 * 86400e3).toISOString())
  const old = await share({ document: 'story' })
  setRow(old.link.id, 'expires_at', new Date(Date.now() - 31 * 86400e3).toISOString())
  assert.equal(svc.cleanUp(), 2)
  assert.equal(Number((app.admin.db.prepare('SELECT COUNT(*) AS n FROM preview_links').get() as any).n), before + 1 - 2)
  assert.equal((await call('GET', `${L}/${ids[0]}`)).status, 404)
  assert.equal((await call('GET', `${L}/${ids[1]}`)).status, 200)
  const cleaned = await open(old.url)
  assert.equal(cleaned.status, 404, 'a link that was cleaned up is unknown')
  // A shorter retention applies when it is saved.
  // TES-823: set on Data retention (PATCH …/retention { previewLinks }); the settings route refuses another value.
  assert.equal((await call('PATCH', `${L}/settings`, { body: { retentionDays: 7 } })).status, 400)
  const R = L.replace(/\/preview-links$/, '/retention')
  assert.equal((await call('PATCH', R, { body: { previewLinks: 7 } })).status, 200)
  assert.equal((await call('GET', `${L}/${ids[1]}`)).status, 404)
  assert.equal((await call('PATCH', R, { body: { previewLinks: 30 } })).status, 200)
})

// ------------------------------------------------------------------------------------------------ copy again
test('with SEPARE_SECRET_KEY: the link is stored encrypted and its creator copies it again', async () => {
  process.env.SEPARE_SECRET_KEY = 'test-secret-key-for-preview-links-0123456789'
  const link = await share({ document: 'story', label: 'Copy again' })
  assert.equal(link.shownOnce, false)
  const r = row(link.link.id)
  assert.match(r.token_sealed, /^enc:/)
  assert.ok(!r.token_sealed.includes(secretOf(link.url)))
  const s = (await call('GET', `${L}/settings`)).json
  assert.equal(s.canCopy, true)
  const mine = (await call('GET', `${L}/${link.link.id}`)).json.link
  assert.deepEqual([mine.url, mine.urlState], [link.url, 'available'])
  assert.equal((await open(mine.url)).status, 200)
  // An editor reads every type: they copy it too. A member limited to some types does not, and a link made earlier stays "not stored".
  assert.equal((await call('GET', `${L}/${link.link.id}`, as(editor))).json.link.url, link.url)
  const scoped = (await call('GET', `${L}/${link.link.id}`, as(pagesOnly))).json.link
  assert.deepEqual([scoped.url, scoped.urlState], [null, 'not_yours'])
  const theirs = await share({ document: 'story' }, as(pagesOnly))
  assert.equal((await call('GET', `${L}/${theirs.link.id}`, as(pagesOnly))).json.link.url, theirs.url, 'their own link')
  assert.equal((await call('GET', `${L}/${first.link.id}`)).json.link.urlState, 'not_stored')
  // Without the key the stored link cannot be read: it is as if it was never stored.
  delete process.env.SEPARE_SECRET_KEY
  assert.deepEqual([(await call('GET', `${L}/${link.link.id}`)).json.link.urlState, (await open(link.url)).status], ['not_stored', 200])
})

// ------------------------------------------------------------------------------------------------ agents
test('MCP: the four tools, annotated, with the permission; the settings section', async () => {
  const admin = await h.token(['admin'])
  const tools = (await rpc(admin, 'tools/list')).tools as any[]
  const byName = (n: string) => tools.find((t) => t.name === n)
  for (const n of ['create_preview_link', 'list_preview_links', 'update_preview_link', 'revoke_preview_links']) {
    const t = byName(n)
    assert.ok(t, n)
    assert.ok(t.title && t.description, n)
    assert.equal(typeof t.annotations.readOnlyHint, 'boolean', n)
  }
  assert.equal(byName('list_preview_links').annotations.readOnlyHint, true)
  assert.equal(byName('revoke_preview_links').annotations.destructiveHint, true)
  const made = await tool(admin, 'create_preview_link', { document: 'story', label: 'By an agent', expiresInDays: 3 })
  assert.equal(made.isError, false, JSON.stringify(made.out))
  assert.match(made.out.url, /\/preview\/[A-Za-z0-9_-]{43}$/)
  assert.equal((await open(made.out.url)).status, 200)
  const listed = await tool(admin, 'list_preview_links', { document: 'story', q: 'by an agent' })
  assert.deepEqual(listed.out.links.map((l: any) => l.id), [made.out.link.id])
  assert.equal((await tool(admin, 'list_preview_links', { id: made.out.link.id })).out.link.label, 'By an agent')
  const changed = await tool(admin, 'update_preview_link', { id: made.out.link.id, label: 'Renamed', expiresInDays: 5 })
  assert.equal(changed.out.link.label, 'Renamed')
  const tooLong = await tool(admin, 'update_preview_link', { id: made.out.link.id, expiresInDays: 300 })
  assert.equal(tooLong.isError, true)
  assert.equal(tooLong.out.error.code, 'invalid_preview_link')
  assert.ok(tooLong.out.error.hint)
  const revoked = await tool(admin, 'revoke_preview_links', { ids: [made.out.link.id] })
  assert.equal(revoked.out.revoked, 1)
  assert.equal((await open(made.out.url)).status, 410)
  // Settings through the settings tools.
  const got = await tool(admin, 'get_settings', { section: 'previewLinks' })
  assert.equal(got.isError, false, JSON.stringify(got.out))
  assert.equal(JSON.stringify(got.out).includes('"maxExpiryDays":30'), true)
  const dry = await tool(admin, 'update_settings', { section: 'previewLinks', value: { maxExpiryDays: 14 }, dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.out))
  assert.equal((await call('GET', `${L}/settings`)).json.effective.maxExpiryDays, 30)
  // A credential without preview:share has no such tool.
  const writer = await h.token(['content:read', 'content:write', 'content:publish'])
  const names = (await rpc(writer, 'tools/list')).tools.map((t: any) => t.name)
  assert.ok(!names.includes('create_preview_link') && !names.includes('list_preview_links'))
  const denied = await tool(writer, 'create_preview_link', { document: 'story' })
  assert.equal(denied.isError, true)
})
