// TES-724: `separe-server demo --organization <name> --refresh`: brings the Demo site of an organization made by
// `demo --organization` to the current demo content, without touching a single account or membership.
//
// How: the current seed runs in a throwaway instance (its own SQLite database and files in a temporary directory, the
// modules and plugins of the Demo site), and its documents, files and schema are copied into the Demo site:
//   - a document the seed has (by id, with its draft) becomes the seed's version; one deleted by hand comes back;
//   - a document the seed does not know (made by hand) stays as it is, and so do the form submissions;
//   - a file the Demo site has stays as it is (title, alt text, folder); a file it lacks is added;
//   - the seed's schema types replace the types of the same name; types added by hand stay.
// The brand (TES-830): the Demo site's and the organization's logos and marks, and the organization's brand name, are
// set where they are missing; one someone set or changed stays.
// The dashboards: a project dashboard the seed deploys from code is deployed again (one arranged in the Studio stays),
// and the organization's home gets the seed's dashboard while it has no Intro banner (one with an Intro stays).
// The pins (TES-779): the tools the seed pins to the owner's sidebar in each project are added where the owner lacks
// them (src/cli/seed/pins.ts); the owner's own pins, and the label and place of every pin, stay as they are.
// The backup policy (TES-925): the seed's is set while the organization has none; one that exists, on or off, stays.
// Accounts, memberships, roles, invitations, profiles, settings, comments, tokens and everything else stay as they are.
// The use-case projects of the organization (./seed/use-cases/) are found by their names and get the same treatment:
// documents, files and schema from the seed, form submissions and documents made by hand stay. A use-case project the
// organization does not have (a demo seeded before it existed, or one deleted or renamed) is created as the seed does.
// A demo person with no account on this server gets one, made the way the first run makes it (a password nobody
// knows, a member of the Demo site); an account that exists is never changed and gets no membership. The documents'
// person fields point at the accounts of this server, matched by email. Nobody is notified and no email goes out.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { baseOf } from '../lib/names.ts'
import { stableStringify } from '../lib/json.ts'
import { say } from '../../sdk/cli/tty.ts'
import { setInstanceSwitches } from '../lib/switches.ts'
import { MODULES, moduleEnabled, setInstanceModules } from '../modules.ts'
import { emailService } from '../email/service.ts'
import { dataops } from '../dataops/service.ts'
import { assetFiles, blobPath, commitBlob, diffDocs, ensureDataset, isAssetDoc, replaceDataset, revalidate, rewriteSchemaAssets, schemaAssetFiles, uniqueAssets, type DocDiff } from '../dataops/core.ts'
import { datasetFolders, type PortableFolder } from '../media/folders.ts'
import { withFreeze } from '../content/freeze.ts'
import { diffSchemas } from '../schema/diff.ts'
import type { SchemaDefinition } from '../schema/types.ts'
import { isFormType } from '../schema/type-options.ts'
import type { Project, Role, User } from '../store/types.ts'
import type { Doc } from '../query/index.ts'
import type { DemoMediaManifest } from './demo-media.ts'
import type { OrganizationRole } from '../organizations/store.ts'
import { DEMO_FORM_TYPES } from './seed/forms.ts'
import { CLIENT_EDITOR_ROLE, DEMO_CLIENT_EDITOR, DEMO_LIMITED, DEMO_TEAM, limitedOf, limitedRole, demoPasswordHash, demoPeopleWithoutLogin, seedNameParts } from './seed/people.ts'
import { organizationSlug, seed } from './seed.ts'
import { seedDemoBrand, type DemoBrandResult } from './seed/brand.ts'
import { USE_CASES, seedUseCases } from './seed/use-cases/index.ts'
import { seedOrganizationBackups } from './seed/backups.ts'
import { DEMO_SITE_PINS, seedPins } from './seed/pins.ts'
import { saveDemoOrgDashboard } from './seed/dashboard.ts'
import { Dashboards, projectPlace } from '../dashboards/service.ts'
import { layoutOf, storedDefinition } from '../dashboards/definition.ts'
import { resolveAccess } from '../auth/permissions.ts'

