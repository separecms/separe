// TES-1012: custom MCP servers of a project (server: src/server/routes/mcp-servers.ts, src/mcp-servers/model.ts). The
// wire types, the form's draft and what it saves, the presets, and the words for states, tools and problems. The
// screens are screens/settings/mcp-servers/.
import type { ProjectApi } from './api'
import { ApiError } from './api'
import { andList } from './format'
import { hasLocalizedFields, typeLabel } from './schema'
import { slugify } from './slug'
import type { SchemaDef, TypeDef } from './types'

export type ServerAccess = 'read' | 'draft' | 'publish'
export type ServerMedia = 'none' | 'used' | 'library'
export type ServerApproval = 'none' | 'publish' | 'writes'
export interface ServerType { write: boolean; filter: string | null; private: boolean }
export interface ServerDefinition {
  access: ServerAccess; dataset: string; perspective: 'published' | 'drafts'; types: Record<string, ServerType>; locales: string[] | null
  privateFields: boolean; media: ServerMedia; /** null: every tool the access allows */ tools: string[] | null; approval: ServerApproval; perMinute: number
  /** who may connect with their account: every member, or these people (none: tokens only) */ people: 'members' | string[]
}
export interface ServerProblem { field: string; message: string; hint?: string }
interface Person { id: string; name: string }
export interface ServerToken { id: string; label: string; prefix: string; access: 'read' | 'server'; allowedIps: string[] | null; createdBy: Person | null; createdAt: string; expiresAt: string; lastUsedAt: string | null; expired: boolean }
export interface ServerConnection { id: string; client: string; user: Person; createdAt: string; lastUsedAt: string | null }
export interface McpServer {
  id: string; title: string; description: string; instructions: string; enabled: boolean; state: 'on' | 'off' | 'stopped'; stopped?: 'owner_gone' | 'owner_access' | 'no_types'
  url: string; summary: string; definition: ServerDefinition; tools: string[]; problems: ServerProblem[]; owner: Person | null; revision: number; createdAt: string; updatedAt: string
  usage: { days: number; calls: number; errors: number }; lastUsedAt: string | null; tokens: ServerToken[]; connections: ServerConnection[]
}
export interface ToolGroup { id: string; title: string; tools: string[] }
export interface ServerLimits { perProject: number; title: number; description: number; instructions: number; perMinute: { min: number; max: number; default: number }; tokens: number; tokenDays: number; tokenDefaultDays: number; allowedIps: number }
export interface ServersView { servers: McpServer[]; global: { url: string }; toolGroups: ToolGroup[]; limits: ServerLimits }
export interface ServerPreview { summary: string; tools: string[]; types: { type: string; documents: number; of: number; samples: { id: string; title: string }[] }[] }
export interface ServerInput { title: string; description: string; instructions: string; definition: ServerDefinition }

export const mcpServerKeys = { list: (pid: string) => ['mcp-servers', pid] as const, preview: (pid: string, what: string) => ['mcp-server-preview', pid, what] as const }
const S = '/mcp-servers'
const at = (id: string) => `${S}/${encodeURIComponent(id)}`
export const mcpServersApi = (papi: ProjectApi) => ({
  list: () => papi.send<ServersView>(S, { method: 'GET' }),
  create: (body: ServerInput) => papi.send<{ server: McpServer }>(S, { body }).then((r) => r.server),
  update: (id: string, body: Partial<Omit<ServerInput, 'definition'>> & { definition?: Partial<ServerDefinition>; enabled?: boolean; revision?: number; takeOver?: true }) => papi.send<{ server: McpServer }>(at(id), { method: 'PATCH', body }).then((r) => r.server),
  remove: (id: string) => papi.send(at(id), { method: 'DELETE' }),
  /** What a definition shows. `of`: a server of somebody else is counted with what its owner may read. */
  preview: (definition: ServerDefinition, of?: string) => (of
    ? papi.send<{ preview: ServerPreview }>(at(of), { method: 'PATCH', body: { definition, dryRun: true } }).then((r) => r.preview)
    : papi.send<ServerPreview>(`${S}/preview`, { body: { definition } })),
  createToken: (id: string, body: Record<string, unknown>) => papi.send<{ token: ServerToken; secret: string; url: string }>(`${at(id)}/tokens`, { body }),
  deleteToken: (id: string, token: string) => papi.send(`${at(id)}/tokens/${encodeURIComponent(token)}`, { method: 'DELETE' }),
  disconnect: (id: string, grant: string) => papi.send(`${at(id)}/connections/${encodeURIComponent(grant)}`, { method: 'DELETE' }),
})

