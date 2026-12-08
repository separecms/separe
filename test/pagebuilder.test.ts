// WS-G modular page builder (an array of named objects): member previews/presets, variants as ordinary fields (0.17),
// visibility keys, separe::visible(), seed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { AdminStore } from '../src/store/sqlite/admin-store.ts'
import { SqliteContentStore } from '../src/store/sqlite/content-store.ts'
import { SchemaService } from '../src/schema/service.ts'
import { ContentService, type Ctx } from '../src/content/service.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaDigest, llmsTxt } from '../src/schema/digest.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { visibilityState, isPageBuilderArray } from '../src/schema/pagebuilder.ts'
import { runQuery, viewFromDocs, type Doc } from '../src/query/index.ts'
import type { SchemaDefinition, TypeDef } from '../src/schema/types.ts'
import { createHttpApp } from '../src/server/http.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const PAGE: TypeDef = {
  name: 'page', type: 'document', fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'sections', type: 'array', of: [
      { type: 'object', name: 'hero', title: 'Hero',
        preview: { image: '/images/p/production/abc-1600x1000.png', description: 'Big opening banner', category: 'Heroes' },
        presets: [{ title: 'Product launch', value: { heading: 'Meet the new thing', variant: 'split' } }],
        fields: [
          // 0.17: a layout variant is an ordinary string field with a list (items may carry a preview image).
          { name: 'variant', type: 'string', initialValue: 'centered', options: { layout: 'radio', list: [
            { value: 'centered', title: 'Centered', description: 'Text centred over a soft background' },
            { value: 'split', title: 'Split', image: 'https://cdn.example.com/split.png', description: 'Text left, image right' },
          ] } },
          { name: 'heading', type: 'string', validation: { required: true } },
          { name: 'image', type: 'image' },
        ] },
      { type: 'callout' },
      { type: 'object', name: 'plain', fields: [{ name: 'text', type: 'text', validation: { required: true } }] },
    ] },
    { name: 'links', type: 'array', of: [{ type: 'object', name: 'link', fields: [{ name: 'label', type: 'string', validation: { required: true } }] }] },
  ],
}
const CALLOUT: TypeDef = { name: 'callout', type: 'object', fields: [{ name: 'text', type: 'string', validation: { required: true } }] }
const SCHEMA: SchemaDefinition = { types: [PAGE, CALLOUT] }

function setup(schema: SchemaDefinition = SCHEMA) {
  const db = openDatabase(':memory:')
  const admin = new AdminStore(db)
  const user = admin.createUser({ email: 'a@b.c', passwordHash: 'x', isInstanceAdmin: true })
  const project = admin.createProject({ name: 'Test', ownerId: user.id, settings: {} })
  const schemas = new SchemaService(admin)
  const content = new ContentService(new SqliteContentStore(db), admin, schemas)
  schemas.save(project.id, schema, { via: 'code', author: user.id })
  const ds = admin.dataset(project.id, 'production')!
  const ctx: Ctx = { project: admin.project(project.id)!, ds, access: resolveAccess({ kind: 'user', user }, project.id, () => 'owner') }
  return { content, ctx, schemas, project, user }
}

const withPage = (patch: (t: TypeDef) => void): SchemaDefinition => {
  const def = structuredClone(SCHEMA)
  patch(def.types[0])
  return def
}
const sections = (t: TypeDef) => t.fields[1].of!

// ---------------------------------------------------------------- meta-validation

test('meta: a full page-builder schema is valid', () => {
  assert.deepEqual(checkSchema(SCHEMA), [])
})

test('meta: precise errors for bad previews and presets; member variants point at the field', () => {
  const bad = withPage((t) => {
    const [hero, callout] = sections(t)
    hero.preview = { image: 'not a url', colour: 'red' } as any
    hero.presets = [{ title: '', value: { heading: 'x', nope: 1, _type: 'hero' } }]
    callout.presets = 'x' as any
    ;(sections(t)[2] as any).variants = [{ value: 'a' }]
  })
  const issues = checkSchema(bad)
  const at = (p: string) => issues.filter((i) => i.path === p).map((i) => i.message)
  const base = 'types[0].fields[1].of'
  assert.match(at(`${base}[0].preview.image`)[0], /URL/)
  assert.match(at(`${base}[0].preview.colour`)[0], /Unknown preview key/)
  assert.match(at(`${base}[0].presets[0].title`)[0], /needs a title/)
  assert.match(at(`${base}[0].presets[0].value.nope`)[0], /not a field/)
  assert.match(at(`${base}[0].presets[0].value._type`)[0], /must not set _type/)
  assert.match(at(`${base}[1].presets`)[0], /array/)
  assert.match(at(`${base}[2].variants`)[0], /"name": "variant", "type": "string"/)
})