export interface DemoRefreshOptions {
  /** The organization's name (or its slug), as `demo --organization` was given it. */
  organization: string
  /** Say what would change; change nothing. */
  dryRun?: boolean
  /** The demo media cache, as for the seed (TES-550). */
  mediaCache?: string
  mediaManifest?: DemoMediaManifest
  /** The current seed, made with demoSource() before (several refreshes from one seed); default: made for this refresh. */
  source?: DemoSource
}

/** The current demo in a throwaway instance, which a refresh copies from. */
export interface DemoSource {
  app: App
  seeded: Awaited<ReturnType<typeof seed>>
  /** Removes its files. */
  close(): void
}

export interface DemoRefreshResult {
  dryRun: boolean
  organization: { id: string; name: string; slug: string }
  project: { id: string; name: string }
  /** Schema changes the refresh makes (or would make), and the types added by hand that stay. */
  schema: { changes: number; keptTypes: string[] }
  /**
   * Per dataset: the document changes (`diff`, files included), the documents the seed does not know that stay
   * (`kept`), the files added and the files that stay as they are, and the form submissions left alone.
   */
  datasets: { dataset: string; diff: DocDiff; kept: number; files: { added: number; kept: number }; submissions: number }[]
  /** Demo people with no account on this server: the accounts the refresh creates (or would create). */
  accounts: { email: string; name: string; role: string }[]
  /** TES-830: the brand images (and the organization's brand name) the refresh sets (or would set), where they are missing. */
  brand: DemoBrandResult
  /** The snapshot taken before the refresh (Settings › Data › Backups restores it). */
  safetySnapshot?: string
  /** The use-case projects of the organization: each brought to the seed the same way, or created when it is missing. */
  useCases: UseCaseRefresh[]
  /**
   * The Demo site's dashboard: deployed from code again (`updated`), already current (`unchanged`), or arranged in the
   * Studio or refused by this server's checks (`kept`, as it is).
   */
  dashboard?: DashboardRefresh
  /** The organization's home: the seed's dashboard (`updated`) while it has no Intro banner; else `kept`. */
  organizationDashboard?: 'updated' | 'kept'
  /** TES-925: the organization's backup policy: the seed's (`set`) while it has none, else `kept`. */
  backupPolicy: 'set' | 'kept'
  /** TES-779: the tools pinned (or that would be) to the owner's sidebar of the Demo site, as targets (`tool:calendar`). */
  pins: string[]
}

export type DashboardRefresh = 'updated' | 'unchanged' | 'kept'

export interface UseCaseRefresh {
  key: string
  name: string
  /** Created by this refresh (or would be, in a dry run): the organization had no project of this name. */
  created: boolean
  /** The project; null when a dry run would create it. */
  project: { id: string; name: string } | null
  schema: { changes: number; keptTypes: string[] }
  datasets: DemoRefreshResult['datasets']
  safetySnapshot?: string
  /** The project dashboard, as for the Demo site. */
  dashboard?: DashboardRefresh
  /** The owner's pins added (or that would be), as for the Demo site. */
  pins: string[]
}

type DatasetReport = DemoRefreshResult['datasets'][number]
const DASHBOARD_WORDS: Record<DashboardRefresh, string> = { updated: 'deployed from the seed', unchanged: 'current', kept: 'arranged here, stays as it is' }

/** The Demo site's people by email: their role in the project and the organization, as the first run gives them. */
const PEOPLE = new Map<string, { name: string; role: Role | 'translator' | 'client editor' | 'Journal editor' | 'Search editor' | 'German translator'; orgRole?: OrganizationRole; disabled?: boolean; names?: (typeof DEMO_TEAM)[number]['names'] }>([
  ...DEMO_TEAM.map((p) => [p.email, { name: p.name, role: p.role, orgRole: p.orgRole, disabled: p.disabled, names: p.names }] as const),
  [DEMO_CLIENT_EDITOR.email, { name: DEMO_CLIENT_EDITOR.name, role: 'client editor' as const }],
  ...DEMO_LIMITED.map((p) => [p.email, { name: p.name, role: p.role.name }] as const), // TES-583
])

const FORM_TYPES = new Set(DEMO_FORM_TYPES.map((t) => t.name))

