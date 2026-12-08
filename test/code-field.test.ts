// TES-384 (0.40): the code field like @sanity/code-input: options.languages (the picker list, Sanity's
// languageAlternatives still works), options.language (the default), withFilename; the same value as the Portable Text
// code block; highlighted lines past the end warn; typegen narrows the language; the SDK renders lines (codeLines,
// codeToHTML with lines, and <Code> from separe/react).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { setup } from './fields-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { getFieldType, describeFieldTypeDef } from '../src/schema/fields/index.ts'
import { codeLines, codeLanguage, codeToHTML, htmlSerializers, withOptions } from '../sdk/portable-text-blocks.js'
import type { SchemaDefinition } from '../src/schema/types.ts'

const SCHEMA: SchemaDefinition = { types: [{
  name: 'snippet', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'example', type: 'code', options: { languages: ['typescript', { title: 'Shell', value: 'sh' }], language: 'typescript', withFilename: true } },
    { name: 'any', type: 'code' },
    { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'code' }] },
  ],
}] }

test('options: languages (names or { title, value }), a default language that must be in the list, withFilename', () => {
  assert.deepEqual(checkSchema(SCHEMA), [])
  const bad = checkSchema({ types: [{ name: 'x', type: 'document', fields: [
    { name: 'a', type: 'code', options: { languages: 'ts' } },
    { name: 'b', type: 'code', options: { languages: ['typescript'], language: 'python' } },
    { name: 'c', type: 'code', options: { languages: ['sh'], language: 'bash' } }, // an alias of a listed language is fine
    { name: 'd', type: 'code', options: { withFilename: 'yes' } },
  ] }] } as never)
  assert.ok(bad.some((i) => i.path === 'types[0].fields[0].options.languages'), JSON.stringify(bad))
  assert.ok(bad.some((i) => i.path === 'types[0].fields[1].options.language' && /python/.test(i.message)), JSON.stringify(bad))
  assert.ok(!bad.some((i) => i.path.startsWith('types[0].fields[2]')), JSON.stringify(bad))
  assert.ok(bad.some((i) => i.path.startsWith('types[0].fields[3]')), JSON.stringify(bad))
  const d = describeFieldTypeDef(getFieldType('code')!)
  assert.ok(d.optionsSchema && 'languages' in (d.optionsSchema as any).properties, 'the options schema lists languages')
})

test('validation: the language list, the default language on write, highlighted lines past the end warn', () => {
  const { write } = setup(SCHEMA)
  const def = write('snippet', { title: 'A', example: { code: 'const a = 1' } })
  assert.deepEqual(def.doc.example, { _type: 'code', code: 'const a = 1', language: 'typescript' })
  assert.deepEqual([...def.codes, ...def.warn], [])
  const other = write('snippet', { title: 'B', example: { code: 'print(1)', language: 'python' } })
  const issue = other.errors.find((e) => e.code === 'not_in_list')!
  assert.equal(issue.path, 'example.language')
  assert.match(issue.hint ?? '', /typescript, sh/)
  assert.deepEqual(write('snippet', { title: 'C', example: { code: 'ls', language: 'bash' } }).codes, [], 'aliases normalize into the list')
  const past = write('snippet', { title: 'D', any: { code: 'a\nb\n', highlightedLines: [2, 3, 7] } })
  const w = past.warnings.find((x) => x.code === 'code_line_out_of_range')!
  assert.equal(w.path, 'any.highlightedLines')
  assert.deepEqual(w.received, [3, 7])
  assert.ok(w.hint?.includes('1 to 2'))
  assert.equal(past.valid, true, 'a warning, not an error')
})

test('the field and the Portable Text block store the same value, so content moves between them', () => {
  const { write } = setup(SCHEMA)
  const value = { code: 'echo hi\nexit 0', language: 'Shell', filename: 'run.sh', highlightedLines: '2' }
  const r = write('snippet', { title: 'E', any: value, body: [{ _type: 'code', _key: 'k1', ...value }] })
  assert.deepEqual([...r.codes, ...r.warn], [])
  const { _key, ...block } = r.doc.body[0]
  assert.equal(_key, 'k1')
  assert.deepEqual(block, r.doc.any)
  assert.deepEqual(r.doc.any, { _type: 'code', code: 'echo hi\nexit 0', language: 'sh', filename: 'run.sh', highlightedLines: [2] })
})

