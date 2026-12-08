// TES-722: Notion's basic blocks in rich text. To-do items are a list kind of text blocks ({ listItem: "todo", checked });
// divider, callout, toggle and tableOfContents are built-in block types like gallery and code. Each is written and read
// by agents in Markdown (markdownToBlocks / blocksToMarkdown), validated with stable codes, typed (typegen, JSON Schema)
// and rendered by the SDK (separe/portable-text). A schema object type with the same name still wins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './fields-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { schemaDigest } from '../src/schema/digest.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { describeFieldTypeDef, getFieldType } from '../src/schema/fields/index.ts'
import { blocksToMarkdown, markdownToBlocks } from '../src/content/markdown.ts'
import { toHTML, toMarkdown, headingsOf, fileMeta } from '../sdk/portable-text.js'
import { PAGE_BODY_MEMBERS } from '../src/schema/builder.ts'
import { noteTypeDefs } from '../src/notes/model.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'

const BODY = [{ type: 'block', of: [{ type: 'mention', to: [{ type: 'page' }] }] }, { type: 'image' }, { type: 'code' }, { type: 'callout' }, { type: 'divider' }, { type: 'toggle' }, { type: 'tableOfContents' }]
const SCHEMA: SchemaDefinition = { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: BODY as never }] },
  // Lists restricted: no to-do items here.
  { name: 'post', type: 'document', fields: [{ name: 'body', type: 'array', of: [{ type: 'block', options: { lists: ['bullet', 'number'] } }] }] },
] }
const span = (text: string) => ({ _type: 'span', text })
const types = (body: any[]) => body.map((b) => (b._type === 'block' ? (b.listItem ? `${b.listItem}${b.listItem === 'todo' ? (b.checked ? ':x' : ':_') : ''}` : b.style) : b._type))

test('the block types are registered, member-only, and a schema using them is valid', () => {
  assert.deepEqual(checkSchema(SCHEMA), [])
  for (const n of ['divider', 'callout', 'toggle', 'tableOfContents']) {
    const d = describeFieldTypeDef(getFieldType(n)!)
    assert.equal(d.stores, 'json', n)
    assert.ok(d.agentHint.includes(`"_type":"${n}"`), `${n} hint: ${d.agentHint}`)
    assert.ok(d.description.includes('Markdown'), `${n} names its Markdown form`)
  }
  const bad = checkSchema({ types: [{ name: 'x', type: 'document', fields: [{ name: 'c', type: 'callout' }, { name: 'b', type: 'array', of: [{ type: 'block' }, { type: 'toggle', of: [{ type: 'image' }] }] }] }] } as never)
  assert.ok(bad.some((i) => i.path === 'types[0].fields[0].type' && /block of rich text/.test(i.message)), JSON.stringify(bad))
  assert.ok(bad.some((i) => i.path === 'types[0].fields[1].of[1].of' && /needs \{ "type": "block" \}/.test(i.message)), JSON.stringify(bad))
})

test('to-do items: a list kind of text blocks with checked; aliases, Markdown and restricted lists', () => {
  const { write } = setup(SCHEMA)
  const r = write('page', { body: [
    { _type: 'block', listItem: 'todo', checked: true, children: [span('Done')] },
    { _type: 'block', listItem: 'checkbox', children: [span('Open')] },
    { _type: 'block', checked: false, children: [span('Implied')] },
    { _type: 'block', listItem: 'bullet', checked: true, children: [span('Left over')] },
  ] })
  assert.deepEqual(types(r.doc.body), ['todo:x', 'todo:_', 'todo:_', 'bullet'])
  assert.equal(r.doc.body[0].level, 1)
  assert.equal('checked' in r.doc.body[3], false, 'a bullet keeps no checked')
  assert.deepEqual([...r.codes, ...r.warn], [])
  const bad = write('page', { body: [{ _type: 'block', listItem: 'todo', checked: 'yes', children: [span('x')] }, { _type: 'block', listItem: 'star', children: [span('y')] }] })
  assert.ok(bad.codes.includes('body[0].checked:type_mismatch'), bad.codes.join())
  assert.ok(bad.codes.includes('body[1].listItem:not_in_list'), bad.codes.join())
  // A field whose block member lists only bullets and numbers takes no to-do items, and "- [ ]" stays text there.
  const post = write('post', { body: [{ _type: 'block', listItem: 'todo', children: [span('No')] }] })
  assert.ok(post.codes.includes('body[0].listItem:not_in_list'), post.codes.join())
  const md = write('post', { body: '- [ ] stays a bullet' })
  assert.deepEqual(types(md.doc.body), ['bullet'])
  assert.equal(md.doc.body[0].children[0].text, '[ ] stays a bullet')
})