/** The Demo site of an organization made by `demo --organization`. */
function findDemo(app: App, name: string): { org: { id: string; name: string; slug: string }; project: Project } {
  const slug = organizationSlug(name)
  const org = app.identity.orgs.bySlug(slug)
  if (!org) throw new SepareError(404, 'not_found', `There is no organization "${slug}"`, { hint: `Pass the name the demo organization was created with, or create it: separe-server demo --organization "${name}"` })
  const own = app.admin.listProjects().filter((p) => p.organizationId === org.id)
  const named = own.filter((p) => p.name === 'Demo site')
  const project = named.length === 1 ? named[0] : !named.length && own.length === 1 ? own[0] : null
  if (!project) {
    throw new SepareError(409, 'conflict', named.length > 1 ? `The organization "${org.name}" has ${named.length} projects named "Demo site"` : `The organization "${org.name}" has no project named "Demo site"`, {
      details: { organization: org.slug, projects: own.map((p) => ({ id: p.id, name: p.name })) },
      hint: 'The refresh works on the one project named "Demo site" in the organization: rename the demo project back to "Demo site" (Settings › General), or the other projects with that name',
    })
  }
  return { org: { id: org.id, name: org.name, slug: org.slug }, project: app.project(project.id) }
}

/** Every string of a value through `fn` (document values: objects, arrays and strings). */
function mapStrings<T>(v: T, fn: (s: string) => string): T {
  if (typeof v === 'string') return fn(v) as T
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn)) as T
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, fn)])) as T
  return v
}

/** The same content apart from the times, the revision and the array keys (each seed run makes new ones). */
const sameContent = (a: Doc, b: Doc) => stableStringify(withoutRunMarks(a)) === stableStringify(withoutRunMarks(b))
const RUN_MARKS = new Set(['_createdAt', '_updatedAt', '_rev'])
function withoutRunMarks(v: unknown, top = true): unknown {
  if (Array.isArray(v)) return v.map((x) => withoutRunMarks(x, false))
  if (!v || typeof v !== 'object') return v
  // A text block's marks name its link and mention definitions by their key: by position instead.
  const o = v as Record<string, unknown>
  if (Array.isArray(o.markDefs) && Array.isArray(o.children)) {
    const pos = new Map(o.markDefs.map((m, i) => [(m as { _key?: unknown })?._key, `#${i}`]))
    v = { ...o, children: o.children.map((c) => c && typeof c === 'object' && Array.isArray((c as { marks?: unknown }).marks) ? { ...c, marks: (c as { marks: unknown[] }).marks.map((m) => pos.get(m) ?? m) } : c) }
  }
  return Object.fromEntries(Object.entries(v as object).filter(([k]) => k !== '_key' && !(top && RUN_MARKS.has(k))).map(([k, x]) => [k, withoutRunMarks(x, false)]))
}

/** The fields of a changed document whose content changed (not only its array keys or its creation time). */
function changedFields(diff: DocDiff, before: Doc[], after: Doc[]): DocDiff {
  const a = new Map(before.map((d) => [d._id, d])), b = new Map(after.map((d) => [d._id, d]))
  const same = (x: unknown, y: unknown) => stableStringify(withoutRunMarks(x, false)) === stableStringify(withoutRunMarks(y, false))
  return { ...diff, changes: diff.changes.map((c) => c.op === 'changed' && c.fields ? { ...c, fields: c.fields.filter((f) => f !== '_createdAt' && !same(a.get(c.id)?.[f], b.get(c.id)?.[f])) } : c) }
}

/** Folder paths ("Brand/Logos") by id. */
function folderPaths(folders: PortableFolder[]): Map<string, string> {
  const byId = new Map(folders.map((f) => [f.id, f]))
  const path = (id: string, n = 0): string => { const f = byId.get(id)!; return f.parent && byId.has(f.parent) && n < 64 ? `${path(f.parent, n + 1)}/${f.name}` : f.name }
  return new Map(folders.map((f) => [f.id, path(f.id)]))
}

/** The admin who owns the demo. */
function demoOwner(app: App): User {
  const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)
  if (!owner) throw new SepareError(409, 'conflict', 'This instance has no admin', { hint: 'Set the instance up first (the setup link, or separe-server init)' })
  return owner
}

/**
 * Runs the current seed in a throwaway instance: SQLite and local files in a temporary directory, nothing shared, with
 * the modules and plugins the Demo site of the organization has here.
 */
