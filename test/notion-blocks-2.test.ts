// TES-723: more of Notion's blocks in rich text. Columns, equation, button and breadcrumb are built-in block types like
// the TES-722 blocks; a toggle heading is a heading with `toggle: true`. Each is written by agents as a value or in
// Markdown (markdownToBlocks / blocksToMarkdown read each other's forms), validated with stable codes, typed (typegen,
// JSON Schema), described in the digest, and rendered by the SDK (separe/portable-text) without JavaScript.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './fields-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { schemaDigest } from '../src/schema/digest.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { describeFieldTypeDef, expandSchema, getFieldType } from '../src/schema/fields/index.ts'
import { blocksToMarkdown, markdownToBlocks } from '../src/content/markdown.ts'
import { runQuery, viewFromDocs } from '../src/query/index.ts'
import { toHTML, toMarkdown, foldToggleHeadings, buttonHref } from '../sdk/portable-text.js'
import type { SchemaDefinition } from '../src/schema/types.ts'

const BODY = [{ type: 'block', of: [{ type: 'mention', to: [{ type: 'page' }] }] }, { type: 'image' }, { type: 'toggle' }, { type: 'tableOfContents' },
  { type: 'columns' }, { type: 'equation' }, { type: 'button' }, { type: 'breadcrumb' }]
const SCHEMA: SchemaDefinition = { types: [
  { name: 'page', type: 'document', tree: {}, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: BODY as never }] } as never,
  // Text only: the new blocks' Markdown stays text here (toggle headings work everywhere: they are headings).
  { name: 'post', type: 'document', fields: [{ name: 'body', type: 'array', of: [{ type: 'block' }] }] },
] }
const span = (text: string) => ({ _type: 'span', text })
const para = (text: string) => ({ _type: 'block', style: 'normal', children: [span(text)] })
const types = (body: any[]) => body.map((b) => (b._type === 'block' ? `${b.style}${b.toggle ? '+toggle' : ''}` : b._type))
const md = (m: any[]) => markdownToBlocks(m.join('\n'), { columns: true, equation: true, button: true, breadcrumb: true, toggle: true, tableOfContents: true }) as any[]

test('the block types are registered, member-only, and a schema using them is valid', () => {
  assert.deepEqual(checkSchema(SCHEMA), [])
  for (const n of ['columns', 'equation', 'button', 'breadcrumb']) {
    const d = describeFieldTypeDef(getFieldType(n)!)
    assert.equal(d.stores, 'json', n)
    assert.ok(d.agentHint.includes(`"_type":"${n}"`), `${n} hint: ${d.agentHint}`)
    assert.ok(d.description.includes('Markdown'), `${n} names its Markdown form`)
  }
  const bad = checkSchema({ types: [{ name: 'x', type: 'document', fields: [{ name: 'e', type: 'equation' }, { name: 'b', type: 'array', of: [{ type: 'block' }, { type: 'columns', of: [{ type: 'image' }] }] }] }] } as never)
  assert.ok(bad.some((i) => i.path === 'types[0].fields[0].type' && /block of rich text/.test(i.message)), JSON.stringify(bad))
  assert.ok(bad.some((i) => i.path === 'types[0].fields[1].of[1].of' && /needs \{ "type": "block" \}/.test(i.message)), JSON.stringify(bad))
})

test('a column holds what the text holds, without columns and a table of contents; a toggle holds no columns', () => {
  const body = expandSchema(SCHEMA).types[0].fields.find((f) => f.name === 'body')!
  const of = (t: string) => ((body.of ?? []).find((m) => m.type === t)!.of ?? []).map((m) => m.type)
  assert.deepEqual(of('columns'), ['block', 'image', 'toggle', 'equation', 'button', 'breadcrumb'])
  assert.deepEqual(of('toggle'), ['block', 'image', 'equation', 'button', 'breadcrumb'])
  // A toggle inside a column has its own body members.
  const inColumn = (body.of ?? []).find((m) => m.type === 'columns')!.of!.find((m) => m.type === 'toggle')!
  assert.ok(Array.isArray(inColumn.of) && inColumn.of.length > 1)
})

