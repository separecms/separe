// TES-644: the core content tools (formerly inline in server.ts): orientation, schema, queries, documents and their
// actions, and call_api. They come first in tools/list. Every tool declares its group and annotations here.
import { projectTypeLocks } from '../../content/type-lock.ts' // TES-684
import { embargoField } from '../../content/embargo.ts' // TES-559
import { localeList } from '../../content/i18n.ts'
import { linkedFieldsOf } from '../../i18n/sync.ts' // TES-769
import { isObj } from '../../lib/json.ts'
import { altTextPolicy, metadataMode, creditFromMetadata, deliverySettings, uploadSettings, uploadLimit, type MediaSettings } from '../../media/settings.ts' // QQ
import { imagePresets, transformSettings } from '../../media/presets.ts' // TES-543
import type { App } from '../../server/context.ts'
import { moduleStates, moduleEnabled } from '../../modules.ts' // 0.17 (WS-C): the project view of the modules
import { personasAt } from '../../ai/personas.ts' // TES-777
import type { Access } from '../../auth/permissions.ts'
import { reportedScope } from '../../content/write-scope.ts' // TES-583
import { can, inDatasetScope, personOf, roleOf, scopeReads, scopeWrites } from '../../auth/permissions.ts'
import { inboxCounts } from '../../inbox/service.ts' // TES-879: the person's Needs you
import { privateTypes, privacyOf, readsSubmissions } from '../../content/visibility.ts'
import { SepareError } from '../../lib/errors.ts'
import { getFieldType, listFieldTypes, describeFieldTypeDef } from '../../schema/fields/index.ts' // WS-L
import { kindsGuide } from '../../schema/kinds-guide.ts' // TES-686
import { apiCatalog, callApiTool, describeRoute } from '../api.ts' // 0.17: call_api
import type { Project } from '../../store/types.ts'
import { readPage } from '../../ai/knowledge.ts' // 0.121 (DUP-3): get_document { format: "text" }
import { realtimeInfo } from '../../live/agent-info.ts' // TES-434
import { isNoteType } from '../../notes/model.ts' // TES-586
import { templates } from '../../templates/service.ts' // TES-482 (N1)
import { onboardingStatus } from '../../setup/onboarding.ts'
import { mcpInstructions } from '../../ai/compiler.ts' // TES-551
import { promptUser } from '../../ai/memory.ts' // TES-551 (M4): a person's preferences in their agent's instructions
import { projectApi } from '../../setup/project-hosts.ts' // TES-417
import { agents } from '../../agent/index.ts'
import { callApi } from '../dispatch.ts'
import { untracked } from '../../lib/read-tracker.ts' // TES-935
import { pageOf, pageProps } from './_api.ts' // TES-715: page and pageSize
import { parsePerspective } from '../../releases/perspective.ts' // TES-010
import { groupRevisions, historySettings } from '../../content/retention.ts' // WS-R (TES-014)
import { HISTORY_ROWS, withPrevious } from '../../content/revision-diff.ts' // TES-950
import { schemaJsonSchema } from '../../schema/jsonschema.ts' // WS-R (TES-148)
import { runActions, ACTION_TYPES } from '../../releases/actions.ts' // 0.17: Sanity actions
import { decide, describePolicy, changesPublished } from '../policy.ts'
import { registerToolProvider, toolHelpers, ANN, globalProviders, type Tool } from '../registry.ts'
import { projectUseCases } from '../../use-cases.ts' // TES-817
import { availableToolsets, coreToolsFor, globalListed, inToolsets, listingFacts, projectDigest, projectTools, unknownToolsets, validToolsets } from '../toolsets.ts'

const ds = toolHelpers.dataset
const dry = toolHelpers.dryRun
const obj = toolHelpers.obj
/**
 * A dry run of a write computes the documents it would store. Over MCP they are left out unless the agent asks: a
 * one-field edit of a long page answered with the whole page (thousands of tokens), and the answer already says what
 * matters (results, validation, the fields a publish changes).
 */
const withDocs = { type: 'boolean', description: 'dryRun: include the documents' } as const
function lean<T>(a: { dryRun?: unknown; returnDocuments?: unknown }, r: T, option = true): T {
  const docs = (r as { documents?: unknown } | null)?.documents
  if (a.dryRun !== true || a.returnDocuments === true || !Array.isArray(docs)) return r
  const { documents: _d, ...rest } = r as Record<string, unknown>
  if (!docs.length) return rest as T // a delete: nothing to leave out
  return { ...rest, documentsOmitted: docs.length, hint: option ? 'Nothing was saved. Pass returnDocuments: true to see the documents as they would be stored' : 'Nothing was saved. get_document shows the documents as they are now' } as T
}

/** TES-551: get_project_context's instructions (null while the AI module is off). */
function instructionsField(app: App, project: Project, dataset: string, access?: Access) {
  if (!moduleEnabled(app, 'ai', project.id)) return null
  const m = mcpInstructions(app, project, dataset, promptUser(access)) // TES-551 (M4)
  return { text: m.text || null, skills: m.skills, parts: m.parts, resource: `separe://${project.id}/instructions` }
}

/**
 * TES-517: the type definition manual (get_schema { format: "guide" }); upsert_type's description only points at it.
 * TES-686: the kinds block (src/schema/kinds-guide.ts) comes first, generated from the wizard's KIND_INFO and buildType.
 */