export async function demoSource(app: App, opts: Pick<DemoRefreshOptions, 'organization' | 'mediaCache' | 'mediaManifest'>): Promise<DemoSource> {
  const { org, project } = findDemo(app, opts.organization)
  const owner = demoOwner(app)
  if (!app.plugins.plugins.size) await app.plugins.loadFromEnv()
  const dir = mkdtempSync(join(tmpdir(), 'separe-demo-refresh-'))
  const close = () => rmSync(dir, { recursive: true, force: true })
  try {
    const scratch = new App({ ...app.config, dataDir: dir, databaseUrl: undefined, databaseSchema: undefined, s3: undefined, mediaUrl: undefined })
    // Its content is only copied out: no mail, no plugin work on published documents (share cards, tags) (TES-928).
    emailService(scratch).quiet = true
    scratch.plugins.detachedHooks = false
    // The modules and plugins as the Demo site has them, so the seed writes what this Demo site can show.
    setInstanceModules(scratch, Object.fromEntries(MODULES.map((m) => [m, moduleEnabled(app, m, project.id)])), { replace: true })
    await scratch.plugins.loadFromEnv()
    setInstanceSwitches(scratch, 'plugins', Object.fromEntries(scratch.plugins.switchNames().map((n) => [n, app.plugins.isEnabled(project, n)])), { replace: true })
    // The admin who owns the demo, by email, so the content they own (their notes, the agents' owner) maps back to them.
    // Active, as the real admin is: an account without a password would be "invited", and nobody may mention it.
    scratch.admin.createUser({ email: owner.email, name: owner.name, isInstanceAdmin: true, status: 'active' })
    const seeded = await seed(scratch, { quiet: true, organization: org.name, ...(opts.mediaCache ? { mediaCache: opts.mediaCache } : {}), ...(opts.mediaManifest ? { mediaManifest: opts.mediaManifest } : {}) })
    return { app: scratch, seeded, close }
  } catch (e) { close(); throw e }
}

/**
 * Brings the Demo site of the organization to the current seed (see the top of this file for the rules). With
 * `dryRun` it only reports what would change. Throws 404 not_found without such an organization.
 */
