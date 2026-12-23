// TES-960: giving existing documents to a website. A document of a site scoped type says in `_sites` where it appears;
// what was written before the project had sites says nothing, and would be on no website from the moment the first site
// is saved. `PUT /v1/projects/:pid/sites { sites, assign }` writes `_sites` first and saves the sites last:
//
//  - While the project has no sites, `_sites` has no effect (every document is on the one website), so nothing changes
//    for visitors until the save. The save itself is one step with the last documents (created meanwhile), so no
//    request ever sees a site list without its documents.
//  - Documents are written in chunks, and other requests are served between them. A run that stops half way leaves the
//    websites as they were; the same request again continues, because documents that have a website are skipped.
//  - It is no content edit: `_updatedAt` stays, validation and plugins do not run, no webhook is sent, the review of a
//    document stays valid (src/inbox/document-reviews.ts). History keeps a revision of the kind "sites".
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import type { Doc } from '../query/index.ts'
import type { Dataset, PreparedWrite, ProjectSettings } from '../store/types.ts'
import type { TypeDef } from '../schema/types.ts'
import { SepareError, badRequest, forbidden } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { newTxId } from '../lib/ids.ts'
import { isPerSite, isSiteScoped } from '../schema/i18n.ts'
import { assertContentWritable } from './gate.ts'
import { assertTypesUnlocked } from './type-lock.ts'
import { siteIds } from './i18n.ts'
import { baseOf, draftOf, isDraftId } from './types.ts'

/** The revision kind of a document whose websites the server set. */
export const SITES_KIND = 'sites'
/** Documents written in one commit; other requests run between two commits. */
const CHUNK = 250

/** `assign` of PUT …/sites: the websites documents on no website are given to, and other ones for some types. */
export interface SiteAssignment { sites: string[]; types: Record<string, string[]> }
/** The documents that are on none of the websites, each counted once (draft and published version together). */
export interface UnassignedDocuments { documents: number; types: { type: string; title: string; documents: number }[]; datasets: { dataset: string; documents: number }[] }

/** Types whose documents choose their websites (per-site singletons have theirs in the id). */
const scopedTypes = (app: App, pid: string): Map<string, TypeDef> => new Map(app.schemas.get(pid).documentTypes().filter((t) => isSiteScoped(t) && !isPerSite(t)).map((t) => [t.name, t]))

const ownSites = (d: Doc | undefined, sites: readonly string[]): string[] => (Array.isArray(d?._sites) ? (d._sites as unknown[]).filter((s): s is string => typeof s === 'string' && sites.includes(s)) : [])

/** Every stored version (draft or published) that is on none of `sites`, by dataset. */
function* unassigned(app: App, pid: string, sites: readonly string[]): Generator<{ ds: Dataset; docs: Doc[] }> {
  const types = scopedTypes(app, pid)
  if (!types.size || !sites.length) return
  for (const ds of app.admin.datasets(pid)) {
    const docs: Doc[] = []
    for (const d of app.store.load(ds).values()) if (types.has(d._type) && !ownSites(d, sites).length) docs.push(d)
    if (docs.length) yield { ds, docs }
  }
}

/** What is on none of the websites of `next`; null when every document has one (or the project will have no websites). */
export function unassignedDocuments(app: App, pid: string, next: Pick<ProjectSettings, 'sites'>): UnassignedDocuments | null {
  const types = scopedTypes(app, pid)
  const byType = new Map<string, number>(), datasets: UnassignedDocuments['datasets'] = []
  for (const { ds, docs } of unassigned(app, pid, siteIds(next))) {
    const ids = new Set<string>()
    for (const d of docs) {
      const id = baseOf(d._id)
      if (ids.has(id)) continue
      ids.add(id)
      byType.set(d._type, (byType.get(d._type) ?? 0) + 1)
    }
    datasets.push({ dataset: ds.name, documents: ids.size })
  }
  if (!datasets.length) return null
  return { documents: datasets.reduce((n, d) => n + d.documents, 0), datasets,
    types: [...byType].map(([type, documents]) => ({ type, title: types.get(type)?.title ?? type, documents })).sort((a, b) => b.documents - a.documents || a.type.localeCompare(b.type)) }
}