test('Markdown on write: to-do items, dividers, callouts, toggles and a table of contents', () => {
  const { write } = setup(SCHEMA)
  const r = write('page', { body: [
    '[TOC]', '', '## Plan', '', '- [ ] Draft', '- [x] Review', '   - [ ] Nested', '', '---', '', '* * *', '',
    '> [!WARNING]', '> Check the **dates**', '> twice', '', '> [!TIP] Short', '', '> A plain quote', '',
    '<details>', '<summary>More &amp; less</summary>', '', 'Hidden text with @[Home](doc:home)', '', '- [x] Inside', '', '</details>', '',
    '<details><summary>Empty</summary></details>',
  ].join('\n') })
  assert.deepEqual(types(r.doc.body), ['tableOfContents', 'h2', 'todo:_', 'todo:x', 'todo:_', 'divider', 'divider', 'callout', 'callout', 'blockquote', 'toggle', 'toggle'])
  const b = r.doc.body
  assert.equal(b[4].level, 2)
  assert.deepEqual([b[5].style, b[6].style], [undefined, 'dots'])
  assert.deepEqual([b[7].tone, b[7].text], ['warning', 'Check the **dates**\ntwice'], 'a callout keeps its text plain')
  assert.deepEqual([b[8].tone, b[8].text], ['success', 'Short'])
  assert.equal(b[10].title, 'More & less')
  assert.deepEqual(types(b[10].body), ['normal', 'todo:x'])
  assert.equal(b[10].body[0].children[1]._type, 'mention', 'a toggle\'s body takes the mentions of the text around it')
  assert.equal(b[11].body, undefined)
  assert.ok(r.codes.every((c) => c.endsWith('reference_missing') || c.includes('mention')), r.codes.join())

  // And back: blocksToMarkdown writes the forms markdownToBlocks reads.
  const md = blocksToMarkdown(b)
  for (const want of ['[TOC]', '## Plan', '- [ ] Draft', '- [x] Review', '   - [ ] Nested', '---', '* * *', '> [!WARNING]\n> Check the **dates**\n> twice', '> [!SUCCESS]\n> Short', '<details>\n<summary>More &amp; less</summary>', '- [x] Inside', '</details>']) assert.ok(md.includes(want), `missing ${JSON.stringify(want)} in\n${md}`)
  const again = write('page', { body: md })
  assert.deepEqual(types(again.doc.body), types(b))
  assert.equal(again.doc.body[7].text, b[7].text)
})

test('the block values: normalize loose input, report bad values with stable codes', () => {
  const { write } = setup(SCHEMA)
  const r = write('page', { body: [
    { _type: 'divider', style: 'dotted' }, { _type: 'divider', style: 'hr' },
    { _type: 'callout', tone: 'TIP', body: 'Old key' }, { _type: 'callout', text: 'Default tone' },
    { _type: 'toggle', summary: 'Q', content: 'A **bold** answer' },
    { _type: 'tableOfContents' },
  ] })
  const b = r.doc.body
  assert.equal(b[0].style, 'dots')
  assert.equal(b[1].style, undefined)
  assert.deepEqual([b[2].tone, b[2].text, b[2].body], ['success', 'Old key', undefined])
  assert.equal(b[4].title, 'Q')
  assert.equal(b[4].body[0].children[1].marks[0], 'strong')
  assert.deepEqual([...r.codes, ...r.warn], [])
  const bad = write('page', { body: [
    { _type: 'divider', style: 'wavy' }, { _type: 'callout', tone: 'purple', text: 3, icon: 'x' },
    { _type: 'toggle', title: 1, body: 'x'.length ? 5 : [] }, { _type: 'toggle', title: 'T', body: [{ _type: 'toggle', title: 'nested' }] },
    { _type: 'tableOfContents', depth: 2 },
  ] })
  for (const want of ['body[0].style:not_in_list', 'body[1].tone:not_in_list', 'body[1].text:type_mismatch', 'body[2].title:type_mismatch', 'body[2].body:type_mismatch']) assert.ok(bad.codes.includes(want), `${want} in ${bad.codes.join()}`)
  assert.ok(bad.codes.some((c) => c.startsWith('body[3].body[0]') && c.endsWith('unknown_member_type')), `no toggles in a toggle: ${bad.codes.join()}`)
  assert.ok(bad.warn.includes('body[1].icon:unknown_field'), bad.warn.join())
  assert.ok(bad.warn.includes('body[4].depth:unknown_field'), bad.warn.join())
})

