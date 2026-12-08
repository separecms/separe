// TES-327: Portable Text → Markdown in the SDK (separe/portable-text toMarkdown), the one converter for the SDK, the
// server (blocksToMarkdown for MCP and AI actions) and the GEO plugin, and its round trip through markdownToBlocks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toMarkdown, escapeMarkdown, markdownUrl } from '../sdk/portable-text.js'
import { blocksToMarkdown, markdownToBlocks, type Block } from '../src/content/markdown.ts'

let n = 0
const span = (text: string, marks: string[] = []) => ({ _type: 'span', _key: `s${n++}`, text, marks })
const block = (children: any[] | string, extra: Record<string, unknown> = {}): any =>
  ({ _type: 'block', _key: `b${n++}`, style: 'normal', markDefs: [], children: typeof children === 'string' ? [span(children)] : children, ...extra })

test('marks: decorators, nesting, whitespace outside the marks, merged neighbours, code spans are literal', () => {
  assert.equal(toMarkdown([block([span('Bold ', ['strong']), span('and '), span('both', ['strong', 'em']), span(' end')])]), '**Bold** and ***both*** end')
  assert.equal(toMarkdown([block([span('a', ['strong']), span('b', ['strong'])])]), '**ab**', 'adjacent spans with the same marks are one')
  assert.equal(toMarkdown([block([span('gone', ['strike-through']), span(' under', ['underline'])])]), '~~gone~~ under', 'underline has no Markdown')
  assert.equal(toMarkdown([block([span('run '), span(' a_b*c ', ['code']), span('!')])]), 'run  `a_b*c` !', 'no escaping inside code; spaces outside')
  assert.equal(toMarkdown([block([span('x `y` z', ['code'])])]), '``x `y` z``', 'a longer fence around backticks')
  assert.equal(toMarkdown([block([span('   ', ['strong'])])]), '', 'whitespace-only spans are not wrapped')
})

test('escaping: Markdown syntax in text stays literal, at the start of a line too', () => {
  assert.equal(toMarkdown([block('*not emphasis* and [brackets] <b> a_b | ~x~ \\')]), '\\*not emphasis\\* and \\[brackets\\] \\<b\\> a\\_b \\| \\~x\\~ \\\\')
  assert.equal(toMarkdown([block('# not a heading')]), '\\# not a heading')
  assert.equal(toMarkdown([block('- not a list')]), '\\- not a list')
  assert.equal(toMarkdown([block('1. not a list')]), '1\\. not a list')
  assert.equal(toMarkdown([block('> not a quote')]), '\\> not a quote')
  assert.equal(escapeMarkdown('2) x\n+ y'), '2\\) x\n\\+ y')
})

test('links: href, linkUrl for internal links, unsafe URLs keep only the text, encoded targets', () => {
  const b = block([span('site', ['l1']), span(' and '), span('doc', ['l2']), span(' and '), span('bad', ['l3'])], {
    markDefs: [{ _key: 'l1', _type: 'link', href: 'https://example.com/a (1)' }, { _key: 'l2', _type: 'internalLink', reference: { _ref: 'post-1' } }, { _key: 'l3', _type: 'link', href: 'javascript:alert(1)' }],
  })
  assert.equal(toMarkdown([b]), '[site](https://example.com/a%20%281%29) and doc and bad')
  assert.equal(toMarkdown([b], { linkUrl: (d: any) => (d._type === 'internalLink' ? `/posts/${d.reference._ref}` : null) }), '[site](https://example.com/a%20%281%29) and [doc](/posts/post-1) and bad')
  assert.equal(toMarkdown([block([span('bold link', ['strong', 'l1'])], { markDefs: [{ _key: 'l1', _type: 'link', href: '/x' }] })]), '[**bold link**](/x)')
  assert.equal(markdownUrl('java\tscript:alert(1)'), null)
  assert.equal(markdownUrl('mailto:a@b.test'), 'mailto:a@b.test')
})

test('lists: bullets and numbers, nesting, counters reset per list and level, a paragraph ends the list', () => {
  const md = toMarkdown([
    block('One', { listItem: 'number', level: 1 }), block('Two', { listItem: 'number', level: 1 }),
    block('Nested', { listItem: 'bullet', level: 2 }), block('Deeper', { listItem: 'number', level: 3 }),
    block('Three', { listItem: 'number', level: 1 }),
    block('Then a paragraph'),
    block('Again', { listItem: 'number', level: 1 }), block('Bullet', { listItem: 'bullet', level: 1 }),
  ])
  assert.equal(md, ['1. One', '2. Two', '   - Nested', '      1. Deeper', '3. Three', '', 'Then a paragraph', '', '1. Again', '- Bullet'].join('\n'))
  assert.equal(toMarkdown([block([span('line one\nline two')], { listItem: 'bullet', level: 1 })]), '- line one  \n  line two', 'continuation lines are indented')
})

