// 2026-11-17 (owner: "designed for non-humans"): human-friendly plugin settings screens. The manifest's `about`, page
// `preview` and `empty`, the options' presentation hints (checkFieldHints), the preview route of project pages (unsaved
// values, secrets never travel, raster images only) with its permission denials, and every bundled plugin's orientation
// and guide. TES-517 (C12): instance pages hold keys and providers only, so they have no preview.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { definePlugin } from '../sdk/schema.js'
import { checkAbout, checkFieldHints, checkSettings } from '../src/plugins/settings.ts'
import { checkManifest } from '../src/plugins/manifest.ts'
import { headingsOf } from '../src/server/routes/docs.ts'
import type { FieldDef } from '../src/schema/types.ts'

const OPTIONS = [
  { name: 'speed', type: 'number', title: 'Speed', initialValue: 200, validation: { min: 50, max: 1000 }, options: { unit: 'wpm', slider: true } },
  { name: 'label', type: 'string', title: 'Label' },
  { name: 'apiKey', type: 'string', title: 'API key', options: { secret: true } },
  { name: 'limit', type: 'number', title: 'Limit', initialValue: 5 },
  { name: 'tagline', type: 'string', title: 'Tagline' },
] as FieldDef[]
const SETTINGS = [
  { id: 'general', title: 'General', scope: 'instance', fields: ['apiKey'] },
  { id: 'limits', title: 'Limits', scope: 'instance', fields: ['limit'] },
  { id: 'general', title: 'General', scope: 'project', fields: ['speed', 'label'], preview: { title: 'Sample', aspect: '1200/630' } },
  { id: 'brand', title: 'Brand', scope: 'project', fields: ['tagline'], preview: true, empty: { fields: ['tagline'], title: 'No brand yet' } },
]
const manifest = {
  manifestVersion: 1, name: 'probe-ux', version: '1.0.0', title: 'Probe UX', description: 'Exercises friendly settings.', icon: 'Radar',
  compatibility: { separe: '>=0.1.0 <99.0.0', pluginApi: 2 }, extensionPoints: ['options'], instanceOnlyOptions: ['apiKey', 'limit'], settings: SETTINGS,
  about: { summary: 'Probes the screens.', results: ['Nowhere'], instance: 'The key.', project: 'Speed and brand.', guide: 'guides/seo' },
}
// The preview answers what it was given as an "image" (JSON in a PNG's clothes), an SVG on request, or throws.
const probe = definePlugin({
  name: 'probe-ux', version: '1.0.0', manifest, options: OPTIONS,
  settingsPreview: ({ scope, page, options, ctx }: any) => {
    if (options.label === 'svg') return { contentType: 'image/svg+xml', body: new TextEncoder().encode('<svg/>') }
    if (options.label === 'boom') throw new Error('kaput')
    return { contentType: 'image/png', body: new TextEncoder().encode(JSON.stringify({ scope, page, options, project: ctx?.project?.id ?? null })) }
  },
} as never)

const h = await securityHarness({}, { plugins: [{ use: probe, options: { apiKey: 'sk-instance-secret-1234' } }] })
const { call, pid } = h
after(() => h.cleanup())

