// TES-019: typegen for query results. The scanner finds defineQuery() in sources; the inference types results from the
// schema. Golden files: test/fixtures/typegen/queries.generated.ts (many shapes) and examples/next-site/lib/separe.types.ts
// (the example's own queries). Regenerate both with UPDATE_GOLDEN=1 after an intended change, then review the diff;
// `npm run typecheck` compiles them with test/typegen-sdk-types.ts, which checks that client.fetch() picks the types up.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { scanSource, scanFiles } from '../sdk/cli/query-scan.ts'
import { generateQueryTypes, inferQueryType } from '../src/query/typegen.ts'
import { DEMO_SCHEMA as SEED_SCHEMA } from '../src/cli/seed.ts'
import type { SchemaDefinition, TypeDef } from '../src/schema/types.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { catalogFor } from '../src/mcp/server.ts'
import { parseCall } from '../src/mcp/api.ts'
import { resolveAccess } from '../src/auth/permissions.ts'

const ROOT = resolve(import.meta.dirname, '..')
const LOCALES = ['en', 'de'] // the demo's languages (English and German)
const SITES = ['main', 'blog']
const UPDATE = process.env.UPDATE_GOLDEN === '1'
// TES-555: the demo project's schema as its server serves it (and `separe typegen` reads it): the seed's types and those
// of the Blocks kit plugin, which the demo config loads and the seed uses in post bodies and the page builder.
const kit = (await import('../examples/plugins/blocks-kit/index.js' as string)) as { schemaTypes: TypeDef[] }
const DEMO_SCHEMA = { types: [...SEED_SCHEMA.types, ...kit.schemaTypes] } as SchemaDefinition

function golden(file: string, actual: string) {
  const path = join(ROOT, file)
  if (UPDATE) { writeFileSync(path, actual); return }
  assert.equal(actual, readFileSync(path, 'utf8'), `${file} is out of date: run UPDATE_GOLDEN=1 node --test test/query-typegen.test.ts and review the diff`)
}

// ------------------------------------------------------------------------------------------------ scanner

test('scanner: names, fragments, escapes, comments and strings that only mention defineQuery', () => {
  const src = [
    "import { defineQuery } from 'separe'",
    '// defineQuery("in a comment")',
    '/* defineQuery(`block comment`) */',
    'const s = "defineQuery(\'in a string\')"',
    'const FIELDS = `title, "slug": slug.current`',
    "const TYPE = 'post' // a plain constant",
    'export const POSTS_QUERY = defineQuery(`*[_type == "post"]{ ${FIELDS} }`)',
    "export const ONE: string = defineQuery('*[_id == $id][0]')",
    'export const NESTED = defineQuery(`count(${POSTS_QUERY})`)',
    'foo(defineQuery("count(*)"))',
    'const ESC = defineQuery("a\\n\\u0041\\x42 \\"q\\"")',
    'const CRLF = defineQuery(`*[\r\n]`)',
    "export default function Page() { return <p>Don't panic, it's fine</p> }",
    'const re = /["\']/g',
    "const LAST = defineQuery('*[_type == \"post\"][0]')",
  ].join('\n')
  const r = scanSource(src, 'q.ts')
  assert.deepEqual(r.issues, [])
  assert.deepEqual(r.queries.map((x) => [x.name, x.query, x.line]), [
    ['POSTS_QUERY', '*[_type == "post"]{ title, "slug": slug.current }', 7],
    ['ONE', '*[_id == $id][0]', 8],
    ['NESTED', 'count(*[_type == "post"]{ title, "slug": slug.current })', 9],
    [undefined, 'count(*)', 10],
    ['ESC', 'a\nAB "q"', 11],
    ['CRLF', '*[\n]', 12],
    ['LAST', '*[_type == "post"][0]', 16],
  ])
})

test('scanner: arguments it cannot resolve are reported with file and line, never guessed', () => {
  const r = scanSource([
    'const A = defineQuery(q)',
    'const B = defineQuery(`*[_type == ${type}]`)',
    'const C = defineQuery(`*[${A + 1}]`)',
    'const D = defineQuery(`${D}`)',
  ].join('\n'), 'bad.ts')
  assert.deepEqual(r.queries, [])
  assert.deepEqual(r.issues.map((i) => i.line), [1, 2, 3, 4])
  assert.match(r.issues[0].message, /must be a string literal or a template literal/)
  assert.match(r.issues[1].message, /\$\{type\} is not a string constant of this file/)
  assert.match(r.issues[2].message, /only \$\{NAME\} of a string constant/)
  assert.match(r.issues[3].message, /refers to itself/)
})

// ------------------------------------------------------------------------------------------------ inference