test('columns: 2 to 4 columns of rich text; Markdown bodies; stable codes', () => {
  const { write } = setup(SCHEMA)
  const r = write('page', { body: [{ _type: 'columns', columns: ['**Left** side', [para('Right side')]] }] })
  assert.deepEqual([...r.codes, ...r.warn], [])
  const cols = r.doc.body[0].columns
  assert.deepEqual(cols.map((c: any) => c._type), ['column', 'column'])
  assert.ok(cols.every((c: any) => typeof c._key === 'string' && c._key))
  assert.equal(cols[0].body[0].children[0].marks[0], 'strong')
  const one = write('page', { body: [{ _type: 'columns', columns: [{ body: 'Alone' }] }] })
  assert.ok(one.codes.includes('body[0].columns:min'), one.codes.join())
  const five = write('page', { body: [{ _type: 'columns', columns: ['a', 'b', 'c', 'd', 'e'] }] })
  assert.ok(five.codes.includes('body[0].columns:max'), five.codes.join())
  // A column holds no columns of its own.
  const nested = write('page', { body: [{ _type: 'columns', columns: [{ body: [{ _type: 'columns', columns: ['x', 'y'] }] }, 'b'] }] })
  assert.ok(nested.codes.some((c) => /^body\[0\]\.columns\[[^\]]+\]\.body\[0\]:unknown_member_type$/.test(c)), nested.codes.join())
  const bad = write('page', { body: [{ _type: 'columns', columns: 'nope' }] })
  assert.ok(bad.codes.includes('body[0].columns:type_mismatch'), bad.codes.join())
})

test('toggle headings: a heading with toggle: true; on other blocks it goes away; a wrong value is an error', () => {
  const { write } = setup(SCHEMA)
  const r = write('post', { body: [
    { _type: 'block', style: 'h2', toggle: 'true', children: [span('Folds')] }, para('Inside'),
    { _type: 'block', style: 'normal', toggle: true, children: [span('Not a heading')] },
    { _type: 'block', style: 'h3', toggle: false, children: [span('Plain heading')] },
  ] })
  assert.deepEqual(types(r.doc.body), ['h2+toggle', 'normal', 'normal', 'h3'])
  assert.equal('toggle' in r.doc.body[2], false)
  assert.equal('toggle' in r.doc.body[3], false)
  assert.deepEqual([...r.codes, ...r.warn], [])
  const bad = write('post', { body: [{ _type: 'block', style: 'h2', toggle: 'yes', children: [span('x')] }] })
  assert.ok(bad.codes.includes('body[0].toggle:type_mismatch'), bad.codes.join())
})

test('equation, button and breadcrumb: loose input becomes the stored shape', () => {
  const { write } = setup(SCHEMA)
  write('page', { title: 'Pricing' })
  const r = write('page', { body: [
    { _type: 'equation', latex: '$$ E = mc^2 $$' }, { _type: 'equation', tex: '\\[a^2 + b^2 = c^2\\]' },
    { _type: 'button', text: 'Read more', href: 'https://example.com', variant: 'ghost' },
    { _type: 'button', label: 'Pricing', link: { kind: 'internal', reference: { _ref: 'doc1' } }, style: 'primary' },
    { _type: 'breadcrumb', trail: [{ title: 'never stored' }] },
  ] })
  const [e1, e2, b1, b2, bc] = r.doc.body
  assert.deepEqual([e1.latex, e2.latex], ['E = mc^2', 'a^2 + b^2 = c^2'])
  assert.deepEqual([b1.label, b1.link.kind, b1.link.href, b1.style], ['Read more', 'external', 'https://example.com', 'outline'])
  assert.deepEqual([b2.link.kind, b2.link.reference._ref, 'style' in b2], ['internal', 'doc1', false])
  assert.deepEqual(Object.keys(bc).filter((k) => !k.startsWith('_')), [])
  assert.deepEqual([...r.codes, ...r.warn], [])
  const bad = write('page', { body: [{ _type: 'button', label: 3, style: 'huge' }, { _type: 'equation', latex: 7 }, { _type: 'breadcrumb', depth: 2 }] })
  for (const c of ['body[0].label:type_mismatch', 'body[0].style:not_in_list', 'body[1].latex:type_mismatch']) assert.ok(bad.codes.includes(c), `${c} in ${bad.codes.join()}`)
  assert.ok(bad.warn.includes('body[2].depth:unknown_field'), bad.warn.join())
})

