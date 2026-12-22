// TES-925: a new project from a snapshot, in the same organization: of a project that is live, in the trash, or gone for
// good with its snapshots still on an organization's target or on the server disk.
//
//  - Whose a snapshot is comes from this server's own records, never from the files: the project's row; for one that is
//    gone the activity log (project.deleted), then the history of the snapshots this server wrote to the organization's
//    targets (backup_runs). A target can be shared, so its manifests prove nothing. Without a record only an instance
//    admin gets further.
//  - The restore is SnapshotService's own (RestoreOptions.source), into a project nobody sees until it is whole
//    (AdminStore.createUnfinished). When it fails, what there is goes at once; when the process dies, the trash job
//    removes it (./trash.ts).
//  - The copy must not act as the real website: it starts without webhooks, automations and anything scheduled, and
//    only the settings the content needs come along (settingsOf), without an address of the website in them.
import { existsSync, readdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { App } from '../server/context.ts'
import type { ActivityInput } from '../activity/log.ts'
import type { Project, Site, User } from '../store/types.ts'
import type { Doc } from '../query/index.ts'
import type { BackupTarget } from '../dataops/targets/types.ts'
import type { TargetRecord } from '../dataops/targets/index.ts'
import { SepareError, badRequest, clientError, notFound } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { DATASET_NAME, PROJECT_ID } from '../lib/names.ts'
import { newProjectId } from '../lib/ids.ts'
import { stmt, tx } from '../store/sqlite/db.ts'
import { projectNotFound } from '../auth/project-boundary.ts'
import { assetBytes, checkQuota } from '../organizations/usage.ts'
import { organizationBackups } from '../backups/organization.ts'
import { RunStore } from '../backups/store.ts'
import { dataops } from '../dataops/service.ts'
import { isAssetDoc, isDraft, prepareIncomingSettings, revalidate } from '../dataops/core.ts'
import { rowFromManifest, type SnapshotManifest } from '../dataops/snapshots.ts'
import { snapshotIdTime } from '../dataops/snapshot-view.ts'
import type { SnapshotRow } from '../dataops/store.ts'
import { checkTimeZone, normalizeNewProject } from '../setup/project.ts'
import { foldFormerSettings } from '../plugins/former.ts'
import { checkRedirectSettings } from '../i18n/redirects.ts'
import { DEFAULT_SETTINGS } from '../store/sqlite/admin-store.ts'
import { dropProject, holdingProject, snapshotPlaces } from './trash.ts'

// ------------------------------------------------------------------------------------------------ whose snapshots

/** `gone`: deleted for good; the server keeps no row of it. */
export type SourceState = 'live' | 'deleted' | 'gone'
export interface Place { targetId: string; name: string; kind: string; snapshots: number }
export interface SourceProject {
  id: string
  name: string
  state: SourceState
  /** When it was deleted (into the trash, or for good); null for a live one and when nothing records it. */
  deletedAt: string | null
  places: Place[]
  /** No record says which organization it belonged to: only instance admins see it. */
  unknownOwner?: true
}
/** Who asks: an administrator of the organization, or an instance admin. */
export interface Asker { organizationId: string; instanceAdmin: boolean }

const LOCAL: Omit<Place, 'snapshots'> = { targetId: 'local', name: 'Server disk', kind: 'local' }
/** The kinds of targets a snapshot cannot be read back from. */
const NOT_READABLE = 'separe'

function localSnapshots(app: App, id: string): string[] {
  const dir = `${dataops(app).snapshots.localRoot(id)}/snapshots`
  return existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && snapshotIdTime(e.name)).map((e) => e.name).sort().reverse() : []
}

const missing = (id: string) => {
  const e = projectNotFound(id)
  e.hint = 'Snapshots of a project of this organization can be used, also of a deleted one. For a project that was deleted for good, the server must still know that it belonged to this organization; when it does not, an instance admin can do this'
  return e
}

