// TES-1012: the tools of a custom MCP server. They are its own, not the project's with a filter on top: each one takes
// only the arguments that make sense behind the server's limits and answers from what its caller may read (ctx.access
// carries the read limit, see ./access.ts). The project's tools answer more than documents: who is editing, the
// project's settings, other datasets, how files are used. The writes go through the same content actions, so
// validation, reviews, history and webhooks apply as always.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Doc } from '../query/index.ts'
import { collectRefs } from '../content/views.ts'
import type { Project } from '../store/types.ts'
import type { Access } from '../auth/permissions.ts'
import type { McpCredential } from '../mcp/credential.ts'
import { ANN, toolHelpers, type Tool } from '../mcp/registry.ts'
import { SepareError, documentNotFound } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { can, scopeWrites } from '../auth/permissions.ts'
import { startValues } from '../content/write-scope.ts'
import { readsPrivateFields, privateFieldsOf } from '../content/private-fields.ts'
import { getFieldType } from '../schema/fields/index.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import { titleField } from '../schema/title.ts'
import { MAX_QUERY_CHARS, readSearchInput, search } from '../search/service.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { baseOf } from '../lib/names.ts'
import { SERVER_TOOL_GROUPS, type ServerToolName } from './tool-names.ts'

const { obj, dryRun } = toolHelpers
type ServerInfo = NonNullable<McpCredential['server']>
const id = { type: 'string', description: 'Document id' }
const PAGE = { default: 20, max: 100 }

/** The types the server shows that the project still has, with what may be done with each. */
function typesOf(app: App, project: Project, access: Access, server: ServerInfo): { def: TypeDef; write: boolean; filter: string | null }[] {
  const schema = app.schemas.get(project.id)
  return Object.entries(server.definition.types).flatMap(([name, t]) => {
    const def = schema.get(name)
    return def && app.content.canReadType({ access, project }, name) ? [{ def, write: can(access, 'content:write', undefined, name) && scopeWrites(access, name), filter: t.filter }] : []
  })
}

/** A field as an AI needs it to query and write: never the validation rules of private fields, nor types the server leaves out. */
function fieldOut(f: FieldDef, shown: ReadonlySet<string>, documents: ReadonlySet<string>, hint: boolean): Obj {
  const x = f as unknown as Obj
  const refs = Array.isArray(x.to) ? (x.to as { type?: string }[]).map((t) => String(t?.type ?? t)) : []
  const visible = refs.filter((t) => shown.has(t))
  const of = Array.isArray(x.of) ? (x.of as FieldDef[]).map((m) => fieldOut({ ...m, name: m.name ?? m.type } as FieldDef, shown, documents, false)) : undefined
  const list = isObj(x.options) ? (x.options as Obj).list : undefined
  return {
    name: f.name, type: f.type, ...(f.title ? { title: f.title } : {}), ...(typeof x.description === 'string' ? { description: x.description } : {}),
    ...(isObj(f.validation) && (f.validation as Obj).required ? { required: true } : {}), ...(list !== undefined ? { options: list } : {}),
    ...(refs.length ? { to: visible, ...(visible.length < refs.length ? { note: 'Also points at documents this server does not show' } : {}) } : {}),
    ...(of?.length ? { of } : {}), ...(Array.isArray(x.fields) ? { fields: (x.fields as FieldDef[]).map((m) => fieldOut(m, shown, documents, false)) } : {}),
    ...(hint ? { value: getFieldType(f.type)?.agentHint(f) ?? `an object of type ${f.type}` } : {}),
  }
}