/**
 * Documents that leave the project's one website when it gets sites: they name other websites of the new list (from an
 * earlier time with several websites) and not the first one. They are not touched; the answer counts them.
 */
export function documentsElsewhere(app: App, pid: string, next: Pick<ProjectSettings, 'sites'>): number {
  const sites = siteIds(next)
  if (siteIds(app.project(pid).settings).length || sites.length < 2) return 0
  const types = scopedTypes(app, pid)
  let n = 0
  for (const ds of app.admin.datasets(pid)) {
    const ids = new Set<string>()
    for (const d of app.store.load(ds).values()) {
      if (!types.has(d._type)) continue
      const own = ownSites(d, sites)
      if (own.length && !own.includes(sites[0])) ids.add(baseOf(d._id))
    }
    n += ids.size
  }
  return n
}

/** Reads and checks `assign`. 400 with the place and the choices when it does not fit the sites or the schema. */
export function parseAssignment(app: App, pid: string, input: unknown, next: Pick<ProjectSettings, 'sites'>): SiteAssignment | null {
  if (input === undefined || input === null) return null
  const sites = siteIds(next)
  const hint = 'assign: { "sites": ["main"], "types"?: { "<site scoped type>": ["main", "blog"] } } gives the documents on no website to those websites'
  const bad = (message: string, details?: Obj) => badRequest(message, details, hint)
  if (!isObj(input)) throw bad('assign must be an object')
  const extra = Object.keys(input).filter((k) => k !== 'sites' && k !== 'types')
  if (extra.length) throw bad(`Unknown key in assign: ${extra.join(', ')}`)
  if (!sites.length) throw bad('assign needs at least one site in "sites"')
  const list = (v: unknown, at: string): string[] => {
    if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== 'string')) throw bad(`${at} must be a list of site ids`)
    const unknown = (v as string[]).filter((x) => !sites.includes(x))
    if (unknown.length) throw bad(`${at} names no site of the list: ${unknown.join(', ')}`, { sites })
    return sites.filter((s) => (v as string[]).includes(s))
  }
  const types: Record<string, string[]> = {}
  if (input.types !== undefined && input.types !== null) {
    if (!isObj(input.types)) throw bad('assign.types must be an object of type → site ids')
    const known = scopedTypes(app, pid)
    for (const [t, v] of Object.entries(input.types)) {
      if (!known.has(t)) throw bad(`assign.types: "${t}" is not a site scoped document type`, { types: [...known.keys()] })
      types[t] = list(v, `assign.types.${t}`)
    }
  }
  return { sites: list(input.sites, 'assign.sites'), types }
}

/** The websites a version on no website gets: those of its other version when that one has some, else the assignment's. */
function target(d: Doc, raw: Map<string, Doc>, sites: readonly string[], a: SiteAssignment): string[] {
  const twin = ownSites(raw.get(isDraftId(d._id) ? baseOf(d._id) : draftOf(d._id)), sites)
  return twin.length ? twin : Object.hasOwn(a.types, d._type) ? a.types[d._type] : a.sites
}

/** `_sites` as an assignment leaves it, for previews of the published view (URL impact). */
export function assignedView(app: App, ds: Dataset, next: Pick<ProjectSettings, 'sites'>, a: SiteAssignment | null): (d: Doc) => Doc {
  if (!a) return (d) => d
  const types = scopedTypes(app, ds.projectId), sites = siteIds(next), raw = app.store.load(ds)
  return (d) => (types.has(d._type) && !ownSites(d, sites).length ? { ...d, _sites: target(d, raw, sites, a) } : d)
}

/**
 * May `a` give those documents to a website? Checked before anything is written, in dry runs too: a project that may
 * not change, a frozen dataset, a locked type, a role without content:publish for one of the types.
 */