/** The project a snapshot is of, as far as this organization may use it; 404 in every other case, whatever the reason. */
export function sourceProject(app: App, by: Asker, id: string): SourceProject {
  if (!PROJECT_ID.test(id)) throw missing(id)
  const live = app.admin.project(id), trashed = live ? undefined : app.admin.trashedProject(id)
  const stored = live ?? trashed
  if (stored) {
    if (stored.organizationId !== by.organizationId || trashed?.unfinished) throw missing(id)
    return { id, name: stored.name, state: live ? 'live' : 'deleted', deletedAt: trashed?.deletedAt ?? null, places: placesOfStored(app, id) }
  }
  const [event] = app.activity.store.deletedProjects({ projectId: id })
  if (event && event.organizationId !== by.organizationId) throw missing(id)
  const targets = organizationBackups(app).store.targets(by.organizationId)
  const written = new RunStore(app.admin.db).writtenTo(targets.map((t) => t.id), id)
  if (!event && !written.length && !by.instanceAdmin) throw missing(id)
  const s = goneProject(app, id, event, targets, written)
  // Without any record an instance admin may look for it on every target of the organization.
  if (!event && !written.length) { s.unknownOwner = true; s.places.push(...targets.map((t) => ({ targetId: t.id, name: t.name, kind: t.kind, snapshots: 0 }))) }
  return s
}

const placesOfStored = (app: App, id: string): Place[] => snapshotPlaces(app, id).filter((p) => p.stays !== 'unreachable' && p.kind !== NOT_READABLE)
  .map((p) => ({ ...(p.targetId === 'local' ? LOCAL : { targetId: p.targetId, name: p.name, kind: p.kind }), snapshots: p.snapshots }))

type DeletionEvent = ReturnType<App['activity']['store']['deletedProjects']>[number]
/** The places of a project that is gone: what its deletion left, and what this server wrote to the organization's targets. */
function goneProject(app: App, id: string, event: DeletionEvent | undefined, targets: TargetRecord[], written: { projectId: string; targetId: string; snapshots: number }[]): SourceProject {
  const kept = Array.isArray(event?.details?.keptSnapshots) ? event.details.keptSnapshots as { targetId?: unknown; snapshots?: unknown }[] : []
  const places: Place[] = []
  for (const t of targets) {
    const n = Number(kept.find((k) => k?.targetId === t.id)?.snapshots ?? 0) || written.find((w) => w.projectId === id && w.targetId === t.id)?.snapshots || 0
    if (n) places.push({ targetId: t.id, name: t.name, kind: t.kind, snapshots: n })
  }
  // The server disk belongs to every organization: only the deletion's record says that these files are this one's.
  const local = event || !written.length ? localSnapshots(app, id).length : 0
  if (local) places.unshift({ ...LOCAL, snapshots: local })
  return { id, name: typeof event?.details?.name === 'string' && event.details.name ? event.details.name : id, state: 'gone', deletedAt: event?.ts ?? null, places }
}

/** For the server's operator (the command line): the organization the records name for a project, null when none does. */
export function organizationOfSource(app: App, id: string): string | null {
  return app.admin.storedProject(id)?.organizationId ?? app.activity.store.deletedProjects({ projectId: id })[0]?.organizationId ?? null
}

/** Every project of the organization with snapshots a new project can be made from: live, deleted, gone. */
export async function sourceProjects(app: App, by: Asker): Promise<SourceProject[]> {
  const out: SourceProject[] = []
  for (const p of app.admin.listProjects()) if (p.organizationId === by.organizationId) out.push({ id: p.id, name: p.name, state: 'live', deletedAt: null, places: placesOfStored(app, p.id) })
  for (const p of app.admin.trashedProjects(by.organizationId)) out.push({ id: p.id, name: p.name, state: 'deleted', deletedAt: p.deletedAt, places: placesOfStored(app, p.id) })
  const stored = new Set(app.admin.storedProjects().map((p) => p.id))
  const targets = organizationBackups(app).store.targets(by.organizationId)
  const written = new RunStore(app.admin.db).writtenTo(targets.map((t) => t.id))
  const events = new Map<string, DeletionEvent>()
  for (const e of app.activity.store.deletedProjects({ organizationId: by.organizationId })) if (e.projectId && !events.has(e.projectId)) events.set(e.projectId, e)
  for (const id of new Set([...events.keys(), ...written.map((w) => w.projectId)])) {
    if (stored.has(id) || !PROJECT_ID.test(id)) continue
    const event = events.get(id) ?? app.activity.store.deletedProjects({ projectId: id })[0]
    if (event && event.organizationId !== by.organizationId) continue // it had moved to another organization by then
    out.push(await named(app, goneProject(app, id, event, targets, written)))
  }
  if (by.instanceAdmin) {
    // Folders of the server disk nobody can say the organization of.
    const known = new Set([...stored, ...events.keys(), ...written.map((w) => w.projectId)])
    const root = dirname(dataops(app).snapshots.localRoot('x'))
    for (const e of existsSync(root) ? readdirSync(root, { withFileTypes: true }) : []) {
      if (!e.isDirectory() || !PROJECT_ID.test(e.name) || known.has(e.name) || app.activity.store.deletedProjects({ projectId: e.name }).length) continue
      out.push({ ...await named(app, goneProject(app, e.name, undefined, [], [])), unknownOwner: true })
    }
  }
  return out.filter((p) => p.places.some((x) => x.snapshots > 0))
}

