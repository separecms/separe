// The Intro widget: a full-width banner at the top of a project or organization dashboard (an eyebrow, a title,
// Markdown text, an image of the media library, up to two buttons). Settings: a title is required, a button's link is a
// Studio path or an https:// address (javascript:, data:, http: and //host are refused with invalid_widget_settings),
// it always takes the whole row. Data: the image resolves through the viewer's own view (a private asset, an image of
// another dataset and a viewer who reads nothing get no image), signed in a private dataset; the organization's intro
// has no image. Not a digest source. Denials: a member cannot place it; anonymous reads nothing.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { Dashboards, projectPlace } from '../src/dashboards/service.ts'
import type { Ctx } from '../src/content/service.ts'

const h = await securityHarness({}, {})
after(() => h.cleanup())
const { app, call, pid } = h
const P = `/v1/dashboards/project/${pid}`
const D = `${P}/definition`
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })
const owner = app.admin.userByEmail('owner@sec.test')!
const ownerAccess = resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner')
const png = async (color: string) => new Uint8Array(await sharp({ create: { width: 64, height: 40, channels: 3, background: color } }).png().toBuffer())
const ctxOf = (dataset: string): Ctx => ({ project: app.project(pid), ds: app.admin.datasets(pid).find((d) => d.name === dataset)!, access: ownerAccess })

assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'internal', visibility: 'private' } })).status, 201)
const cover = (await app.uploadAsset(ctxOf('production'), await png('#2b3fd8'), { kind: 'image', filename: 'cover.png', altText: 'A cobalt cover' })).document as Record<string, any>
const secret = (await app.uploadAsset(ctxOf('production'), await png('#f0b65a'), { kind: 'image', filename: 'secret.png', private: true })).document as Record<string, any>
const internal = (await app.uploadAsset(ctxOf('internal'), await png('#6fcf97'), { kind: 'image', filename: 'internal.png', altText: 'Internal' })).document as Record<string, any>

const intro = (settings: Record<string, unknown>) => ({ sections: [{ key: 'welcome', widgets: [{ key: 'intro', widget: 'intro', width: 12, settings }] }] })
const BASE = { eyebrow: 'Northwind', title: 'Welcome to the Northwind site', body: 'Start with **the posts**.\n\n- [Posts](content/post)', image: cover._id,
  ctas: [{ label: 'Open the posts', url: 'content/post' }, { label: 'Our website', url: 'https://example.com' }] }

test('the catalogue offers Intro on both dashboards: full width, not on the default, described for agents', async () => {
  const r = await call('GET', `${P}/catalog`)
  const w = r.json.widgets.find((x: any) => x.id === 'intro')
  assert.ok(w, 'intro in the project catalogue')
  assert.deepEqual([w.width, w.inDefault, w.repeatable], [12, false, false])
  assert.deepEqual(w.settingsSchema.required, ['title'])
  assert.equal(w.settingsSchema.properties.image['x-widget'], 'image')
  assert.match(w.description, /banner/)
  const oid = app.admin.project(pid)!.organizationId!
  const o = await call('GET', `/v1/dashboards/organization/${oid}/catalog`)
  const ow = o.json.widgets.find((x: any) => x.id === 'intro')
  assert.ok(ow, 'intro in the organization catalogue')
  assert.equal(ow.settingsSchema.properties.image, undefined, 'no image on the organization dashboard')
  // Not on the built-in dashboards.
  assert.ok(!(await call('GET', P)).json.widgets.some((x: any) => x.id === 'intro'))
})