test('page previews, empty states, field hints and about are validated', () => {
  const errs = (s: unknown) => checkSettings(s, OPTIONS, ['apiKey', 'limit']).errors.join(' | ')
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['speed'], preview: 'yes' }]), /preview must be true or/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['speed'], preview: { aspect: 'wide' } }]), /preview.aspect must be/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', component: 'x', preview: true }]), /a component page draws its own preview/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['speed'], empty: { fields: ['label'], title: 'Nothing' } }]), /empty.fields must be options on this page/)
  assert.match(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['speed'], empty: { title: 'Nothing' } }]), /empty must be/)
  assert.equal(errs([{ id: 'a', title: 'A', scope: 'project', fields: ['speed'], preview: { title: 'Card', aspect: '1200/630' }, empty: { fields: ['speed'], title: 'Nothing yet' } }]), '')
  // TES-958: a page of one part, or of several; every name is a part of the plugin.
  const part = (p: unknown) => checkSettings([{ id: 'a', title: 'A', scope: 'project', fields: ['speed'], part: p }], OPTIONS, ['apiKey', 'limit'], ['x', 'y']).errors.join(' | ')
  for (const ok of ['x', ['x', 'y']]) assert.equal(part(ok), '')
  for (const bad of ['z', ['x', 'z'], [], 3]) assert.match(part(bad), /part must be one of the plugin's parts, or a list of them/)
  const hints = checkFieldHints([
    { name: 'a', type: 'string', options: { unit: 3, advanced: 'yes', widget: 'colour', layout: 'tiles' } },
    { name: 'b', type: 'string', options: { slider: true, suggestions: [{ value: 'x', preview: '../../secret.png' }, { value: 'y', preview: 'javascript:alert(1)' }] } },
    { name: 'c', type: 'number', options: { widget: 'documentTypes', docsAnchor: 'Not An Anchor' } },
  ] as FieldDef[]).join(' | ')
  for (const m of [/options.unit must be a string/, /options.advanced must be true or false/, /options.widget must be one of/, /options.layout "tiles"/, /options.slider is for number options/,
    /suggestions\[0\].preview must be a path/, /suggestions\[1\].preview must be a path/, /widget "documentTypes" is for arrays of strings/, /docsAnchor must be a heading anchor/]) assert.match(hints, m)
  assert.deepEqual(checkFieldHints([{ name: 'ok', type: 'number', options: { unit: 'px', slider: true, step: 10, recommended: 580, example: '600', details: 'Why.', effect: 'Over {value}.', docsAnchor: 'title-length', advanced: false } }] as FieldDef[]), [])
  assert.deepEqual(checkAbout(manifest.about).errors, [])
  assert.match(checkAbout({ results: 'Here', guide: '../etc/passwd' }).errors.join(), /about.results must be a list[\s\S]*about.guide must be the path/)
  assert.match(checkManifest({ ...manifest, about: 'nope' }, { name: 'probe-ux', version: '1.0.0', options: OPTIONS }).errors.join(), /about must be an object/)
  assert.deepEqual(checkManifest(manifest, { name: 'probe-ux', version: '1.0.0', options: OPTIONS }).errors, [])
})

test('every bundled plugin orients people: about with a guide that exists, hints without warnings, anchors and pictures that exist', async () => {
  const dir = join(process.cwd(), 'plugins')
  const names = readdirSync(dir).filter((n) => existsSync(join(dir, n, 'manifest.json')))
  assert.ok(names.length >= 4, names.join(', '))
  for (const name of names) {
    const m = JSON.parse(readFileSync(join(dir, name, 'manifest.json'), 'utf8'))
    const def = (await import(join(dir, name, 'index.js'))).default
    const options = (def.options ?? m.options ?? []) as FieldDef[]
    if (!options.length) continue
    assert.ok(m.about?.summary && m.about?.guide && m.about?.results?.length && m.about?.project, `${name}: about { summary, results, project, guide }`)
    // TES-517 (C12): about.instance says what Admin sets, so it is there exactly when the plugin has instance-only options.
    const instancePages = (m.settings ?? []).some((p: any) => p.scope === 'instance')
    assert.equal(!!m.about.instance, instancePages, `${name}: about.instance ${instancePages ? 'names the server-wide keys' : 'is left out (no instance-only options)'}`)
    // The page of a part links to the part's guide (TES-892), the others to the plugin's.
    const anchors = (guide: string) => {
      const file = join(process.cwd(), 'docs', `${guide}.md`)
      assert.ok(existsSync(file), `${name}: docs/${guide}.md exists`)
      return new Set(headingsOf(readFileSync(file, 'utf8')).map((x) => x.anchor))
    }
    anchors(m.about.guide)
    const pageOf = (field: string) => (m.settings ?? []).find((p: any) => JSON.stringify(p.sections ?? p.fields ?? []).includes(`"${field}"`))
    const guideOf = (field: string): string => (m.parts ?? []).find((p: any) => p.name === pageOf(field)?.part)?.guide ?? m.about.guide
    assert.deepEqual(checkFieldHints(options), [], name)
    for (const f of options) {
      const a = (f.options as { docsAnchor?: string } | undefined)?.docsAnchor
      if (a) assert.ok(anchors(guideOf(f.name)).has(a), `${name}: options.${f.name}.docsAnchor "${a}" is a heading of docs/${guideOf(f.name)}.md`)
      for (const c of [...((f.options as any)?.list ?? []), ...((f.options as any)?.suggestions ?? [])]) {
        if (typeof c?.preview === 'string' && !/^(https:|data:)/.test(c.preview)) assert.ok(existsSync(join(dir, name, 'studio', c.preview)), `${name}: studio/${c.preview} exists`)
      }
    }
  }
})