/** The name of a project no record names, for people: from its newest snapshot on the server disk (only a label, it decides nothing). */
async function named(app: App, s: SourceProject): Promise<SourceProject> {
  if (s.name !== s.id || !s.places.some((p) => p.targetId === 'local')) return s
  const { snapshots } = dataops(app)
  const m = await snapshots.readManifest(snapshots.open(s.id, 'local').target, localSnapshots(app, s.id)[0]).then(checkedManifest).catch(() => null)
  return m?.projectName ? { ...s, name: m.projectName } : s
}

// --------------------------------------------------------------------------------------------------- its snapshots

function openTarget(app: App, by: Asker, s: SourceProject, target: string): { rec: TargetRecord; target: BackupTarget } {
  const { snapshots } = dataops(app)
  if (s.state !== 'gone') return snapshots.open(s.id, target)
  const place = s.places.find((p) => p.targetId === target || p.name === target)
  const rec = !place ? undefined : place.targetId === 'local' ? snapshots.targetRecord(s.id, 'local') : organizationBackups(app).store.target(by.organizationId, place.targetId)
  if (!rec) throw notFound(`Backup target ${target}`, `Snapshots of this project are on: ${s.places.map((p) => p.targetId).join(', ') || 'no target'}`)
  return { rec, target: snapshots.part(rec, s.id) }
}

/** A manifest with the shape every step below relies on; anybody who can write to the target may have written it. */
function checkedManifest(m: SnapshotManifest): SnapshotManifest {
  const bad = (what: string) => new SepareError(422, 'invalid_snapshot', `The snapshot's manifest is damaged: ${what}`, { hint: 'Use another snapshot of the project' })
  if (!isObj(m) || typeof m.id !== 'string' || typeof m.createdAt !== 'string') throw bad('it is not a manifest')
  if (!Array.isArray(m.datasets) || !m.datasets.length || m.datasets.some((d) => !isObj(d) || typeof d.name !== 'string' || !DATASET_NAME.test(d.name) || typeof d.key !== 'string')) throw bad('its datasets')
  if (new Set(m.datasets.map((d) => d.name)).size !== m.datasets.length) throw bad('a dataset is in it twice')
  if (!isObj(m.schema) || !isObj(m.schema.definition) || !Array.isArray(m.schema.definition.types)) throw bad('its schema')
  if (!Array.isArray(m.assets) || m.assets.some((a) => !isObj(a) || typeof a.path !== 'string')) throw bad('its files')
  return { ...m, projectName: typeof m.projectName === 'string' ? m.projectName.slice(0, 120) : '', label: typeof m.label === 'string' ? m.label : '', missingAssets: Array.isArray(m.missingAssets) ? m.missingAssets : [],
    datasets: m.datasets.map((d) => ({ ...d, visibility: d.visibility === 'public' ? 'public' : 'private' })) }
}

export interface SourceSnapshot { id: string; createdAt: string; kind: string; label: string; targetId: string; target: string; datasets: { name: string; documents: number }[]; documents: number; files: number; bytes: number }
/** The answer reads this many manifests of a project that is gone; the index of the others went with it. */
const LISTED = 50

