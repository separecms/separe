// 0.28 (W2): Portable Text blocks. The insert items of a field (schema members, Studio plugins' portableTextBlocks,
// Sanity's options.insertMenu), the pure helpers behind the block previews, and meta-validation of insertMenu.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { blockTypeFor, byCategory, filterInsertItems, insertGroups, insertMenuOptions, ptInsertItems } from '../admin/src/fields/pt/insert-items.ts'
import { clockTime, codeOf, cropRect, galleryOf, highlightedLines, hotspotPosition, loneUrl, parseTSV, previewImageUrl, providerLabel, selectPath, snippet, tableOf, toneOf, videoOf } from '../admin/src/fields/pt/block-preview.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { EXTENSION_POINTS } from '../src/plugins/manifest.ts'
import type { FieldDef, SchemaDefinition } from '../src/schema/types.ts'

const body = (options?: Record<string, unknown>) => ({
  name: 'body', type: 'array', ...(options ? { options } : {}),
  of: [
    { type: 'block', of: [{ type: 'object', name: 'footnote', fields: [{ name: 'note', type: 'string' }] }] },
    { type: 'image', name: 'inlineImage', preview: { image: '/thumbs/inline.png' } },
    { type: 'object', name: 'callout', description: 'A boxed note', fields: [{ name: 'tone', type: 'string' }, { name: 'text', type: 'text' }] },
    { type: 'youtube' },
  ],
}) as FieldDef
const schema = { types: [{ name: 'youtube', type: 'object', title: 'YouTube video', icon: 'zap', fields: [{ name: 'url', type: 'url' }] }] }
const plugins = [
  { name: 'video', def: { portableTextBlocks: [{ type: 'youtube', icon: 'Youtube', insertMenu: { group: 'media', image: '/plugins/video/yt.png' } }, { type: 'notInSchema' }] } },
  { name: 'other', def: { portableTextBlocks: [{ type: 'youtube', icon: 'Video' }] } },
]

test('ptInsertItems: one item per custom member in `of` order, then inline objects; plugins add icon, group and image', () => {
  const items = ptInsertItems(body(), plugins, schema)
  assert.deepEqual(items.map((i) => [i.type, i.kind, !!i.inline]), [['inlineImage', 'image', false], ['callout', 'object', false], ['youtube', 'object', false], ['footnote', 'object', true]])
  const yt = items.find((i) => i.type === 'youtube')!
  assert.equal(yt.title, 'YouTube video') // the schema type's title
  assert.equal(yt.icon, 'Youtube') // the first plugin wins over the type's own icon and later plugins
  assert.equal(yt.plugin, 'video')
  assert.equal(yt.group, 'media')
  assert.equal(yt.image, '/plugins/video/yt.png')
  assert.equal(items[0].title, 'Inline image') // sentence case like the Studio's memberTitle (TES-820)
  assert.equal(items[0].image, '/thumbs/inline.png') // the member's page-builder preview image
  assert.equal(items[1].description, 'A boxed note')
  assert.ok(!items.some((i) => i.type === 'notInSchema'), 'plugins cannot add members')
  assert.deepEqual(ptInsertItems({ of: [{ type: 'block' }] }), [])
  assert.deepEqual(ptInsertItems({} as FieldDef), [])
})

