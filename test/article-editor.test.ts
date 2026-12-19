// The article layout and the editor's panels (the `editor` option's mode "article", lead, image and panels): meta-
// validation with the paths and hints of every refusal, the resolved option (defaults, idempotence), the Studio's
// layout and tab rules (src/editor/layout.ts), the schema diff, typegen, the digest, the type builder's model, and the
// HTTP write path (422 invalid_schema with the path, and the denial case).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkSchema } from '../src/schema/meta.ts'
import { expandSchema } from '../src/schema/fields/index.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { schemaDigest } from '../src/schema/digest.ts'
import { editorLayout, panelName, panelOnTab, panelTitle, resolvePanels } from '../src/editor/layout.ts'
import { editorLayoutOf, editorModePatch, articlePatch, panelsPatch } from '../src/schema/type-editor.ts'
import { securityHarness } from './security-helpers.ts'
import type { FieldDef, TypeDef } from '../src/schema/types.ts'

const FIELDS: FieldDef[] = [
  { name: 'title', type: 'string', group: 'content' },
  { name: 'excerpt', type: 'text', group: ['content', 'seo'] },
  { name: 'slug', type: 'slug', group: 'content' },
  { name: 'publishedAt', type: 'datetime', group: 'content' },
  { name: 'mainImage', type: 'image', group: 'content' },
  { name: 'tags', type: 'array', of: [{ type: 'string' }], group: 'content' },
  { name: 'notes', type: 'string', hidden: true },
  { name: 'audio', type: 'string', group: 'content' },
  { name: 'body', type: 'array', of: [{ type: 'block' }], group: 'content' },
  { name: 'seo', type: 'object', fields: [{ name: 'metaTitle', type: 'string' }], group: 'seo' },
]
const GROUPS = [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }]
const post = (editor: unknown, extra: Partial<TypeDef> = {}): TypeDef => ({ name: 'post', type: 'document', groups: GROUPS, featuredImage: 'mainImage', fields: FIELDS, editor, ...extra } as TypeDef)
const check = (t: unknown) => checkSchema({ types: [t] })
const issues = (t: unknown) => check(t).map((i) => `${i.path}: ${i.message}`)
const paths = (t: unknown) => check(t).map((i) => i.path)
const ARTICLE = {
  mode: 'article', title: 'title', lead: 'excerpt', body: 'body', image: 'mainImage',
  panels: [
    { name: 'post', title: 'Post', fields: ['slug', 'publishedAt'] },
    { name: 'organize', fields: ['tags'], position: 'sidebar' },
    { name: 'seo', title: 'SEO', position: 'below', fields: ['seo'], collapsed: true, description: 'Search and sharing.' },
  ],
}

// ------------------------------------------------------------------------------------------------ meta-validation

test('meta: the article layout with panels passes; so do a minimal article and a form with panels', () => {
  assert.deepEqual(issues(post(ARTICLE)), [])
  assert.deepEqual(issues(post({ mode: 'article' })), [])
  assert.deepEqual(issues(post({ mode: 'article', lead: null, image: null })), [])
  assert.deepEqual(issues(post({ panels: [{ name: 'organize', fields: ['tags', 'slug'] }, { name: 'more', position: 'below', group: 'seo', fields: ['audio'] }] })), [])
  assert.deepEqual(issues(post({ mode: 'form', panels: [{ name: 'x', group: ['content', 'seo'], fields: ['title'] }] })), [])
  // Built-in fields (the featured image, the corrections log, the tree's parent) may sit in a panel.
  assert.deepEqual(issues(post({ mode: 'article', image: null, panels: [{ name: 'p', fields: ['featuredImage', 'corrections', 'parent'] }] }, { featuredImage: true, options: { corrections: true }, tree: {} } as Partial<TypeDef>)), [])
})