/** The snapshots of a project, the newest first. `unreadable`: targets that did not answer; `more`: older ones not listed. */
export async function sourceSnapshots(app: App, by: Asker, s: SourceProject): Promise<{ snapshots: SourceSnapshot[]; more: number; unreadable: { targetId: string; name: string; error: string }[] }> {
  const names = new Map(s.places.map((p) => [p.targetId, p.name]))
  const out = (r: SnapshotRow): SourceSnapshot => {
    const datasets = r.summary.datasets.map((d) => ({ name: d.name, documents: Number(d.documents) || 0 }))
    return { id: r.id, createdAt: r.createdAt, kind: r.kind, label: r.label, targetId: r.targetId, target: names.get(r.targetId) ?? r.targetId, datasets, documents: datasets.reduce((n, d) => n + d.documents, 0),
      files: Number(r.summary.assets) || 0, bytes: Number(r.summary.totalBytes ?? r.summary.bytes) || 0 }
  }
  const newest = (a: { id: string }, b: { id: string }) => b.id.localeCompare(a.id)
  if (s.state !== 'gone') return { snapshots: (await dataops(app).snapshots.list(s.id)).filter((r) => names.has(r.targetId)).map(out).sort(newest), more: 0, unreadable: [] }
  const found: { id: string; targetId: string; target: BackupTarget }[] = []
  const unreadable: { targetId: string; name: string; error: string }[] = []
  for (const p of s.places) {
    try {
      const { target } = openTarget(app, by, s, p.targetId)
      for (const item of await target.list('snapshots/')) {
        const id = /^snapshots\/([^/]+)\/manifest\.json$/.exec(item.key)?.[1]
        if (id && snapshotIdTime(id)) found.push({ id, targetId: p.targetId, target })
      }
    } catch (e) { unreadable.push({ targetId: p.targetId, name: p.name, error: clientError(e, 'reading a backup target').message }) }
  }
  found.sort(newest)
  const snapshots: SourceSnapshot[] = []
  const queue = found.slice(0, LISTED)
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      try { snapshots.push(out(rowFromManifest(checkedManifest(await dataops(app).snapshots.readManifest(f.target, f.id)), f.targetId, s.id))) } catch { /* damaged, or it cannot be decrypted: nothing to restore */ }
    }
  }))
  return { snapshots: snapshots.sort(newest), more: Math.max(0, found.length - LISTED), unreadable }
}

/** The target that holds the snapshot: the one named, else the first place that has it (the server disk first). */
async function findSnapshot(app: App, by: Asker, s: SourceProject, id: string, named: unknown): Promise<{ rec: TargetRecord; target: BackupTarget; manifest: SnapshotManifest }> {
  if (named !== undefined && (typeof named !== 'string' || !named)) throw badRequest('target must be the id or the name of a backup target', { target: named })
  const { snapshots } = dataops(app)
  const places = named !== undefined ? [named as string] : s.state !== 'gone' ? [snapshots.holding(s.id, id)] : s.places.map((p) => p.targetId)
  let failed: unknown
  for (const p of places) {
    const { rec, target } = openTarget(app, by, s, p)
    if (rec.kind === NOT_READABLE) throw badRequest(`"${rec.name}" is another Separe server: its snapshots are restored there`)
    try { return { rec, target, manifest: checkedManifest(await snapshots.readManifest(target, id)) } } catch (e) {
      if ((e as SepareError).code !== 'not_found' || !failed) failed = e
    }
  }
  throw failed ?? notFound(`Snapshot ${id}`)
}

// ------------------------------------------------------------------------------------------- what of the settings

/**
 * The settings the content needs to read and edit as it did: languages, websites, URL patterns, plugins with their types,
 * how files are handled. A list of what comes along, so a new setting that reaches outside stays behind until somebody
 * adds it. Not here: preview, CDN purge, AI, approval rules, alerts, members, the brand. Secrets are in no snapshot.
 */
const BROUGHT = ['i18n', 'sites', 'timeZone', 'exposeSchema', 'plugins', 'modules', 'media', 'map', 'forms', 'feeds', 'redirects', 'history', 'dashboard', 'typeLocks'] as const
/** Of a form's settings, what does not send anything anywhere or name a website. */
const FORM_BROUGHT = ['statuses', 'retentionDays', 'rateLimit', 'captcha']