test('insertMenu: Sanity defaults, groups (a type may sit in several), views and filter', () => {
  assert.deepEqual(insertMenuOptions(body(), 4), { filter: false, showIcons: true, groups: [], views: ['list'] })
  assert.equal(insertMenuOptions(body(), 6).filter, true, 'filter "auto" (the default) shows the box above five items')
  const field = body({ insertMenu: { filter: false, showIcons: false, views: [{ name: 'grid' }, { name: 'list' }, { name: 'grid' }],
    groups: [{ name: 'media', title: 'Media', of: ['inlineImage', 'youtube'] }, { name: 'notes', of: ['callout', 'youtube'] }] } })
  const menu = insertMenuOptions(field, 10)
  assert.equal(menu.filter, false)
  assert.equal(menu.showIcons, false)
  assert.deepEqual(menu.views, ['grid', 'list'])
  assert.deepEqual(menu.groups.map((g) => g.title), ['Media', 'Notes'])
  const items = ptInsertItems(field, plugins, schema)
  assert.deepEqual(items.find((i) => i.type === 'youtube')!.groups, ['media', 'notes'])
  assert.equal(items.find((i) => i.type === 'footnote')!.group, undefined, 'declared groups replace the plugins\' default groups')
  assert.deepEqual(filterInsertItems(items, 'notes').map((i) => i.type), ['callout', 'youtube'])
  assert.deepEqual(filterInsertItems(items, null, 'video').map((i) => i.type), ['youtube'])
  assert.deepEqual(filterInsertItems(items, null, 'boxed').map((i) => i.type), ['callout'])
  assert.deepEqual(insertGroups(field, items), [{ name: 'media', title: 'Media' }, { name: 'notes', title: 'Notes' }])
  // Without declared groups, the plugins' groups become tabs.
  assert.deepEqual(insertGroups(body(), ptInsertItems(body(), plugins, schema)), [{ name: 'media', title: 'Media' }])
})

test('block previews: crop rectangle, hotspot position, image URLs, select paths, tones and code', () => {
  const ref = 'image-' + 'a'.repeat(40) + '-1000x500-jpg'
  assert.equal(cropRect(ref, { top: 0.1, bottom: 0.1, left: 0.2, right: 0 }), 'rect=200,50,800,400')
  assert.equal(cropRect(ref, { top: 0, bottom: 0, left: 0, right: 0 }), '')
  assert.equal(cropRect('nope', { top: 0.1, bottom: 0, left: 0, right: 0 }), '')
  assert.equal(hotspotPosition({ x: 0.5, y: 0.25 }), '50% 25%')
  assert.equal(hotspotPosition({ x: 0.6, y: 0.5 }, { left: 0.2, right: 0, top: 0, bottom: 0 }), '50% 50%')
  assert.equal(hotspotPosition(undefined), undefined)
  assert.equal(previewImageUrl('/images/p/d/a.jpg', ref, { top: 0.1, bottom: 0.1, left: 0.2, right: 0 }, 800), '/images/p/d/a.jpg?rect=200,50,800,400&w=800&auto=format&fit=max')
  assert.equal(previewImageUrl('/files/private/p/a.jpg?exp=1&sig=x', ref, null, 600), '/files/private/p/a.jpg?exp=1&sig=x&w=600&auto=format&fit=max', 'signed URLs take parameters after the signature (TES-452)')
  assert.equal(previewImageUrl('/images/p/d/a.svg?exp=1&sig=x', ref, null), '/images/p/d/a.svg?exp=1&sig=x')
  assert.equal(previewImageUrl('/images/p/d/a.svg', ref, null), '/images/p/d/a.svg')
  assert.equal(selectPath({ author: { name: 'Ada' } }, 'author.name'), 'Ada')
  assert.equal(selectPath({ title: 'x' }, 'coalesce(title, name)'), undefined, 'GROQ expressions are not evaluated in the editor')
  assert.equal(toneOf({ tone: 'warning' }, ['tone', 'text']), 'warning')
  assert.equal(toneOf({ tone: 'error' }, ['tone']), 'danger')
  assert.equal(toneOf({}, ['tone']), 'neutral', 'a tone field makes a callout even before a tone is picked')
  assert.equal(toneOf({ kind: 'photo' }, ['kind']), null)
  assert.equal(toneOf({ text: 'x' }, ['text']), null)
  assert.deepEqual(codeOf({ code: 'let a = 1', language: 'js' }, ['code', 'language']), { code: 'let a = 1', language: 'js', filename: undefined })
  assert.deepEqual(codeOf({}, ['code']), { code: '', language: undefined, filename: undefined })
  assert.equal(codeOf({ text: 'x' }, ['text']), null)
  assert.deepEqual(snippet('1\n2\n3\n', 2), { text: '1\n2', more: 1 })
})

const doc = (fields: FieldDef[], extra: SchemaDefinition['types'] = []): SchemaDefinition => ({ types: [{ name: 'post', type: 'document', fields }, ...extra] })
const issues = (def: SchemaDefinition) => checkSchema(def).map((i) => `${i.path}: ${i.message}`)