test('settings: a title is required; a link is a Studio path or https://; javascript:, data:, http: and //host are refused', async () => {
  const saved = await call('PUT', D, { body: intro(BASE) })
  assert.equal(saved.status, 200, saved.text)
  const missing = await call('PUT', D, { body: intro({ body: 'No title' }) })
  assert.deepEqual([missing.status, missing.json.error.code], [400, 'invalid_widget_settings'])
  assert.match(missing.json.error.message, /title/)
  assert.ok(missing.json.error.hint)
  assert.equal((await call('PUT', D, { body: intro({ title: '   ' }) })).json.error.code, 'invalid_widget_settings')
  for (const url of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'http://example.com', '//evil.example', 'vbscript:x', 'mailto:a@b.c']) {
    const r = await call('PUT', D, { body: intro({ title: 'Hi', ctas: [{ label: 'Go', url }] }) })
    assert.deepEqual([r.status, r.json.error.code], [400, 'invalid_widget_settings'], url)
    assert.match(r.json.error.message, /ctas\[0\]\.url/, url)
    assert.ok(r.json.error.hint, url)
  }
  const three = await call('PUT', D, { body: intro({ title: 'Hi', ctas: [1, 2, 3].map((i) => ({ label: `B${i}`, url: 'media' })) }) })
  assert.equal(three.json.error.code, 'invalid_widget_settings', 'at most two buttons')
  assert.equal((await call('PUT', D, { body: intro({ title: 'Hi', image: 'https://example.com/x.png' }) })).json.error.code, 'invalid_widget_settings', 'an image is an asset id')
  assert.equal((await call('PUT', D, { body: intro({ title: 'Hi', layout: 'image-top' }) })).json.error.code, 'invalid_widget_settings')
  // A narrower width is widened to the whole row.
  const narrow = await call('PUT', D, { body: { sections: [{ widgets: [{ widget: 'intro', width: 6, settings: { title: 'Hi' } }] }] } })
  assert.equal(narrow.status, 200, narrow.text)
  assert.equal(narrow.json.definition.sections[0].widgets[0].width, 12)
  // The same checks on a deploy from code (separe schema deploy).
  const svc = new Dashboards(app)
  const place = { ...projectPlace(app, ownerAccess), project: app.project(pid) }
  assert.equal(svc.deploy(place, intro({ title: 'Hi', ctas: [{ label: 'Go', url: 'javascript:x' }] }), { dryRun: true, takeover: true }).code, 'invalid_widget_settings')
  assert.equal((await call('PUT', D, { body: intro(BASE) })).status, 200)
})

test('data: the image as the viewer may see it, the buttons with which is primary and which opens outside', async () => {
  // The Studio reads a placed widget's data with its settings (get_widget_data { settings }).
  const placed = `${P}/widgets/intro/data?settings=${encodeURIComponent(JSON.stringify(BASE))}`
  const r = await call('GET', placed)
  assert.equal(r.status, 200, r.text)
  const d = r.json.data
  assert.deepEqual([d.eyebrow, d.title, d.layout, d.tone], ['Northwind', 'Welcome to the Northwind site', 'image-right', 'default'])
  assert.match(d.body, /\*\*the posts\*\*/)
  assert.deepEqual([d.image.id, d.image.alt, d.image.width, d.image.height], [cover._id, 'A cobalt cover', 64, 40])
  assert.equal(d.image.url, cover.url)
  assert.deepEqual(d.ctas, [{ label: 'Open the posts', url: 'content/post', primary: true, external: false }, { label: 'Our website', url: 'https://example.com', primary: false, external: true }])
  // An editor sees the same intro.
  const editor = await h.member('editor@intro.test', 'editor')
  assert.equal((await call('GET', placed, as(editor))).json.data.image.id, cover._id)
  // Layout none: no image, whatever is set.
  assert.equal((await call('GET', `${P}/widgets/intro/data?settings=${encodeURIComponent(JSON.stringify({ ...BASE, layout: 'none' }))}`)).json.data.image, null)
  // Anonymous reads nothing.
  assert.equal((await call('GET', placed, { anonymous: true })).status, 401)
})

