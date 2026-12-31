// TES-1012: a custom MCP server: a named doorway of a project with an address of its own. This module is its
// definition: which content exists behind it, what may be done with it and which tools it offers. How a caller's access
// is worked out of it is in ./access.ts, the tools are in ./tools.ts.
//
// A definition only ever narrows: the access is the definition, inside what the server's owner may do today, inside
// what whoever made the token (or signed in) may do today.
import { SepareError, badRequest } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { LOCALE_ID } from '../lib/names.ts'
import { compileWriteFilter } from '../auth/write-scope.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { privacyOf } from '../content/visibility.ts'
import type { Project } from '../store/types.ts'
import { offeredTools, SERVER_TOOL_NAMES, type ServerToolName } from './tool-names.ts'

export const SERVER_ACCESS = ['read', 'draft', 'publish'] as const
export type ServerAccess = (typeof SERVER_ACCESS)[number]
export const SERVER_MEDIA = ['none', 'used', 'library'] as const
export const SERVER_APPROVALS = ['none', 'publish', 'writes'] as const

export interface ServerType { /** documents of the type may be changed (with access draft or publish) */ write: boolean; /** a condition on the document's own fields; null = every document */ filter: string | null; /** its private documents too */ private: boolean }
export interface ServerDefinition {
  access: ServerAccess
  dataset: string
  /** `published`: drafts do not exist for its callers. A server that writes shows drafts. */
  perspective: 'published' | 'drafts'
  types: Record<string, ServerType>
  /** The languages it may write; null = every language. */
  locales: string[] | null
  /** Private fields and form submissions. */
  privateFields: boolean
  media: (typeof SERVER_MEDIA)[number]
  /** The tools it offers; null = every tool its access allows, also ones added later. */
  tools: ServerToolName[] | null
  /** Which of its writes wait for a person. */
  approval: (typeof SERVER_APPROVALS)[number]
  /** Tool calls and other requests per minute, for each connection. */
  perMinute: number
  /** Who may connect with their own account: every member who reads the project, or these people (none: tokens only). */
  people: 'members' | string[]
}

export interface McpServer {
  id: string
  projectId: string
  address: string
  title: string
  /** What it is for: the AI that connects reads it. */
  description: string
  instructions: string
  enabled: boolean
  ownerId: string | null
  definition: ServerDefinition
  revision: number
  createdAt: string
  updatedAt: string
}

export const SERVER_LIMITS = { perProject: 20, title: 80, description: 500, instructions: 4_000, types: 100, filter: 1_000, people: 100, perMinute: { min: 1, max: 600, default: 60 }, tokens: 50, tokenDays: 365, tokenDefaultDays: 90, allowedIps: 50 } as const

const KEYS = ['access', 'dataset', 'perspective', 'types', 'locales', 'privateFields', 'media', 'tools', 'approval', 'perMinute', 'people'] as const
const TYPE_KEYS = ['write', 'filter', 'private'] as const

export const invalidServer = (field: string, message: string, hint: string, details: Record<string, unknown> = {}): SepareError =>
  new SepareError(422, 'invalid_mcp_server', `${field}: ${message}`, { details: { field, ...details }, hint })

