// The GraphQL API: the library's schema of a model (src/graphql/model.ts). The library is loaded on the first request
// of a project with the module on (`import('graphql')`, about 60 ms), never with the server.
import type * as GraphQL from 'graphql'
import type { GraphQLFieldConfig, GraphQLNamedType, GraphQLNullableOutputType, GraphQLScalarType, GraphQLSchema } from 'graphql'
import { SepareError } from '../lib/errors.ts'
import { DEFAULT_LIST, MAX_LIST, type ArgSet, type DocumentModel, type FilterKind, type GField, type GObject, type Model, type Out } from './model.ts'

export type Lib = typeof GraphQL
let lib: Promise<Lib> | undefined
export const loadGraphql = (): Promise<Lib> => (lib ??= import('graphql').catch(() => {
  lib = undefined
  throw new SepareError(503, 'graphql_unavailable', 'The GraphQL library could not be loaded', { hint: 'Install the dependencies of the server again (npm ci), then restart it' })
}))

/** The key of a type's name in a result (src/graphql/compile.ts). */
export const TYPE_KEY = '#t'

export function buildGraphqlSchema(g: Lib, m: Model): GraphQLSchema {
  const { GraphQLString: Str, GraphQLInt: Int, GraphQLFloat: Float, GraphQLBoolean: Bool, GraphQLID: ID } = g
  const scalar = (name: string, description: string) => new g.GraphQLScalarType({ name, description })
  const scalars: Record<string, GraphQLScalarType> = {
    String: Str, Int, Float, Boolean: Bool, ID,
    JSON: scalar('JSON', 'Any JSON value, such as rich text (Portable Text)'),
    Date: scalar('Date', 'A date: "2027-01-31"'),
    DateTime: scalar('DateTime', 'A date and time in ISO 8601: "2027-01-31T09:30:00.000Z"'),
  }
  const named = new Map<string, GraphQLNamedType>()
  const out = (o: Out): GraphQLNullableOutputType => (o.k === 'list' ? new g.GraphQLList(new g.GraphQLNonNull(out(o.of))) : o.k === 'scalar' ? scalars[o.name] : named.get(o.name) as GraphQLNullableOutputType)

  const fit = new g.GraphQLEnumType({ name: 'SepareImageFit', description: 'How an image fills the size it is asked for', values: Object.fromEntries(['clip', 'crop', 'fill', 'fillmax', 'max', 'min', 'scale'].map((v) => [v, {}])) })
  const format = new g.GraphQLEnumType({ name: 'SepareImageFormat', values: Object.fromEntries(['jpg', 'pjpg', 'png', 'webp', 'avif'].map((v) => [v, {}])) })
  type Args = NonNullable<GraphQLFieldConfig<unknown, unknown>['args']>
  const image: Args = { width: { type: Int, description: 'In pixels' }, height: { type: Int, description: 'In pixels' }, fit: { type: fit }, format: { type: format, description: 'Without it, the best format the browser takes' }, quality: { type: Int, description: '1 to 100' } }
  const page = (limit: number): Args => ({ limit: { type: Int, default: { value: limit }, description: `At most ${MAX_LIST}` }, offset: { type: Int, default: { value: 0 } } })
  const ARGS: Record<ArgSet, Args> = {
    page: page(DEFAULT_LIST), window: page(MAX_LIST), image: { ...image, preset: { type: Str, description: 'A named image preset of the project' } }, poster: { width: image.width, height: image.height, fit: image.fit },
    url: { site: { type: Str, description: 'A site of the project' } },
  }
  const fieldConfig = (f: GField): GraphQLFieldConfig<unknown, unknown> => ({ type: f.required ? new g.GraphQLNonNull(out(f.type)) : out(f.type), description: f.description, ...(f.args ? { args: ARGS[f.args] } : {}) })
  const fields = (map: Map<string, GField>) => () => Object.fromEntries([...map].map(([k, f]) => [k, fieldConfig(f)]))

  const resolveType = (v: unknown) => (v as Record<string, unknown> | null)?.[TYPE_KEY] as string | undefined
  for (const i of m.interfaces.values()) named.set(i.name, new g.GraphQLInterfaceType({ name: i.name, description: i.description, fields: fields(i.fields), resolveType }))
  for (const o of m.objects.values()) {
    named.set(o.name, new g.GraphQLObjectType({ name: o.name, description: o.description, fields: fields(o.fields), interfaces: () => (o.implements ? [named.get(o.implements) as GraphQL.GraphQLInterfaceType] : []) }))
  }
  for (const u of m.unions.values()) named.set(u.name, new g.GraphQLUnionType({ name: u.name, description: u.description, types: () => u.members.map((x) => named.get(x.object) as GraphQL.GraphQLObjectType), resolveType }))

  const FILTERS = filterTypes(g, scalars)
  const where = new Map<string, GraphQL.GraphQLInputObjectType>()
  const order = new Map<string, GraphQL.GraphQLEnumType>()
  const inputs = (d: DocumentModel) => {
    if (!where.has(d.object)) {
      where.set(d.object, new g.GraphQLInputObjectType({ name: `${d.object}_where`, description: 'Every condition must match', fields: Object.fromEntries([...d.filters].map(([k, f]) => [k, { type: FILTERS[f.kind] }])) }))
      order.set(d.object, new g.GraphQLEnumType({ name: `${d.object}_orderBy`, values: Object.fromEntries([...d.orders.keys()].flatMap((k) => [[`${k}_ASC`, {}], [`${k}_DESC`, {}]])) }))
    }
    return { where: { type: where.get(d.object)! }, orderBy: { type: new g.GraphQLList(new g.GraphQLNonNull(order.get(d.object)!)), description: 'The first one counts most' } }
  }
  const locale: Args = { locale: { type: Str, description: 'Language to read; missing translations fall back as set in the project' } }
  const query = new g.GraphQLObjectType({
    name: 'Query',
    fields: () => {
      const rows = [...m.roots.values()].map((r): [string, GraphQLFieldConfig<unknown, unknown>] => {
        const d = m.documents.get(r.object)!
        const type = named.get(r.object) as GraphQL.GraphQLObjectType
        const site: Args = d.sites ? { site: { type: Str, description: 'Only documents on this site' } } : {}
        switch (r.kind) {
          case 'one': return [r.name, { type, description: r.description, args: { id: { type: new g.GraphQLNonNull(ID) }, ...locale } }]
          case 'bySlug': return [r.name, { type, description: r.description, args: { slug: { type: new g.GraphQLNonNull(Str) }, ...locale, ...site } }]
          case 'single': return [r.name, { type, description: r.description, args: { ...locale, ...site } }]
          case 'list': return [r.name, { type: new g.GraphQLNonNull(new g.GraphQLList(new g.GraphQLNonNull(type))), description: r.description, args: { ...inputs(d), ...page(DEFAULT_LIST), ...locale, ...site } }]
          default: return [r.name, { type: new g.GraphQLNonNull(Int), description: r.description, args: { where: inputs(d).where, ...locale, ...site } }]
        }
      })
      // A caller that may read no type still gets a valid schema.
      return rows.length ? Object.fromEntries(rows) : { _empty: { type: Bool, description: 'There is no document type you may read' } }
    },
  })
  return new g.GraphQLSchema({ query, types: [...named.values()].filter((t) => used(m).has(t.name)), description: 'The content of a Separe project, read-only' })
}