test('Markdown on write: columns, an equation, a button, a breadcrumb and toggle headings', () => {
  const { write } = setup(SCHEMA)
  const r = write('page', { body: [
    '[breadcrumb]', '',
    '<details>', '<summary><h2>Questions &amp; answers</h2></summary>', '', 'Folded text', '', '</details>', '',
    '<div class="columns">', '<div class="column">', '', '## Left', '', '- one', '', '</div>', '<div class="column">', '', '$$', 'x^2', '$$', '', '</div>', '</div>', '',
    '$$ \\int_0^1 x\\,dx $$', '',
    '[button secondary: Read the \\[docs\\]](doc:doc9#install)', '[button: Write to us](mailto:hello@example.com)',
  ].join('\n') })
  assert.deepEqual(types(r.doc.body), ['breadcrumb', 'h2+toggle', 'normal', 'columns', 'equation', 'button', 'button'])
  const [, h, , cols, eq, b1, b2] = r.doc.body
  assert.equal(h.children[0].text, 'Questions & answers')
  assert.deepEqual(cols.columns.map((c: any) => types(c.body)), [['h2', 'normal'], ['equation']])
  assert.equal(cols.columns[1].body[0].latex, 'x^2')
  assert.equal(eq.latex, '\\int_0^1 x\\,dx')
  assert.deepEqual([b1.label, b1.style, b1.link.kind, b1.link.reference._ref, b1.link.anchor], ['Read the [docs]', 'secondary', 'internal', 'doc9', 'install'])
  assert.deepEqual([b2.link.kind, b2.link.href], ['email', 'hello@example.com'])
  // Where the field has none of these blocks, the lines stay text (a toggle heading is still a heading).
  const post = write('post', { body: '[breadcrumb]\n\n$$ x $$\n\n<details>\n<summary><h3>Still folds</h3></summary>\n\nText\n\n</details>' })
  assert.deepEqual(types(post.doc.body), ['normal', 'normal', 'h3+toggle', 'normal'])
})

test('blocksToMarkdown writes forms that markdownToBlocks reads back', () => {
  const blocks = md([
    '[breadcrumb]', '', '<details>', '<summary><h2>Fold *me*</h2></summary>', '', 'Inside', '', '<details>', '<summary><h3>Deeper</h3></summary>', '', '- item', '', '</details>', '', '</details>', '',
    '## After', '', '<div class="columns">', '<div class="column">', '', 'A', '', '</div>', '<div class="column">', '</div>', '<div class="column">', '', 'C', '', '</div>', '</div>', '',
    '$$', 'a \\over b', '$$', '', '[button outline: Go](https://example.com/x)', '', '[button: Home](doc:home)',
  ])
  const text = blocksToMarkdown(blocks)
  assert.match(text, /^\[breadcrumb\]\n\n<details>\n<summary><h2>Fold \*me\*<\/h2><\/summary>/)
  assert.match(text, /\[button outline: Go\]\(https:\/\/example\.com\/x\)/)
  assert.match(text, /\[button: Home\]\(doc:home\)/)
  const again = md([text])
  const shape = (bs: any[]): unknown => bs.map((b) => b._type === 'block' ? [b.style, !!b.toggle, b.listItem ?? null, b.children.map((c: any) => c.text).join('')]
    : b._type === 'columns' ? ['columns', b.columns.map((c: any) => shape(c.body ?? []))] : [b._type, b.latex ?? b.label ?? null, b.style ?? null])
  assert.deepEqual(shape(again), shape(blocks))
  assert.deepEqual(types(blocks), ['breadcrumb', 'h2+toggle', 'normal', 'h3+toggle', 'normal', 'h2', 'columns', 'equation', 'button', 'button'])
})