test('schema: options.insertMenu is meta-validated on arrays; function-valued Sanity options are ignored', () => {
  const ok = body({ insertMenu: { filter: 'auto', showIcons: true, views: [{ name: 'list' }, { name: 'grid' }], groups: [{ name: 'media', title: 'Media', of: ['inlineImage', 'youtube'] }] } })
  assert.deepEqual(issues(doc([ok], schema.types as SchemaDefinition['types'])), [])
  // Sanity's grid view takes previewImageUrl: (type) => url. In memory (plugin schemaTypes) the function is skipped,
  // and JSON (separe.config pushed to the server) drops it.
  const fn = body({ insertMenu: { views: [{ name: 'grid', previewImageUrl: (t: string) => `/x/${t}.png` }] } })
  assert.deepEqual(issues(doc([fn], schema.types as SchemaDefinition['types'])), [])
  assert.deepEqual(issues(doc([JSON.parse(JSON.stringify(fn))], schema.types as SchemaDefinition['types'])), [])

  const bad = body({ insertMenu: { filter: 'yes', showIcons: 1, extra: true, views: [{ name: 'table' }, { name: 'grid', previewImageUrl: '/x.png' }],
    groups: [{ name: 'media', of: ['nope'] }, { name: 'media' }, { title: 'No name', icon: 'x' }] } })
  const got = issues(doc([bad], schema.types as SchemaDefinition['types']))
  const p = 'types[0].fields[0].options.insertMenu'
  for (const want of [
    `${p}.extra: Unknown insertMenu key "extra"`,
    `${p}.filter: filter must be true, false or "auto"`,
    `${p}.showIcons: showIcons must be true or false`,
    `${p}.groups[0].of[0]: "nope" is not a member of this array`,
    `${p}.groups[1].name: Duplicate group "media"`,
    `${p}.groups[2].icon: Unknown group key "icon"`,
    `${p}.groups[2].name: A group needs a name`,
    `${p}.views[0].name: name must be "list" or "grid"`,
    `${p}.views[1].previewImageUrl: previewImageUrl is a function in Sanity`,
  ]) assert.ok(got.some((g) => g.startsWith(want)), `missing: ${want}\n${got.join('\n')}`)
  assert.ok(issues(doc([body({ insertMenu: [] })], schema.types as SchemaDefinition['types'])).some((g) => g.includes('insertMenu must be an object')))
  assert.ok(issues(doc([body({ insertMenu: { views: [] } })], schema.types as SchemaDefinition['types'])).some((g) => g.includes('views must be a non-empty array')))
  // Any array may carry it (Sanity uses it for the page builder's "Add item" too).
  const sections = { name: 'sections', type: 'array', of: [{ type: 'object', name: 'hero', fields: [{ name: 'h', type: 'string' }] }], options: { insertMenu: { groups: [{ name: 'top', of: ['hero'] }] } } } as FieldDef
  assert.deepEqual(issues(doc([sections])), [])
})

test('plugin API: studio.portableTextBlocks is an extension point with typings', () => {
  assert.ok((EXTENSION_POINTS as readonly string[]).includes('studio.portableTextBlocks'))
  const dts = readFileSync(new URL('../sdk/studio.d.ts', import.meta.url), 'utf8')
  for (const s of ['portableTextBlocks?: OfPart<PortableTextBlock>[]', 'export interface PortableTextBlockPreviewProps', 'renderDefault(): ReactNode', "'Youtube'"]) assert.ok(dts.includes(s), s)
})

