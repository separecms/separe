// WS-L, 0.17: the ACF converter emits Sanity-style types (mapping table, locations, tabs/accordions, conditional logic,
// clones, report) and is CLI only (`separe schema import-acf --out schema.ts`),
// plus plugin-contributed field types through the plugin runtime and the SDK helpers.
import '../src/cli/local-server.ts' // AA: commands without --url run the server in-process (sdk/cli/local-backend.ts)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importAcf, ACF_TYPE_MAP } from '../src/schema/acf.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { schemaCli } from '../sdk/cli/schema.ts'
import { getFieldType, listFieldTypes } from '../src/schema/fields/index.ts'
import { defineField, defineFieldType, definePlugin } from '../sdk/schema.js'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'

const fixture = new URL('./fixtures/acf/acf-export.json', import.meta.url)
const acf = JSON.parse(readFileSync(fixture, 'utf8'))

test('ACF: the realistic export converts to a valid schema', () => {
  const { schema, report } = importAcf(acf)
  assert.deepEqual(checkSchema(schema), [])
  assert.deepEqual(report.types.map((t) => `${t.name}:${t.kind}${t.singleton ? ':singleton' : ''}`), ['event:document', 'page:document', 'siteSettings:document:singleton', 'eventTopic:document', 'seoFields:object'])
  assert.deepEqual(schema.types.find((t) => t.name === 'eventTopic')!.taxonomy, { hierarchical: true })
  assert.equal(report.groups, 5)
  assert.equal(report.mapped.repeater.count, 3)
  assert.equal(report.mapped.checkbox.to, 'array of strings (list)')
  // Only Sanity's types (and the value types) come out: no sugar.
  const used = new Set<string>()
  const walk = (fields: any[] = []) => { for (const f of fields) { used.add(f.type); walk(f.fields); for (const m of f.of ?? []) { used.add(m.type); walk(m.fields) } } }
  for (const t of schema.types) walk(t.fields)
  for (const t of used) assert.ok(getFieldType(t) || schema.types.some((x) => x.name === t), t)
  for (const gone of ['select', 'repeater', 'flexible', 'relationship', 'richText', 'clone', 'terms']) assert.ok(!used.has(gone), gone)
  for (const to of Object.values(ACF_TYPE_MAP)) assert.ok(typeof to === 'string' && to.length > 0)
})

test('ACF: field details, tabs → groups, accordions → fieldsets, conditional logic → hidden conditions', () => {
  const { schema } = importAcf(acf)
  const type = (n: string) => schema.types.find((t) => t.name === n)!
  const field = (t: string, n: string) => type(t).fields.find((f) => f.name === n) as any
  assert.deepEqual(type('event').groups, [{ name: 'details', title: 'Details', default: true }, { name: 'venue', title: 'Venue' }])
  assert.equal(field('event', 'location').group, 'venue')
  assert.deepEqual(field('event', 'subtitle'), { name: 'subtitle', type: 'string', title: 'Subtitle', description: 'Shown under the title', width: '1/2', placeholder: 'A night of jazz', validation: [{ max: 120 }], group: 'details' })
  assert.deepEqual(field('event', 'waiting_list').hidden, { field: 'sold_out', op: '!=', value: true }) // ACF shows it when sold out: hidden while not
  // Checkboxes: Sanity's array of strings with options.list.
  assert.equal(field('event', 'audience').type, 'array')
  assert.deepEqual(field('event', 'audience').of, [{ type: 'string' }])
  assert.ok(Array.isArray(field('event', 'audience').options.list))
  // A repeater: an array of one named object.
  const speakers = field('event', 'speakers')
  assert.equal(speakers.type, 'array')
  assert.equal(speakers.of[0].name, 'speakersItem')
  assert.equal(speakers.of[0].fields.find((f: any) => f.name === 'role').type, 'string')
  assert.deepEqual(field('event', 'related_events').of, [{ type: 'reference', to: [{ type: 'event' }] }])
  assert.deepEqual(field('event', 'organizer').options.roles, ['editor', 'administrator'])
  assert.equal(field('event', 'topics').type === 'array' ? field('event', 'topics').of[0].to[0].type : field('event', 'topics').to[0].type, 'eventTopic')
  // A gallery: the built-in gallery type (0.30); its accept moves to the field's options.
  assert.equal(field('event', 'venue_photos').type, 'gallery')
  assert.deepEqual(field('event', 'venue_photos').options.accept, 'image/jpeg,image/png,image/webp')
  assert.deepEqual(field('event', 'capacity').options, { min: 0, max: 100, step: 5, append: '%' })
  assert.equal(field('event', 'doors_open').type, 'time')
  // TES-232/233: display formats become Studio patterns; max_size (MB) becomes options.maxSize (bytes).
  assert.equal(field('event', 'event_date').options.displayFormat, 'dd/MM/yyyy')
  assert.equal(speakers.of[0].fields.find((f: any) => f.name === 'photo').options.maxSize, 2 * 1048576)
  // Flexible content: an array of named objects (a page builder); a WYSIWYG: an array of blocks.
  const sections = field('page', 'sections')
  assert.deepEqual(sections.of.map((l: any) => [l.type, l.name]), [['object', 'hero'], ['object', 'textBlock'], ['object', 'faq']])
  assert.equal(sections.of[1].fields[0].type, 'array')
  assert.equal(sections.of[1].fields[0].of[0].type, 'block')
  // A clone: a field of the reusable object type.
  assert.deepEqual(field('page', 'seo'), { name: 'seo', type: 'seoFields', title: 'SEO' })
  assert.deepEqual(type('siteSettings').fieldsets, [{ name: 'contact', title: 'Contact', collapsible: true }, { name: 'social', title: 'Social', collapsible: true, collapsed: true }])
  assert.equal(field('siteSettings', 'address').fieldset, 'contact')
  assert.equal(field('siteSettings', 'note').description, 'Changes here affect every page.')
  assert.equal(field('siteSettings', 'social_links').of[0].fields[0].options.layout, 'radio')
})