/** `sites[].url` cannot be empty; example.com belongs to nobody (RFC 2606). */
const placeholder = (siteId: string) => `https://${siteId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}.example.com`

function withoutAddresses(settings: Obj): { settings: Obj; websites: number; forms: number } {
  const s: Obj = {}
  for (const k of BROUGHT) if (settings[k] !== undefined && settings[k] !== null) s[k] = structuredClone(settings[k])
  const routing = (i: unknown) => { if (isObj(i) && isObj(i.routing)) delete i.routing.domains }
  routing(s.i18n)
  let websites = 0, forms = 0
  if (Array.isArray(s.sites)) for (const site of s.sites as Partial<Site>[]) {
    if (!isObj(site)) continue
    websites++
    site.url = placeholder(String(site.id ?? 'site'))
    delete site.previewUrl
    routing(site.i18n)
  }
  if (isObj(s.feeds)) delete s.feeds.hub // WebSub: a publish would tell the hub
  if (isObj(s.forms)) s.forms = Object.fromEntries(Object.entries(s.forms).filter(([, f]) => isObj(f)).map(([type, f]) => {
    if (Object.keys(f as Obj).some((k) => !FORM_BROUGHT.includes(k))) forms++
    return [type, Object.fromEntries(Object.entries(f as Obj).filter(([k]) => FORM_BROUGHT.includes(k)))]
  }))
  if (isObj(s.plugins)) s.plugins = foldFormerSettings(s.plugins) // TES-892: a snapshot of an older server
  s.modules = { ...(isObj(s.modules) ? s.modules : {}), automations: false } // the owner's rule: a restored project starts with them off
  return { settings: s, websites, forms }
}

/** Settings whose own route checks them, not the shared check of a project's settings. */
const CHECKS: Partial<Record<(typeof BROUGHT)[number], (v: unknown) => void>> = {
  timeZone: checkTimeZone,
  redirects: checkRedirectSettings,
  exposeSchema: (v) => { if (typeof v !== 'boolean') throw badRequest('exposeSchema must be true or false') },
  plugins: (v) => { if (!isObj(v)) throw badRequest('plugins must be an object') },
}

/** The settings as the new project gets them, each checked like a change of it; one that does not pass stays behind with a warning. */
function settingsOf(manifest: SnapshotManifest, defaultDataset: string): { settings: Obj; websites: number; forms: number; warnings: string[] } {
  const pruned = withoutAddresses(isObj(manifest.settings) ? manifest.settings : {})
  const warnings: string[] = []
  let current: Obj = { ...structuredClone(DEFAULT_SETTINGS) as unknown as Obj, defaultDataset }
  const settings: Obj = {}
  for (const [k, v] of Object.entries(pruned.settings)) {
    try {
      CHECKS[k as keyof typeof CHECKS]?.(v)
      current = { ...current, ...prepareIncomingSettings(current, { [k]: v }, warnings) }
      settings[k] = v
    } catch (e) { warnings.push(`settings.${k} was not brought: ${(e as Error).message}`) }
  }
  return { ...pruned, settings, warnings }
}

// ------------------------------------------------------------------------------------------------- the new project

/** One thing that is off or not there: what a person sets up again, on `screen` of the new project (a path of the Studio within the project). */
export interface SetUpAgain { key: string; title: string; note: string; screen: string; /** How many the source project has now (only while the server still stores it). */ count?: number }

export interface NewProjectFromSnapshot {
  dryRun: boolean
  /** null on a dry run. */
  project: { id: string; name: string; url: string; dataset: string } | null
  name: string
  organizationId: string
  source: { projectId: string; name: string; state: SourceState }
  snapshot: { id: string; createdAt: string; label: string; targetId: string; target: string }
  brings: { types: number; datasets: { name: string; visibility: 'public' | 'private'; documents: number; drafts: number }[]; documents: number; files: number; bytes: number; comments: number; discussions: number; redirects: number; roles: number }
  /** Files the snapshot names that it does not hold: their documents come without them. */
  filesMissing: number
  /** Off in the new project, so it does not act as the real website: webhooks, automations, scheduled publishing. */
  off: SetUpAgain[]
  /** Not in the new project. */
  notBrought: SetUpAgain[]
  warnings: string[]
}