test('a schema object named callout or divider wins; Markdown reads into it when it has the built-in shape', () => {
  const schema: SchemaDefinition = { types: [{ name: 'post', type: 'document', fields: [{ name: 'body', type: 'array', of: [
    { type: 'block' },
    { type: 'object', name: 'callout', fields: [{ name: 'tone', type: 'string', options: { list: ['info', 'warning', 'success'] } }, { name: 'text', type: 'text' }] },
    { type: 'object', name: 'divider', fields: [{ name: 'style', type: 'string' }] },
    { type: 'object', name: 'toggle', fields: [{ name: 'label', type: 'string' }] },
  ] }] }] } as never
  assert.deepEqual(checkSchema(schema), [])
  const { write } = setup(schema)
  const r = write('post', { body: '> [!WARNING]\n> Careful\n\n---\n\n<details><summary>Not a toggle here</summary></details>\n\n> [!NOTE]\n> A tone the object lacks' })
  assert.deepEqual(types(r.doc.body), ['callout', 'divider', 'normal', 'callout'])
  assert.deepEqual(r.doc.body.filter((b: any) => b._type === 'callout').map((b: any) => b.tone), ['warning', 'info'], 'a tone outside the list becomes info')
  assert.deepEqual(r.codes, [])
  const own = write('post', { body: [{ _type: 'toggle', label: 'Mine' }] })
  assert.deepEqual([...own.codes, ...own.warn], [])
})