test('TES-351: article blocks in the menus: descriptions, headings, keywords, icons by name; drops find their block type', () => {
  const field = { name: 'body', type: 'array', of: [
    { type: 'block' }, { type: 'image', name: 'figure' }, { type: 'gallery' }, { type: 'code' }, { type: 'table' }, { type: 'embed' },
    { type: 'object', name: 'callout', fields: [{ name: 'tone', type: 'string' }, { name: 'text', type: 'text' }] },
    { type: 'object', name: 'divider', fields: [{ name: 'style', type: 'string' }] },
    { type: 'object', name: 'faqList', fields: [{ name: 'items', type: 'array' }] },
  ] } as FieldDef
  const items = ptInsertItems(field)
  const by = (t: string) => items.find((i) => i.type === t)!
  assert.equal(by('gallery').kind, 'gallery')
  assert.match(by('gallery').description!, /grid or a carousel/)
  // TES-722: Notion's headings; schema objects named callout and divider take the built-in blocks' places.
  assert.deepEqual(['figure', 'gallery', 'embed', 'code', 'table', 'callout', 'divider', 'faqList'].map((t) => by(t).category),
    ['Media', 'Media', 'Media', 'Media', 'Basic blocks', 'Basic blocks', 'Basic blocks', 'Structure'])
  assert.deepEqual(['callout', 'divider', 'faqList'].map((t) => by(t).iconHint), ['callout', 'divider', 'faq'])
  assert.equal(by('divider').description, 'Style', 'objects without a description list their fields')
  assert.deepEqual(byCategory(items).map((c) => [c.category, c.items.map((i) => i.type)]),
    [['Basic blocks', ['callout', 'table', 'divider']], ['Media', ['figure', 'gallery', 'code', 'embed']], ['Structure', ['faqList']]])
  assert.deepEqual(filterInsertItems(items, null, 'photos').map((i) => i.type), ['gallery'])
  assert.deepEqual(filterInsertItems(items, null, 'spreadsheet').map((i) => i.type), ['table'])
  assert.deepEqual(filterInsertItems(items, null, 'youtube').map((i) => i.type), ['embed'])
  assert.deepEqual(filterInsertItems(items, null, 'bookmark').map((i) => i.type), ['embed'])
  assert.equal(blockTypeFor(items, 'gallery'), 'gallery')
  assert.equal(blockTypeFor(items, 'image'), 'figure')
  assert.equal(blockTypeFor(items, 'file'), undefined)
  // A schema object type called gallery is an object, not the built-in gallery.
  const own = ptInsertItems({ of: [{ type: 'block' }, { type: 'gallery' }] }, [], { types: [{ name: 'gallery', type: 'object', fields: [{ name: 'heading' }] }] })
  assert.equal(own[0].kind, 'object')
  assert.equal(blockTypeFor(own, 'gallery'), undefined)
})

test('TES-351: block preview helpers for galleries, tables, spreadsheet pastes, providers and pasted links', () => {
  const g = galleryOf({ images: [{ asset: { _ref: 'image-a' } }, { alt: 'no asset' }], display: 'carousel' })
  assert.deepEqual([g.images.length, g.count, g.display], [1, 2, 'carousel'])
  assert.equal(galleryOf(null).display, 'grid')
  assert.deepEqual(tableOf({ rows: [{ cells: ['a', 'b'] }, { cells: ['c'] }], headerRow: true }), { rows: [['a', 'b'], ['c', '']], width: 2, headerRow: true, caption: '' })
  assert.deepEqual(parseTSV('a\tb\n"multi\nline"\t"say ""hi"""\n'), [['a', 'b'], ['multi\nline', 'say "hi"']])
  assert.equal(parseTSV('no tabs here'), null)
  assert.equal(providerLabel('youtube', 'https://youtu.be/x'), 'YouTube')
  assert.equal(providerLabel(undefined, 'https://www.example.com/a'), 'example.com')
  assert.equal(loneUrl('  https://vimeo.com/1 '), 'https://vimeo.com/1')
  assert.equal(loneUrl('see https://vimeo.com/1'), null)
  assert.equal(loneUrl('javascript:alert(1)'), null)
})

test('TES-391: a video block in the menus (Media, its own icon kind); a schema object named video stays an object', () => {
  const items = ptInsertItems({ of: [{ type: 'block' }, { type: 'embed' }, { type: 'video' }, { type: 'code' }] })
  const video = items.find((i) => i.type === 'video')!
  assert.deepEqual([video.kind, video.category, video.title], ['video', 'Media', 'Video'])
  assert.match(video.description!, /choose from the library or paste a link/)
  assert.deepEqual(filterInsertItems(items, null, 'subtitles').map((i) => i.type), ['video'])
  assert.deepEqual(filterInsertItems(items, null, 'mp4').map((i) => i.type), ['video'])
  assert.equal(blockTypeFor(items, 'video'), 'video')
  const own = ptInsertItems({ of: [{ type: 'block' }, { type: 'video' }] }, [], { types: [{ name: 'video', type: 'object', fields: [{ name: 'file' }] }] })
  assert.equal(own[0].kind, 'object')
  const inline = ptInsertItems({ of: [{ type: 'block' }, { type: 'object', name: 'video', fields: [{ name: 'url', type: 'url' }] }] })
  assert.deepEqual([inline[0].kind, inline[0].iconHint], ['object', 'video'], 'a page-builder style video object keeps its hint')
})