test('inference: _type filters, projections, references, arrays, conditionals and unknowns', () => {
  const t = (q: string) => inferQueryType(DEMO_SCHEMA, LOCALES, q)
  assert.equal(t('*[_type == "post"]'), 'Array<Post>')
  assert.equal(t('*[_type == "post"][0]'), 'Post | null')
  assert.equal(t('count(*[_type == "post"])'), 'number')
  assert.equal(t('*[_type == "post"][0...3].title'), 'Array<string>')
  assert.equal(t('*[_type == "post"][0].author[0].person->name'), 'string | null') // TES-569: the byline
  assert.equal(t('*[_type == "post"][0].author[role == "author"].role'), 'Array<"author" | "photos" | "editing" | "contributor"> | null')
  assert.equal(t('*[_type == "post"][0].categories[]->color'), 'Array<string | null> | null')
  assert.equal(t('*[_type == "post"].categories[]->color'), 'Array<string | null>')
  assert.equal(t('*[_type == "category"][0].title'), 'Localized<string> | null')
  assert.equal(t('*[_type == "category"][0].title.de'), 'string | null')
  assert.equal(t('separe::locale(*[_type == "category"][0].title, $lang)'), 'string | null')
  assert.equal(t('*[_type == "post" || _type == "author"]._type'), 'Array<"author" | "post">')
  assert.equal(t('*[_type == "post" && !(_type == "post")]'), 'Array<never>')
  assert.equal(t('*[_type == "post"]{"x": select(_type == "post" => 1, "no")}[0].x'), 'number | null')
  assert.equal(t('*[_type == "post"]{"x": coalesce(excerpt, title)}.x'), 'Array<string>')
  assert.equal(t('*[_type == "post"]{"x": coalesce(excerpt, _type)}.x'), 'Array<string>', 'string absorbs "post"')
  assert.equal(t('$param'), 'unknown')
  assert.equal(t('*[_type == "post"][0].nope'), 'null')
  assert.equal(t('*[_type == "post"] | score(title match "x")[0]._score'), 'number | null')
  assert.equal(t('*[_type == "post"][0]{_type == "post" => {title}, _type == "page" => {sections}}'), '{\n  title: string\n} | null')
  assert.equal(t('*[_type == "post"][0].mainImage.asset->metadata.dimensions.width'), 'number | null')
  assert.throws(() => inferQueryType(DEMO_SCHEMA, LOCALES, '*['), /end of query/)
})

test('golden: many query shapes against the demo schema (test/fixtures/typegen/queries.generated.ts)', () => {
  const file = 'test/fixtures/typegen/queries.ts'
  const { queries, issues } = scanSource(readFileSync(join(ROOT, file), 'utf8'), file)
  assert.deepEqual(issues, [])
  assert.ok(queries.length >= 10)
  const out = generateQueryTypes(DEMO_SCHEMA, LOCALES, queries.map((q) => ({ name: q.name, query: q.query, source: `${q.file}:${q.line}` })), { sites: SITES })
  assert.deepEqual(out.queries.filter((q) => q.error), [])
  assert.deepEqual(out.queries.map((q) => q.typeName).slice(0, 3), ['AllPostsResult', 'PostCardsResult', 'PostBySlugResult'])
  golden('test/fixtures/typegen/queries.generated.ts', out.typescript)
})

test('golden: the Next.js example types match its queries and the demo schema (npm run typegen in examples/next-site)', () => {
  const cwd = join(ROOT, 'examples/next-site')
  const found = scanFiles(['lib/**/*.ts'], { cwd, exclude: ['lib/separe.types.ts'] })
  assert.deepEqual(found.issues, [])
  assert.deepEqual(found.queries.map((q) => q.name), ['SETTINGS', 'PAGE', 'TOP_PAGES', 'POST', 'POSTS', 'CATEGORY_PAGE', 'TOPIC', 'TOPICS', 'AUTHOR', 'AUTHORS', 'GUIDE_TREE', 'GUIDE_PAGE', 'EVENT', 'POLICY', 'POLICY_LINKS', 'WORK'])
  const out = generateQueryTypes(DEMO_SCHEMA, LOCALES, found.queries.map((q) => ({ name: q.name, query: q.query, source: `${q.file}:${q.line}` })), { sites: SITES })
  assert.deepEqual(out.queries.filter((q) => q.error), [])
  golden('examples/next-site/lib/separe.types.ts', out.typescript)
})