// ---------------------------------------------------------------- validation + normalization

test('variants are ordinary fields: values outside the list are rejected; nothing is injected', () => {
  const { content, ctx } = setup()
  const r = content.actions(ctx, [{ actionType: 'create', type: 'page', id: 'home', attributes: {
    title: 'Home', sections: [{ _type: 'hero', heading: 'Hi', variant: 'Split' }, { _type: 'callout', text: 'Note' }, { _type: 'plain', text: 'x' }],
  } }])
  assert.equal(r.validation[0].valid, true, JSON.stringify(r.validation[0].errors))
  const doc = content.getDocuments(ctx.ds, ['drafts.home'])[0]!
  const s = doc.sections as any[]
  assert.equal(s[0].variant, 'split') // a list title becomes its value
  assert.equal(s[1].variant, undefined) // no variant field → nothing added
  const bad: any = content.actions(ctx, [{ actionType: 'edit', id: 'home', patch: { set: { 'sections[0].variant': 'zigzag' } } }])
  const err = bad.validation[0].errors.find((e: any) => e.code === 'not_in_list')!
  assert.equal(err.path, 'sections[0].variant')
  assert.match(err.hint!, /centered, split/)
  const unknown: any = content.actions(ctx, [{ actionType: 'edit', id: 'home', patch: { set: { 'sections[1].variant': 'warning' } } }])
  assert.ok(unknown.validation[0].warnings.some((w: any) => w.code === 'unknown_field' && w.path === 'sections[1].variant'))
})

test('hidden items: errors become warnings, publishing is not blocked; visible errors still block', () => {
  const { content, ctx } = setup()
  content.actions(ctx, [{ actionType: 'create', type: 'page', id: 'p', attributes: {
    title: 'P', sections: [{ _type: 'hero', heading: 'Ok' }, { _type: 'plain', _key: 'draft1', _hidden: 'true' }],
  } }])
  const doc = content.getDocuments(ctx.ds, ['drafts.p'])[0]!
  assert.equal((doc.sections as any[])[1]._hidden, true) // coerced
  const pub = content.actions(ctx, [{ actionType: 'publish', id: 'p' }])
  const v = pub.validation.find((x) => x.id === 'p')!
  assert.equal(v.valid, true)
  const w: any = (v.warnings as any[]).find((x) => x.code === 'required' && x.path === 'sections[1].text')!
  assert.equal(w.level, 'warning')
  assert.equal(w.downgraded, true)
  assert.match(w.message, /hidden item/)
  assert.equal(w.keyedPath, 'sections[_key=="draft1"].text')
  // Un-hide → the same error blocks publishing again.
  content.actions(ctx, [{ actionType: 'edit', id: 'p', patch: { unset: ['sections[1]._hidden'] } }])
  assert.throws(() => content.actions(ctx, [{ actionType: 'publish', id: 'p' }]), (e: any) => e.status === 422 || /valid/i.test(e.message))
})

test('visibility keys: normalized to UTC, invalid dates and inverted windows are errors (never downgraded)', () => {
  const { content, ctx } = setup()
  const r = content.actions(ctx, [{ actionType: 'create', type: 'page', id: 'w', attributes: {
    title: 'W', links: [
      { _type: 'link', label: 'a', _visibleFrom: '2026-12-01T10:00:00+01:00', _visibleUntil: null },
      { _type: 'link', label: 'b', _visibleFrom: 'soon' },
      { _type: 'link', label: 'c', _hidden: true, _visibleFrom: '2026-12-02T00:00:00Z', _visibleUntil: '2026-12-01T00:00:00Z' },
      { _type: 'link', label: 'd', _hidden: false },
    ],
  } }])
  const links = content.getDocuments(ctx.ds, ['drafts.w'])[0]!.links as any[]
  assert.equal(links[0]._visibleFrom, '2026-12-01T09:00:00.000Z')
  assert.equal('_visibleUntil' in links[0], false)
  assert.equal('_hidden' in links[3], false) // false is the default and is dropped
  const errs: any[] = r.validation[0].errors
  assert.ok(errs.some((e) => e.path === 'links[1]._visibleFrom' && e.code === 'invalid_date'))
  assert.ok(errs.some((e) => e.path === 'links[2]._visibleUntil' && e.code === 'visibility_window'))
  assert.equal((r.validation[0].warnings as any[]).some((w) => w.code === 'unknown_field'), false)
})