export function assertAssignable(app: App, a: Access, pid: string, next: Pick<ProjectSettings, 'sites'>): void {
  for (const { ds, docs } of unassigned(app, pid, siteIds(next))) {
    assertContentWritable(app.admin, pid, ds.name)
    const types = [...new Set(docs.map((d) => d._type))]
    assertTypesUnlocked(app, pid, types)
    const denied = types.filter((t) => !can(a, 'content:publish', ds.name, t))
    if (denied.length) {
      const e = forbidden('content:publish')
      throw new SepareError(403, 'forbidden', `Giving documents to a website needs content:publish for ${denied.join(', ')} in ${ds.name}`, { details: { ...(e.details as object), dataset: ds.name, types: denied },
        hint: 'Ask a project admin whose role reaches every dataset and type to add the website' })
    }
  }
}

/** Write `_sites` of these versions in one commit. */
function commitChunk(app: App, a: Access, pid: string, ds: Dataset, docs: Doc[], sites: readonly string[], as: SiteAssignment) {
  const raw = app.store.load(ds)
  const transactionId = newTxId()
  const upserts = docs.map((d) => ({ ...d, _sites: [...target(d, raw, sites, as)], _rev: transactionId }) as Doc)
  const write: PreparedWrite = { transactionId, author: a.author, agent: a.agent ?? null, upserts, deletes: [], validation: new Map(), mutations: [{ system: SITES_KIND }],
    kinds: new Map(upserts.map((d) => [d._id, SITES_KIND])), schemaVersion: app.schemas.get(pid).version, previous: new Map(docs.map((d) => [d._id, d])),
    reviewed: 'exempt', embargo: 'restore' } // the content is the same: nothing new goes live
  app.content.commit({ project: app.project(pid), ds, access: a }, write, { quiet: true, publicChange: true })
}

const later = () => new Promise<void>((done) => { setImmediate(done) })

/**
 * Give every document that is on none of the websites of `next` to those of the assignment, then run `save` in the same
 * step as the last of them. Returns how many documents (not versions) got a website. When a write fails, the websites
 * are not changed: the error says how many documents were done and that the same request continues.
 */
export async function assignDocuments<T>(app: App, a: Access, pid: string, next: Pick<ProjectSettings, 'sites'>, as: SiteAssignment, save: () => T): Promise<{ assigned: number; saved: T }> {
  const sites = siteIds(next)
  const done = new Set<string>()
  const write = (ds: Dataset, docs: Doc[]) => {
    commitChunk(app, a, pid, ds, docs, sites, as)
    for (const d of docs) done.add(`${ds.id}|${baseOf(d._id)}`)
  }
  try {
    for (const { ds, docs } of [...unassigned(app, pid, sites)]) {
      const ids = docs.map((d) => d._id)
      for (let i = 0; i < ids.length; i += CHUNK) {
        // Read again: a document may have been edited, deleted or given to a website since the list was made.
        const raw = app.store.load(ds)
        const now = ids.slice(i, i + CHUNK).flatMap((id) => { const d = raw.get(id); return d && !ownSites(d, sites).length ? [d] : [] })
        if (now.length) write(ds, now)
        await later()
      }
    }
    // From here on nothing else runs until the websites are saved: what was written meanwhile, then the save.
    for (const { ds, docs } of [...unassigned(app, pid, sites)]) write(ds, docs)
  } catch (e) {
    if (!(e instanceof SepareError)) throw e
    throw new SepareError(e.status, e.code, `The websites were not changed: ${e.message}`, { details: { ...(isObj(e.details) ? e.details : {}), assigned: done.size },
      hint: `${e.hint ? `${e.hint.replace(/\.$/, '')}. ` : ''}${done.size ? `${done.size} documents already have their website; nothing changed for visitors. ` : ''}Send the same request again: it continues where it stopped` })
  }
  return { assigned: done.size, saved: save() }
}