test('meta: the mode, the canvas fields and the keys that belong to the article are checked', () => {
  assert.match(issues(post({ mode: 'magazine' }))[0], /^types\[0\]\.editor\.mode: mode must be "form" \(the default editor\), "article"/)
  const unknown = check(post({ mode: 'article', sidebar: [] }))
  assert.equal(unknown[0].path, 'types[0].editor.sidebar')
  assert.match(unknown[0].message, /Unknown editor option "sidebar" \(mode, title, body, properties, icon, cover, mentions, lead, image, panels\)/)
  assert.ok(unknown[0].hint)
  // An article needs a title and a body.
  assert.deepEqual(paths(post({ mode: 'article' }, { featuredImage: undefined, fields: [{ name: 'name', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] })), ['types[0].editor.title'])
  const noBody = check(post({ mode: 'article' }, { featuredImage: undefined, fields: [{ name: 'title', type: 'string' }] }))
  assert.deepEqual(noBody.map((i) => i.path), ['types[0].editor.body'])
  assert.match(noBody[0].hint ?? '', /"type": "block"/)
  // lead: a string or text field other than the title, in article mode only.
  assert.deepEqual(issues(post({ mode: 'article', lead: 'tags' })), ['types[0].editor.lead: lead must be a string or text field; "tags" is a array field'])
  assert.deepEqual(paths(post({ mode: 'article', lead: 'nope' })), ['types[0].editor.lead'])
  assert.deepEqual(paths(post({ mode: 'article', lead: 'title' })), ['types[0].editor.lead'])
  assert.deepEqual(paths(post({ mode: 'article', lead: 'notes' })), ['types[0].editor.lead'])
  assert.deepEqual(paths(post({ mode: 'article', lead: 3 })), ['types[0].editor.lead'])
  assert.match(issues(post({ lead: 'excerpt' }))[0], /lead is part of the article layout; it needs mode: "article"/)
  // image: an image field (or the built-in featured image), in article mode only.
  assert.deepEqual(issues(post({ mode: 'article', image: 'slug' })), ['types[0].editor.image: image must be an image field; "slug" is a slug field'])
  assert.deepEqual(paths(post({ mode: 'article', image: 'cover' })), ['types[0].editor.image'])
  assert.deepEqual(issues(post({ mode: 'article', image: 'featuredImage' }, { featuredImage: true })), [])
  assert.deepEqual(paths(post({ mode: 'form', image: 'mainImage' })), ['types[0].editor.image'])
  // A singleton keeps the standard form.
  assert.ok(issues(post({ mode: 'article' }, { singleton: true })).some((m) => /^types\[0\]\.editor: A singleton keeps the standard form/.test(m)))
})

test('meta: panels are refused with the path of the bad key', () => {
  assert.deepEqual(paths(post({ mode: 'article', panels: { name: 'x' } })), ['types[0].editor.panels'])
  assert.deepEqual(paths(post({ mode: 'document', panels: [] })), ['types[0].editor.panels'])
  const bad = issues(post({ mode: 'article', lead: 'excerpt', panels: [
    'organize',
    { name: '1st', fields: ['tags'] },
    { name: 'a', fields: ['slug'], open: true, position: 'left', collapsed: 'yes', title: '', description: 3 },
    { name: 'a', fields: [] },
    { name: 'b', fields: ['nope', 'notes', 'title', 'excerpt', 'body', 'mainImage', 'slug', 7] },
    { name: 'c', group: 'settings', fields: ['audio'] },
    { name: 'd', group: ['seo', 'x'], fields: ['publishedAt'] },
  ] }))
  assert.deepEqual(bad, [
    'types[0].editor.panels[0]: Each panel is an object: { "name": "<panel>", "title"?: "<title>", "position"?: "sidebar" | "below", "group"?: "<tab>" | ["<tab>", …], "fields": ["<field>", …], "collapsed"?: true, "description"?: "<text>" }',
    'types[0].editor.panels[1].name: A panel needs a name: a letter, then letters, digits, "_" or "-" (at most 64)',
    'types[0].editor.panels[2].open: Unknown panel key "open" (name, title, position, group, fields, collapsed, description)',
    'types[0].editor.panels[2].title: title must be a non-empty string (leave it out to use the name)',
    'types[0].editor.panels[2].description: description must be a string',
    'types[0].editor.panels[2].position: position must be "sidebar" (the default) or "below" (after the article or the form)',
    'types[0].editor.panels[2].collapsed: collapsed must be true or false',
    'types[0].editor.panels[3].name: Two panels are named "a"',
    'types[0].editor.panels[3].fields: fields must list at least one top-level field, e.g. ["categories", "tags"]',
    'types[0].editor.panels[4].fields[0]: Unknown field "nope"',
    'types[0].editor.panels[4].fields[1]: "notes" is a hidden field and cannot be in a panel',
    'types[0].editor.panels[4].fields[2]: "title" is the title, shown in its own place; leave it out of the panels',
    'types[0].editor.panels[4].fields[3]: "excerpt" is the lead, shown in its own place; leave it out of the panels',
    'types[0].editor.panels[4].fields[4]: "body" is the body, shown in its own place; leave it out of the panels',
    'types[0].editor.panels[4].fields[5]: "mainImage" is the image at the top of the sidebar\'s summary, shown in its own place; leave it out of the panels',
    'types[0].editor.panels[4].fields[6]: "slug" is already in the panel "a"',
    'types[0].editor.panels[4].fields[7]: Each entry is the name of a top-level field',
    'types[0].editor.panels[5].group: "settings" is not a tab of this type',
    'types[0].editor.panels[6].group[1]: "x" is not a tab of this type',
  ])
  const hinted = check(post({ mode: 'article', panels: [{ name: 'b', fields: ['nope'] }, { name: 'c', group: 'x', fields: ['audio'] }] }))
  assert.match(hinted[0].hint ?? '', /^Top-level fields: title, excerpt, slug/)
  assert.equal(hinted[1].hint, 'Tabs: content, seo')
  // In form mode the title and body are fields like any other: a panel may hold them.
  assert.deepEqual(issues(post({ panels: [{ name: 'p', fields: ['title', 'body'] }] })), [])
})

test('meta: mentions work in an article body too', () => {
  assert.deepEqual(issues(post({ mode: 'article', mentions: true })), [])
  assert.match(issues(post({ mode: 'form', mentions: true }))[0], /mentions needs mode: "document" or "article"/)
})

// ------------------------------------------------------------------------------------------------ the resolved option

test('expand: the article option is resolved with its defaults, idempotently', () => {
  const x = expandSchema({ types: [post({ mode: 'article', panels: [{ name: 'organize', fields: ['tags'] }, { name: 'seo', position: 'below', fields: ['seo'], collapsed: true }] })] }).types[0]
  assert.deepEqual({ ...x.editor, properties: undefined }, {
    mode: 'article', title: 'title', body: 'body', properties: undefined, icon: false, cover: false, noteProperties: false, mentions: false, people: false,
    lead: null, image: 'mainImage', // the featured image by default
    panels: [
      { name: 'organize', title: 'Organize', position: 'sidebar', fields: ['tags'], collapsed: false },
      { name: 'seo', title: 'Seo', position: 'below', fields: ['seo'], collapsed: true },
    ],
  })
  const again = expandSchema({ types: [x] }).types[0]
  assert.deepEqual(again.editor, x.editor)
  assert.deepEqual(x.fields.map((f) => f.name), FIELDS.map((f) => f.name), 'the article layout adds no fields')
  // Without the article, a form keeps its shape; panels only when written.
  const form = expandSchema({ types: [post({ mode: 'form' })] }).types[0]
  assert.equal('panels' in (form.editor as object), false)
  assert.equal('lead' in (form.editor as object), false)
  const formPanels = expandSchema({ types: [post({ panels: [{ name: 'p', group: 'seo', fields: ['audio'] }] })] }).types[0]
  assert.deepEqual((formPanels.editor as { panels: unknown }).panels, [{ name: 'p', title: 'P', position: 'sidebar', group: ['seo'], fields: ['audio'], collapsed: false }])
  // image: null keeps the summary without an image.
  assert.equal((expandSchema({ types: [post({ mode: 'article', image: null })] }).types[0].editor as { image: unknown }).image, null)
})

test('typegen and the documents are the same with and without the layout', () => {
  const plain = generateTypes({ types: [post(undefined)] }, ['en'])
  const laid = generateTypes({ types: [post(ARTICLE)] }, ['en'])
  assert.equal(laid, plain)
})

test('the schema diff shows a change of the layout', () => {
  const a = { types: [post({ mode: 'article' })] }
  const b = { types: [post(ARTICLE)] }
  const changes = diffSchemas(a, b)
  assert.deepEqual(changes.map((c) => [c.kind, c.path, c.breaking]), [['editor_changed', 'post', false]])
  assert.deepEqual(diffSchemas({ types: [post(undefined)] }, b).map((c) => c.kind), ['editor_enabled'])
})

test('the digest tells agents about the layout', () => {
  const index = new SchemaIndex({ types: [post(ARTICLE)] })
  const text = schemaDigest(index, { dataset: 'production', locales: ['en'], defaultLocale: 'en' }, 100_000)
  assert.match(text, /Editor layout: in the Studio, "article" types/)
  assert.match(text, /post \(article: title=title, lead=excerpt, body=body, image=mainImage; panels: post \[sidebar\] slug\/publishedAt, organize \[sidebar\] tags, seo \[below\] seo\)/)
})

// ------------------------------------------------------------------------------------------------ the Studio's layout

test('layout: the canvas, the panels and where each field shows', () => {
  const l = editorLayout(post(ARTICLE))
  assert.equal(l.mode, 'article')
  assert.deepEqual([l.title?.name, l.lead?.name, l.body?.name, l.image?.name], ['title', 'excerpt', 'body', 'mainImage'])
  assert.deepEqual(l.panels.map((p) => [p.name, p.position, p.fields.map((f) => f.name)]), [['post', 'sidebar', ['slug', 'publishedAt']], ['organize', 'sidebar', ['tags']], ['seo', 'below', ['seo']]])
  assert.equal(l.sidebar, true)
  assert.deepEqual([...l.inCanvas], ['title', 'excerpt', 'body'])
  assert.deepEqual([...l.inPanels].sort(), ['mainImage', 'publishedAt', 'seo', 'slug', 'tags'])
  // Defaults: the title and the first Portable Text field, the featured image; no lead unless named.
  const d = editorLayout(post({ mode: 'article' }))
  assert.deepEqual([d.title?.name, d.lead, d.body?.name, d.image?.name], ['title', null, 'body', 'mainImage'])
  // A form with panels below only has no sidebar; a form without panels has neither.
  assert.equal(editorLayout(post({ panels: [{ name: 'p', position: 'below', fields: ['audio'] }] })).sidebar, false)
  assert.equal(editorLayout(post({ panels: [{ name: 'p', fields: ['audio'] }] })).sidebar, true)
  assert.equal(editorLayout(post(undefined)).sidebar, false)
  // A page (document mode) has its own layout.
  assert.deepEqual(editorLayout(post({ mode: 'document' })).panels, [])
})

test('layout: which tabs a panel shows on', () => {
  const l = editorLayout(post({ mode: 'article', panels: [
    { name: 'side', fields: ['tags'] }, { name: 'sideSeo', group: 'seo', fields: ['slug'] },
    { name: 'below', position: 'below', fields: ['seo'] }, { name: 'belowBoth', position: 'below', fields: ['audio'], group: ['content', 'seo'] },
  ] }, { fields: [...FIELDS, { name: 'loose', type: 'string' }] }))
  const on = (tab: string | null) => l.panels.filter((p) => panelOnTab(p, tab)).map((p) => p.name)
  assert.deepEqual(on('content'), ['side', 'belowBoth'])
  assert.deepEqual(on('seo'), ['side', 'sideSeo', 'below', 'belowBoth'])
  assert.deepEqual(on(null), ['side', 'sideSeo', 'below', 'belowBoth'], 'a type without tabs shows every panel')
  const loose = editorLayout(post({ panels: [{ name: 'x', position: 'below', fields: ['loose'] }] }, { fields: [...FIELDS, { name: 'loose', type: 'string' }] }))
  assert.deepEqual(['content', 'seo'].map((tab) => panelOnTab(loose.panels[0], tab)), [true, true], 'fields without a tab: every tab')
})

test('layout: names and titles of panels', () => {
  assert.equal(panelTitle('seoAndSharing'), 'Seo and sharing')
  assert.equal(panelTitle('more-fields'), 'More fields')
  assert.equal(panelName('SEO and sharing'), 'seoAndSharing')
  assert.equal(panelName('Post', ['post']), 'post2')
  assert.equal(panelName('2nd'), 'panel2nd')
  assert.deepEqual(resolvePanels([{ name: 'a', fields: ['x', 'y'] }, { name: 'a', fields: ['z'] }, { name: 'b', fields: ['y', 'z'] }, 'x']).map((p) => [p.name, p.fields]), [['a', ['x', 'y']], ['b', ['z']]])
})

// ------------------------------------------------------------------------------------------------ the type builder's model

test('builder: the mode, the canvas fields and the panels as patches', () => {
  const t = post(undefined) as never
  const article = { ...post(undefined), ...editorModePatch(t, 'article') }
  assert.deepEqual(article.editor, { mode: 'article' })
  assert.deepEqual(editorModePatch(article as never, 'form'), { editor: undefined })
  assert.deepEqual(editorModePatch(post({ mode: 'article', panels: [{ name: 'p', fields: ['tags'] }] }) as never, 'form'), { editor: { mode: 'form', panels: [{ name: 'p', fields: ['tags'] }] } })
  // Page is the Notion-style kind (an icon and a cover, like the wizard's).
  assert.deepEqual((editorModePatch(t, 'document') as { editor: unknown }).editor, { mode: 'document', icon: true, cover: true })
  const withLead = { ...article, ...articlePatch(article as never, { lead: 'excerpt' }) }
  assert.deepEqual(withLead.editor, { mode: 'article', lead: 'excerpt' })
  assert.deepEqual(articlePatch(withLead as never, { lead: null }).editor, { mode: 'article', lead: null })
  assert.deepEqual(articlePatch(withLead as never, { lead: undefined }).editor, { mode: 'article' })
  const panels = [{ name: 'organize', title: 'Organize', fields: ['tags'] }, { name: 'seo', title: 'SEO', position: 'below' as const, fields: ['seo'], collapsed: true }]
  const laid = { ...withLead, ...panelsPatch(withLead as never, panels) }
  assert.deepEqual((laid.editor as { panels: unknown }).panels, panels)
  assert.deepEqual(panelsPatch(laid as never, []).editor, { mode: 'article', lead: 'excerpt' })
  // What the builder shows: the mode, the canvas fields and the fields left for the panels.
  const of = editorLayoutOf(laid as never)
  assert.equal(of.mode, 'article')
  assert.deepEqual(of.free.map((f) => f.name), ['slug', 'publishedAt', 'audio'], 'not in the canvas, the summary or a panel; hidden fields are left out')
  assert.deepEqual(issues(laid), [])
})

// ------------------------------------------------------------------------------------------------ over HTTP

const h = await securityHarness()
test.after(() => h.cleanup())

test('HTTP and MCP: a bad panel is a 422 invalid_schema with the path; a token without schema:write is refused', async () => {
  const types = [post(ARTICLE, { featuredImage: undefined, fields: FIELDS.map((f) => (f.type === 'object' ? { ...f, type: 'string' } as FieldDef : f)) })]
  const reader = await h.token(['content:read'])
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { token: reader, body: { schema: { types } } })).status, 403)
  const bad = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [post({ mode: 'article', panels: [{ name: 'p', fields: ['nope'] }] })] } } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_schema')
  assert.equal(bad.json.error.details[0].path, 'types[0].editor.panels[0].fields[0]')
  // An agent sets the layout with upsert_type (the MCP schema tool takes the option unchanged).
  const token = await h.token(['schema:write', 'content:read'])
  const res = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'upsert_type', arguments: { project: h.pid, definition: { ...types[0], editor: { mode: 'article', panels: [{ name: 'p', position: 'below', fields: ['nope'] }] } } } } } })).json
  assert.equal(res.result?.isError, true, JSON.stringify(res))
  assert.match(JSON.stringify(res.result.content), /editor\.panels\[0\]\.fields\[0\]/)
  const ok = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types } } })
  assert.equal(ok.status, 200, ok.text)
  const schema = await h.call('GET', `/v1/projects/${h.pid}/schema`)
  const stored = (schema.json.types ?? schema.json.schema?.types ?? []).find((t: TypeDef) => t.name === 'post')
  assert.equal(stored?.editor?.mode, 'article')
})