// ---------------------------------------------------------------- the form
export interface ServerDraft {
  title: string; description: string; instructions: string
  access: ServerAccess; dataset: string; perspective: 'published' | 'drafts'; types: Record<string, ServerType>; locales: string[] | null
  privateFields: boolean; media: ServerMedia; approval: ServerApproval; perMinute: string
  /** The tools that are switched off: one that comes with a wider access later is on. */ without: string[]
  people: 'members' | 'some' | 'none'; persons: string[]
}

/** The tools an access and its files setting give, by group (offeredTools in src/mcp-servers/tool-names.ts). */
export function toolGroupsOf(d: Pick<ServerDraft, 'access' | 'media'>, groups: ToolGroup[]): ToolGroup[] {
  const has: Record<string, boolean> = { read: true, media: d.media !== 'none', write: d.access !== 'read', publish: d.access === 'publish' }
  return groups.filter((g) => has[g.id])
}
/** Always there: an AI that connects learns from it what the server is for. */
export const ALWAYS_TOOL = 'get_project_context'

export function draftOf(s: Pick<McpServer, 'title' | 'description' | 'instructions' | 'definition'>, groups: ToolGroup[]): ServerDraft {
  const d = s.definition
  const able = toolGroupsOf(d, groups).flatMap((g) => g.tools)
  return {
    title: s.title, description: s.description, instructions: s.instructions, access: d.access, dataset: d.dataset, perspective: d.perspective, types: d.types, locales: d.locales, privateFields: d.privateFields, media: d.media,
    approval: d.approval, perMinute: String(d.perMinute), without: d.tools ? able.filter((t) => t !== ALWAYS_TOOL && !d.tools!.includes(t)) : [],
    people: d.people === 'members' ? 'members' : d.people.length ? 'some' : 'none', persons: d.people === 'members' ? [] : d.people,
  }
}

/** What the form saves: choices that do not go with the access are left out, and stay in the form. */
export function inputOf(d: ServerDraft, groups: ToolGroup[]): ServerInput {
  const reads = d.access === 'read'
  const able = toolGroupsOf(d, groups).flatMap((g) => g.tools)
  const tools = able.some((t) => d.without.includes(t)) ? able.filter((t) => !d.without.includes(t)) : null
  return {
    title: d.title.trim(), description: d.description.trim(), instructions: d.instructions.trim(),
    definition: {
      access: d.access, dataset: d.dataset, perspective: reads ? d.perspective : 'drafts',
      types: Object.fromEntries(Object.entries(d.types).map(([n, t]) => [n, { write: !reads && t.write, filter: t.filter, private: t.private }])),
      locales: reads ? null : d.locales, privateFields: d.privateFields, media: d.media, tools,
      approval: reads || (d.access === 'draft' && d.approval === 'publish') ? 'none' : d.approval, perMinute: Number(d.perMinute),
      people: d.people === 'members' ? 'members' : d.people === 'none' ? [] : d.persons,
    },
  }
}