export async function refreshDemo(app: App, opts: DemoRefreshOptions): Promise<DemoRefreshResult> {
  const name = opts.organization?.trim()
  if (!name) throw new SepareError(400, 'bad_request', 'The organization needs a name', { hint: 'separe-server demo --organization "Demo" --refresh' })
  const { org, project } = findDemo(app, name)
  const owner = demoOwner(app)
  const source = opts.source ?? await demoSource(app, { ...opts, organization: name })
  const { app: scratch, seeded } = source
  const mail = emailService(app)
  const wasQuiet = mail.quiet
  mail.quiet = true
  try {
    const from = scratch.project(seeded.project.id)

    // Accounts: the seed's people by email. One with no account here is created (not in a dry run).
    const scratchUsers = scratch.admin.listUsers()
    const missing = scratchUsers.filter((u) => PEOPLE.has(u.email) && !app.admin.userByEmail(u.email))
    const accounts = missing.map((u) => { const p = PEOPLE.get(u.email)!; return { email: u.email, name: p.name, role: p.role } })
    const userIds = () => new Map(scratchUsers.map((u) => [u.id, app.admin.userByEmail(u.email)?.id ?? u.id]))
    // The form types of a project, whose documents are submissions: the seed's and the project's own. The Demo site's
    // names count only there (a use case may have a type of the same name that is no form: the magazine's newsletter).
    const formTypes = (seeded: Project, live: Project | null, extra: Iterable<string> = []) => new Set([...extra, ...[seeded, live].flatMap((p) => p ? (p === seeded ? scratch : app).schemas.get(p.id).def.types.filter(isFormType).map((t) => t.name) : [])])
    const demo = projectCopy(app, scratch, from, project, formTypes(from, project, FORM_TYPES))
    const ownerActor = { kind: 'user' as const, user: owner }

    // The use-case projects: the seed's, matched by name with the organization's projects.
    const inOrg = app.admin.listProjects().filter((p) => p.organizationId === org.id)
    const cases = seeded.useCases.map((u) => {
      const own = inOrg.filter((p) => p.name === u.name)
      const target = own.length === 1 ? app.project(own[0].id) : null
      const sp = scratch.project(u.projectId)
      return { u, copy: target ? projectCopy(app, scratch, sp, target, formTypes(sp, target)) : null, target }
    })
    const base = { organization: org, project: { id: project.id, name: project.name }, schema: { changes: demo.schemaChanges, keptTypes: demo.keptTypes }, accounts }
    if (opts.dryRun) {
      const ids = userIds()
      return {
        dryRun: true, ...base, brand: await seedDemoBrand(app, project, ownerActor, { organization: true, dryRun: true }), datasets: demo.report(demo.plan(ids)),
        backupPolicy: await seedOrganizationBackups(app, { organizationId: org.id, demoProjectId: project.id, ownerId: owner.id, dryRun: true }),
        pins: seedPins(app, project, owner, DEMO_SITE_PINS, { dryRun: true }),
        useCases: cases.map(({ u, copy, target }) => copy && target
          ? { key: u.key, name: u.name, created: false, project: { id: target.id, name: target.name }, schema: { changes: copy.schemaChanges, keptTypes: copy.keptTypes }, datasets: copy.report(copy.plan(ids)), pins: seedPins(app, target, owner, pinsOf(u.key), { dryRun: true }) }
          : { key: u.key, name: u.name, created: true, project: null, schema: { changes: 0, keptTypes: [] }, datasets: [], pins: pinsOf(u.key).map((t) => `tool:${t}`) }),
      }
    }

    const done = await demo.apply(userIds, owner, async () => { createAccounts(app, missing.map((u) => u.email), { organizationId: org.id, projectId: project.id }, await (demoPeopleWithoutLogin(), demoPasswordHash())) })
    const brand = await seedDemoBrand(app, project, ownerActor, { organization: true })
    const useCases: UseCaseRefresh[] = []
    for (const { u, copy, target } of cases) {
      if (copy && target) {
        const r = await copy.apply(userIds, owner)
        useCases.push({ key: u.key, name: u.name, created: false, project: { id: target.id, name: target.name }, schema: { changes: copy.schemaChanges, keptTypes: copy.keptTypes }, ...r,
          dashboard: refreshDashboard(app, scratch.project(u.projectId), target, owner), pins: seedPins(app, app.project(target.id), owner, pinsOf(u.key)) })
      } else {
        const [made] = await seedUseCases(app, { organizationId: org.id, owner, only: [u.key] })
        const ds = app.admin.datasets(made.projectId).map((d) => ({ dataset: d.name, diff: diffDocs([], [...app.store.load(d).values()]), kept: 0, files: { added: 0, kept: 0 }, submissions: 0 }))
        useCases.push({ key: u.key, name: u.name, created: true, project: { id: made.projectId, name: made.name }, schema: { changes: 0, keptTypes: [] }, datasets: ds, pins: made.pins })
      }
    }
    const dashboard = refreshDashboard(app, from, project, owner)
    const pins = seedPins(app, app.project(project.id), owner, DEMO_SITE_PINS)
    const backupPolicy = await seedOrganizationBackups(app, { organizationId: org.id, demoProjectId: project.id, ownerId: owner.id })
    return { dryRun: false, ...base, brand, ...done, backupPolicy, useCases, dashboard, organizationDashboard: refreshOrgDashboard(app, project, owner), pins }
  } finally {
    mail.quiet = wasQuiet
    if (!opts.source) source.close()
  }
}

/** The tools a use case pins (src/cli/seed/use-cases/<key>.ts). */
const pinsOf = (key: string) => USE_CASES.find((u) => u.key === key)?.pins ?? []

/**
 * The project dashboard the seed deployed from code (`seeded`, in the throwaway instance), deployed to `target` as
 * `separe schema deploy` would: a dashboard arranged in the Studio (owner live) stays, and so does one whose widgets
 * or saved views this project lacks (the deploy's checks refuse it). The definition names only paths, views and
 * library images, whose ids are the same in both (images are named by their content).
 */
function refreshDashboard(app: App, seeded: Project, target: Project, owner: User): DashboardRefresh {
  const def = storedDefinition(seeded.settings)
  if (!def || seeded.settings.dashboard?.owner !== 'code') return 'unchanged'
  const access = resolveAccess({ kind: 'user', user: owner }, target.id, () => 'owner')
  const r = new Dashboards(app).deploy({ ...projectPlace(app, access), project: app.project(target.id) }, layoutOf(def.tabs))
  return r.error ? 'kept' : r.saved ? 'updated' : 'unchanged'
}

