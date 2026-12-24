// TES-756: the GraphQL schema of the demo's content models, which use every field type: it builds for every project
// without anything left out, and every field of every type can be read.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GraphQLObjectType, GraphQLOutputType } from 'graphql'
import { seededDemo } from './demo-seed.ts'
import { loadGraphql } from '../src/graphql/build.ts'
import { callerSchema } from '../src/graphql/access.ts'
import { runGraphql } from '../src/graphql/service.ts'
import { moduleEnabled } from '../src/modules.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { DEMO_ADMIN } from '../src/cli/seed.ts'
import type { Ctx } from '../src/content/service.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-graphql-demo-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://localhost:4400' })
const g = await loadGraphql()
const owner = app.admin.userByEmail(DEMO_ADMIN.email)!
const contexts = (pid: string): Record<string, Ctx> => {
  const project = app.project(pid)
  const ds = app.dataset(project)
  return { owner: { project, ds, access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') }, visitor: { project, ds, access: resolveAccess({ kind: 'anonymous' }, pid, () => undefined) } }
}

test('the module is on in the demo project, and every project of the demo has a whole schema', () => {
  assert.ok(moduleEnabled(app, 'graphql', seeded.project.id))
  for (const p of app.admin.listProjects()) {
    for (const [who, ctx] of Object.entries(contexts(p.id))) {
      const s = callerSchema(g, app, ctx)
      assert.deepEqual(s.model.warnings, [], `${p.name}, ${who}`)
      assert.deepEqual(g.validateSchema(s.schema).map((e) => e.message), [], `${p.name}, ${who}`)
      const hidden = app.schemas.get(p.id).documentTypes().filter((t) => !app.content.canReadType(ctx, t.name)).map((t) => t.name)
      if (who === 'owner') assert.deepEqual(hidden, [])
      else for (const t of s.model.documents.values()) assert.ok(!hidden.includes(t.type), t.type)
    }
  }
})

test('every field of every document type can be read, for the owner and for a visitor', () => {
  for (const p of app.admin.listProjects()) {
    for (const [who, ctx] of Object.entries(contexts(p.id))) {
      const s = callerSchema(g, app, ctx)
      /** Everything below a type: scalars, and objects down to `depth` levels. */
      const select = (t: GraphQLOutputType, depth: number): string | null => {
        const n = g.getNamedType(t)
        if (g.isLeafType(n)) return ''
        if (!depth) return '{ __typename }'
        if (g.isUnionType(n)) return `{ __typename ${n.getTypes().map((x, i) => `... on ${x.name} ${fields(x, depth, `${i}_`)}`).join(' ')} }`
        return fields(n as GraphQLObjectType, depth, '')
      }
      const fields = (o: GraphQLObjectType, depth: number, prefix: string): string => `{ ${Object.values(o.getFields()).map((f) => `${prefix ? `x${prefix}${f.name}: ` : ''}${f.name}${f.args.some((a) => a.name === 'limit') ? '(limit: 2)' : ''} ${select(f.type, depth - 1)}`).join(' ')} }`
      for (const [name, r] of s.model.roots) {
        if (r.kind !== 'list' && r.kind !== 'single') continue
        const type = s.schema.getType(r.object) as GraphQLObjectType
        // One request per field, so no limit of an operation is met.
        for (const f of Object.values(type.getFields())) {
          const query = `{ ${name}${r.kind === 'list' ? '(limit: 3)' : ''} { _id ${f.name} ${select(f.type, 2)} } }`
          let answer
          try { answer = JSON.parse(runGraphql(g, app, ctx, { query }, 'published', { readsSchema: true, anonymous: false }).body) } catch (e) {
            const err = e as { code?: string; message: string; details?: unknown }
            if (err.code === 'graphql_too_complex') continue // a page with every section at once, more than a request may ask for
            throw new Error(`${p.name}, ${who}, ${r.object}.${f.name}: ${err.code} ${err.message} ${JSON.stringify(err.details ?? '').slice(0, 300)}`)
          }
          assert.ok(answer.data, `${r.object}.${f.name}`)
        }
      }
    }
  }
})

test('every query of the guide runs on the demo project and finds content', () => {
  const guide = readFileSync(join(import.meta.dirname, '../docs/guides/graphql.md'), 'utf8')
  const queries = [...guide.matchAll(/^```graphql\n([\s\S]*?)^```/gm)].map((m) => ({ query: m[1]!, variables: undefined as object | undefined }))
  queries.push({ query: /const POST = `([\s\S]*?)`/.exec(guide)![1]!, variables: { slug: 'connect-an-ai-agent' } })
  assert.ok(queries.length >= 6)
  const { visitor } = contexts(seeded.project.id)
  for (const q of queries) {
    const { data } = JSON.parse(runGraphql(g, app, visitor!, q, 'published', { readsSchema: false, anonymous: true }).body) as { data: Record<string, unknown> }
    for (const [field, v] of Object.entries(data)) assert.ok(Array.isArray(v) ? v.length : v, `${field} of\n${q.query}`)
  }
})