test('TES-391: video block previews and highlighted code lines', () => {
  assert.deepEqual(videoOf({ _type: 'video' }), { source: null, sourceName: '', title: 'Video', duration: '', tracks: 0 })
  assert.deepEqual(videoOf({ asset: { _ref: 'file-abc-mp4' }, poster: { asset: { _ref: 'image-p-10x10-jpg' } }, duration: 75.4, alt: 'Intro', tracks: [{ kind: 'captions' }, null] }),
    { source: 'upload', sourceName: 'Upload', title: 'Intro', posterRef: 'image-p-10x10-jpg', duration: '1:15', tracks: 1 })
  const yt = videoOf({ url: 'https://youtu.be/abc', provider: 'youtube', embed: { title: 'Launch', thumbnailUrl: 'https://i.ytimg.com/vi/abc/hq.jpg' } })
  assert.deepEqual([yt.source, yt.sourceName, yt.title, yt.thumbnailUrl], ['youtube', 'YouTube', 'Launch', 'https://i.ytimg.com/vi/abc/hq.jpg'])
  assert.equal(videoOf({ url: 'https://example.com/a.mp4', embed: { thumbnailUrl: 'javascript:x' } }).thumbnailUrl, undefined)
  assert.equal(videoOf({ url: 'https://example.com/a.mp4', provider: 'upload' }).source, 'url', 'a provider is never trusted to say upload')
  assert.deepEqual([clockTime(3725), clockTime(9), clockTime(-1), clockTime('5')], ['1:02:05', '0:09', '', ''])
  // A span over a line break is closed and reopened, so each line is balanced HTML.
  assert.deepEqual(highlightedLines('<span class="hljs-comment">/* a\nb */</span>\nx = <span class="hljs-string">&quot;y&quot;</span>'),
    ['<span class="hljs-comment">/* a</span>', '<span class="hljs-comment">b */</span>', 'x = <span class="hljs-string">&quot;y&quot;</span>'])
  assert.deepEqual(highlightedLines('a\n\nb'), ['a', '', 'b'])
  assert.deepEqual(highlightedLines('<span class="a"><span class="b">x\ny</span></span>'), ['<span class="a"><span class="b">x</span></span>', '<span class="a"><span class="b">y</span></span>'])
})

test('TES-722: Notion\'s blocks in the menus: built-in callout, divider, toggle, table of contents and audio, in Notion\'s order', () => {
  const items = ptInsertItems({ of: [{ type: 'block' }, { type: 'tableOfContents' }, { type: 'file' }, { type: 'audio' }, { type: 'image' }, { type: 'divider' }, { type: 'toggle' }, { type: 'callout' }, { type: 'syncedBlock' }, { type: 'databaseView' }] })
  const by = (t: string) => items.find((i) => i.type === t)!
  assert.deepEqual(['callout', 'divider', 'toggle', 'tableOfContents', 'audio'].map((t) => [by(t).kind, by(t).title]),
    [['callout', 'Callout'], ['divider', 'Divider'], ['toggle', 'Toggle'], ['tableOfContents', 'Table of contents'], ['audio', 'Audio']])
  assert.deepEqual(byCategory(items).map((c) => [c.category, c.items.map((i) => i.type)]), [
    ['Basic blocks', ['toggle', 'callout', 'divider']], ['Media', ['image', 'audio', 'file']], ['Database', ['databaseView']], ['Advanced', ['tableOfContents', 'syncedBlock']]])
  assert.deepEqual(filterInsertItems(items, null, 'accordion').map((i) => i.type), ['toggle'])
  assert.deepEqual(filterInsertItems(items, null, 'toc').map((i) => i.type), ['tableOfContents'])
  assert.equal(blockTypeFor(items, 'audio'), 'audio')
})