test('the settings API carries about, previews and empty states; previews draw the unsaved values and never see secrets', async () => {
  const inst = await call('GET', '/v1/instance/plugins/probe-ux/settings/general')
  assert.equal(inst.status, 200, inst.text)
  assert.equal(inst.json.page.preview, null)
  assert.equal(inst.json.plugin.about.summary, 'Probes the screens.')
  assert.equal(inst.json.plugin.description, 'Exercises friendly settings.')
  const listed = (await call('GET', '/v1/instance/plugin-settings')).json.plugins.find((p: any) => p.name === 'probe-ux')
  assert.equal(listed.about.guide, 'guides/seo')
  // TES-885: each page names its settings, for the search in the Studio: names and titles, never a value.
  assert.deepEqual(listed.pages.flatMap((x: any) => x.fields).map((f: any) => Object.keys(f).sort().join()), listed.pages.flatMap((x: any) => x.fields).map(() => 'name,title'))
  assert.ok(listed.pages.some((x: any) => x.fields.some((f: any) => f.name === 'apiKey')))
  const own = (await call('GET', `/v1/projects/${pid}/plugin-settings`)).json.plugins.find((p: any) => p.name === 'probe-ux')
  assert.ok(own.pages.length && own.pages.every((x: any) => x.fields.every((f: any) => f.name !== 'apiKey')), 'a project does not learn about the server-wide settings')
  const brand = await call('GET', `/v1/projects/${pid}/plugins/probe-ux/settings/brand`)
  assert.deepEqual(brand.json.page.preview, {}, 'preview: true is an empty spec')
  assert.deepEqual(brand.json.page.empty, { fields: ['tagline'], title: 'No brand yet' })
  const general = await call('GET', `/v1/projects/${pid}/plugins/probe-ux/settings/general`)
  assert.deepEqual(general.json.page.preview, { title: 'Sample', aspect: '1200/630' })
  // The unsaved value over the options in effect, in the project's context; secrets never travel; keys of other pages
  // are refused.
  const p = await call('POST', `/v1/projects/${pid}/plugins/probe-ux/settings/general/preview`, { body: { values: { speed: 333 } } })
  assert.equal(p.status, 200, p.text)
  assert.equal(p.headers.get('content-type'), 'image/png')
  assert.match(p.headers.get('content-security-policy') ?? '', /sandbox/)
  assert.equal(p.headers.get('cache-control'), 'private, no-store')
  const drawn = JSON.parse(p.text)
  assert.deepEqual([drawn.scope, drawn.page, drawn.options.speed, drawn.project], ['project', 'general', 333, pid])
  assert.ok(!('apiKey' in drawn.options) && !p.text.includes('sk-'), 'secrets never reach the preview')
  assert.equal((await call('POST', `/v1/projects/${pid}/plugins/probe-ux/settings/general/preview`, { body: { values: { tagline: 'x' } } })).json.error.code, 'invalid_options')
  const pp = await call('POST', `/v1/projects/${pid}/plugins/probe-ux/settings/brand/preview`, { body: { values: { tagline: 'Fresh' } } })
  assert.equal(pp.status, 200, pp.text)
  assert.deepEqual([JSON.parse(pp.text).project, JSON.parse(pp.text).options.tagline], [pid, 'Fresh'])
  // An instance page has no preview (the route is gone); a plugin answering SVG (could run script) or failing.
  assert.equal((await call('POST', '/v1/instance/plugins/probe-ux/settings/general/preview', { body: { values: {} } })).status, 404)
  assert.equal((await call('POST', `/v1/projects/${pid}/plugins/probe-ux/settings/general/preview`, { body: { values: { label: 'svg' } } })).json.error.code, 'plugin_settings_preview_invalid')
  const boom = await call('POST', `/v1/projects/${pid}/plugins/probe-ux/settings/general/preview`, { body: { values: { label: 'boom' } } })
  assert.equal(boom.status, 500)
  assert.equal(boom.json.error.code, 'plugin_error')
  // Off in the project: 409.
  await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'probe-ux': false } } })
  assert.equal((await call('POST', `/v1/projects/${pid}/plugins/probe-ux/settings/brand/preview`, { body: { values: {} } })).json.error.code, 'plugin_not_active')
  await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'probe-ux': true } } })
})

test('settings previews: project pages for readers of the project; anonymous callers are refused', async () => {
  const reader = await h.token(['content:read'])
  assert.equal((await call('POST', `/v1/projects/${pid}/plugins/probe-ux/settings/brand/preview`, { token: reader, body: { values: {} } })).status, 200)
  // Every token permission but write-only ones implies content:read, so anonymous callers are the denial here.
  for (const opts of [{ anonymous: true }]) {
    const r = await call('POST', `/v1/projects/${pid}/plugins/probe-ux/settings/brand/preview`, { ...opts, body: { values: {} } })
    assert.ok(r.status === 401 || r.status === 403, `project preview ${JSON.stringify(Object.keys(opts))}: ${r.status}`)
  }
})