/** Everything of a definition that does not depend on the project; `base` gives what the input leaves out (an edit). */
export function readDefinition(raw: unknown, base?: ServerDefinition): ServerDefinition {
  if (!isObj(raw)) throw badRequest('definition must be an object', undefined, 'Send { "access": "read", "types": { "<type>": {} } }')
  const unknown = Object.keys(raw).filter((k) => !(KEYS as readonly string[]).includes(k))
  if (unknown.length) throw invalidServer(unknown[0], 'unknown key', `A definition has: ${KEYS.join(', ')}`)
  const v = { ...base, ...raw } as Record<string, unknown>
  const oneOf = <T extends string>(field: string, list: readonly T[], def: T): T => {
    const x = v[field] ?? def
    if (!list.includes(x as T)) throw invalidServer(field, `${JSON.stringify(x)} is not one of its values`, `Send one of: ${list.join(', ')}`)
    return x as T
  }
  const access = oneOf('access', SERVER_ACCESS, 'read')
  if (!isObj(v.types) || !Object.keys(v.types).length) throw invalidServer('types', 'name at least one document type', 'Send { "types": { "<type>": {} } }: a type that is not named does not exist for the server')
  if (Object.keys(v.types).length > SERVER_LIMITS.types) throw invalidServer('types', `more than ${SERVER_LIMITS.types} types`, 'Split the content over several servers')
  const types: Record<string, ServerType> = {}
  for (const [name, t] of Object.entries(v.types)) {
    if (!isObj(t)) throw invalidServer(`types.${name}`, 'must be an object', 'Send {} to read every public document of the type, or { "write": true, "filter": "status == \\"active\\"", "private": true }')
    const extra = Object.keys(t).filter((k) => !(TYPE_KEYS as readonly string[]).includes(k))
    if (extra.length) throw invalidServer(`types.${name}.${extra[0]}`, 'unknown key', `A type has: ${TYPE_KEYS.join(', ')}`)
    for (const k of ['write', 'private'] as const) if (t[k] !== undefined && typeof t[k] !== 'boolean') throw invalidServer(`types.${name}.${k}`, 'must be true or false', `Leave ${k} out for false`)
    if (t.filter !== undefined && t.filter !== null && typeof t.filter !== 'string') throw invalidServer(`types.${name}.filter`, 'must be text', 'Send a condition such as "status == \\"active\\"", or leave it out for every document')
    const filter = typeof t.filter === 'string' ? t.filter.trim() || null : null
    if (filter) {
      const at = (e: unknown) => (e instanceof SepareError ? invalidServer(`types.${name}.filter`, e.message.replace(/^(The|A) (write )?filter/, 'the condition'), 'A condition is about the document\'s own fields, for example status == "active", "news" in tags or defined(publishedAt)', { type: name, ...(isObj(e.details) ? e.details : {}) }) : e)
      let c
      try { c = compileWriteFilter(filter) } catch (e) { throw at(e) }
      if (c.usesIdentity) throw invalidServer(`types.${name}.filter`, 'identity() is nobody for a server', 'Compare with a value instead, for example owner.id == "usr_…"')
    }
    if (t.write === true && access === 'read') throw invalidServer(`types.${name}.write`, 'the server only reads', 'Set access to "draft" or "publish", or leave write out')
    types[name] = { write: t.write === true, filter, private: t.private === true }
  }
  if (access !== 'read' && !Object.values(types).some((t) => t.write)) throw invalidServer('types', `access "${access}" writes, but no type has write: true`, 'Add write: true to the types it may change, or set access to "read"')
  const list = (field: string, max: number): string[] => {
    const x = v[field]
    if (!Array.isArray(x) || x.some((i) => typeof i !== 'string' || !i.trim())) throw invalidServer(field, 'must be a list of texts', 'Leave it out, or send a list')
    const out = [...new Set((x as string[]).map((i) => i.trim()))]
    if (out.length > max) throw invalidServer(field, `more than ${max} entries`, 'Send fewer')
    return out
  }
  const locales = v.locales === undefined || v.locales === null ? null : list('locales', 200)
  const badLocale = locales?.find((l) => !LOCALE_ID.test(l))
  if (badLocale !== undefined || locales?.length === 0) throw invalidServer('locales', locales?.length ? `${JSON.stringify(badLocale)} is not a language id` : 'an empty list allows no language', 'Send language ids such as ["de"], or null for every language')
  const tools = v.tools === undefined || v.tools === null ? null : list('tools', 100)
  const badTool = tools?.find((t) => !(SERVER_TOOL_NAMES as readonly string[]).includes(t))
  if (badTool !== undefined) throw invalidServer('tools', `a server cannot offer ${badTool}`, `Tools of a server: ${SERVER_TOOL_NAMES.join(', ')}`)
  if (v.privateFields !== undefined && typeof v.privateFields !== 'boolean') throw invalidServer('privateFields', 'must be true or false', 'Leave it out for false')
  const perMinute = v.perMinute ?? SERVER_LIMITS.perMinute.default
  if (typeof perMinute !== 'number' || !Number.isInteger(perMinute) || perMinute < SERVER_LIMITS.perMinute.min || perMinute > SERVER_LIMITS.perMinute.max) throw invalidServer('perMinute', `must be a whole number from ${SERVER_LIMITS.perMinute.min} to ${SERVER_LIMITS.perMinute.max}`, `Leave it out for ${SERVER_LIMITS.perMinute.default}`)
  const media = oneOf('media', SERVER_MEDIA, 'used')
  const d: ServerDefinition = {
    access, dataset: typeof v.dataset === 'string' ? v.dataset : '', perspective: access === 'read' ? oneOf('perspective', ['published', 'drafts'] as const, 'published') : 'drafts',
    types, locales: access === 'read' ? null : locales, privateFields: v.privateFields === true, media, tools: tools as ServerToolName[] | null,
    approval: access === 'read' ? 'none' : oneOf('approval', SERVER_APPROVALS, 'none'), perMinute, people: v.people === undefined || v.people === 'members' ? 'members' : list('people', SERVER_LIMITS.people),
  }
  if (tools) {
    const offered = offeredTools({ ...d, tools: null })
    const off = tools.filter((t) => !offered.includes(t as ServerToolName))
    if (off.length) throw invalidServer('tools', `${off.join(', ')} ${off.length > 1 ? 'need' : 'needs'} more than access "${access}" with media "${media}" gives`, `With these settings a server offers: ${offered.join(', ')}`, { tools: off })
    if (!tools.length) throw invalidServer('tools', 'an empty list offers nothing', 'Leave tools out for every tool the access allows')
  }
  return d
}