export const typeGuide = (): string => 'How to write a type definition for upsert_type or separe.config.ts.\n' + [
  ...kindsGuide().map((l) => (l.startsWith('  ') ? `  - ${l.trim()}` : `- ${l}`)),
  ...[
  'Notion-style pages: editor: {mode: "document", title?: "<string field>" (default: field "title"), body?: "<Portable Text field>" (default the first), properties?: ["status", "owner"] (fields shown as properties, in order; default every other field), icon?: true (emoji string field "icon"), cover?: true (image field "cover")}; every property is a field of the type; usually with tree: {} so pages nest; not for singletons, taxonomies or forms; mode "form" keeps the normal editor. ',
  `Field types: ${listFieldTypes().map((t) => t.name).join(', ')} (options and value shapes: get_schema format "field-types"). `,
  'Core shapes: reference (to: [{type}]), array (of: [...]), object (fields), block (inside arrays = Portable Text). ',
  'Sanity types: choices are string {options:{list:[...], layout:"radio"|"dropdown"}} or array of string {options:{list:[...]}} (checkboxes) / {options:{layout:"tags"}}; rows are array of a named object; a page builder is array of named objects; several references are array of reference; a gallery is {type:"gallery"} (images + display grid/carousel; also a Portable Text block, like code, table, embed, video) or array of image {options:{layout:"grid"}}. link {options:{kinds}}. ',
  'Every field may set width ("1/2"…), group (a tab, or a list: shown on each), fieldset (declared in the type\'s fieldsets), visibility: "private" (top level, also groups and fieldsets: only content:private-fields reads it), placeholder, initialValue; hidden, readOnly and validation.required take true or a condition ({field, op, value} | {all:[…]} | {any:[…]} | {not:…}; hidden while it holds, as in Sanity). ',
  'Validation: {required, min, max, length, regex, integer, unique, level, message} or [{expr: "<GROQ-lite on @>", message}]. Breaking changes save with a warning; force:true is needed only when existing documents would fail validation (the result says forceRequired). ',
  'Taxonomies / code lists: {"name":"topic","type":"document","taxonomy":{"hierarchical":true,"maxDepth":3},"fields":[extra fields]} (terms get title, slug, code, description, parent, order built in); pick terms with {"name":"topics","type":"array","of":[{"type":"reference","to":[{"type":"topic"}]}]} (writes accept term ids, slugs or codes). ',
  'Featured image (the document\'s presentation image, like WordPress): featuredImage: true adds a built-in image field "featuredImage" (hotspot, alt); featuredImage: "mainImage" marks an existing top-level image field; {field?, required?, title?}. Lists, references and the SEO share image use it. ',
  'Bylines (several people with roles): {"name":"byline","type":"byline","to":[{"type":"author"}]} stores [{person, role}] with roles author, photos, editing, contributor (+ options.roles); options.byline on the type names its authorship field (a byline, or a single author reference). SEO, GEO, feeds and author archives read it. ',
  'Primary item (like a primary category): an array of references with options: {primary: true} (or {title?, field?}) gets a built-in reference field next to it, "categories" → "primaryCategory", that must be one of the items; writes fill it with the first item when it is missing. Arrays of references hold each document once (validation {unique: false} allows repeats). ',
  'Per-document visibility (perDocumentVisibility): run_document_actions separe.action.document.visibility {publishedId, visibility: "public"|"private"|null} sets draft and published; child pages inherit it. read_docs {path: "guides/access-control.md"}. ',
  'AI review (document types): ai: {requireHumanReview: true} publishes a version an AI agent wrote or changed only after a person reviewed it (409 human_review_required for agents, automations and schedules). ',
  'Embargo (document types): options: {embargo: "<datetime field>"} (e.g. "embargoUntil"): a document whose value there is in the future cannot be published before then (409 embargoed on every publish path); a publish scheduled at or after it passes. ',
  'Reusable groups: an object type ({"name":"seoFields","type":"object","fields":[…]}) is used as a field ({"name":"seo","type":"seoFields"}: values nest under seo) or spread into a document type with include: ["seoFields"] (or [{type, group?, fieldset?}]): its fields become the type\'s own top-level fields, shared by every type that includes it. ',
  'Example: {"name":"post","type":"document","fields":[{"name":"title","type":"string","validation":{"required":true}},{"name":"slug","type":"slug","options":{"source":"title"}},{"name":"body","type":"array","of":[{"type":"block"},{"type":"image"}]}]}',
  ].map((l) => `- ${l.trim()}`),
].join('\n')

/**
 * TES-453: the private types of the project (types outside the credential's read scope left out): the ones this
 * credential reads and the ones it was not granted, so an agent asks for a grant instead of reporting them empty.
 */
function privateTypeGrants(app: App, project: Project, access: Access): { privateContent?: { readable: string[]; notGranted: string[]; needsPrivateFields?: string[] } } {
  const names = [...privateTypes(app.schemas.get(project.id))].filter((t) => !isNoteType(t) && scopeReads(access, t)) // TES-586: notes have their own tools
  if (!names.length) return {}
  const readable = names.filter((t) => app.content.canReadType({ access, project }, t, 'private')) // C15: the one read rule
  const notGranted = names.filter((t) => !readable.includes(t))
  // TES-865: the form types among them need the permission content:private-fields, not a type scope.
  const forms = readsSubmissions(access) ? [] : notGranted.filter((t) => privacyOf(app.schemas.get(project.id)).forms.has(t))
  return { privateContent: { readable, notGranted, ...(forms.length ? { needsPrivateFields: forms } : {}) } }
}