// ---------------------------------------------------------------- GROQ

test('separe::visible() filters hidden, scheduled and expired items', () => {
  const now = Date.now()
  const iso = (d: number) => new Date(now + d * 86_400_000).toISOString()
  const docs: Doc[] = [{ _id: 'home', _type: 'page', title: 'Home', tags: ['a', 'b'], sections: [
    { _key: 'a', _type: 'hero' },
    { _key: 'b', _type: 'hero', _hidden: true },
    { _key: 'c', _type: 'hero', _visibleFrom: iso(2) },
    { _key: 'd', _type: 'hero', _visibleUntil: iso(-1) },
    { _key: 'e', _type: 'hero', _visibleFrom: iso(-1), _visibleUntil: iso(1) },
    { _key: 'f', _type: 'hero', _hidden: false, _visibleFrom: 'garbage' },
  ] }]
  const view = viewFromDocs(docs)
  const q = (query: string, params = {}) => runQuery(query, view, params) as any
  assert.deepEqual(q('*[_type == "page"][0]{ "s": separe::visible(sections)[]._key }').s, ['a', 'e', 'f'])
  assert.deepEqual(q('*[_type == "page"][0]{ "s": separe::visible(sections)[]{_key, _type} }').s.map((x: any) => x._key), ['a', 'e', 'f'])
  // Optional "at" argument: preview the page as of a date.
  assert.deepEqual(q('separe::visible(*[0].sections, $at)[]._key', { at: iso(3) }), ['a', 'c', 'f'])
  assert.deepEqual(q('count(separe::visible(*[0].sections))'), 3)
  assert.deepEqual(q('separe::visible(*[0].tags)'), ['a', 'b']) // primitives are always visible
  assert.equal(q('separe::visible(*[0].title)'), null)
  assert.equal(q('separe::visible(*[0].missing)'), null)
  assert.equal(visibilityState({ _hidden: true }), 'hidden')
  assert.equal(visibilityState({ _visibleFrom: iso(1) }), 'scheduled')
  assert.equal(visibilityState({ _visibleUntil: iso(-1) }), 'expired')
  assert.equal(visibilityState('x'), 'visible')
})

// ---------------------------------------------------------------- diff, typegen, digest

test('diff: removing a variant value is breaking (list_options_removed), adding one or editing previews is safe', () => {
  const variantList = (t: TypeDef) => sections(t)[0].fields!.find((f) => f.name === 'variant')!.options!.list as unknown[]
  const next = withPage((t) => {
    variantList(t).splice(1, 1, { value: 'background' })
    sections(t)[0].preview = { ...sections(t)[0].preview, image: '/images/p/production/def-1600x1000.png' }
  })
  const changes = diffSchemas(SCHEMA, next)
  assert.ok(changes.some((c) => c.kind === 'list_options_removed' && c.path === 'page.sections[hero].variant' && c.breaking), JSON.stringify(changes))
  assert.ok(changes.some((c) => c.kind === 'presentation_changed' && !c.breaking))
  const added = withPage((t) => { variantList(t).push({ value: 'background' }) })
  assert.ok(diffSchemas(SCHEMA, added).some((c) => c.kind === 'list_options_added' && !c.breaking))
  const onlyPreview = withPage((t) => { sections(t)[0].preview = { description: 'Changed' } })
  assert.equal(diffSchemas(SCHEMA, onlyPreview).some((c) => c.breaking), false)
})

test('a breaking variant removal needs force when documents use it', () => {
  const { content, ctx, schemas, project, user } = setup()
  content.actions(ctx, [{ actionType: 'create', type: 'page', id: 'x', attributes: { title: 'X', sections: [{ _type: 'hero', heading: 'H', variant: 'split' }] } }])
  const next = withPage((t) => { (sections(t)[0].fields![0].options as any).list = [{ value: 'centered' }]; delete sections(t)[0].presets })
  assert.throws(() => schemas.save(project.id, next, { via: 'code', author: user.id }), (e: any) => e.code === 'schema_breaking_change')
  assert.equal(schemas.save(project.id, next, { via: 'code', author: user.id, force: true }).saved, true)
})

test('typegen: the variant field is a union; visibility keys on page-builder items only', () => {
  const ts = generateTypes(SCHEMA, ['en'])
  assert.match(ts, /variant\?: "centered" \| "split"/)
  assert.match(ts, /_type: "hero"; _key: string; _hidden\?: boolean; _visibleFrom\?: string; _visibleUntil\?: string/)
  assert.match(ts, /_type: "link"; _key: string \}/) // plain arrays stay unchanged
  assert.equal(isPageBuilderArray(PAGE.fields[2]), false)
  assert.equal(isPageBuilderArray({ ...PAGE.fields[2], options: { visibility: true } }), true)
  assert.equal(isPageBuilderArray({ ...PAGE.fields[1], options: { visibility: false } }), false)
})