/** The organization's home: the seed's dashboard while the home has no Intro banner (one with an Intro stays). */
function refreshOrgDashboard(app: App, demo: Project, owner: User): 'updated' | 'kept' {
  const orgId = app.identity.orgs.ofProject(demo.id)
  const stored = orgId ? storedDefinition((app.identity.orgs.get(orgId)?.settings ?? {}) as never) : null
  if (stored?.tabs.some((t) => t.sections.some((s) => s.widgets.some((w) => w.widget === 'intro')))) return 'kept'
  saveDemoOrgDashboard(app, demo.id, resolveAccess({ kind: 'user', user: owner }, demo.id, () => 'owner'))
  return 'updated'
}

/**
 * The copy of one seeded project (`from`, in the throwaway instance) into a project of this server: the plan of each
 * dataset (documents and files from the seed, documents made by hand and form submissions kept), its report, and the
 * apply step (a safety snapshot, then the files, the schema and the datasets, under a freeze).
 */
function projectCopy(app: App, scratch: App, from: Project, project: Project, formTypes: Set<string>) {
  const fromPath = `/${from.id}/`, toPath = `/${project.id}/`
  const remap = (ids: Map<string, string>) => (d: Doc): Doc => mapStrings(d, (s) => ids.get(s) ?? (s === from.id ? project.id : s.includes(fromPath) ? s.split(fromPath).join(toPath) : s))

  // The schema: the seed's types, then the types the project has and the seed does not (added by hand).
  const live = app.schemas.get(project.id).def
  const seedSchema = scratch.schemas.get(from.id).def
  const seedTypes = new Set(seedSchema.types.map((t) => t.name))
  const kept = live.types.filter((t) => !seedTypes.has(t.name))
  const schema = rewriteSchemaAssets(app, project.id, { ...seedSchema, types: [...seedSchema.types, ...kept] } as SchemaDefinition)
  const schemaChanges = diffSchemas(live, schema).length

  // The next content of each dataset the seed writes (built again inside the freeze, so no write in between is lost).
  const plan = (ids: Map<string, string>) => scratch.admin.datasets(from.id).map((sds) => {
    const ds = app.admin.dataset(project.id, sds.name)
    const current = ds ? [...app.store.load(ds).values()] : []
    const byId = new Map(current.map((d) => [d._id, d]))
    const incoming = [...scratch.store.load(sds).values()].filter((d) => !formTypes.has(d._type)).map(remap(ids))
    const known = new Set(incoming.filter((d) => !isAssetDoc(d)).map((d) => baseOf(d._id)))
    // A new file goes into the folder of the same path when the project has one, else to the top level.
    const here = ds ? new Map([...folderPaths(datasetFolders(app, ds.id))].map(([id, p]) => [p, id])) : new Map<string, string>()
    const there = folderPaths(datasetFolders(scratch, sds.id))
    const placed = (d: Doc): Doc => {
      if (typeof d.folder !== 'string') return d
      const target = here.get(there.get(d.folder) ?? '')
      const { folder: _f, ...rest } = d
      return (target ? { ...rest, folder: target } : rest) as Doc
    }
    const stay = current.filter((d) => isAssetDoc(d) || !known.has(baseOf(d._id)))
    const added = incoming.filter((d) => isAssetDoc(d) && !byId.has(d._id)).map(placed)
    // A document the seed writes as it is here stays as it is (its array keys, which comments anchor to, and its
    // times); a changed one keeps the time it was first made.
    const seeded = incoming.filter((d) => !isAssetDoc(d)).map((d) => {
      const prev = byId.get(d._id)
      if (!prev) return d
      return sameContent(prev, d) ? prev : { ...d, _createdAt: prev._createdAt }
    })
    const next = [...stay, ...added, ...seeded]
    return {
      name: sds.name, visibility: sds.visibility, ds, current, next, added,
      kept: stay.filter((d) => !isAssetDoc(d) && !formTypes.has(d._type)).length,
      files: { added: added.length, kept: incoming.filter((d) => isAssetDoc(d) && byId.has(d._id)).length },
      submissions: current.filter((d) => formTypes.has(d._type)).length,
    }
  })
  const report = (plans: ReturnType<typeof plan>): DatasetReport[] => plans.map((p) => ({ dataset: p.name, diff: changedFields(diffDocs(p.current, p.next), p.current, p.next), kept: p.kept, files: p.files, submissions: p.submissions }))

  /** Applies the copy; `before` runs inside the freeze, after the safety snapshot (the Demo site's accounts). */
  async function apply(userIds: () => Map<string, string>, owner: User, before?: () => Promise<void>): Promise<{ datasets: DatasetReport[]; safetySnapshot: string }> {
    const ops = dataops(app)
    const names = scratch.admin.datasets(from.id).map((d) => d.name)
    return await ops.snapshots.lock(project.id, () => withFreeze(app.admin, project.id, names.filter((n) => app.admin.dataset(project.id, n)), { reason: 'restore', label: 'refresh of the demo content' }, async () => {
      const existing = names.filter((n) => app.admin.dataset(project.id, n))
      const safety = await ops.snapshots.create(project.id, { target: 'local', datasets: existing.length ? existing : undefined, kind: 'safety', label: 'before the refresh of the demo content' })
      await before?.()
      const plans = plan(userIds())
      // The files the new documents and the schema need, copied from the throwaway instance.
      for (const a of uniqueAssets(assetFiles(plans.flatMap((p) => p.added)), schemaAssetFiles(schema))) {
        const dest = blobPath(app, project.id, a.path)
        const src = blobPath(scratch, from.id, a.path)
        if (!existsSync(dest) && existsSync(src)) { mkdirSync(dirname(dest), { recursive: true }); copyFileSync(src, dest) }
        if (existsSync(dest)) await commitBlob(app, project.id, a.path)
      }
      if (schemaChanges) app.schemas.save(project.id, schema, { author: owner.id, force: true, via: 'code' })
      const datasets = report(plans)
      for (const p of plans) {
        const ds = p.ds ?? ensureDataset(app, project.id, p.name, p.visibility)
        // A restore of the data as the seed has it: a locked type (the policies) and an embargo let it through, as the seed's own writes do.
        replaceDataset(app, app.project(project.id), ds, p.next, { author: owner.id, kind: 'restore', notify: false, label: 'refresh of the demo content' })
      }
      revalidate(app, project.id)
      return { datasets, safetySnapshot: safety.id }
    }))
  }
  return { schemaChanges, keptTypes: kept.map((t) => t.name), plan, report, apply }
}