/** Every document of the type is private (a type whose documents choose is not). */
export const allPrivate = (t: TypeDef) => t.visibility === 'private' && !t.perDocumentVisibility
export const mayBePrivate = (t: TypeDef) => t.visibility === 'private' || t.perDocumentVisibility === true
/** A form: its documents are what visitors sent. */
export const isForm = (t: TypeDef) => allPrivate(t) && !!t.form
export const serverTypes = (schema: SchemaDef) => schema.types.filter((t) => t.type === 'document' && !t.name.startsWith('separe.'))
/** A type as it is added: a private one is of no use without its private documents. */
export const addedType = (t: TypeDef): ServerType => ({ write: false, filter: null, private: allPrivate(t) })

/** What is missing or cannot work, by field, in words; `unfinished` are the types whose condition is not complete. */
export function draftProblems(d: ServerDraft, schema: SchemaDef, unfinished: ReadonlySet<string>, limits: ServerLimits, locales: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  if (!d.title.trim()) out.title = 'Give the server a name.'
  const known = new Map(serverTypes(schema).map((t) => [t.name, t]))
  const names = Object.keys(d.types)
  if (!names.length) out.types = 'Choose at least one document type. The server shows nothing else.'
  for (const n of names) {
    const t = known.get(n)
    if (!t) out[`types.${n}`] = 'The project has no such document type any more. Remove it.'
    else if (unfinished.has(n)) out[`types.${n}.filter`] = 'Finish the condition, or untick “Only some documents”.'
    else if (allPrivate(t) && !d.types[n].private) out[`types.${n}.private`] = 'All its documents are private, so the server would show none. Tick “Private documents too”, or remove the type.'
  }
  const forms = names.filter((n) => known.has(n) && isForm(known.get(n)!)).map((n) => `“${known.get(n)!.title ?? n}”`)
  if (forms.length && !d.privateFields) out.privateFields = `${andList(forms)} ${forms.length > 1 ? 'are forms' : 'is a form'}: what visitors sent is personal data. Turn this on if the server may show it, or remove ${forms.length > 1 ? 'the forms' : 'the form'} above.`
  if (d.access !== 'read' && names.length && !names.some((n) => d.types[n].write)) out.access = 'Choose which document types it may change: set them to “Read and change” under Content.'
  if (d.access !== 'read' && d.locales) {
    const lost = d.locales.filter((l) => !locales.includes(l))
    if (!d.locales.length) out.locales = 'Tick at least one language.'
    else if (lost.length) out.locales = `The project no longer has the language ${andList(lost)}. Untick it.`
  }
  const n = Number(d.perMinute), { min, max } = limits.perMinute
  if (!d.perMinute.trim() || !Number.isInteger(n) || n < min || n > max) out.perMinute = `A whole number from ${min} to ${max}.`
  if (d.people === 'some' && !d.persons.length) out.people = 'Add at least one person, or choose another option.'
  return out
}

/** A refusal of the server about the definition: the form's field it belongs to, and its words without the field's path. */
export function refusalOf(e: unknown): { field: string | null; message: string } | null {
  if (!(e instanceof ApiError)) return null
  const field = typeof e.details?.field === 'string' ? e.details.field as string : null
  if (e.code !== 'invalid_mcp_server' || !field) return { field: null, message: e.message }
  return { field, message: plainProblem({ field, message: e.message.replace(`${field}: `, ''), hint: e.hint }) }
}
/** 403 mcp_server_beyond_access: what the server would give that the person does not have, with the type's own title. */
export function beyondWords(e: ApiError, title: (type: string) => string): string {
  const d = (e.details ?? {}) as { type?: string; private?: boolean; write?: boolean; dataset?: string; permission?: string }
  if (d.type) return d.write ? `You may not change “${title(d.type)}” yourself.` : d.private ? `You may not see private documents of “${title(d.type)}” yourself.` : `You may not see “${title(d.type)}” yourself.`
  if (d.dataset) return `You may not use the dataset “${d.dataset}” yourself.`
  const may: Record<string, string> = { 'content:write': 'You may not write drafts yourself.', 'content:publish': 'You may not publish yourself.', 'content:private-fields': 'You may not see private fields and form submissions yourself.' }
  return may[d.permission ?? ''] ?? `${e.message}.`
}
export function plainProblem({ field, message, hint }: ServerProblem): string {
  const text = `${message.charAt(0).toUpperCase()}${message.slice(1)}`.replace(/\.?$/, '.')
  if (/^types\.[^.]+$/.test(field)) return 'The project has no such document type any more. Remove it.'
  if (field.endsWith('.filter') && /has no field/.test(message)) return `${text.replace(/\.$/, '')} any more. Change the condition, or untick “Only some documents”.`
  // The hint of a filter names what can be written there; the other hints are for agents.
  return field.endsWith('.filter') && hint && !hint.includes('privateFields') ? `${text} ${hint}${/[.!?]$/.test(hint) ? '' : '.'}` : text
}