test('digest and llms.txt describe sections, presets and separe::visible', () => {
  const idx = new SchemaIndex(SCHEMA, 1)
  const digest = schemaDigest(idx, { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.match(digest, /hero:\{variant,heading,image\}\|/)
  assert.match(digest, /_hidden/)
  const txt = llmsTxt(idx, { dataset: 'production', locales: ['en'], defaultLocale: 'en', projectId: 'p', projectName: 'P', baseUrl: 'http://x', datasets: [] })
  assert.match(txt, /## Page builder/)
  assert.match(txt, /preset "Product launch"/)
  assert.match(txt, /separe::visible\(sections\)\[\]\{/)
  assert.match(txt, /revalidate/)
})

// ---------------------------------------------------------------- HTTP + seed

test('seed: preview images, variants, hidden demo section; served over HTTP; queries via separe::visible', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-pb-'))
  const log = console.log
  console.log = () => {}
  try {
    const { app, seeded: { project, readToken } } = await seededDemo({ dataDir: dir })
    const http = createHttpApp(app)
    console.log = log
    const def = app.schemas.get(project.id).def
    const page = def.types.find((t) => t.name === 'page')!
    const of = page.fields.find((f) => f.name === 'sections')!.of!
    const hero = of.find((m) => m.name === 'hero')!
    const variants = (m: typeof hero) => (m.fields!.find((f) => f.name === 'variant')!.options!.list as { value: string; image?: string }[])
    assert.deepEqual(variants(hero).map((v) => v.value), ['centered', 'split', 'background', 'video'])
    assert.deepEqual(variants(of.find((m) => m.name === 'features')!).map((v) => v.value), ['grid', 'list'])
    assert.ok(of.find((m) => m.name === 'callToAction'), 'CTA section exists')
    // Sixteen section types (seventeen members: the built-in gallery and embed among them), each with
    // a preview image and a category; every object member with variants has an image per variant. TES-555: and the
    // Blocks kit pricing table, a plugin's type, whose member inherits the type's thumbnail and category.
    assert.deepEqual(of.map((m) => m.name ?? m.type).sort(), ['callToAction', 'embed', 'faq', 'features', 'gallery', 'hero', 'kitPricingTable', 'location', 'logoStrip', 'mediaText',
      'podcast', 'pricing', 'quotes', 'richText', 'stats', 'steps', 'team', 'video'])
    for (const m of of) {
      if (m.type === 'kitPricingTable') continue
      assert.match(m.preview?.image ?? '', /-960x600\.png$/, `${m.name ?? m.type} has a preview image`)
      assert.ok(m.preview?.category, `${m.name ?? m.type} has a category`)
      if (m.fields?.some((f) => f.name === 'variant')) assert.ok(variants(m).every((v) => v.image), `${m.name}: an image per variant`)
    }
    assert.ok(of.filter((m) => m.presets?.length).length >= 12, 'presets on the object section types')
    assert.deepEqual(checkSchema(def), [])
    const images = [hero.preview!.image!, ...variants(hero).map((v) => v.image!)]
    for (const src of images) {
      assert.match(src, new RegExp(`^/images/${project.id}/production/[a-f0-9]{40}-960x600\\.png$`))
      const res = await http.request(`http://cms.test${src}?w=320&fm=webp`)
      assert.equal(res.status, 200, src)
      assert.equal(res.headers.get('content-type'), 'image/webp')
    }
    const q = encodeURIComponent('*[_type == "page" && slug.current == "home"][0]{ "all": sections[]._type, "visible": separe::visible(sections)[]{_type, variant} }')
    const res = await http.request(`http://cms.test/p/${project.id}/v1/data/query/production?query=${q}`)
    const { result } = await res.json() as any
    assert.ok(result.all.length > result.visible.length, 'the seed contains a hidden section')
    assert.ok(result.visible.some((s: any) => s._type === 'hero' && s.variant === 'split'))
    assert.ok(result.visible.some((s: any) => s._type === 'callToAction'))
    const llms = await (await http.request(`http://cms.test/p/${project.id}/v1/llms.txt`, { headers: { authorization: `Bearer ${readToken}` } })).text()
    assert.match(llms, /## Page builder/)
  } finally {
    console.log = log
    rmSync(dir, { recursive: true, force: true })
  }
})