/** The demo people with no account here, made as the first run makes them: name parts, a member of the Demo site with its role. */
function createAccounts(app: App, emails: string[], at: { organizationId: string; projectId: string }, passwordHash: string): User[] {
  const store = app.identity.store
  return emails.map((email) => {
    const p = PEOPLE.get(email)!
    const user = seedNameParts(app, app.admin.createUser({ email, name: p.name, passwordHash, ...(p.disabled ? { status: 'disabled' as const } : {}) }), p.name, p.names)
    if (p.role === 'client editor') {
      const role = store.orgRoleByName(at.organizationId, CLIENT_EDITOR_ROLE.name) ?? store.createOrgRole(at.organizationId, CLIENT_EDITOR_ROLE)
      store.setMember(at.projectId, user.id, 'viewer', null, role.id)
    } else if (limitedOf(email)) store.setMember(at.projectId, user.id, 'viewer', limitedRole(app, at.projectId, limitedOf(email)!).id)
    else if (p.role === 'translator') store.setMember(at.projectId, user.id, 'viewer', store.roleByName(at.projectId, 'Translator')?.id ?? null)
    else store.setMember(at.projectId, user.id, p.role as Role, null)
    if (p.orgRole) app.identity.orgs.setMember(at.organizationId, user.id, p.orgRole)
    return user
  })
}

/** The pins a refresh adds, in words: `would pin Calendar, Trash`, or that the sidebar has them. */
const pinWords = (pins: string[], dryRun: boolean) => pins.length ? `${dryRun ? 'would pin' : 'pinned'} ${pins.map((t) => t.slice('tool:'.length)).join(', ')} to your sidebar` : 'your sidebar has the demo\'s, yours stay as they are'