/** What the project has to say about a definition: its dataset, types, fields and languages exist. */
export function checkDefinition(d: ServerDefinition, project: Project, schema: SchemaIndex, datasets: string[]): ServerDefinition {
  const dataset = d.dataset || project.settings.defaultDataset
  if (!datasets.includes(dataset)) throw invalidServer('dataset', `the project has no dataset "${dataset}"`, `Datasets: ${datasets.join(', ')}`)
  const problem = definitionProblems(d, project, schema)[0]
  if (problem) throw invalidServer(problem.field, problem.message, problem.hint)
  return { ...d, dataset }
}

export interface DefinitionProblem { field: string; message: string; hint: string }
/** Where a definition no longer fits the project (a type or a field was deleted or renamed after it was saved). */
export function definitionProblems(d: ServerDefinition, project: Project, schema: SchemaIndex): DefinitionProblem[] {
  const out: DefinitionProblem[] = []
  const names = schema.documentTypes().map((t) => t.name).filter((n) => !n.startsWith('separe.'))
  const priv = privacyOf(schema)
  for (const [name, t] of Object.entries(d.types)) {
    const def = names.includes(name) ? schema.get(name) : undefined
    if (!def) { out.push({ field: `types.${name}`, message: 'the project has no such document type', hint: `Document types: ${names.join(', ')}` }); continue }
    if (priv.types.has(name) && !t.private) out.push({ field: `types.${name}.private`, message: 'every document of this type is private, so the server would show none', hint: 'Set private: true if its callers may read private documents, or leave the type out' })
    if (priv.forms.has(name) && !d.privateFields) out.push({ field: 'privateFields', message: `"${name}" is a form: its submissions are visitors' personal data`, hint: 'Set privateFields: true if its callers may read personal data, or leave the type out' })
    if (t.filter) {
      const known = new Set(def.fields.map((f) => f.name))
      let fields: string[] = []
      try { fields = compileWriteFilter(t.filter).fields } catch { /* reported when it was saved */ }
      const gone = fields.filter((f) => !f.startsWith('_') && !known.has(f))
      if (gone.length) out.push({ field: `types.${name}.filter`, message: `the type has no field ${gone.map((f) => `"${f}"`).join(', ')}`, hint: `Fields: ${[...known].join(', ')}` })
      if (!d.privateFields) {
        const secret = fields.filter((f) => def.fields.find((x) => x.name === f)?.visibility === 'private')
        if (secret.length) out.push({ field: `types.${name}.filter`, message: `${secret.map((f) => `"${f}"`).join(', ')} ${secret.length > 1 ? 'are private fields' : 'is a private field'}: which documents show would tell its value`, hint: 'Filter by a field that is not private, or set privateFields: true' })
      }
    }
  }
  const languages = project.settings.i18n.languages.map((l) => l.id)
  const lost = d.locales?.filter((l) => !languages.includes(l)) ?? []
  if (lost.length) out.push({ field: 'locales', message: `the project has no language ${lost.join(', ')}`, hint: `Languages: ${languages.join(', ')}` })
  return out
}

/** A server in one sentence, for lists, the consent screen and agents. */
export function describeServer(d: ServerDefinition): string {
  const reads = Object.keys(d.types), writes = reads.filter((t) => d.types[t].write)
  const does = d.access === 'read' ? '' : `; ${d.access === 'publish' ? 'changes and publishes' : 'writes drafts of'} ${writes.join(', ')}${d.approval === 'writes' ? ' after a person approves' : d.approval === 'publish' && d.access === 'publish' ? ', publishing after a person approves' : ''}`
  return `Reads ${d.perspective === 'published' ? 'published ' : ''}${reads.join(', ')}${does}`
}