// ---------------------------------------------------------------- words
const TOOL_WORDS: Record<string, string> = {
  get_project_context: 'Learn what the server is for', get_schema: 'See the document types and their fields', query: 'Ask questions about the content', search_documents: 'Search by words', get_document: 'Open one document',
  list_assets: 'Look up images and files', create_document: 'Make a new document', edit_document: 'Change a document', discard_draft: 'Throw a draft away', validate_document: 'Check a document for mistakes',
  publish: 'Publish a document', unpublish: 'Take a document off the website',
}
export const toolWords = (name: string) => TOOL_WORDS[name] ?? name
export const TOOL_GROUP_WORDS: Record<string, string> = { read: 'Search, list and open the content.', media: 'Images, PDFs and other files.', write: 'Make, change and check drafts.', publish: 'Publish and take down.' }

/** What the server gives, in one sentence with the types' own titles. */
export function describeDefinition(d: ServerDefinition, title: (type: string) => string): string {
  const list = (names: string[]) => (names.length > 4 ? `${names.slice(0, 3).map(title).join(', ')} and ${names.length - 3} more` : andList(names.map(title)))
  const reads = Object.keys(d.types), writes = reads.filter((t) => d.types[t].write)
  const does = d.access === 'read' ? '' : ` ${d.access === 'publish' ? 'Changes and publishes' : 'Writes drafts of'} ${list(writes)}${d.approval === 'writes' ? ', after a person approves' : d.approval === 'publish' && d.access === 'publish' ? ', publishing after a person approves' : ''}.`
  return `Reads ${d.perspective === 'published' ? 'published ' : ''}${list(reads)}.${does}`
}

/**
 * The server's own summary for the consent screen, which has no schema: the types by their titles in the project, else by readable names, a long list cut
 * short ("Reads published Post, Page, Guide and 10 more").
 */
export function readableSummary(s: { summary: string; types: string[]; typeTitles?: Record<string, string | null> }): string {
  const label = (t: string) => s.typeTitles?.[t] || typeLabel(undefined, t)
  const short = s.types.length > 5 ? `${s.types.slice(0, 4).map(label).join(', ')} and ${s.types.length - 4} more` : andList(s.types.map(label))
  const all = s.types.join(', '), at = s.summary.indexOf(all)
  if (at < 0) return s.summary
  return s.summary.slice(0, at) + short + s.summary.slice(at + all.length).replace(/\w+/g, (w) => (s.types.includes(w) ? label(w) : w))
}

/** Why a server that is on answers nobody, and what helps. */
export function stopWords(s: Pick<McpServer, 'stopped' | 'owner'>): string {
  const who = s.owner?.name ?? 'Its owner'
  return s.stopped === 'owner_gone' ? 'The person who owned it has no account here any more.'
    : s.stopped === 'no_types' ? `${who}, who owns it, may not read any of its content any more.` : `${who}, who owns it, has no access to this project or its content any more.`
}

/** Its name in the settings of an AI client: lower-case letters, digits and dashes. */
export const clientName = (title: string) => slugify(title, 40) || 'mcp-server'