registerToolProvider(({ app, project, access, credential, toolsets = new Set(['core']), apiLimit }) => {
  const schema = app.schemas.get(project.id)
  const docTypes = schema.documentTypes().map((t) => t.name).filter((t) => scopeWrites(access, t))
  const typeProp = docTypes.length ? { type: 'string', enum: docTypes } : { type: 'string' }

  const list: Tool[] = [
    {
      // DUP-6, TOOL-3, SIZE-8 (0.121): the routes only (the agent guide is llms.txt: GET /p/<project>/v1/llms.txt or the
      // resource); groups by default (the whole catalog was 87,000 characters), filter lists routes, route describes one.
      name: 'describe_api', toolset: 'content', group: 'context', annotations: { title: 'Describe the HTTP API routes', ...ANN.read },
      description: 'The HTTP routes call_api reaches (project, organization, saved views, dashboards, plugin and, for instance admins, instance routes). Without arguments: the policy groups with their route counts. filter: the routes whose path or group contains it (method, path, group, readOnly, dryRun; live streams have callable: false). ' +
        'route: "<METHOD> <path>" describes one: its group, dryRun and confirm, the request body and an example where known, and the docs section (read_docs). The project\'s agent guide (llms.txt): call_api GET /p/<project>/v1/llms.txt.' +
        (apiLimit ? ' As an AI agent you see only the routes you can call: every read, and the writes in the policy groups of your toolsets.' : ''),
      inputSchema: obj({ filter: { type: 'string', description: 'Only routes whose path or group contains this, e.g. "members" or "admin.integrations"' }, route: { type: 'string', description: 'One route: "POST /v1/projects/<project>/cors" (a concrete path or the pattern with :params)' } }),
      run: (a) => {
        // TES-712: the instance routes for an instance admin's agent credential (the only one call_api runs them for).
        const o = { instance: !!credential?.instancePrincipal() }
        // TES-711: an agent's list holds only the routes its limited call_api can call.
        if (typeof a.route === 'string' && a.route.trim()) return describeRoute(app, project.id, apiCatalog(app, project.id, undefined, o), a.route, apiLimit)
        const catalog = apiCatalog(app, project.id, apiLimit, o)
        const f = typeof a.filter === 'string' ? a.filter.toLowerCase() : ''
        if (f) {
          const routes = catalog.filter((r) => r.path.toLowerCase().includes(f) || r.group.includes(f))
          return { routes, hint: 'describe_api { route: "<METHOD> <path>" } gives one route\'s request body and docs; call it with call_api { method, path, query?, body?, dryRun? }' }
        }
        const groups = new Map<string, number>()
        for (const r of catalog) groups.set(r.group, (groups.get(r.group) ?? 0) + 1)
        return { routes: catalog.length, groups: Object.fromEntries([...groups].sort((x, y) => x[0].localeCompare(y[0]))), hint: 'describe_api { filter: "<a group or a word of the path>" } lists the routes' }
      },
    },
    {
      name: 'get_schema', modelOnly: true, toolset: 'content', group: 'content.read', annotations: { title: 'Get schema', ...ANN.read }, description: 'The content model by format: "compact" (default: every type with its fields and the rules), "full" (JSON type definitions; with type, one type with the value shape of each field), ' +
        '"json-schema" (JSON Schema 2020-12 of the stored documents, optionally one type), "typescript" (declarations for website code), ' +
        '"field-types" (each field type: value shape, options; with type: one), "guide" (how to write a type definition; read it before upsert_type) or "versions" (saved versions with their changes). version: one saved version. ' +
        'Types marked [document-mode] are Notion-style pages; with type and format "full" their editor shows the resolved title, body and properties. ' +
        'Schema owner: new projects "live" (edit with upsert_type); the first `separe schema deploy` makes it "code" (change separe.config.ts and deploy; schema-writing tools answer 409 schema_managed_in_code).',
      inputSchema: obj({ type: { type: 'string', description: 'A content type (or a field type with format "field-types")' }, format: { type: 'string', enum: ['compact', 'full', 'json-schema', 'typescript', 'field-types', 'guide', 'versions'] }, version: { type: 'integer', description: 'A saved schema version number' } }),
      run: async (a) => {
        if (a.version !== undefined) return callApi(app, access.principal, { method: 'GET', path: `/v1/projects/${project.id}/schema/versions/${encodeURIComponent(String(a.version))}` })
        if (a.format === 'typescript') return callApi(app, access.principal, { method: 'GET', path: `/v1/projects/${project.id}/schema/typescript` })
        if (a.format === 'versions') return (await callApi(app, access.principal, { method: 'GET', path: `/v1/projects/${project.id}/schema/versions` })).versions.slice(0, 50)
        if (a.format === 'guide') return typeGuide()
        if (a.format === 'field-types') {
          if (!a.type) return { fieldTypes: listFieldTypes().map(describeFieldTypeDef) }
          const ft = getFieldType(a.type)
          if (!ft) throw new SepareError(404, 'not_found', `Unknown field type "${a.type}"`, { hint: `Field types: ${listFieldTypes().map((x) => x.name).join(', ')}` })
          return describeFieldTypeDef(ft)
        }
        if (a.format === 'json-schema') return schemaJsonSchema(schema, { locales: project.settings.i18n.languages.map((l) => l.id), type: a.type, title: project.name }) // TES-148
        const owner = app.schemas.owner(project.id)
        const ownerLine = owner === 'code' ? 'Schema owner: code (separe.config.ts + `separe schema deploy`; live schema writes are refused).' : 'Schema owner: live (upsert_type and delete_type change it).'
        // TES-684: locked types (their documents are read-only).
        const locks = [...projectTypeLocks(app, project.id).values()].filter((l) => l.locked)
        const lockLines = locks.length ? `Locked types (documents read-only; every write answers 409 document_type_locked; GET /v1/projects/<project>/type-locks says who and until when): ${locks.map((l) => `${l.type} (${l.source === 'schema' ? 'in the schema' : 'by an admin'})`).join(', ')}.\n` : ''
        // 0.121: the digest with the budget of llms.txt (the server instructions carry the shorter one).
        if (a.format !== 'full' && !a.type) return `${ownerLine}\n${lockLines}${projectDigest(app, project, access, 20000)}`
        if (a.type) {
          const t = schema.get(a.type)
          if (!t) throw new SepareError(404, 'not_found', `Type ${a.type} not found`, { hint: `Types: ${schema.def.types.map((x) => x.name).join(', ')}` })
          // WS-L: the value shape of every field, so the first write is valid.
          const written = schema.def.types.find((x) => x.name === a.type)
          const valueHints = Object.fromEntries((written?.fields ?? []).map((f) => [f.name, getFieldType(f.type)?.agentHint(f) ?? `an object of type ${f.type}`]))
          const lock = locks.find((l) => l.type === a.type)
          const embargo = embargoField(t) // TES-559
          return { ...t, valueHints, ...(embargo ? { embargo: { field: embargo.name, hint: `Not published before the time in ${embargo.name}: a publish before it answers 409 embargoed; schedule it at or after that time (schedule_document)` } } : {}), ...(lock ? { locked: { source: lock.source, hint: 'Documents of this type are read-only: every write answers 409 document_type_locked (GET /v1/projects/<project>/type-locks/<type> says who and until when)' } } : {}) }
        }
        return { version: schema.version, owner, types: schema.def.types, ...(locks.length ? { lockedTypes: locks.map((l) => ({ type: l.type, source: l.source, ...(l.unlockedUntil ? { unlockedUntil: l.unlockedUntil } : {}) })) } : {}) }
      },
    },
    {
      name: 'upsert_type', toolset: 'schema', perm: 'schema:write', group: 'schema', annotations: { title: 'Create or update types', ...ANN.destructive },
      covers: ['PATCH /v1/projects/:pid/schema', 'PUT /v1/projects/:pid/schema/types/:name'],
      description: 'Create or replace content types on a live-edited schema: one in definition, or several in types, checked together (references among them resolve in any order) and saved all or none; other types are kept. ' +
        'Schema managed in code (get_schema shows the owner): 409 schema_managed_in_code (change separe.config.ts, `separe schema deploy`); a dryRun still previews. Returns the changes and their impact on documents. ' +
        'Breaking changes save with a warning; force: true only when existing documents would fail (forceRequired). Use dryRun: true first.',
      inputSchema: obj({ definition: { type: 'object', description: '{ name, type, title, fields }: see get_schema { format: "guide" } and { format: "field-types" }' },
        types: { type: 'array', items: { type: 'object' }, description: 'Several definitions, saved together' }, force: { type: 'boolean' }, dryRun: dry,
        ifVersion: { type: 'integer', description: 'The schema version you read the types at (get_schema): 409 schema_type_changed when one changed since, instead of replacing that change' } }),
      run: (a) => {
        const list = Array.isArray(a.types) ? a.types : a.definition !== undefined && a.definition !== null ? [a.definition] : null
        if (!list || (Array.isArray(a.types) && a.definition !== undefined && a.definition !== null)) {
          throw new SepareError(400, 'bad_request', 'Send definition (one type) or types (several), not both', { hint: 'upsert_type { types: [{ "name": "author", "type": "document", "fields": [...] }, { "name": "post", ... }], dryRun: true }' })
        }
        return app.schemas.upsertTypes(project.id, list, { author: access.author, dryRun: a.dryRun, force: a.force, ...(a.ifVersion !== undefined && a.ifVersion !== null ? { ifVersion: Number(a.ifVersion) } : {}) })
      },
    },
    {
      name: 'delete_type', toolset: 'schema', perm: 'schema:write', group: 'schema', annotations: { title: 'Delete a type', ...ANN.destructive }, confirm: true, description: 'Remove a content type (live-edited schemas only; 409 schema_managed_in_code otherwise). Documents of that type are kept but become invalid; needs force only when documents of the type exist (forceRequired in the dry run). Run with dryRun: true first, then confirm: true.',
      covers: ['DELETE /v1/projects/:pid/schema/types/:name'],
      inputSchema: obj({ name: { type: 'string' }, force: { type: 'boolean' }, dryRun: dry }, ['name']),
      run: (a) => app.schemas.deleteType(project.id, a.name, { author: access.author, dryRun: a.dryRun, force: a.force }),
    },
    {
      name: 'query', toolset: 'content', group: 'content.read', annotations: { title: 'Query content (GROQ)', ...ANN.read },
      description: `Run a GROQ-lite query. Perspective "drafts" (default) shows drafts overlaid on published; "published" is what the website sees; ` +
        `"release:<id>" shows what the website will see once that release publishes ("<id>,drafts" stacks it over drafts).\n` +
        `Examples: *[_type == "post"] | order(_updatedAt desc)[0...10]{_id, title} · *[_type == "post" && slug.current == $slug][0]{..., author->{name}} · count(*[_type == "post"])\n` +
        `Search: *[_type == "post"] | score(title match $q, boost(body match $q, 2)) | order(_score desc)[_score > 0][0...10]{_id, title, _score} · ` +
        `drafts: *[_id in path("drafts.**")] (perspective raw) · conditional projection: sections[]{_type, _type == "hero" => {heading}} · geo::distance(a, b) < 5000 (metres). ` +
        `$identity is your own user or token id. The GROQ-lite reference: read_docs { "path": "reference/groq-lite.md" }.`,
      inputSchema: obj({ query: { type: 'string' }, params: { type: 'object' }, perspective: { type: 'string', description: 'drafts (default) | published | raw | release:<id> | "<id>,drafts" (a release stack, top first)' }, dataset: ds,
        resultSourceMap: { type: 'boolean', description: 'Also return resultSourceMap { documents, paths, mappings: { "$[0].title": { document, path } } }: which document field each result value came from' } }, ['query']),
      run: (a, ctx) => {
        const perspective = parsePerspective(a.perspective, 'drafts')
        const r = app.content.queryCached(ctx, a.query, a.params ?? {}, perspective) // WS-M: query result cache; TES-010: release perspectives
        const out: Record<string, unknown> = { result: r.status === 'HIT' ? JSON.parse(r.payload.resultJson) : r.result, ms: r.ms }
        if (a.resultSourceMap) {
          // Shared with the HTTP query route: cached with the result; null over the query budget (the result stands).
          out.resultSourceMap = JSON.parse(app.content.sourceMapJson(ctx, a.query, a.params ?? {}, perspective))
        }
        return out
      },
    },
    {
      name: 'get_document', toolset: 'content', group: 'content.read', annotations: { title: 'Get document', ...ANN.read },
      covers: ['POST /p/:pid/:ver/data/doc/:dataset'],
      description: 'One document: { id, status (draft|published|changed), document, validation, referencedBy, presence }. version: current (default: the draft, else the published), draft, published or both ({ published, draft }). ' +
        'hashes: true adds fieldHashes (for ifMatch). format: "text": the page as text (fields by label, rich text as Markdown, breadcrumb, children, backlinks, studioUrl; maxChars).',
      inputSchema: obj({ id: { type: 'string' }, version: { type: 'string', enum: ['current', 'draft', 'published', 'both'] }, hashes: { type: 'boolean', description: 'Add fieldHashes (for ifMatch)' },
        format: { type: 'string', enum: ['json', 'text'], description: 'json (default) or text' }, maxChars: { type: 'integer', minimum: 500, maximum: 50000, description: 'format text: cut at this length (default 16000)' }, dataset: ds }, ['id']),
      run: (a, ctx) => {
        if (a.format === 'text') {
          // 0.121 (DUP-3): read_page's renderer (src/ai/knowledge.ts), the current version as text.
          const { path, ...p } = readPage(app, ctx.access, { id: a.id, dataset: ctx.ds.name }, { maxChars: a.maxChars })
          return { ...p, studioUrl: `${app.config.publicUrl}/admin${path}` }
        }
        const { fieldHashes, published, draft, ...info } = realtimeInfo(app, ctx, app.content.documentInfo(ctx, a.id))
        // 0.121 (SIZE-7): one version by default; fieldHashes on request.
        const version = a.version === 'draft' || a.version === 'published' || a.version === 'both' ? a.version : 'current'
        const docs = version === 'both' ? { published, draft } : { document: version === 'draft' ? draft : version === 'published' ? published : draft ?? published }
        return { ...info, version, ...docs, ...(a.hashes === true ? { fieldHashes } : {}) }
      },
    },
    {
      name: 'create_document', toolset: 'content', perm: 'content:write', group: 'content.write', annotations: { title: 'Create draft', ...ANN.write },
      covers: ['POST /v1/projects/:pid/datasets/:dataset/templates/:id/use'],
      description: `Create a DRAFT document, blank or from a template (list_templates; parent: its page). attributes follow the type's fields (get_schema { type, format: "full" }); Portable Text takes Markdown (@[Title](doc:<id>) mentions, [text](doc:<id>) links); references take a plain id; slugs come from their source field. Strict by default: invalid input is refused with paths; a missing reference is a warning on a draft and an error at publish.`,
      inputSchema: obj({ type: typeProp, id: { type: 'string' }, attributes: { type: 'object', description: 'Field values; [sites] types also take "_sites" (default: all sites), [doc-i18n] types "_lang" (default locale if left out).' },
        site: { type: 'string', description: 'Per-site singletons: the site id (id becomes "<type>--<site>")' },
        template: { type: 'string', description: 'Template id or "default"' }, parent: { type: 'string' },
        strict: { type: 'boolean', description: 'Reject invalid drafts (default true)' }, dryRun: dry, returnDocuments: withDocs, dataset: ds }, ['type']),
      run: (a, ctx) => {
        // TES-482 (N1): a document from a template ("default": the type's default template; none: an ordinary create).
        let template = typeof a.template === 'string' && a.template ? a.template : undefined
        if (template === 'default') template = templates(app).defaultFor(ctx, String(a.type)) ?? undefined
        if (template) return lean(a, app.content.actions(ctx, [{ actionType: 'useTemplate', template, type: a.type, id: a.id, parent: a.parent ?? null, attributes: a.attributes ?? {} }], { dryRun: a.dryRun, strict: a.strict ?? true }))
        return lean(a, app.content.actions(ctx, [{ actionType: 'create', type: a.type, id: a.id, site: a.site, attributes: a.attributes ?? {} }], { dryRun: a.dryRun, strict: a.strict ?? true }))
      },
    },
    {
      name: 'edit_document', toolset: 'content', perm: 'content:write', group: 'content.write', annotations: { title: 'Edit draft', ...ANN.update },
      description: 'Edit a document\'s draft (made from the published version if needed). Paths: "title", "title.en", "body[_key==\\"abc\\"].children[0].text", "tags[-1]". ' +
        'set {path: value}, unset [paths], setIfMissing, inc {path: n}, insert {after|before|replace: "arr[-1]", items}. Concurrency: ifRevisionID, or ifMatch {path: hash} per field (get_document { hashes: true }; 409 field_conflict); in long rich text set only the changed blocks. ' +
        'A plain value on a localized field sets the default locale, an object of locales replaces the field, "title.de" sets one. Portable Text takes Markdown: @[Title](doc:<id>) or @[Name](user:<id>) mentions, [text](doc:<id>) links. An edit that changes nothing writes nothing (operation "none"). A field the schema lacks is refused (field_not_in_schema).',
      inputSchema: obj({ id: { type: 'string' }, set: { type: 'object' }, unset: { type: 'array', items: { type: 'string' } }, setIfMissing: { type: 'object' }, inc: { type: 'object' },
        insert: { type: 'object' }, ifRevisionID: { type: 'string' }, ifMatch: { type: 'object' }, strict: { type: 'boolean' }, dryRun: dry, returnDocuments: withDocs, dataset: ds }, ['id']),
      run: (a, ctx) => {
        const { id, dryRun, strict, dataset: _d, returnDocuments: _r, ...patch } = a
        const r = lean(a, app.content.actions(ctx, [{ actionType: 'edit', id, patch }], { dryRun, strict: strict ?? true }))
        // TES-769 (a real run): an agent set the alt text of German translations; the edits succeeded, and translation
        // sync put the source's image back. Say which fields follow the source instead of a silent success.
        const base = String(id).replace(/^drafts\./, '')
        const doc = (app.content.getDocuments(ctx, [`drafts.${base}`, base]).filter(Boolean) as Record<string, unknown>[])[0]
        const paths = [...Object.keys(isObj(patch.set) ? patch.set : {}), ...Object.keys(isObj(patch.setIfMissing) ? patch.setIfMissing : {}), ...Object.keys(isObj(patch.inc) ? patch.inc : {}), ...(Array.isArray(patch.unset) ? patch.unset.map(String) : [])]
        const linked = doc ? linkedFieldsOf(doc as never, schema.get(String(doc._type)), schema, paths) : []
        if (!linked.length || !isObj(r)) return r
        return { ...r, note: `Not kept: ${linked.join(', ')} ${linked.length === 1 ? 'follows' : 'follow'} the source document ${String(doc!._translationOf)} (translation sync), so the source's value replaced this change, and the same edit again does the same. Leave it, change the source, or unlink the field in this translation first (set_translation_sync { id, unlink: ["${linked[0]}"] }). An image's alt text in a translation comes from the asset's alt text in its language: change that (update_assets) only when the task asks for translated alt texts.` }
      },
    },
    {
      name: 'mutate', toolset: 'content', perm: 'content:write', group: 'content.write', annotations: { title: 'Run mutations', ...ANN.destructiveWrite },
      covers: ['POST /p/:pid/:ver/data/mutate/:dataset'],
      // Writes to published documents and deletes are publishing for the agent policy ("ask before publishing").
      policyFor: (a) => ({ group: changesPublished({ mutations: a.mutations }) ? 'content.publish' : 'content.write', readOnly: false }),
      description: 'Low-level Sanity mutations in one all-or-nothing transaction: [{create|createOrReplace|createIfNotExists: doc}, {patch: {id|query, set, unset, ...}}, {delete: {id|query}}]. For imports (transactionId as an idempotency key, keepCreatedAt) and patches by query; ' +
        'ids without "drafts." are published documents and need content:publish. Ordinary drafts: create_document and edit_document.',
      inputSchema: obj({ mutations: { type: 'array', items: { type: 'object' } }, transactionId: { type: 'string' }, strict: { type: 'boolean' }, dryRun: dry, returnDocuments: withDocs, dataset: ds,
        keepCreatedAt: { type: 'boolean', description: 'Imports: new documents keep the _createdAt they are sent with (project admins only; ignored for others)' } }, ['mutations']),
      run: (a, ctx) => lean(a, app.content.mutate(ctx, a.mutations, { dryRun: a.dryRun, strict: a.strict ?? true, transactionId: a.transactionId, keepCreatedAt: a.keepCreatedAt === true })),
    },
    ...(['publish', 'unpublish', 'discard'] as const).map((op): Tool => ({
      name: op === 'discard' ? 'discard_draft' : op, toolset: 'content', perm: op === 'discard' ? 'content:write' : 'content:publish', group: op === 'discard' ? 'content.write' : 'content.publish',
      annotations: { title: op === 'publish' ? 'Publish' : op === 'unpublish' ? 'Unpublish' : 'Discard draft', ...ANN.destructive },
      description: op === 'publish' ? 'Publish drafts now (live on the website); several ids publish atomically, an invalid draft fails with validation details. ' +
        'Types with options.dates get the published date filled when empty and the updated date set (not with minorChange: true); a future published date or an embargo (409 embargoed, details.until) means schedule_document instead. ' +
        'published: [{ id, created, fields }]: the live fields it changes (dryRun shows them).'
        : op === 'unpublish' ? 'Take documents offline (the content moves back to a draft).' : 'Throw away unpublished draft changes.',
      inputSchema: obj({ ids: { type: 'array', items: { type: 'string' } }, dryRun: dry, dataset: ds,
        ...(op === 'publish' ? { minorChange: { type: 'boolean', description: 'A minor change (typo fix): keep the type\'s updated date field as it is (options.dates.updated)' } } : {}) }, ['ids']),
      run: (a, ctx) => {
        const r = lean(a, app.content.actions(ctx, a.ids.map((id: string) => (op === 'publish' && a.minorChange === true ? { actionType: op, id, minorChange: true } : { actionType: op, id })), { dryRun: a.dryRun }), false) as { results?: unknown[] }
        // TES-747: an action with nothing to act on (publish of a published document without a draft) says so.
        if (!r || !Array.isArray(r.results) || r.results.length) return r
        return { ...r, note: op === 'publish' ? 'Nothing to publish: no id has a draft (already published, or no such document). get_document shows its state.'
          : op === 'unpublish' ? 'Nothing to unpublish: no id is published.' : 'Nothing to discard: no id has a draft.' }
      },
    })),
    {
      name: 'delete_document', toolset: 'content', perm: 'content:publish', group: 'content.publish', annotations: { title: 'Delete documents', ...ANN.destructive }, confirm: true, description: 'Delete documents (draft and published). Blocked when published documents reference them unless force. Needs confirm: true (dryRun: true previews). Deleted documents go to the Trash: list_deleted_documents lists them, restore_deleted_document brings them back. Its pending schedules are cancelled and it leaves the open releases it was in (a restore puts it back into those still open).',
      inputSchema: obj({ ids: { type: 'array', items: { type: 'string' } }, force: { type: 'boolean' }, dryRun: dry, dataset: ds }, ['ids']),
      run: (a, ctx) => lean(a, app.content.actions(ctx, a.ids.map((id: string) => ({ actionType: 'delete', id, force: a.force })), { dryRun: a.dryRun }), false),
    },
    {
      name: 'validate_documents', toolset: 'content', group: 'content.read', annotations: { title: 'Validate documents', ...ANN.read },
      description: 'Validate without saving: documents (full JSON), ids (draft first; unknown: not_found) or a query (with params). No arguments: the dataset issue report.',
      inputSchema: obj({ documents: { type: 'array', items: { type: 'object' } }, ids: { type: 'array', items: { type: 'string' } }, query: { type: 'string' }, params: { type: 'object' }, dataset: ds }),
      run: (a, ctx) => {
        if (!a.documents && !a.ids && !a.query) return app.content.issues(ctx)
        let docs: Record<string, unknown>[] = a.documents ?? []
        // TES-747: a plain id is the draft first, as publish and get_document read it; an unknown id is reported, never dropped.
        const missing: string[] = []
        if (a.ids) {
          const ids = (a.ids as string[]).map(String)
          const want = [...new Set(ids.flatMap((id) => (id.startsWith('drafts.') ? [id] : [`drafts.${id}`, id])))]
          const found = new Map((app.content.getDocuments(ctx, want).filter(Boolean) as Record<string, unknown>[]).map((d) => [String(d._id), d]))
          for (const id of [...new Set(ids)]) {
            const doc = id.startsWith('drafts.') ? found.get(id) : found.get(`drafts.${id}`) ?? found.get(id)
            if (doc) docs.push(doc)
            else missing.push(id)
          }
        }
        if (a.query) { const r = app.content.query(ctx, a.query, a.params ?? {}, 'raw').result; docs = docs.concat(Array.isArray(r) ? r : r ? [r] : []) } // TES-314 R9
        return [
          ...app.content.validateDocs(ctx, docs, { forPublish: true }).map((r) => ({ id: r.id, valid: r.valid, errors: r.errors, warnings: r.warnings })),
          ...missing.map((id) => ({ id, valid: false, errors: [{ path: '', code: 'not_found', level: 'error', message: `No document ${id} in this dataset`, hint: 'Check the id (search_documents or query finds it); a plain id matches the draft or the published document' }], warnings: [] })),
        ]
      },
    },
    {
      name: 'get_history', toolset: 'content', group: 'content.read', annotations: { title: 'Document history', ...ANN.read }, description: `Revisions of a document (draft + published), newest first, paged: { revisions, page, pageSize, total, pages } (newest ${HISTORY_ROWS}). previous: the rev before (get_revision_diff from it: what it changed). group: true groups one author's edits within groupWindow minutes (default settings.history.groupWindowMinutes, 10).`,
      inputSchema: obj({ id: { type: 'string' }, ...pageProps('Revisions', 50, 200), group: { type: 'boolean' }, groupWindow: { type: 'integer', minimum: 0, description: '0 = no grouping' }, dataset: ds }, ['id']),
      run: (a, ctx) => {
        app.content.assertReadable(ctx, a.id)
        // TES-715: page and pageSize over the newest revisions (one index range per version).
        const { items: revisions, ...pg } = pageOf(withPrevious(app.store.history(ctx.ds, a.id, HISTORY_ROWS)), a, 50, 200)
        if (!a.group) return { revisions, ...pg }
        const minutes = a.groupWindow !== undefined ? Math.max(0, Number(a.groupWindow) || 0) : historySettings(ctx.project.settings).groupWindowMinutes // WS-R (TES-014)
        return { revisions, ...pg, groupWindowMinutes: minutes, groups: groupRevisions(revisions, minutes * 60_000) }
      },
    },
    // list_assets, get_asset, update_assets and replace_asset live in tools/media.ts (WS-P); upload_asset in tools/content.ts.
    // WS-O: orientation for multi-project and policy-restricted agents.
    {
      name: 'get_project_context', toolset: 'content', group: 'context', annotations: { title: 'Project context: what can I do here?', ...ANN.read },
      description: 'Start here: your role, permissions, datasets and type scope in the project, document counts, locales and sites, the instructions for agents, tools that wait for approval, ' +
        'the toolsets you can add, modules on and off, the next setup step, and what needs your person (inbox.needs; list_inbox). Identity: whoami.',
      inputSchema: obj({ tools: { type: 'boolean', description: 'Name the tools of each addable toolset' }, setup: { type: 'boolean', description: 'true: the whole setup checklist; false: none' } }),
      run: (a, ctx) => {
        const cred = credential
        const all = projectTools(app, project, access, cred, toolsets)
        const core = coreToolsFor(app, project.id)
        // 2026-12-02 (0.121): the tools of this connection by toolset; the core set is already in tools/list, so only
        // the toolsets you can add are counted here (their names behind `tools: true`). TES-713: each tool under its
        // one toolset, with the toolset's title.
        const addable: Tool[] = []
        const loaded: string[] = []
        const approval: string[] = []
        let denied = 0
        for (const t of all) {
          if (!can(access, (t.perm ?? 'content:read') as any)) { denied++; continue }
          const d = decide(cred?.policy, listingFacts(t))
          if (!d.ok) { denied++; continue }
          if (d.approval) approval.push(t.name)
          if (inToolsets(toolsets, t, core)) { loaded.push(t.name); continue }
          addable.push(t)
        }
        // TES-747: the tools without a project (whoami, search_docs, read_docs …) that tools/list lists for this
        // connection count as loaded too, as server.ts listTools picks them.
        if (cred) for (const gp of globalProviders) for (const g of gp({ app, credential: cred })) {
          if (g.scoped || (g.module && !moduleEnabled(app, g.module as never)) || !globalListed(cred, g, toolsets, cred.projects().length)) continue
          if (decide(cred.policy, listingFacts(g)).ok && !loaded.includes(g.name)) loaded.push(g.name)
        }
        const available = availableToolsets(addable).map((g) => (a.tools === true ? g : { name: g.name, title: g.title, count: g.tools.length }))
        // TES-713: a name of the connection that is not a toolset lists nothing: say so, with the closest one.
        const unknown = unknownToolsets(app, toolsets)
        const documents: Record<string, { published: number; drafts: number }> = {}
        // TES-217: only what this principal can read. TES-935: a count per type is not a read of what the documents say.
        for (const d of untracked(() => app.content.viewFor(ctx, 'raw').all())) {
          const r = (documents[d._type] ??= { published: 0, drafts: 0 })
          if (d._id.startsWith('drafts.')) r.drafts++
          else r.published++
        }
        const p = access.principal
        const svc = agents(app)
        const setup = a.setup === false ? null : onboardingStatus(app, project.id, p.kind === 'user' ? p.user.id : p.kind === 'token' ? p.token.userId ?? null : null, access)
        const modules = moduleStates(app, project.id) // 0.17 (WS-C): tools of modules that are off are not offered
        return {
          project: { id: project.id, name: project.name, defaultDataset: project.settings.defaultDataset, ...(project.archivedAt ? { archived: true, archivedAt: project.archivedAt } : {}) },
          instructions: instructionsField(app, project, ctx.ds.name, ctx.access), // TES-551
          locales: localeList(project.settings), defaultLocale: project.settings.i18n.defaultLanguage,
          // 0.121 (DUP-2): the websites (list_sites is gone; get_settings { section: "sites" } has their routing).
          sites: (project.settings.sites ?? []).map((x) => ({ id: x.id, name: x.name, url: x.url, ...(x.i18n?.languages ? { locales: x.i18n.languages } : {}) })),
          media: mediaSummary(app, project.settings.media), // QQ: alt text policy, upload limits, optimization (change with update_settings section "project")
          api: projectApi(app, project.id), // TES-417: the project API on the site address and on the project host (<projectId>.<base>)
          role: roleOf(access), customRole: access.customRole ?? null, permissions: [...access.perms],
          datasets: app.admin.datasets(project.id).filter((d) => inDatasetScope(access, d.name)).map((d) => ({ name: d.name, visibility: d.visibility })),
          scope: reportedScope(app.content, project, access), // 0.30 (TES-314 R11): { datasets, types: { read, write } (C15), writeScopes, create? (TES-583) }, as GET /v1/projects/:pid
          ...privateTypeGrants(app, project, access), // TES-453: which private types (handbooks, form submissions) it reads
          documents, invalidDocuments: app.content.issues(ctx).documents.length,
          policySummary: describePolicy(cred?.policy),
          tools: { loaded, requireApproval: approval, unavailable: denied },
          modules: { on: modules.filter((m) => m.enabled).map((m) => m.name), off: modules.filter((m) => !m.enabled).map((m) => m.name) },
          useCases: projectUseCases(app, project, ctx.ds), // TES-817: what the project is for (computed; the dashboard templates follow it)
          // TES-777: the assistant's personas here (with the ai module): change them with update_settings section ai.personas.
          ...(moduleEnabled(app, 'ai', project.id) ? { personas: ((v) => ({ default: v.default, list: v.personas.map((p) => ({ id: p.id, name: p.name, description: p.description, source: p.source, enabled: p.enabled })) }))(personasAt(app, { projectId: project.id })) } : {}),
          toolsets: { loaded: [...toolsets].filter((n) => !unknown.some((u) => u.name === n)), available,
            ...(unknown.length ? { unknown, valid: validToolsets(app), unknownHint: 'These names are not toolsets and list nothing: use the valid names (core, all, a toolset or a plugin\'s name) in ?toolsets= or the agent\'s toolsets.' } : {}),
            // TES-708: the real path for each surface (the assistant and custom agents have no call_tool).
            hint: apiLimit?.surface === 'assistant' ? 'Load a toolset with load_tools to use its tools. call_api reads the HTTP routes and writes in the groups of your loaded toolsets (describe_api lists them).'
              : apiLimit ? 'Your tools are the toolsets of your agent; a project admin adds toolsets (Settings › AI › Agents). call_api reads the HTTP routes and writes in the groups of your toolsets (describe_api lists them).'
              : 'Run a tool of an available toolset with call_tool { name, arguments } (tools: true lists them; call_tool { name, describe: true } gives one\'s inputSchema), or add the toolset to the MCP URL (…/mcp?toolsets=core,<name>) to list its tools. call_api reaches the HTTP routes (describe_api lists them).' },
          ...(setup ? { setup: a.setup === true ? setup : { done: setup.done, total: setup.total, complete: setup.complete, open: setup.items.filter((i) => !i.done).map((i) => i.id), next: setup.next ? { id: setup.next.id, title: setup.next.title, tools: setup.next.tools, docs: setup.next.docs, ...(setup.next.person ? { person: setup.next.person } : {}) } : null } } : {}),
          pendingApprovals: svc.credentials.pendingCount(project.id),
          // TES-879: the person's Inbox here, the count the Studio shows (list_inbox lists it); null for a project token.
          inbox: personOf(access) ? ((c) => ({ needs: c.needs, unreadUpdates: c.updates }))(inboxCounts(app, access)) : null,
          hints: [
            ...(project.archivedAt ? ['This project is archived: it is read-only until an admin unarchives it (set_project_archived { archived: false }).'] : []), // WS-G (TES-209)
            'Destructive tools need confirm: true; run them with dryRun: true first when they support it.',
            ...(approval.length ? ['Tools in requireApproval return status "approval_required": a person decides in the Studio\'s Inbox (All tasks); check with list_tasks.'] : []),
            // TES-875: setup steps an agent cannot take (agent boundaries).
            ...(setup && setup.items.some((i) => !i.done && i.person?.steps.some((s) => !s.done)) ? ['A setup step with "person" is a person\'s (studio: agents cannot do it; approval: your call waits for a person): tell the user what is not done yet and give them its url, instead of trying.'] : []),
          ],
        }
      },
    },
    {
      name: 'run_document_actions', toolset: 'content', perm: 'content:write', group: 'content.write', annotations: { title: 'Run document and release actions', ...ANN.destructiveWrite },
      policyFor: (a) => ({ group: changesPublished({ actions: a.actions }) ? 'content.publish' : 'content.write', readOnly: false }),
      description: 'Several actions in one call: document actions that commit together, release actions (sanity.action.release.publish | schedule | unschedule | archive | unarchive | delete | edit), ' +
        'version actions (sanity.action.document.version.*), separe.action.document.duplicate | translate (a linked draft) | visibility ({ publishedId, visibility: public | private | null }; get_schema { format: "guide" }) | requestReview ({ publishedId, action?: unpublish | delete, releaseId?, note? }: on 409 review_required) and separe.action.release.revert. ' +
        'Single steps have own tools. {"actionType":"sanity.action.release.publish","releaseId":"spring"} · {"actionType":"separe.action.document.translate","publishedId":"post-1","lang":"de","attributes":{"title":"Hallo"}} (copyTranslatable: true copies the other text fields). dryRun: true checks (document and version actions, release publish).',
      inputSchema: obj({ actions: { type: 'array', minItems: 1, items: { type: 'object', properties: { actionType: { type: 'string', enum: ACTION_TYPES } }, required: ['actionType'] } }, dryRun: dry, returnDocuments: withDocs, dataset: ds }, ['actions']),
      run: (a, ctx) => {
        return lean(a, runActions(app, ctx, a.actions, { dryRun: a.dryRun, strict: true }))
      },
    },
  ]
  list.push(callApiTool({ app, project, access, digest: '', credential, ...(apiLimit ? { apiLimit } : {}) }))
  list.push(callToolTool())
  return list
})