export function serverTools(app: App, project: Project, access: Access, server: ServerInfo): Tool[] {
  const schema = app.schemas.get(project.id)
  const types = typesOf(app, project, access, server)
  const names = types.map((t) => t.def.name), writable = types.filter((t) => t.write).map((t) => t.def.name)
  const published = server.definition.perspective === 'published'
  const perspective = published ? 'published' as const : 'drafts' as const
  const shown = new Set(names), documents = new Set(schema.documentTypes().map((t) => t.name))
  const hidden = readsPrivateFields(access, server.definition.dataset) ? undefined : privateFieldsOf(schema)
  const fields = (t: TypeDef) => t.fields.filter((f) => !hidden?.get(t.name)?.has(f.name))
  const languages = project.settings.i18n.languages.map((l) => l.id)
  const typeArg = (list: string[], description: string) => ({ type: 'string', ...(list.length ? { enum: list } : {}), description })
  const drafts = published ? '' : ' A document with an unpublished change comes as its draft.'
  const known = (ctx: Ctx, docId: unknown): Obj => {
    const d = app.content.viewFor(ctx, perspective).byId(baseOf(String(docId)))
    if (!d || ASSET_TYPES.has(d._type)) throw documentNotFound(baseOf(String(docId)))
    return d as Obj
  }
  /**
   * A write may point only at what its caller sees: one answer for a document that is hidden and one that does not
   * exist, before the validation says which of the two it is (a missing document, one of the wrong type). References
   * the document had already stay. What the write would store is asked first, without strictness, so nothing else
   * answers before this does.
   */
  const assertSeesReferences = (ctx: Ctx, actions: Obj[]) => {
    const raw = app.store.load(ctx.ds), view = app.content.viewFor(ctx, perspective)
    const r = app.content.actions(ctx, actions as never, { dryRun: true, strict: false }) as unknown as { documents?: Doc[] }
    const unseen = new Set<string>()
    for (const d of r.documents ?? []) {
      const base = baseOf(d._id), had = new Set([raw.get(base), raw.get(`drafts.${base}`)].flatMap((x) => (x ? collectRefs(x).map((y) => baseOf(y.id)) : [])))
      for (const { id: to } of collectRefs(d)) if (baseOf(to) !== base && !had.has(baseOf(to)) && !view.byId(baseOf(to))) unseen.add(to)
    }
    if (unseen.size) throw new SepareError(422, 'reference_not_visible', `Nothing here has the id ${[...unseen].map((x) => `"${x}"`).join(', ')}`, { details: { ids: [...unseen] }, hint: 'Point at documents and files of this server: search_documents, query and list_assets find them' })
  }
  /** Writes name documents; one the server does not show is not there, whatever the write would have said about it. */
  const act = (ctx: Ctx, ids: unknown[], actions: Obj[], o: { dryRun?: boolean; strict?: boolean }) => {
    for (const i of ids) { app.content.assertReadable(ctx, String(i)); known(ctx, i) }
    const r = app.content.actions(ctx, actions as never, { dryRun: o.dryRun === true, strict: o.strict ?? true }) as unknown as Obj
    const { documents: _d, ...rest } = r
    return rest
  }
  const idList = { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100, description: 'Document ids' }

  const all: Record<ServerToolName, Omit<Tool, 'name' | 'toolset' | 'group' | 'perm'>> = {
    get_project_context: {
      title: 'What is here', annotations: { title: 'What is here', ...ANN.read },
      description: `Start here: what "${server.title}" is for, the content it shows with document counts, languages, and what you may change.`,
      inputSchema: obj({}),
      run: (_a, ctx) => {
        const counts = app.content.typeCountsFor(ctx, perspective)
        return {
          server: server.title, ...(server.description ? { description: server.description } : {}), ...(server.instructions ? { instructions: server.instructions } : {}),
          project: project.name, content: published ? 'published documents only' : 'drafts and published documents',
          types: types.map((t) => ({ name: t.def.name, title: t.def.title ?? t.def.name, documents: counts[t.def.name] ?? 0, ...(t.write ? { mayChange: true } : {}) })),
          languages, defaultLanguage: project.settings.i18n.defaultLanguage,
          tools: [...server.tools], ...(server.definition.approval !== 'none' && writable.length ? { approval: server.definition.approval === 'writes' ? 'Every change waits for a person' : 'Publishing waits for a person' } : {}),
        }
      },
    },
    get_schema: {
      title: 'Fields of the content', modelOnly: true, annotations: { title: 'Fields of the content', ...ANN.read },
      description: 'The document types with their fields. With type: one type with the value each field takes (read it before you write one).',
      inputSchema: obj({ type: typeArg(names, 'One document type') }),
      run: (a) => {
        if (a.type !== undefined && !shown.has(a.type)) throw new SepareError(404, 'not_found', `There is no type "${a.type}" here`, { hint: `Types: ${names.join(', ')}` })
        const list = types.filter((t) => a.type === undefined || t.def.name === a.type)
        // The object types the fields use, so a nested value can be read and written.
        const used = new Set<string>()
        const visit = (fs: FieldDef[]) => { for (const f of fs) { const x = f as unknown as Obj; const o = schema.get(f.type); if (o && o.type !== 'document' && !documents.has(f.type) && !used.has(f.type)) { used.add(f.type); visit(o.fields ?? []) } visit((Array.isArray(x.of) ? x.of : []) as FieldDef[]); visit((Array.isArray(x.fields) ? x.fields : []) as FieldDef[]) } }
        for (const t of list) visit(fields(t.def))
        return {
          types: list.map((t) => ({ name: t.def.name, title: t.def.title ?? t.def.name, ...(t.def.description ? { description: t.def.description } : {}), titleField: titleField(t.def) ?? null, mayChange: t.write,
            ...(t.write && t.filter ? { limit: `Only documents where ${t.filter}`, startsWith: startValues(access.writeScopes, t.def) ?? {} } : {}), fields: fields(t.def).map((f) => fieldOut(f, shown, documents, a.type !== undefined)) })),
          ...(used.size ? { objects: [...used].map((n) => ({ name: n, fields: (schema.get(n)?.fields ?? []).filter((f) => !hidden?.get(n)?.has(f.name)).map((f) => fieldOut(f, shown, documents, false)) })) } : {}),
        }
      },
    },
    query: {
      title: 'Query the content', untrustedOutput: 'documents', annotations: { title: 'Query the content', ...ANN.read },
      description: `Run a GROQ-lite query over ${published ? 'the published documents' : 'the documents'} of this server.${drafts} ` +
        `Examples: *[_type == "${names[0] ?? 'post'}"] | order(_updatedAt desc)[0...10]{_id, title} · count(*[_type == "${names[0] ?? 'post'}"]) · *[_id == $id][0]{..., "related": related[]->{_id, title}}. Always ask for the fields you need and a slice.`,
      inputSchema: obj({ query: { type: 'string', maxLength: 10_000 }, params: { type: 'object', description: 'Values of $names in the query' } }, ['query']),
      run: (a, ctx) => { const r = app.content.queryCached(ctx, a.query, a.params ?? {}, perspective); return { result: r.status === 'HIT' ? JSON.parse(r.payload.resultJson) : r.result } },
    },
    search_documents: {
      title: 'Search', untrustedOutput: 'documents', annotations: { title: 'Search', ...ANN.read },
      description: 'Find documents by words, best match first: id, type, title and the places that match. get_document gives the whole document.',
      inputSchema: obj({ q: { type: 'string', minLength: 1, maxLength: MAX_QUERY_CHARS, description: 'The words, as a person would type them' }, types: { type: 'array', items: typeArg(names, 'Document type') },
        lang: { type: 'string', enum: languages, description: 'Only documents in this language' }, page: { type: 'integer', minimum: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: PAGE.max, description: `Default ${PAGE.default}` } }, ['q']),
      run: (a, ctx) => {
        const r = search(app).search(ctx, readSearchInput({ q: a.q, types: a.types, language: a.lang, page: a.page, pageSize: a.pageSize ?? PAGE.default, perspective })) as unknown as Obj
        return { hits: (r.hits as Obj[]).map((h) => ({ id: h.id, type: h.type, title: h.title, ...(h.lang ? { lang: h.lang } : {}), score: h.score, highlights: h.highlights })), total: r.total, page: r.page, pages: r.pages, ...(r.indexing ? { indexing: r.indexing } : {}) }
      },
    },
    get_document: {
      title: 'Read a document', untrustedOutput: 'documents', annotations: { title: 'Read a document', ...ANN.read },
      description: `One document with every field you may read.${drafts}`,
      inputSchema: obj({ id }, ['id']),
      run: (a, ctx) => {
        const d = known(ctx, a.id)
        if (published) return { document: d }
        const raw = app.store.load(ctx.ds), base = baseOf(String(a.id)), draft = raw.has(`drafts.${base}`), live = raw.has(base)
        return { document: d, status: draft && live ? 'changed' : draft ? 'draft' : 'published' }
      },
    },
    list_assets: {
      title: 'Look up files', untrustedOutput: 'documents', annotations: { title: 'Look up files', ...ANN.read },
      description: `Images and files${server.definition.media === 'used' ? ' the documents here use' : ' of the media library'}: id, name, type, size, dimensions, alt text and address. Put an image into a field as { "_type": "image", "asset": { "_type": "reference", "_ref": "<id>" } }.`,
      inputSchema: obj({ q: { type: 'string', maxLength: 200, description: 'Words in the file name, title or alt text' }, kind: { type: 'string', enum: ['image', 'file'] }, page: { type: 'integer', minimum: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: PAGE.max } }),
      run: (a, ctx) => {
        const view = app.content.viewFor(ctx, 'published')
        const words = String(a.q ?? '').toLowerCase().split(/\s+/).filter(Boolean)
        const rows = [...(a.kind === 'file' ? [] : view.byType('separe.imageAsset')), ...(a.kind === 'image' ? [] : view.byType('separe.fileAsset'))] as Obj[]
        const text = (d: Obj) => [d.originalFilename, d.title, typeof d.altText === 'string' ? d.altText : JSON.stringify(d.altText ?? '')].join(' ').toLowerCase()
        const found = rows.filter((d) => !words.length || words.every((w) => text(d).includes(w))).sort((x, y) => String(y._createdAt).localeCompare(String(x._createdAt)) || String(x._id).localeCompare(String(y._id)))
        const size = Number(a.pageSize ?? PAGE.default), page = Number(a.page ?? 1)
        return { assets: found.slice((page - 1) * size, page * size).map((d) => ({ id: d._id, kind: d._type === 'separe.imageAsset' ? 'image' : 'file', name: d.originalFilename ?? null, title: d.title ?? null, altText: d.altText ?? null, mimeType: d.mimeType ?? null, size: d.size ?? null,
          ...(isObj(d.metadata) && (d.metadata as Obj).dimensions ? { dimensions: (d.metadata as Obj).dimensions } : {}), url: d.url ?? null })), total: found.length, page, pages: Math.max(1, Math.ceil(found.length / size)) }
      },
    },
    create_document: {
      title: 'Create a draft', annotations: { title: 'Create a draft', ...ANN.write },
      description: 'Create a draft. attributes follow the fields of the type (get_schema { type }); rich text takes Markdown, references take a document id. Invalid input is refused with the paths that are wrong.',
      inputSchema: obj({ type: typeArg(writable, 'Document type'), attributes: { type: 'object', description: 'Field values' }, dryRun }, ['type', 'attributes']),
      run: (a, ctx) => {
        const def = schema.get(a.type)
        if (!def || !writable.includes(a.type)) throw new SepareError(403, 'forbidden', `Documents of "${a.type}" cannot be created here`, { hint: writable.length ? `Types you may create: ${writable.join(', ')}` : 'This connection only reads' })
        // A document starts inside what the server shows: the values its filter asks for are filled in.
        const attributes = { ...startValues(access.writeScopes, def), ...a.attributes }
        const make = { actionType: 'create', type: a.type, attributes }
        assertSeesReferences(ctx, [make])
        const r = app.content.actions(ctx, [make] as never, { dryRun: a.dryRun === true, strict: true }) as unknown as Obj
        const { documents: _d, ...rest } = r
        return rest
      },
    },
    edit_document: {
      title: 'Change a draft', annotations: { title: 'Change a draft', ...ANN.update },
      description: 'Change the draft of a document (made from the published version if needed). set { path: value }, unset [paths], insert { after | before | replace: "tags[-1]", items }. Paths: "title", "title.en", "body[_key==\\"abc\\"]". ifRevisionID refuses the change when somebody saved in between.',
      inputSchema: obj({ id, set: { type: 'object' }, unset: { type: 'array', items: { type: 'string' } }, insert: { type: 'object' }, ifRevisionID: { type: 'string' }, dryRun }, ['id']),
      run: (a, ctx) => { const { id: docId, dryRun: dry, ...patch } = a; const edit = { actionType: 'edit', id: docId, patch }; app.content.assertReadable(ctx, String(docId)); known(ctx, docId); assertSeesReferences(ctx, [edit]); return act(ctx, [docId], [edit], { dryRun: dry }) },
    },
    discard_draft: {
      title: 'Discard drafts', annotations: { title: 'Discard drafts', ...ANN.destructive },
      description: 'Throw away the unpublished changes of documents.',
      inputSchema: obj({ ids: idList, dryRun }, ['ids']),
      run: (a, ctx) => act(ctx, a.ids, a.ids.map((i: string) => ({ actionType: 'discard', id: i })), a),
    },
    validate_document: {
      title: 'Check a document', annotations: { title: 'Check a document', ...ANN.read },
      description: 'Would the document publish? Its errors and warnings with paths; nothing is saved.',
      inputSchema: obj({ id }, ['id']),
      run: (a, ctx) => { app.content.assertReadable(ctx, String(a.id)); const r = app.content.validateDocs(ctx, [known(ctx, a.id)] as never, { forPublish: true })[0]; return { id: baseOf(String(a.id)), valid: r.valid, errors: r.errors, warnings: r.warnings } },
    },
    publish: {
      title: 'Publish', annotations: { title: 'Publish', ...ANN.destructive },
      description: 'Publish drafts now: they are live on the website. Several ids publish together or not at all.',
      inputSchema: obj({ ids: idList, dryRun }, ['ids']),
      run: (a, ctx) => act(ctx, a.ids, a.ids.map((i: string) => ({ actionType: 'publish', id: i })), a),
    },
    unpublish: {
      title: 'Take offline', annotations: { title: 'Take offline', ...ANN.destructive },
      description: 'Take documents off the website; their content stays as drafts.',
      inputSchema: obj({ ids: idList, dryRun }, ['ids']),
      run: (a, ctx) => act(ctx, a.ids, a.ids.map((i: string) => ({ actionType: 'unpublish', id: i })), a),
    },
  }
  const need = { read: ['content.read', 'content:read'], media: ['content.read', 'content:read'], write: ['content.write', 'content:write'], publish: ['content.publish', 'content:publish'] } as const
  return SERVER_TOOL_GROUPS.flatMap((g) => g.tools.filter((n) => server.tools.includes(n)).map((n): Tool => ({ ...all[n], name: n, toolset: 'core', group: n === 'validate_document' ? 'content.read' : need[g.id][0], perm: need[g.id][1] })))
}