/** Interfaces and objects the root reaches through a fragment only are listed; the library finds the rest itself. */
function used(m: Model): Set<string> {
  return new Set([...m.objects.values()].filter((o: GObject) => o.document).map((o) => o.name))
}

function filterTypes(g: Lib, s: Record<string, GraphQLScalarType>): Record<FilterKind, GraphQL.GraphQLInputObjectType> {
  const make = (name: string, type: GraphQLScalarType, ops: string[], description?: string) => new g.GraphQLInputObjectType({ name, description, fields: Object.fromEntries(ops.map((op) => [op, {
    type: op === 'in' ? new g.GraphQLList(new g.GraphQLNonNull(type)) : type,
    ...(op === 'match' ? { description: 'Words, or the start of words with *: "sep*"' } : op === 'eq' ? { description: 'null: has no value' } : op === 'in' ? { description: `At most ${MAX_LIST} values` } : op === 'has' ? { description: 'The list has this value' } : {}),
  }])) })
  return {
    string: make('SepareStringFilter', s.String, ['eq', 'ne', 'in', 'match']),
    number: make('SepareNumberFilter', s.Float, ['eq', 'ne', 'in', 'gt', 'gte', 'lt', 'lte']),
    date: make('SepareDateFilter', s.String, ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'], 'Dates as text: "2027-01-31" or "2027-01-31T09:30:00.000Z"'),
    boolean: make('SepareBooleanFilter', s.Boolean, ['eq', 'ne']),
    id: make('SepareIdFilter', s.ID, ['eq', 'ne', 'in'], 'The id of a document'),
    list: make('SepareListFilter', s.String, ['has']),
    idList: make('SepareIdListFilter', s.ID, ['has'], 'The ids a list of references holds'),
  }
}
