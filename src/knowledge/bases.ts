// TES-763 (M2): the knowledge bases of a project (project.settings.knowledge; Knowledge › Settings in the Studio,
// PUT /v1/projects/:pid/knowledge, MCP update_settings { section: "knowledge" }).
//
//   { bases: [{ id, name, purpose, dataset, sources: [{ dataset, filter }] }] }
//
//   id        the base's id in routes and tools (lower case, digits, dashes); from the name when left out
//   name      what people call it ("Support handbook")
//   purpose   what the entries are for and who reads them: it steers what an entry covers and what is core
//   dataset   the target dataset: where its entries (knowledgeEntry documents) live. One base per dataset.
//   sources   what the entries are built from: GROQ filters over datasets of the project (`_type == "handbook"`),
//             read with the reader's own access. Left empty: the target dataset's documents.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { prepareQuery } from '../query/index.ts'
import { KNOWLEDGE_LIMITS } from './model.ts'

export interface KnowledgeSourceDef { dataset: string; filter?: string }
export interface KnowledgeBase { id: string; name: string; purpose: string; dataset: string; sources: KnowledgeSourceDef[] }
export interface KnowledgeSettings { bases: KnowledgeBase[] }

const ID_RE = /^[a-z][a-z0-9-]{0,39}$/
const HINT = 'Send { "bases": [{ "id"?: "support", "name": "Support handbook", "purpose": "…", "dataset": "production", "sources": [{ "dataset": "production", "filter": "_type == \\"handbook\\"" }] }] }. ' +
  'One base per target dataset; see docs/guides/knowledge.md#knowledge-bases'
const invalid = (message: string, details?: unknown) => new SepareError(400, 'invalid_knowledge_settings', message, { details, hint: HINT })

const idFrom = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^(\d)/, 'k-$1').slice(0, 40).replace(/-+$/, '') || 'knowledge'

/** A stored value as settings (malformed bases are dropped: a hand-edited row never breaks a request). */
export function readKnowledgeSettings(v: unknown): KnowledgeSettings {
  const bases: KnowledgeBase[] = []
  if (!isObj(v) || !Array.isArray(v.bases)) return { bases }
  for (const b of v.bases) {
    if (!isObj(b) || typeof b.id !== 'string' || !ID_RE.test(b.id) || typeof b.dataset !== 'string' || !b.dataset) continue
    const sources = (Array.isArray(b.sources) ? b.sources : []).filter((s): s is { dataset: string; filter?: string } => isObj(s) && typeof s.dataset === 'string' && !!s.dataset)
      .map((s) => ({ dataset: s.dataset, ...(typeof s.filter === 'string' && s.filter.trim() ? { filter: s.filter.trim() } : {}) }))
    bases.push({ id: b.id, name: typeof b.name === 'string' && b.name ? b.name : b.id, purpose: typeof b.purpose === 'string' ? b.purpose : '', dataset: b.dataset, sources })
  }
  return { bases }
}