test('typegen, JSON Schema and the schema digest describe the blocks', () => {
  const ts = generateTypes(SCHEMA, ['en'])
  for (const t of ['SepareColumns<', 'SepareEquation', 'SepareButton', 'SepareBreadcrumb', 'toggle?: boolean']) assert.ok(ts.includes(t), t)
  const js = JSON.stringify(schemaJsonSchema(SCHEMA, { locales: ['en'] } as never))
  assert.ok(js.includes('"minItems":2') && js.includes('"maxItems":4'), 'columns bounds')
  assert.ok(js.includes('separe.equation') && js.includes('separe.breadcrumb') && js.includes('"secondary"'), 'equation, breadcrumb, button')
  const digest = schemaDigest(new SchemaIndex(SCHEMA), { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.match(digest, /columns\{block,image,toggle/)
  for (const n of ['equation', 'button', 'breadcrumb']) assert.ok(digest.includes(n), n)
})

test('GROQ: a breadcrumb projects the page\'s trail with ^._id, a button its URL with separe::href', () => {
  const docs = [
    { _id: 'root', _type: 'page', title: 'Docs' },
    { _id: 'mid', _type: 'page', title: 'Guides', parent: { _type: 'reference', _ref: 'root' } },
    { _id: 'leaf', _type: 'page', title: 'Columns', parent: { _type: 'reference', _ref: 'mid' }, body: [
      { _type: 'breadcrumb', _key: 'bc' }, { _type: 'button', _key: 'bt', label: 'Up', link: { _type: 'link', kind: 'external', href: '/docs' } },
    ] },
  ]
  const r = runQuery('*[_id == "leaf"][0]{ body[]{ ..., _type == "breadcrumb" => { "trail": separe::ancestors(^._id){ _id, title }, "current": ^.title }, _type == "button" => { "href": separe::href(link) } } }', viewFromDocs(docs as never)) as any
  assert.deepEqual(r.body[0].trail.map((t: any) => t.title), ['Docs', 'Guides'])
  assert.equal(r.body[0].current, 'Columns')
  assert.equal(r.body[1].href, '/docs')
  const html = toHTML(r.body)
  assert.match(html, /<nav class="breadcrumb" aria-label="Breadcrumb"><ol><li>Docs<\/li><li>Guides<\/li><li aria-current="page">Columns<\/li><\/ol><\/nav>/)
  assert.match(html, /<a class="button" data-style="primary" href="\/docs">Up<\/a>/)
})

test('the SDK renders the blocks without JavaScript', () => {
  const h2 = { _type: 'block', _key: 'h2a', style: 'h2', toggle: true, children: [span('Fold')] }
  const h3 = { _type: 'block', _key: 'h3a', style: 'h3', toggle: true, children: [span('Inner')] }
  const next = { _type: 'block', _key: 'h2b', style: 'h2', children: [span('Next')] }
  const blocks = [h2, para('a'), h3, { _type: 'block', listItem: 'bullet', children: [span('li')] }, next, para('after')]
  const folded = foldToggleHeadings(blocks) as any[]
  assert.deepEqual(folded.map((b) => b._type), ['toggleHeading', 'block', 'block'])
  assert.deepEqual(folded[0].body.map((b: any) => b._type), ['block', 'toggleHeading'])
  assert.equal(foldToggleHeadings([para('x')])[0]._type, 'block')
  const html = toHTML(blocks)
  assert.equal(html, '<details class="toggle-heading"><summary><h2 id="h2a">Fold</h2></summary><p>a</p><details class="toggle-heading"><summary><h3 id="h3a">Inner</h3></summary><ul><li>li</li></ul></details></details><h2 id="h2b">Next</h2><p>after</p>')
  // A table of contents inside a folded section lists every heading of the text.
  assert.match(toHTML([h2, { _type: 'tableOfContents' }, next]), /<a href="#h2b">Next<\/a>/)
  assert.equal(toHTML([{ _type: 'columns', columns: [{ body: [para('L')] }, { body: [para('R')] }] }]), '<div class="columns" data-columns="2"><div class="column"><p>L</p></div><div class="column"><p>R</p></div></div>')
  assert.equal(toHTML([{ _type: 'equation', latex: 'a<b' }]), '<div class="equation" data-latex="a&lt;b"><code class="language-latex">a&lt;b</code></div>')
  assert.equal(toHTML([{ _type: 'button', label: 'Go', link: { kind: 'external', href: 'javascript:alert(1)' } }]), '', 'an unsafe URL renders no button')
  assert.equal(toHTML([{ _type: 'button', label: 'Mail', link: { kind: 'email', href: 'a@b.co' }, style: 'secondary' }]), '<p class="button-block"><a class="button" data-style="secondary" href="mailto:a@b.co">Mail</a></p>')
  assert.equal(toHTML([{ _type: 'button', label: 'Doc', link: { kind: 'internal', reference: { _ref: 'x' } } }]), '', 'an internal link needs its projected href')
  assert.equal(buttonHref({ href: '/p', link: { kind: 'external', href: '/q' } }), '/p')
  assert.equal(toHTML([{ _type: 'breadcrumb' }]), '')
  assert.equal(toHTML([{ _type: 'columns', columns: [] }]), '')
  // Markdown: the same forms the server reads.
  const text = toMarkdown([...blocks, { _type: 'equation', latex: 'x' }, { _type: 'button', label: 'Go', href: '/go' }, { _type: 'breadcrumb', trail: [{ title: 'Docs', href: '/docs' }], current: 'Here' }])
  assert.match(text, /^<details>\n<summary><h2>Fold<\/h2><\/summary>\n\na\n\n<details>\n<summary><h3>Inner<\/h3><\/summary>\n\n- li\n\n<\/details>\n\n<\/details>\n\n## Next/)
  assert.match(text, /\$\$\nx\n\$\$\n\n\[Go\]\(\/go\)\n\n\[Docs\]\(\/docs\) › Here$/)
})