/** The CLI's report of a refresh or its dry run. */
export function printRefresh(r: DemoRefreshResult) {
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`
  const lines = [`\n${r.dryRun ? 'Dry run: the refresh would bring' : 'Refreshed'} the Demo site "${r.project.name}" (${r.project.id}) of the organization "${r.organization.name}"${r.dryRun ? ' to the current demo content. Nothing was changed.' : ' to the current demo content.'}`]
  lines.push(`  Schema:     ${r.schema.changes ? n(r.schema.changes, 'change') : 'unchanged'}${r.schema.keptTypes.length ? `; types added by hand stay: ${r.schema.keptTypes.join(', ')}` : ''}`)
  for (const d of r.datasets) {
    const c = d.diff
    lines.push(`  ${d.dataset}:${' '.repeat(Math.max(1, 11 - d.dataset.length))}${n(c.added, 'document')} added, ${c.changed} reset to the seed, ${c.removed} removed (drafts the seed does not have), ${c.unchanged} unchanged (files included)`)
    lines.push(`              ${n(d.kept, 'document')} made by hand and ${n(d.submissions, 'form submission')} stay; ${n(d.files.added, 'file')} added, ${n(d.files.kept, 'file')} the site has stay as they are`)
    for (const ch of c.changes.slice(0, 20)) lines.push(`                ${ch.op.padEnd(7)} ${ch.type} ${ch.id}${ch.fields?.length ? ` (${ch.fields.slice(0, 6).join(', ')}${ch.fields.length > 6 ? ', …' : ''})` : ''}`)
    if (c.added + c.changed + c.removed > 20) lines.push(`                … and ${c.added + c.changed + c.removed - 20} more`)
  }
  lines.push(`  Accounts:   ${r.accounts.length ? `${r.dryRun ? 'would create' : 'created'} ${r.accounts.map((a) => `${a.email} (${a.role})`).join(', ')}: demo people with no account here, who cannot sign in` : 'none created'}; every existing account, member and role stays as it is`)
  const b = r.brand
  const brand = [b.project.length && `the Demo site's ${b.project.join(', ')}`, b.organization.length && `the organization's ${b.organization.join(', ')}`, b.name && 'the organization\'s brand name'].filter(Boolean)
  lines.push(`  Brand:      ${brand.length ? `${r.dryRun ? 'would set' : 'set'} ${brand.join('; ')}` : 'complete'}; brand images and names set by hand stay as they are`)
  if (r.safetySnapshot) lines.push(`  Snapshot:   ${r.safetySnapshot} (taken before the refresh; Settings › Data › Backups restores it)`)
  if (r.dashboard) lines.push(`  Dashboard:  ${DASHBOARD_WORDS[r.dashboard]}${r.organizationDashboard ? `; the organization's home ${r.organizationDashboard === 'updated' ? 'set to the demo\'s' : 'has an Intro and stays as it is'}` : ''}`)
  lines.push(`  Pins:       ${pinWords(r.pins, r.dryRun)}`)
  lines.push(`  Backups:    ${r.backupPolicy === 'set' ? `${r.dryRun ? 'would set' : 'set'} the demo's backup policy of the organization` : 'the organization\'s backup policy stays as it is'}`)
  if (r.useCases.length) lines.push('', `  The use-case projects of the organization:`)
  for (const u of r.useCases) {
    if (u.created) { lines.push(`  ${u.name}: ${r.dryRun ? 'missing, would be created' : `created (${u.project?.id})`} as the seed makes it`); continue }
    const docs = u.datasets.reduce((a, d) => ({ added: a.added + d.diff.added, changed: a.changed + d.diff.changed, removed: a.removed + d.diff.removed, kept: a.kept + d.kept, submissions: a.submissions + d.submissions }), { added: 0, changed: 0, removed: 0, kept: 0, submissions: 0 })
    lines.push(`  ${u.name} (${u.project?.id}): schema ${u.schema.changes ? n(u.schema.changes, 'change') : 'unchanged'}; ${n(docs.added, 'document')} added, ${docs.changed} reset to the seed, ${docs.removed} removed; ${docs.kept} made by hand and ${n(docs.submissions, 'form submission')} stay${u.dashboard ? `; dashboard ${DASHBOARD_WORDS[u.dashboard]}` : ''}; pins: ${pinWords(u.pins, r.dryRun)}${u.safetySnapshot ? `; snapshot ${u.safetySnapshot}` : ''}`)
  }
  if (r.dryRun) lines.push(`\n  Run it without --dry-run to refresh.`)
  say(lines.join('\n') + '\n')
}