test('generateQueryTypes: duplicate query texts get one SepareQueries key, names stay unique, parse errors become unknown', () => {
  const out = generateQueryTypes(DEMO_SCHEMA, ['en'], [
    { name: 'postsQuery', query: 'count(*)' }, { name: 'POSTS_QUERY', query: 'count(*)' }, { query: '*[' },
  ])
  assert.deepEqual(out.queries.map((q) => q.typeName), ['PostsQueryResult', 'PostsQuery2Result', 'Query3Result'])
  assert.match(out.queries[2].error ?? '', /end of query/)
  assert.equal(out.typescript.match(/"count\(\*\)": /g)?.length, 1)
  assert.match(out.typescript, /export type Query3Result = unknown/)
  assert.match(out.typescript, /declare module "separe" \{\n {2}interface SepareQueries \{/)
})

// ------------------------------------------------------------------------------------------------ CLI, HTTP, MCP

test('CLI: separe typegen --schema … --queries writes schema and query types, exits 1 on unresolvable queries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-typegen-'))
  try {
    writeFileSync(join(dir, 'separe.schema.json'), JSON.stringify({ types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }] }] }))
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'q.ts'), "import { defineQuery } from 'separe'\nexport const TITLES = defineQuery('*[_type == \"post\"].title')\n")
    const run = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src/cli.ts'), 'typegen', '--schema', 'separe.schema.json', ...args], { cwd: dir, encoding: 'utf8' })
    const noGlob = run('--queries', '--out', 'src/types.ts')
    assert.equal(noGlob.status, 1)
    assert.match(noGlob.stderr, /--queries needs a value/)
    const ok = run('--queries', 'src/**/*.ts', '--out', 'src/types.ts')
    assert.equal(ok.status, 0, ok.stderr)
    assert.match(ok.stdout, /✓ Wrote src\/types.ts \(1 query from 1 file\)/)
    const types = readFileSync(join(dir, 'src', 'types.ts'), 'utf8')
    assert.match(types, /export interface Post extends DocumentBase/)
    assert.match(types, /\/\*\* src\/q.ts:2 TITLES \*\/\nexport type TitlesResult = Array<string>/)
    assert.match(types, /"\*\[_type == \\"post\\"\]\.title": TitlesResult/)
    // A rerun does not scan its own output; a broken query is reported on stderr and fails the run.
    writeFileSync(join(dir, 'src', 'bad.ts'), 'export const B = defineQuery(x)\n')
    const bad = run('--queries', 'src/**/*.ts', '--out', 'src/types.ts')
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /typegen: src\/bad.ts:1: the argument of defineQuery\(\) must be a string literal/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('HTTP: POST /schema/typescript/queries needs content:read; agents reach it with call_api (a read)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-typegen-http-'))
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
  app.setupToken = 'setup-tg'
  const http = createHttpApp(app)
  try {
    const req = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
      const res = await http.request(`http://cms.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
      return { status: res.status, json: await res.json() as any, cookie: res.headers.get('set-cookie')?.split(';')[0] }
    }
    const s = await req('/v1/auth/setup', { setupToken: 'setup-tg', email: 'o@tg.dev', password: 'password1234', projectName: 'TG' })
    const pid = s.json.project.id
    const owner = { cookie: s.cookie!, 'x-csrf-token': s.json.csrfToken }
    const path = `/v1/projects/${pid}/schema/typescript/queries`
    const queries = [{ name: 'COUNT_QUERY', query: 'count(*)' }]
    assert.equal((await req(path, { queries })).status, 401, 'anonymous')
    const put = await http.request(`http://cms.test/v1/projects/${pid}/schema/deploy`, { method: 'POST', headers: { 'content-type': 'application/json', ...owner },
      body: JSON.stringify({ schema: { types: [{ name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] }] } }) })
    assert.equal(put.status, 200, await put.text())
    const writeOnly = await req(`/v1/projects/${pid}/tokens`, { label: 'forms', permissions: ['content:create'], types: { read: ['*'], write: ['lead'] } }, owner)
    assert.equal(writeOnly.status, 201, JSON.stringify(writeOnly.json))
    assert.equal((await req(path, { queries }, { authorization: `Bearer ${writeOnly.json.secret}` })).status, 403, 'a write-only token cannot read the content model')
    const ok = await req(path, { queries }, owner)
    assert.equal(ok.status, 200, JSON.stringify(ok.json))
    assert.equal(ok.json.queries[0].type, 'number')
    assert.equal(ok.json.typescript, undefined, '0.121: the query types alone by default')
    const file = await req(path, { queries, file: true }, owner)
    assert.match(file.json.typescript, /export type CountQueryResult = number/)
    assert.equal((await req(path, { queries, file: 'yes' }, owner)).status, 400)
    assert.equal((await req(path, { queries: [{ query: 1 }] }, owner)).status, 400)
    assert.equal((await req(path, { queries: [{ name: 'not valid', query: '*' }] }, owner)).status, 400)
    assert.equal((await req(path, { queries: [] }, owner)).status, 400)

    const admin = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
    // 0.121: generate_query_types only forwarded to this route; call_api judges the POST a read (the `reads` fact of the route).
    assert.ok(!catalogFor(app, app.project(pid), resolveAccess({ kind: 'user', user: admin }, pid, () => undefined)).some((t) => t.name === 'generate_query_types'))
    assert.equal(parseCall({ method: 'POST', path }).readOnly, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