test('blocks: headings, quotes with hard breaks; empty blocks are dropped', () => {
  assert.equal(toMarkdown([block('Title', { style: 'h1' }), block('', { style: 'h2' }), block('Sub', { style: 'h3' }), block([span('Q1\nQ2')], { style: 'blockquote' }), block('')]),
    '# Title\n\n### Sub\n\n> Q1  \n> Q2')
  assert.equal(toMarkdown(null), '')
  assert.equal(toMarkdown(block('single block')), 'single block')
})

test('custom blocks: types serializers, image default, unknown blocks skipped or passed to unknownType, inline objects', () => {
  const value = [
    block('Before'),
    { _type: 'image', _key: 'i1', alt: 'A cat', asset: { _ref: 'image-x' } },
    { _type: 'image', _key: 'i2', alt: 'A dog', url: 'https://cdn.test/dog.jpg' },
    { _type: 'callout', _key: 'c1', tone: 'info', body: [block('Inside *callout*')] },
    { _type: 'mystery', _key: 'm1', text: 'secret' },
    block([span('Press '), { _type: 'kbd', _key: 'k', key: 'Enter' }, span(' now')]),
  ]
  assert.equal(toMarkdown(value), 'Before\n\n*A cat*\n\n![A dog](https://cdn.test/dog.jpg)\n\nPress  now')
  const md = toMarkdown(value, {
    types: {
      callout: (node: any, ctx: any) => `> **${node.tone}:** ${ctx.toMarkdown(node.body)}`,
      kbd: (node: any, ctx: any) => (ctx.inline ? `<kbd>${ctx.escape(node.key)}</kbd>` : ''),
      image: (node: any) => `[image: ${node.alt}]`,
    },
    unknownType: (node: any) => `<!-- ${node._type} -->`,
  })
  assert.equal(md, 'Before\n\n[image: A cat]\n\n[image: A dog]\n\n> **info:** Inside \\*callout\\*\n\n<!-- mystery -->\n\nPress <kbd>Enter</kbd> now')
})

test('the server converter is the SDK one with a [type] placeholder for block objects', () => {
  assert.equal(blocksToMarkdown([block('Hi *there*'), { _type: 'image', _key: 'i' }, { _type: 'code', _key: 'c', code: 'x' }]), 'Hi \\*there\\*\n\n[image]\n\n[code]')
})

test('round trip: Markdown from toMarkdown reads back to the same blocks', () => {
  const strip = (blocks: any[]) => blocks.map((b) => ({
    style: b.style ?? 'normal', listItem: b.listItem, level: b.listItem ? b.level ?? 1 : undefined,
    text: b.children.map((c: any) => c.text).join(''),
    marks: b.children.filter((c: any) => c.text).map((c: any) => (c.marks ?? []).map((m: string) => b.markDefs.find((d: any) => d._key === m)?.href ?? m).join('+')),
  }))
  const original = [
    block('Heading with a_b', { style: 'h2' }),
    block([span('Plain *stars* and '), span('bold', ['strong']), span(', '), span('em', ['em']), span(', '), span('a_b', ['code']), span(', '), span('gone', ['strike-through']), span(' and a '), span('link', ['l1']), span('.')], { markDefs: [{ _key: 'l1', _type: 'link', href: 'https://example.com/x' }] }),
    block('# literal hash and 1. number'),
    block('First', { listItem: 'bullet', level: 1 }), block('Second', { listItem: 'bullet', level: 1 }),
    block('Nested 1', { listItem: 'number', level: 2 }), block('Deep', { listItem: 'bullet', level: 3 }), block('Nested 2', { listItem: 'number', level: 2 }),
    block('Back', { listItem: 'bullet', level: 1 }),
    block([span('Quoted\nsecond line')], { style: 'blockquote' }),
    block([span('Hard\nbreak')]),
  ]
  const md = toMarkdown(original)
  assert.deepEqual(strip(markdownToBlocks(md)), strip(original))
  // and a second pass is stable
  assert.equal(toMarkdown(markdownToBlocks(md)), md)
})

test('markdownToBlocks reads two- and four-space nested lists and backslash hard breaks', () => {
  const text = (md: string) => markdownToBlocks(md) as Block[] // text only: no linked view lines
  const two = text('- a\n  - b\n    - c\n- d')
  assert.deepEqual(two.map((b) => b.level), [1, 2, 3, 1])
  const four = text('1. a\n    1. b')
  assert.deepEqual(four.map((b) => [b.listItem, b.level]), [['number', 1], ['number', 2]])
  assert.equal(text('one\\\ntwo\nthree')[0].children.map((c) => c.text).join(''), 'one\ntwo three')
})