export interface NewProjectOptions {
  projectId: string
  snapshotId: string
  /** Where the snapshot is (default: the first place that has it). */
  target?: unknown
  /** Default: the project's name with "(restored)". */
  name?: unknown
  dryRun?: boolean
  /** The new project's owner: the person who does this (null: the server's operator, on the command line). */
  owner: User | null
  author: string
  actor: ActivityInput['actor']
}

export async function newProjectFromSnapshot(app: App, by: Asker, o: NewProjectOptions): Promise<NewProjectFromSnapshot> {
  const source = sourceProject(app, by, o.projectId)
  const { rec, target, manifest } = await findSnapshot(app, by, source, o.snapshotId, o.target)
  const was = manifest.projectName || source.name
  const { name } = normalizeNewProject({ name: o.name === undefined ? `${was.slice(0, 109)} (restored)` : o.name })
  const { snapshots } = dataops(app)
  const docs = new Map<string, Doc[]>()
  for (const d of manifest.datasets) docs.set(d.name, await snapshots.datasetDocs(target, manifest, d.name))

  const wanted = isObj(manifest.settings) ? manifest.settings.defaultDataset : undefined
  const dataset = [wanted, 'production'].find((n): n is string => typeof n === 'string' && docs.has(n)) ?? manifest.datasets[0].name
  const { settings, websites, forms, warnings } = settingsOf(manifest, dataset)
  const all = [...docs.values()].flat()
  const commentFiles = manifest.assets.filter((a) => a.path.startsWith('comment-files/')).reduce((n, a) => n + (Number(a.size) > 0 ? Number(a.size) : 0), 0)
  const bytes = assetBytes(all) + commentFiles
  checkQuota(app, by.organizationId, 'projects')
  checkQuota(app, by.organizationId, 'storageBytes', bytes)

  const threads = await snapshots.snapshotDiscussions(target, manifest).catch(() => null) // unreadable: the restore says so
  const count = (v: unknown) => (Array.isArray(v) ? v.length : isObj(v) && Number(v.count) > 0 ? Number(v.count) : 0)
  const sum = (f: (d: SnapshotManifest['datasets'][number]) => unknown) => manifest.datasets.reduce((n, d) => n + count(f(d)), 0)
  const view: NewProjectFromSnapshot = {
    dryRun: !!o.dryRun, project: null, name, organizationId: by.organizationId,
    source: { projectId: source.id, name: source.name === source.id ? was : source.name, state: source.state },
    snapshot: { id: manifest.id, createdAt: snapshotIdTime(manifest.id) ?? manifest.createdAt, label: manifest.label, targetId: rec.id, target: rec.id === 'local' ? LOCAL.name : rec.name },
    brings: {
      types: manifest.schema.definition.types.length,
      datasets: manifest.datasets.map((d) => { const l = docs.get(d.name)!.filter((x) => !isAssetDoc(x)); return { name: d.name, visibility: d.visibility, documents: l.length, drafts: l.filter((x) => isDraft(x._id)).length } }),
      documents: all.filter((d) => !isAssetDoc(d)).length, files: new Set(all.filter(isAssetDoc).map((d) => String(d.assetId ?? d._id))).size, bytes,
      comments: sum((d) => d.comments), discussions: (threads ?? []).filter((r) => isObj(r) && r.kind === 'discussion').length, redirects: sum((d) => d.redirects), roles: count(manifest.roles),
    },
    filesMissing: manifest.missingAssets.length, ...setUpAgain(app, source, { websites, forms }), warnings,
  }
  if (o.dryRun) return view

  const id = newProjectId()
  return holdingProject(app, id, async (mine) => {
    app.admin.createUnfinished({ id, name, organizationId: by.organizationId, ...(o.owner ? { ownerId: o.owner.id } : {}), settings: { defaultDataset: dataset, schemaOwner: 'live', modules: { automations: false } } })
    try {
      const r = await app.admin.inUnfinished(id, () => snapshots.restore(id, manifest.id, { source: { projectId: source.id, target, manifest: { ...manifest, settings }, docs }, settings: true, author: o.author }))
      tx(app.admin.db, () => {
        checkQuota(app, by.organizationId, 'projects') // its place may be taken meanwhile
        if (!mine() || !app.admin.finishProject(id)) throw new SepareError(409, 'project_trash_busy', 'The new project took too long and was removed again', { hint: 'Try again' })
      })
      view.filesMissing = Math.max(view.filesMissing, r.assetsMissing ?? 0)
      view.warnings = [...new Set([...warnings, ...(r.warnings ?? [])])]
    } catch (e) {
      const half = app.admin.trashedProject(id)
      if (half && mine()) await dropProject(app, half).catch((x) => console.error(`[separe] removing the unfinished project ${id} goes on in the background: ${(x as Error).message}`))
      throw e
    }
    const project = app.project(id)
    revalidate(app, id)
    dataops(app).warmImages(id, [...docs.keys()])
    app.activity.record({ action: 'project.created', projectId: id, organizationId: by.organizationId, actor: o.actor, target: { type: 'project', id }, details: { name, snapshot: manifest.id, target: rec.id, sourceProjectId: source.id, sourceName: view.source.name } })
    return { ...view, project: { id, name: project.name, url: studioProjectUrl(app, project), dataset } }
  })
}