test('a private image, an image of another dataset and a viewer who cannot read the asset: no image (the intro still shows)', async () => {
  const get = (image: string, query = '') => call('GET', `${P}/widgets/intro/data?settings=${encodeURIComponent(JSON.stringify({ ...BASE, image }))}${query}`)
  const read = async (image: string, query = '') => (await get(image, query)).json.data
  // A private asset (private-image-…: a form upload, a file of a private document) is never the intro image: its id
  // does not fit the setting, on a save and on a read.
  assert.match(secret._id, /^private-image-/)
  assert.equal((await get(secret._id)).json.error.code, 'invalid_widget_settings')
  assert.equal((await call('PUT', D, { body: intro({ ...BASE, image: secret._id }) })).json.error.code, 'invalid_widget_settings')
  assert.equal((await read(cover._id.replace(/^image-[a-f0-9]+/, `image-${'0'.repeat(40)}`))).image, null, 'an image that is not there')
  const elsewhere = await read(internal._id)
  assert.equal(elsewhere.image, null, 'the image of another dataset is not in this dataset\'s view')
  assert.equal(elsewhere.title, BASE.title)
  // In the private dataset the address is signed for the viewer.
  const signed = await read(internal._id, '&dataset=internal')
  assert.equal(signed.image.id, internal._id)
  assert.match(signed.image.url, /[?&]exp=\d+&sig=/)
  // A credential limited to production cannot open the private dataset's dashboard at all.
  const narrow = await h.token(['content:read'], { datasets: ['production'] })
  assert.equal((await call('GET', `${P}/widgets/intro/data?dataset=internal`, { token: narrow })).status, 403)
  // A viewer whose view holds nothing of the private dataset (no read permission there): the intro without its image.
  const svc = new Dashboards(app)
  const anon = resolveAccess({ kind: 'anonymous' }, pid, () => undefined)
  const internalDs = app.admin.datasets(pid).find((d) => d.name === 'internal')!
  const r = await svc.data({ scope: 'project', id: pid, principal: anon.principal, person: null, superadmin: false, project: app.project(pid), projectAccess: anon, dataset: internalDs }, 'intro', { ...BASE, image: internal._id })
  const data = r.data as { image: unknown; title: string }
  assert.deepEqual([data.image, data.title], [null, BASE.title])
})

test('the organization intro: no image, Studio paths and https:// buttons; a member cannot arrange it', async () => {
  const oid = app.admin.project(pid)!.organizationId!
  const O = `/v1/dashboards/organization/${oid}`
  const body = { sections: [{ key: 'welcome', widgets: [{ key: 'intro', widget: 'intro', width: 12, settings: { title: 'The Demo organization', tone: 'brand', ctas: [{ label: 'Open the project', url: `/p/${pid}/production` }] } }] }] }
  const r = await call('PUT', `${O}/definition`, { body })
  assert.equal(r.status, 200, r.text)
  assert.equal((await call('PUT', `${O}/definition`, { body: { sections: [{ widgets: [{ widget: 'intro', width: 12, settings: { title: 'x', image: cover._id } }] }] } })).json.error.code, 'invalid_widget_settings', 'no image setting here')
  assert.equal((await call('PUT', `${O}/definition`, { body: { sections: [{ widgets: [{ widget: 'intro', width: 12, settings: { title: 'x', ctas: [{ label: 'x', url: 'javascript:x' }] } }] }] } })).json.error.code, 'invalid_widget_settings')
  const d = await call('GET', `${O}/widgets/intro/data?settings=${encodeURIComponent(JSON.stringify(body.sections[0].widgets[0].settings))}`)
  assert.equal(d.status, 200, d.text)
  assert.deepEqual([d.json.data.tone, d.json.data.image, d.json.data.layout, d.json.data.ctas[0].url], ['brand', null, 'none', `/p/${pid}/production`])
  const member = await h.member('member@intro.test', 'viewer')
  app.identity.orgs.setMember(oid, member.user.id, 'member')
  assert.equal((await call('PUT', `${O}/definition`, { body, ...as(member) })).status, 403)
  assert.equal((await call('PUT', D, { body: intro(BASE), ...as(member) })).status, 403, 'a project viewer cannot place it on the project dashboard')
})

test('not a digest source: an introduction is not news', async () => {
  const svc = new Dashboards(app)
  assert.equal(svc.known('project').find((d) => d.id === 'intro')!.digest, undefined)
  assert.equal(svc.known('organization').find((d) => d.id === 'intro')!.digest, undefined)
})