test('typegen, JSON Schema and the agent digest know the blocks; a toggle\'s body has the siblings', () => {
  const ts = generateTypes(SCHEMA, ['en'])
  for (const want of ['export interface SepareDivider', 'export interface SepareCallout', 'export interface SepareToggle<TBody = PortableTextBlock[]>', 'export interface SepareTableOfContents',
    'listItem?: "bullet" | "number" | "todo"', 'checked?: boolean', '(SepareCallout & { _type: "callout"; _key: string })']) assert.ok(ts.includes(want), `missing ${want}`)
  assert.match(ts, /SepareToggle<Array<[^>]*SepareCallout/, 'the toggle body holds the callout member too')
  const js = schemaJsonSchema(SCHEMA, { locales: ['en'] }) as any
  for (const d of ['separe.divider', 'separe.callout', 'separe.tableOfContents']) assert.ok(js.$defs[d], d)
  assert.deepEqual(js.$defs['separe.block'].properties.listItem.enum, ['bullet', 'number', 'todo'])
  const idx = new SchemaIndex(SCHEMA)
  const toggle = idx.get('page')!.fields.find((f) => f.name === 'body')!.of!.find((m) => m.type === 'toggle')!
  assert.deepEqual(toggle.of!.map((m) => m.type), ['block', 'image', 'code', 'callout', 'divider'])
  assert.equal(toggle.of![0].of![0].type, 'mention')
  const digest = schemaDigest(idx, { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.match(digest, /callout/)
  assert.match(digest, /toggle\{block,image,code,callout,divider\}/)
})

test('defaults: a Notion-style body (and a project note) holds the blocks; a note\'s toggles take mentions', () => {
  const kinds = PAGE_BODY_MEMBERS.map((m) => m.type)
  for (const k of ['audio', 'file', 'callout', 'divider', 'toggle', 'tableOfContents']) assert.ok(kinds.includes(k), k)
  const note = noteTypeDefs(['page'])[0]
  const toggle = note.fields.find((f) => f.name === 'body')!.of!.find((m) => m.type === 'toggle')!
  assert.ok(toggle.of!.some((m) => m.type === 'block' && m.of?.some((x) => x.type === 'mention')), JSON.stringify(toggle))
  assert.ok(!toggle.of!.some((m) => m.type === 'toggle' || m.type === 'tableOfContents'))
})

test('SDK: toHTML renders to-dos, heading ids and the built-in blocks; toMarkdown writes their forms', () => {
  const blocks = [
    { _type: 'tableOfContents', _key: 'toc' },
    { _type: 'block', _key: 'h1a', style: 'h2', markDefs: [], children: [span('Intro <1>')] },
    { _type: 'block', _key: 'h3a', style: 'h4', markDefs: [], children: [span('Deep')] },
    { _type: 'block', _key: 'h2b', style: 'h2', markDefs: [], children: [span('Next')] },
    { _type: 'block', listItem: 'todo', level: 1, checked: true, markDefs: [], children: [span('Done')] },
    { _type: 'block', listItem: 'todo', level: 1, markDefs: [], children: [span('Open')] },
    { _type: 'block', listItem: 'bullet', level: 1, markDefs: [], children: [span('Bullet')] },
    { _type: 'divider' }, { _type: 'divider', style: 'dots' },
    { _type: 'callout', tone: 'warning', text: 'Be <careful>\nreally' }, { _type: 'callout', tone: 'bogus', text: 'Info' }, { _type: 'callout' },
    { _type: 'toggle', title: 'Q?', body: [{ _type: 'block', markDefs: [], children: [span('A.')] }] },
    { _type: 'file', asset: { url: 'https://cdn.example/f.pdf', originalFilename: 'Guide.pdf', mimeType: 'application/pdf', size: 2_400_000 } },
    { _type: 'file', asset: { url: 'javascript:alert(1)' } },
  ]
  const html = toHTML(blocks)
  for (const want of [
    '<nav class="toc" aria-label="Table of contents"><ol><li><a href="#h1a">Intro &lt;1&gt;</a><ol><li><a href="#h3a">Deep</a></li></ol></li><li><a href="#h2b">Next</a></li></ol></nav>',
    '<h2 id="h1a">Intro &lt;1&gt;</h2>',
    '<ul class="todo-list"><li class="todo-item" data-checked="true"><input type="checkbox" disabled checked> Done</li><li class="todo-item" data-checked="false"><input type="checkbox" disabled> Open</li></ul><ul><li>Bullet</li></ul>',
    '<hr class="divider"><hr class="divider divider-dots">',
    '<aside class="callout" data-tone="warning" role="note">Be &lt;careful&gt;<br/>really</aside><aside class="callout" data-tone="info" role="note">Info</aside>',
    '<details class="toggle"><summary>Q?</summary><p>A.</p></details>',
    '<p class="file"><a href="https://cdn.example/f.pdf" download>Guide.pdf</a> <span class="file-meta">PDF · 2.3 MB</span></p>',
  ]) assert.ok(html.includes(want), `missing ${want}\n${html}`)
  assert.ok(!html.includes('javascript:'))
  assert.equal(toHTML([{ _type: 'callout', text: 'x' }], { components: { types: { callout: () => '<b>own</b>' } } }), '<b>own</b>')
  const md = toMarkdown(blocks)
  for (const want of ['- [Intro \\<1\\>](#h1a)', '   - [Deep](#h3a)', '- [x] Done\n- [ ] Open', '---\n\n* * *', '> [!WARNING]\n> Be <careful>\n> really', '> [!INFO]\n> Info', '<details>\n<summary>Q?</summary>\n\nA.\n\n</details>', '[Guide.pdf](https://cdn.example/f.pdf) (PDF · 2.3 MB)']) {
    assert.ok(md.includes(want), `missing ${JSON.stringify(want)} in\n${md}`)
  }
  assert.deepEqual(headingsOf(blocks).map((h) => [h.key, h.level]), [['h1a', 2], ['h3a', 4], ['h2b', 2]])
  assert.equal(fileMeta('image/svg+xml', 512), 'XML · 512 B')
  assert.equal(fileMeta('', 0), '')
})

test('markdownToBlocks reads the forms only where the field takes them', () => {
  const md = '- [x] a\n\n---\n\n> [!NOTE]\n> n\n\n[TOC]\n\n<details><summary>T</summary>\n\nx\n\n</details>'
  const plain = markdownToBlocks(md) as any[]
  assert.ok(plain.every((b) => b._type === 'block'), JSON.stringify(plain.map((b) => b._type)))
  assert.deepEqual([plain[0].listItem, plain[0].children[0].text], ['bullet', '[x] a'])
  const all = markdownToBlocks(md, { todo: true, divider: true, callout: true, toggle: true, tableOfContents: true })
  assert.deepEqual(all.map((b: any) => b._type === 'block' ? b.listItem : b._type), ['todo', 'divider', 'callout', 'tableOfContents', 'toggle'])
  assert.equal((all[2] as any).tone, 'note')
})