const studioProjectUrl = (app: App, p: Project) => `${app.config.publicUrl.replace(/\/$/, '')}/admin/p/${p.id}/${p.settings.defaultDataset}`

/** What is off, and what did not come: said before (a dry run) and after. The counts are the source project's today. */
function setUpAgain(app: App, source: SourceProject, has: { websites: number; forms: number }): { off: SetUpAgain[]; notBrought: SetUpAgain[] } {
  const n = (sql: string) => (source.state === 'gone' ? {} : { count: Number((stmt(app.admin.db, sql).get(source.id) as { n: number | bigint }).n) })
  return {
    off: [
      { key: 'webhooks', title: 'Webhooks', note: 'None come along. Add the ones the new project needs.', screen: 'settings/api/webhooks', ...n('SELECT COUNT(*) AS n FROM webhooks WHERE project_id = ?') },
      { key: 'automations', title: 'Automations', note: 'The module is off, and no flow or secret comes along. Turn it on to add new ones.', screen: 'settings/plugins', ...n('SELECT COUNT(*) AS n FROM automations WHERE project_id = ?') },
      { key: 'schedules', title: 'Scheduled publishing', note: 'Nothing is scheduled: drafts stay drafts, and releases do not come along.', screen: 'releases',
        ...n("SELECT (SELECT COUNT(*) FROM releases WHERE project_id = p.id AND state = 'scheduled') + (SELECT COUNT(*) FROM document_schedules WHERE project_id = p.id AND state = 'scheduled') AS n FROM projects p WHERE p.id = ?") },
    ],
    notBrought: [
      { key: 'members', title: 'Members', note: 'None come along: whoever makes the project owns it, and the administrators of the organization can open it.', screen: 'settings/members/members', ...n('SELECT COUNT(*) AS n FROM memberships WHERE project_id = ?') },
      { key: 'tokens', title: 'API tokens', note: 'A website or an agent needs a new token and the new project id.', screen: 'settings/api/tokens', ...n('SELECT COUNT(*) AS n FROM api_tokens WHERE project_id = ?') },
      { key: 'addresses', title: 'Website addresses', note: `Domains, the preview address and allowed origins are empty${has.websites ? ', and each website has a placeholder address (example.com)' : ''}.`, screen: 'settings/websites', ...(has.websites ? { count: has.websites } : {}) },
      ...(has.forms ? [{ key: 'forms', title: 'Form notifications', note: 'Who gets an email about a submission, and which websites may send one.', screen: 'submissions', count: has.forms }] : []),
      { key: 'connections', title: 'Notifications and email', note: 'Channels, chat connections, digests and the project\'s own email settings.', screen: 'settings/notifications' },
      { key: 'ai', title: 'AI', note: 'AI settings, agents, instructions and approval rules.', screen: 'settings/ai' },
    ],
  }
}