/** Check a whole new value (PUT replaces the list): 400 invalid_knowledge_settings with the path of the first problem. */
export function checkKnowledgeSettings(v: unknown, datasets: readonly string[]): KnowledgeSettings {
  if (!isObj(v)) throw invalid('Knowledge settings must be an object')
  const unknown = Object.keys(v).filter((k) => k !== 'bases')
  if (unknown.length) throw invalid(`Unknown knowledge setting: ${unknown.join(', ')} (settings: bases)`, { allowed: ['bases'] })
  if (!Array.isArray(v.bases)) throw invalid('bases must be a list', { field: 'bases' })
  if (v.bases.length > KNOWLEDGE_LIMITS.bases) throw invalid(`At most ${KNOWLEDGE_LIMITS.bases} knowledge bases`, { field: 'bases', max: KNOWLEDGE_LIMITS.bases })
  const ids = new Set<string>(), targets = new Set<string>()
  const bases = v.bases.map((b, i): KnowledgeBase => {
    const at = (k: string) => `bases[${i}]${k ? `.${k}` : ''}`
    if (!isObj(b)) throw invalid(`${at('')} must be an object`, { field: at('') })
    const extra = Object.keys(b).filter((k) => !['id', 'name', 'purpose', 'dataset', 'sources'].includes(k))
    if (extra.length) throw invalid(`${at('')}: unknown key ${extra.join(', ')} (keys: id, name, purpose, dataset, sources)`, { field: at(extra[0]) })
    const name = typeof b.name === 'string' ? b.name.trim() : ''
    if (!name || name.length > KNOWLEDGE_LIMITS.name) throw invalid(`${at('name')} is required, at most ${KNOWLEDGE_LIMITS.name} characters`, { field: at('name') })
    const id = b.id === undefined || b.id === null || b.id === '' ? idFrom(name) : b.id
    if (typeof id !== 'string' || !ID_RE.test(id)) throw invalid(`${at('id')} must be lower case letters, digits and dashes, starting with a letter (at most 40)`, { field: at('id') })
    if (ids.has(id)) throw invalid(`Two knowledge bases have the id ${id}`, { field: at('id') })
    ids.add(id)
    const purpose = b.purpose === undefined || b.purpose === null ? '' : b.purpose
    if (typeof purpose !== 'string' || purpose.length > KNOWLEDGE_LIMITS.purpose) throw invalid(`${at('purpose')} must be text of at most ${KNOWLEDGE_LIMITS.purpose} characters`, { field: at('purpose') })
    const dataset = b.dataset
    if (typeof dataset !== 'string' || !datasets.includes(dataset)) throw invalid(`${at('dataset')} must be a dataset of the project (${datasets.join(', ')})`, { field: at('dataset'), datasets })
    if (targets.has(dataset)) throw invalid(`Two knowledge bases use the dataset ${dataset}: one base per dataset`, { field: at('dataset') })
    targets.add(dataset)
    const list = b.sources === undefined || b.sources === null ? [] : b.sources
    if (!Array.isArray(list) || list.length > KNOWLEDGE_LIMITS.sources) throw invalid(`${at('sources')} must be a list of at most ${KNOWLEDGE_LIMITS.sources}`, { field: at('sources') })
    const sources = list.map((s, j): KnowledgeSourceDef => {
      const sat = `${at('sources')}[${j}]`
      if (!isObj(s)) throw invalid(`${sat} must be an object { dataset, filter? }`, { field: sat })
      const ds = s.dataset ?? dataset
      if (typeof ds !== 'string' || !datasets.includes(ds)) throw invalid(`${sat}.dataset must be a dataset of the project (${datasets.join(', ')})`, { field: `${sat}.dataset`, datasets })
      const filter = s.filter === undefined || s.filter === null ? '' : s.filter
      if (typeof filter !== 'string' || filter.length > KNOWLEDGE_LIMITS.filter) throw invalid(`${sat}.filter must be a GROQ filter of at most ${KNOWLEDGE_LIMITS.filter} characters`, { field: `${sat}.filter` })
      if (filter.trim()) {
        try { prepareQuery(`*[${filter}]`) } catch (e) { throw invalid(`${sat}.filter is not a valid GROQ filter: ${(e as Error).message}`, { field: `${sat}.filter` }) }
      }
      return { dataset: ds, ...(filter.trim() ? { filter: filter.trim() } : {}) }
    })
    return { id, name, purpose: purpose.trim(), dataset, sources }
  })
  return { bases }
}

export const projectKnowledgeSettings = (app: App, projectId: string): KnowledgeSettings =>
  readKnowledgeSettings((app.admin.project(projectId)?.settings as Record<string, unknown> | undefined)?.knowledge)

export function setProjectKnowledgeSettings(app: App, projectId: string, s: KnowledgeSettings) {
  app.admin.updateProject(projectId, { settings: { knowledge: s.bases.length ? s : null } as never })
}

/** One base by id (404 knowledge_base_not_found, naming the bases there are). */
export function knowledgeBase(app: App, projectId: string, id: string): KnowledgeBase {
  const { bases } = projectKnowledgeSettings(app, projectId)
  const b = bases.find((x) => x.id === id)
  if (!b) throw new SepareError(404, 'knowledge_base_not_found', `No knowledge base ${id} in this project`, { details: { bases: bases.map((x) => x.id) },
    hint: bases.length ? `Use one of: ${bases.map((x) => x.id).join(', ')}` : 'Add one first: PUT /v1/projects/<project>/knowledge { "bases": [{ "name": "…", "dataset": "production" }] } (MCP update_settings { section: "knowledge" })' })
  return b
}

/** The base whose entries live in this dataset, else the only base (null when neither). */
export function baseForDataset(app: App, projectId: string, dataset: string): KnowledgeBase | null {
  const { bases } = projectKnowledgeSettings(app, projectId)
  return bases.find((b) => b.dataset === dataset) ?? (bases.length === 1 ? bases[0] : null)
}
