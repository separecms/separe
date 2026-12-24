// The GraphQL API: the schema a caller sees. Nothing is decided here: the types come from the read path's own question
// (ContentService.canReadType), private fields from readsPrivateFields. What the caller may not read is not in its
// schema, so introspection, suggestions and validation messages cannot name it.
import type { GraphQLSchema } from 'graphql'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { readsPrivateFields } from '../content/private-fields.ts'
import { schemaWithout } from '../content/visibility.ts'
import { buildGraphqlSchema, type Lib } from './build.ts'
import { graphqlModel, graphqlNames, type Model } from './model.ts'
import type { Prepared } from './service.ts'

export interface CallerSchema { model: Model; schema: GraphQLSchema; /** Checked documents by their text (src/graphql/service.ts). */ documents: Map<string, Prepared> }

/** Per schema version: the set of rights → the GraphQL schema. Callers share one only when they may read the same types and fields. */
const cache = new WeakMap<SchemaIndex, Map<string, CallerSchema>>()
const MAX_SETS = 20

export function callerSchema(g: Lib, app: App, ctx: Ctx): CallerSchema {
  const full = app.schemas.get(ctx.project.id)
  const hidden = new Set(full.documentTypes().filter((t) => !app.content.canReadType(ctx, t.name)).map((t) => t.name))
  const privateFields = readsPrivateFields(ctx.access, ctx.ds.name)
  const key = `${privateFields ? 1 : 0}\0${[...hidden].sort().join('\0')}`
  let sets = cache.get(full)
  if (!sets) cache.set(full, (sets = new Map()))
  let s = sets.get(key)
  if (s) { sets.delete(key); sets.set(key, s); return s }
  const model = graphqlModel(schemaWithout(full, hidden, { privateFields, multiLocale: full.multiLocale }), graphqlNames(full))
  s = { model, schema: buildGraphqlSchema(g, model), documents: new Map() }
  sets.set(key, s)
  if (sets.size > MAX_SETS) sets.delete(sets.keys().next().value!)
  return s
}