test('typegen narrows language to the listed names; the agent hint names them and the default', () => {
  const ts = generateTypes(SCHEMA, ['en'])
  assert.ok(ts.includes('export interface SepareCode<TLanguage extends string = string>'), ts)
  assert.ok(ts.includes('example?: SepareCode<"typescript" | "sh">'), ts)
  assert.ok(ts.includes('any?: SepareCode\n'), ts)
  const hint = getFieldType('code')!.agentHint!(SCHEMA.types[0].fields![1] as never)
  assert.match(hint, /Languages: typescript, sh/)
  assert.match(hint, /default "typescript"/)
})

test('SDK: codeLines, codeLanguage and codeToHTML with lines', () => {
  const value = { _type: 'code', code: 'a <b>\n  c\n\n', language: 'html"x', highlightedLines: [2, 9] }
  assert.deepEqual(codeLines(value), [{ number: 1, text: 'a <b>', highlighted: false }, { number: 2, text: '  c', highlighted: true }])
  assert.deepEqual(codeLines({ code: '  ' }), [])
  assert.deepEqual(codeLines(null), [])
  assert.equal(codeLanguage(value), 'htmlx')
  assert.equal(codeToHTML(value, { lines: true }),
    '<pre data-highlighted-lines="2,9"><code class="language-htmlx"><span class="line" data-line="1">a &lt;b&gt;\n</span><span class="line" data-line="2" data-highlighted="">  c\n</span></code></pre>')
  assert.equal(codeToHTML(value), '<pre data-highlighted-lines="2,9"><code class="language-htmlx">a &lt;b&gt;\n  c</code></pre>', 'without lines: unchanged')
  assert.match(withOptions(htmlSerializers, { lines: true }).code({ code: 'x' }), /<span class="line" data-line="1">x\n<\/span>/)
})

test('SDK: <Code> from separe/react renders the same structure (React stubbed)', async () => {
  // React is an optional peer and not installed at the root: resolve it to a createElement that records the tree.
  const stub = 'data:text/javascript,' + encodeURIComponent('export const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() })')
  const hooks = registerHooks({ resolve: (specifier, ctx, next) => (specifier === 'react' ? { url: stub, shortCircuit: true } : next(specifier, ctx)) })
  try {
    const { Code } = await import('../sdk/react.js')
    type El = { type: string; props: Record<string, unknown>; children: (El | string | null)[] }
    const el = Code({ value: { _type: 'code', code: 'one\ntwo', language: 'ts', filename: 'a.ts', highlightedLines: [2] }, className: 'x', lineNumbers: true }) as El
    assert.equal(el.type, 'figure')
    assert.equal(el.props.className, 'separe-code x')
    assert.equal(el.props['data-language'], 'ts')
    const [caption, pre] = el.children as El[]
    assert.deepEqual([caption.type, caption.children], ['figcaption', ['a.ts']])
    assert.equal(pre.props['data-line-numbers'], '')
    const code = pre.children[0] as El
    assert.equal(code.props.className, 'language-ts')
    const lines = code.children as El[]
    assert.deepEqual(lines.map((l) => [l.props['data-line'], l.props['data-highlighted'], l.children.join('')]), [[1, undefined, 'one\n'], [2, '', 'two\n']])
    const custom = Code({ value: { code: 'x' }, renderLine: (l: { number: number }, lang: string) => `#${l.number}${lang}`, showLanguage: true }) as El
    assert.equal(custom.children[0], null, 'no caption without a filename or language')
    assert.equal(((custom.children[1] as El).children[0] as El).children.flatMap((l) => (l as El).children).join(''), '#1\n')
    assert.equal(Code({ value: { code: '' } }), null)
    assert.equal(Code({ value: null }), null)
  } finally { hooks.deregister() }
})