/**
 * TES-708: call_tool runs any tool the connection may use by its name, for clients that call only listed tools (Claude
 * Code). The MCP server dispatches it (src/mcp/server.ts runByName) through the same path as a direct tools/call, so
 * the target's permission, policy and approvals, confirm and dry run, and activity record apply unchanged. MCP only:
 * the Studio assistant and custom agents have their own tool lists.
 */
function callToolTool(): Tool {
  return {
    name: 'call_tool', toolset: 'content', group: 'api', title: 'Call a tool by name',
    // It runs whatever tool it names: honest hints for the worst case (a delete, a fetch).
    annotations: { title: 'Call a tool by name', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description: 'Run any tool you may use by name, also one tools/list does not show (get_project_context { tools: true } names them). ' +
      'Same as a direct call: its permission, approvals, confirm, dryRun and errors apply. It changes or deletes data when that tool does: ' +
      'describe: true returns its inputSchema and annotations without running it.',
    inputSchema: obj({
      name: { type: 'string', description: 'Tool name, e.g. "restore_revision"' },
      arguments: { type: 'object', description: 'Its arguments (confirm and dryRun too)' },
      describe: { type: 'boolean', description: 'Describe the tool instead of running it' },
    }, ['name']),
    run: () => { throw new SepareError(400, 'bad_request', 'call_tool runs tools for MCP clients only', { hint: 'Call the tool itself' }) },
  }
}

/** QQ: the effective media settings for agents (defaults filled in; limits in MB, capped by the server). */
function mediaSummary(app: App, m: MediaSettings | undefined) {
  return {
    altText: altTextPolicy(m), metadata: metadataMode(m), creditFromMetadata: creditFromMetadata(m),
    maxImageMb: Math.round(uploadLimit(m, 'image', app.config.maxImageBytes).bytes / 1048576), maxFileMb: Math.round(uploadLimit(m, 'file', app.config.maxFileBytes).bytes / 1048576),
    delivery: deliverySettings(m), upload: uploadSettings(m),
    // TES-543: named presets (?preset=<name>; the builder's .preset(), separe::imageUrl(image, { preset })) and which parameters public requests may use.
    presets: imagePresets(m), transforms: transformSettings(m),
  }
}