test('ACF: the report lists what has no equivalent instead of dropping it silently', () => {
  const { report } = importAcf(acf)
  const notes = report.unsupported.map((u) => `${u.path} · ${u.setting}`)
  for (const want of ['speakers › photo · min_width', 'icon · type', 'page_template == templates/landing.php', 'admin_password · type', 'topics · save_terms', 'seo · display', 'layout "Hero" · min/max']) {
    assert.ok(notes.some((n) => n.includes(want)), `${want}\n${notes.join('\n')}`)
  }
  // Several groups on one type become fieldsets; name clashes are renamed and reported.
  const twice = importAcf([
    { key: 'g1', title: 'Main', fields: [{ key: 'f1', name: 'title', type: 'text' }], location: [[{ param: 'post_type', operator: '==', value: 'post' }]] },
    { key: 'g2', title: 'Extra', fields: [{ key: 'f2', name: 'title', type: 'text' }, { key: 'f3', name: '2nd', type: 'text' }], location: [[{ param: 'post_type', operator: '==', value: 'post' }]] },
  ])
  const post = twice.schema.types[0]
  assert.deepEqual(post.fieldsets!.map((f) => f.name), ['main', 'extra'])
  assert.deepEqual(post.fields.map((f) => `${f.name}@${f.fieldset}`), ['title@main', 'title2@extra', 'f2nd@extra'])
  assert.deepEqual(twice.report.renamed.map((r) => `${r.from}→${r.to}`), ['2nd→f2nd', 'title→title2'])
  assert.deepEqual(checkSchema(twice.schema), [])
})

test('CLI: separe schema import-acf writes defineType code (or JSON) and prints the report', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-acf-'))
  try {
    const ts = join(dir, 'schema.ts')
    assert.equal(await schemaCli(['schema', 'import-acf', fixture.pathname, '--out', ts], () => {}).finally(() => {}), 0)
    assert.match(readFileSync(ts, 'utf8'), /import \{ defineField, defineSchema, defineType \} from 'separe\/schema'/)
    const out = join(dir, 'schema.json')
    let printed = ''
    const err = process.stderr.write
    let stderr = ''
    process.stderr.write = ((s: string) => { stderr += s; return true }) as typeof process.stderr.write
    let code: number
    try { code = await schemaCli(['schema', 'import-acf', fixture.pathname, '--out', out], (s) => { printed += s }) } finally { process.stderr.write = err }
    assert.equal(code, 0, stderr)
    assert.equal(printed, '')
    assert.match(stderr, /5 field group\(s\), 48 field\(s\)/)
    assert.match(stderr, /flexible_content\s+→ array of named objects ×1/)
    assert.match(stderr, /icon_picker/)
    assert.equal(JSON.parse(readFileSync(out, 'utf8')).types.length, 5)
    let json = ''
    assert.equal(await schemaCli(['schema', 'import-acf', fixture.pathname, '--json'], (s) => { json += s }), 0)
    assert.equal(JSON.parse(json).report.groups, 5)
    process.stderr.write = (() => true) as typeof process.stderr.write
    try { assert.equal(await schemaCli(['schema', 'import-acf'], () => {}), 1) } finally { process.stderr.write = err }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('plugins contribute field types (fieldTypes) through the SDK helpers and the runtime', async () => {
  const stars = defineFieldType({
    name: 'stars', title: 'Stars', description: '1–5', category: 'choice', primitive: 'number',
    validate: (v: unknown) => (typeof v === 'number' && v >= 1 && v <= 5 ? [] : [{ code: 'invalid_stars', stop: true }]),
    tsType: () => '1 | 2 | 3 | 4 | 5', agentHint: () => 'a number 1–5',
  })
  assert.throws(() => defineFieldType({ name: 'x' } as never), /title and description/)
  assert.deepEqual(defineField({ name: 'rating', type: 'stars' }), { name: 'rating', type: 'stars' })
  const dir = mkdtempSync(join(tmpdir(), 'separe-ftp-'))
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
  try {
    await app.plugins.register([definePlugin({ name: 'star-rating', version: '1.0.0', fieldTypes: [stars], schemaTypes: [{ name: 'review', type: 'document', fields: [{ name: 'rating', type: 'stars' }] }] })])
    assert.deepEqual(app.plugins.loadErrors, [])
    assert.equal(getFieldType('stars')?.plugin, 'star-rating')
    // A plugin may not take a core name.
    await app.plugins.register([definePlugin({ name: 'bad-types', version: '1.0.0', fieldTypes: [{ ...stars, name: 'string' }] })])
    assert.match((app.plugins.loadErrors as { message: string }[])[0].message, /bad-types: invalid fieldTypes: .*already registered/)
    assert.ok(listFieldTypes().some((t) => t.name === 'string' && !t.plugin))
  } finally {
    await app.plugins.dispose()
    const { unregisterPluginFieldTypes } = await import('../src/schema/fields/index.ts')
    unregisterPluginFieldTypes('star-rating')
    rmSync(dir, { recursive: true, force: true })
  }
})