// ---------------------------------------------------------------- presets
export type PresetId = 'website' | 'support' | 'writer' | 'translator'
export interface Preset { id: PresetId; title: string; text: string; /** Why it cannot be used here. */ off?: string }
interface PresetProject { schema: SchemaDef; dataset: string; /** The types with a page on the website (settings.i18n.permalinks). */ permalinks: string[]; locales: { id: string }[]; defaultLocale: string
  /** What the person may do: an example never starts with more. */ canReadType: (type: string) => boolean; canWriteType: (type: string) => boolean }

const EMPTY: ServerDraft = {
  title: '', description: '', instructions: '', access: 'read', dataset: '', perspective: 'published', types: {}, locales: null, privateFields: false, media: 'used', approval: 'none', perMinute: '60', without: [], people: 'members', persons: [],
}
const translatable = (t: TypeDef, schema: SchemaDef) => t.i18n === 'document' || hasLocalizedFields(t, schema)

const NO_WRITE = { off: 'Needs a role that writes drafts.' }
export function presetsFor(p: PresetProject): Preset[] {
  const open = serverTypes(p.schema).filter((t) => !allPrivate(t) && p.canWriteType(t.name))
  return [
    { id: 'website', title: 'Website assistant', text: 'Answers visitors on your website. Reads published content only.' },
    { id: 'support', title: 'Knowledge for support', text: 'Answers your support team. Reads published content, private documents included.' },
    { id: 'writer', title: 'Draft writer', text: 'Writes and improves texts as drafts. A person publishes them.', ...(open.length ? {} : NO_WRITE) },
    { id: 'translator', title: 'Translator', text: 'Translates texts as drafts, only into the languages you choose.',
      ...(p.locales.length < 2 ? { off: 'Needs a project with more than one language.' } : !open.length ? NO_WRITE : !open.some((t) => translatable(t, p.schema)) ? { off: 'Needs content that can be translated.' } : {}) },
  ]
}

/** The form a preset (or null: an empty one) starts with. Forms, with what visitors sent, are never chosen for anybody. */
export function presetDraft(id: PresetId | null, p: PresetProject): ServerDraft {
  const base = { ...EMPTY, dataset: p.dataset }
  const seen = serverTypes(p.schema).filter((t) => p.canReadType(t.name)), open = seen.filter((t) => !allPrivate(t)), onSite = open.filter((t) => p.permalinks.includes(t.name))
  const pick = (list: TypeDef[], more: (t: TypeDef) => Partial<ServerType> = () => ({})) => Object.fromEntries(list.map((t) => [t.name, { ...addedType(t), ...more(t) }]))
  switch (id) {
    case 'website': return { ...base, title: 'Website assistant', description: 'Answers questions of website visitors from our published content.', types: pick(onSite.length ? onSite : open),
      instructions: 'Answer only from the content of this server. Say so when the answer is not there. Link to the page you used.' }
    case 'support': return { ...base, title: 'Knowledge for support', description: 'What our support team needs to answer customers.', types: pick(seen.filter((t) => !isForm(t)), (t) => ({ private: mayBePrivate(t) })),
      instructions: 'Answer only from the content of this server and name the document you used. Some documents are internal: never copy them word for word to a customer.' }
    case 'writer': return { ...base, title: 'Draft writer', description: 'Writes and improves our texts. Everything it writes is a draft that a person publishes.', access: 'draft', perspective: 'drafts',
      types: pick(open, (t) => ({ write: !t.singleton && p.canWriteType(t.name) })), instructions: 'Look at similar documents first and follow their tone and length. Fill in every required field.' }
    case 'translator': {
      const list = open.filter((t) => translatable(t, p.schema) && p.canWriteType(t.name))
      return { ...base, title: 'Translator', description: 'Translates our texts. Everything it writes is a draft that a person publishes.', access: 'draft', perspective: 'drafts', types: pick(list, () => ({ write: true })),
        locales: p.locales.map((l) => l.id).filter((l) => l !== p.defaultLocale), instructions: 'Translate from the original text and keep its meaning, names and links. Change nothing in other languages.' }
    }
    default: return base
  }
}
