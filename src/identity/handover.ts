// TES-985: what somebody leaves in a project, and handing it over to one other person.
//
// leaves() lists, as far as the caller may see it: planned publishing that runs with the person's right, documents that
// name them in a `user` field, restricted documents only they have full access to (project admins only), the automations
// they turned on, the AI agents they set up, and the documents that present them as an author. What the caller may not
// read is a number, never a title. Personal notes are not in the list at all: they stay private.
//
// handOver() moves the first three to one person: planned publishing (each plan only when that person may publish it),
// the `user` fields when asked (as drafts, nothing is published) and full access. Author documents, bylines, automations
// and agents never move. Each step can be repeated: what moved already is not in the list any more, so a run that was
// interrupted is finished by running it again. Removing somebody (a project, an organization, their account) hands over
// first and removes last, so an error on the way leaves a member with less to hand over, never a half-removed one.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, inDatasetScope } from '../auth/permissions.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { FieldDef } from '../schema/types.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { mentionable, people, replacePerson } from '../content/people.ts'
import { baseOf } from '../content/types.ts'
import { assertContentWritable } from '../content/gate.ts'
import { documentTitle } from '../schema/title.ts'
import { authorshipTargets } from '../schema/byline.ts'
import { isNoteDoc } from '../notes/model.ts'
import { moduleEnabled } from '../modules.ts'
import { releases, type DocumentSchedule, type Release } from '../releases/service.ts'
import { credentialPerson, plannerPeople } from '../releases/planner.ts'
import { automations } from '../automations/service.ts'
import { listAgents } from '../ai/agents.ts'
import { parseRef } from '../ai/custom-agents.ts'
import { seesAllRestricted } from '../sharing/service.ts'

/** Items of one kind a list names; `total` counts them all. */
export const LEAVES_SHOWN = 50
/** People one request lists or hands over. */
export const MAX_HAND_OVER = 50

export interface LeftDocument { dataset: string; id: string; type: string; title: string }
export interface LeftPlan { kind: 'schedule' | 'release'; dataset: string; id: string; title: string; action: string; at: string | null; timezone: string | null; documentId?: string; type?: string; /** documents of a release */ documents?: number }
/** `hidden`: how many more there are that the caller may not read. `total` includes them. */
export interface Left<T> { total: number; hidden: number; items: T[] }
export interface Leaves {
  user: { id: string; name: string; former?: true }
  planned: Left<LeftPlan>
  /** Documents that name the person in a `user` field (`fields`: the top-level fields). */
  documents: Left<LeftDocument & { fields: string[] }>
  /** Restricted and locked documents only this person has full access to; null: the caller is not a project admin. */
  access: Left<LeftDocument> | null
  /** null: the caller may not list automations, or their module is off. */
  automations: Left<{ id: string; title: string }> | null
  agents: Left<{ id: string; slug: string; title: string }>
  /** Documents that present the person as an author, and how many documents credit each. They stay as they are. */
  authors: Left<LeftDocument & { credits: number }>
  /** Nothing in any of the lists. */
  nothing: boolean
}

export interface Kept { kind: 'planned' | 'document' | 'access'; dataset: string; id: string; title: string; code: string; message: string }
export interface HandedOver {
  user: Leaves['user']
  /** How much moved (dry run: would move). */
  planned: number; documents: number; access: number
  /** What stays, with the reason; `hidden`: what the caller may not read stays too. */
  kept: Kept[]; hidden: number
}
export interface HandOverInput { to: string; /** Replace the person in `user` fields too (as drafts). */ documents: boolean }

/** The datasets of the project the caller reads. */
const contexts = (app: App, access: Access): Ctx[] => {
  const project = app.project(access.projectId)
  return app.admin.datasets(project.id).filter((ds) => inDatasetScope(access, ds.name) && can(access, 'content:read', ds.name)).map((ds) => ({ project, ds, access }))
}

// ---------------------------------------------------------------------------------------------- reading
/** The document types that can hold a `user` field at any depth (named object types included). */
function typesWithPeople(schema: SchemaIndex): Set<string> {
  const memo = new Map<string, boolean>()
  const holds = (f: Partial<FieldDef> & { type?: string }): boolean => {
    if (f.type === 'user') return true
    if ([...(f.fields ?? []), ...(f.of ?? [])].some((x) => holds(x as FieldDef))) return true
    return typeof f.type === 'string' ? named(f.type) : false
  }
  const named = (name: string): boolean => {
    const hit = memo.get(name)
    if (hit !== undefined) return hit
    memo.set(name, false) // a type that holds itself
    const t = schema.get(name)
    const r = !!t && [...(t.fields ?? []), ...((t as { of?: FieldDef[] }).of ?? [])].some((x) => holds(x as FieldDef))
    memo.set(name, r)
    return r
  }
  return new Set(schema.documentTypes().map((t) => t.name).filter(named))
}

/** Does a value hold a user reference to `id`? (Mentions in rich text are the text's, not a field's.) */
function namesPerson(v: unknown, id: string, depth = 0): boolean {
  if (depth > 12 || v === null || typeof v !== 'object') return false
  if (Array.isArray(v)) return v.some((x) => namesPerson(x, id, depth + 1))
  const o = v as Obj
  if (o._type === 'userRef') return o.id === id
  return Object.values(o).some((x) => namesPerson(x, id, depth + 1))
}

interface Named { ctx: Ctx; doc: Doc; fields: string[] }
interface Found {
  plans: { ctx: Ctx; schedule?: DocumentSchedule; release?: Release }[]; hiddenPlans: number
  named: Named[]; hiddenNamed: number
  authors: Named[]; hiddenAuthors: number
  access: { ctx: Ctx; doc: Doc }[] | null
}

const titleIn = (ctx: Ctx, schema: SchemaIndex, d: Doc): string => documentTitle(schema.get(d._type), d, ctx.project.settings.i18n.defaultLanguage) || 'Untitled'
const leftDoc = (ctx: Ctx, schema: SchemaIndex, d: Doc): LeftDocument => ({ dataset: ctx.ds.name, id: baseOf(d._id), type: d._type, title: titleIn(ctx, schema, d) })

/** Everything of one person that hand-over looks at, read once. */
function find(app: App, access: Access, uid: string): Found {
  const svc = releases(app)
  const schema = app.schemas.get(access.projectId)
  const withPeople = typesWithPeople(schema)
  const authorTypes = new Set(schema.documentTypes().flatMap((t) => authorshipTargets(t)))
  const out: Found = { plans: [], hiddenPlans: 0, named: [], hiddenNamed: 0, authors: [], hiddenAuthors: 0, access: seesAllRestricted(access) && can(access, 'admin') ? [] : null }
  for (const ctx of contexts(app, access)) {
    const mine = (p: Parameters<typeof plannerPeople>[2]) => plannerPeople(app, ctx.project.id, p).includes(uid)
    // What waits for a person already is in the Inbox: nobody's right decides it any more.
    for (const release of svc.store.list(ctx.ds.id, ['scheduled'])) if (!release.waiting && mine(svc.store.releasePlanner(release))) out.plans.push({ ctx, release })
    const pending = svc.store.schedules(ctx.ds.id, { states: ['scheduled'] }).filter((s) => !s.waiting && mine(svc.store.schedulePlanner(s)))
    const seen = new Set(pending.length ? svc.listSchedules(ctx, { states: ['scheduled'] }).map((s) => s.id) : [])
    for (const schedule of pending) if (seen.has(schedule.id)) out.plans.push({ ctx, schedule }); else out.hiddenPlans++
    const raw = app.store.load(ctx.ds)
    if (withPeople.size) for (const [id, d] of raw) {
      if (!withPeople.has(d._type) || isNoteDoc(d) || (!id.startsWith('drafts.') && raw.has(`drafts.${id}`))) continue // the draft is the current version
      const fields = Object.keys(d).filter((k) => !k.startsWith('_') && namesPerson(d[k], uid))
      if (!fields.length) continue
      const readable = app.content.canRead(ctx, d)
      if (authorTypes.has(d._type)) { if (readable) out.authors.push({ ctx, doc: d, fields }); else out.hiddenAuthors++ }
      else if (readable) out.named.push({ ctx, doc: d, fields })
      else out.hiddenNamed++
    }
    if (out.access) for (const [id, list] of app.sharing.rows(ctx.ds)) {
      const full = [...list.people].filter(([, level]) => level === 'full').map(([u]) => u)
      const doc = raw.get(`drafts.${id}`) ?? raw.get(id)
      if (full.length === 1 && full[0] === uid && doc && !isNoteDoc(doc)) out.access.push({ ctx, doc })
    }
  }
  return out
}

const planOf = (app: App, x: Found['plans'][number]): LeftPlan => {
  const { ctx } = x
  if (x.release) {
    const documents = releases(app).list(ctx, { states: ['scheduled'] }).find((r) => r.id === x.release!.id)?.documentCount ?? 0
    return { kind: 'release', dataset: ctx.ds.name, id: x.release.id, title: x.release.title, action: 'publish', at: x.release.publishAt, timezone: x.release.timezone, documents }
  }
  const s = x.schedule!
  const raw = app.store.load(ctx.ds)
  const doc = raw.get(`drafts.${s.documentId}`) ?? raw.get(s.documentId)
  return { kind: 'schedule', dataset: ctx.ds.name, id: s.id, title: doc ? titleIn(ctx, app.schemas.get(ctx.project.id), doc) : s.documentId, action: s.action, at: s.runAt, timezone: s.timezone,
    documentId: s.documentId, ...(doc ? { type: doc._type } : {}) }
}

const left = <T, R>(all: T[], hidden: number, to: (x: T) => R): Left<R> => ({ total: all.length + hidden, hidden, items: all.slice(0, LEAVES_SHOWN).map(to) })

/** The person as the caller sees them (never an email: the Studio has it from the members list). */
function userView(app: App, access: Access, uid: string): Leaves['user'] {
  const l = people(app, app.project(access.projectId), access).label(uid)
  return { id: uid, name: l.name, ...(l.former ? { former: true as const } : {}) }
}

/** What `uid` leaves in the project, for a caller who may read content there. An unknown id has an empty list. */
export function leaves(app: App, access: Access, uid: string): Leaves {
  const pid = access.projectId
  const schema = app.schemas.get(pid)
  const f = find(app, access, uid)
  const plans = [...f.plans].sort((a, b) => String((a.release?.publishAt ?? a.schedule?.runAt) ?? '').localeCompare(String((b.release?.publishAt ?? b.schedule?.runAt) ?? '')))
  const autos = can(access, 'automations:read') && moduleEnabled(app, 'automations', pid)
    ? automations(app).store.automations(pid).filter((x) => x.enabled && x.enabledBy === uid) : null
  const agentsOn = moduleEnabled(app, 'agents', pid)
  const mine = agentsOn ? listAgents(app, pid).filter((x) => {
    const ref = x.kind === 'custom' ? parseRef(x.ownerId) : null
    return !!ref && (ref.kind === 'user' ? ref.id : credentialPerson(app, ref.id)) === uid
  }) : []
  const out: Leaves = {
    user: userView(app, access, uid),
    planned: left(plans, f.hiddenPlans, (x) => planOf(app, x)),
    documents: left(f.named, f.hiddenNamed, (x) => ({ ...leftDoc(x.ctx, schema, x.doc), fields: x.fields })),
    access: f.access && left(f.access, 0, (x) => leftDoc(x.ctx, schema, x.doc)),
    automations: autos && left(autos, 0, (x) => ({ id: x.id, title: x.title })),
    agents: left(mine, 0, (x) => ({ id: x.id, slug: x.slug, title: x.name })),
    authors: left(f.authors, f.hiddenAuthors, (x) => {
      const raw = app.store.load(x.ctx.ds), base = baseOf(x.doc._id)
      const by = new Set([...app.content.referrers(x.ctx.ds, base)].filter((id) => { const d = raw.get(id); return !!d && baseOf(id) !== base && !isNoteDoc(d) && app.content.canRead(x.ctx, d) }).map(baseOf))
      return { ...leftDoc(x.ctx, schema, x.doc), credits: by.size }
    }),
    nothing: false,
  }
  out.nothing = ![out.planned, out.documents, out.access, out.automations, out.agents, out.authors].some((x) => x && x.total > 0)
  return out
}

/** Who can take things over: active members and the organization's administrators, without the people who leave. */
export function candidates(app: App, access: Access, without: string[]): { id: string; name: string; email?: string }[] {
  return mentionable(app, app.project(access.projectId), access, (u) => u.status === 'active' && !without.includes(u.id) && !!app.identity.userAccess(access.projectId, u))
}

// ---------------------------------------------------------------------------------------------- handing over
/** `handOver` of a removal, or the body of POST …/hand-over. */
export function readHandOver(v: unknown): HandOverInput | null {
  if (v === undefined || v === null) return null
  const hint = '{ "handOver": { "to": "usr_…", "documents": true } } (documents: also replace the person in user fields, as drafts)'
  if (!isObj(v) || typeof v.to !== 'string' || !v.to) throw badRequest('handOver needs to: the user id of the person who takes over', undefined, hint)
  if (v.documents !== undefined && typeof v.documents !== 'boolean') throw badRequest('handOver.documents must be true or false', undefined, hint)
  return { to: v.to, documents: v.documents === true }
}

/** The access of the person who takes over, or 400 hand_over_target: someone else, active and in the project. */
function target(app: App, projectId: string, from: string[], to: string): Access {
  const refuse = (message: string, reason: string) => new SepareError(400, 'hand_over_target', message, { details: { to, reason }, hint: 'Pick an active member of the project who stays (candidates in GET /v1/projects/<id>/hand-over)' })
  if (from.includes(to)) throw refuse('Nobody can take over from themselves', 'same_person')
  const user = app.admin.userById(to)
  const a = user?.status === 'active' ? app.identity.userAccess(projectId, user) : null
  if (!a) throw refuse('Whoever takes over must be an active member of the project', 'not_member')
  return a
}

const pause = () => new Promise<void>((r) => setImmediate(r))

/**
 * Hand over what `from` have in the project to one person (the caller is a project admin). A refusal of one item (the
 * person may not publish it, a locked document) keeps that item and goes on; any other error stops, and running it again
 * finishes the rest. The documents first, then access and planned publishing.
 */
export async function handOver(app: App, access: Access, from: string[], input: HandOverInput, o: { dryRun?: boolean } = {}): Promise<HandedOver[]> {
  if (!can(access, 'admin')) throw new SepareError(403, 'forbidden', 'Only a project admin hands over what somebody leaves', { details: { required: 'admin' }, hint: 'Ask a project admin' })
  const dryRun = o.dryRun === true
  const pid = access.projectId
  const taker = target(app, pid, from, input.to)
  // The removal routes run on read-only projects too (access can always be taken away); what is handed over is a change.
  if (app.admin.isArchived(pid)) throw new SepareError(409, 'project_archived', 'The project is archived (read-only)', { hint: 'Unarchive it first, or remove the person without handing over' })
  assertContentWritable(app.admin, pid)
  const svc = releases(app)
  const schema = app.schemas.get(pid)
  const name = userView(app, access, input.to).name
  const out: HandedOver[] = []
  for (const uid of from) {
    const f = find(app, access, uid)
    const r: HandedOver = { user: userView(app, access, uid), planned: 0, documents: 0, access: 0, kept: [], hidden: f.hiddenPlans + (input.documents ? f.hiddenNamed : 0) }
    const refused = (e: unknown): { code: string; message: string } => { if (e instanceof SepareError && e.status < 500) return { code: e.code, message: e.message }; throw e }
    if (input.documents) for (const [i, { ctx, doc, fields }] of f.named.entries()) {
      if (i % 25 === 24) await pause() // a long list never holds up the server
      const set = Object.fromEntries(fields.map((k) => [k, replacePerson(doc[k], uid, input.to)]))
      try {
        app.content.actions(ctx, [{ actionType: 'edit', id: baseOf(doc._id), patch: { set } }], { dryRun, strict: false, notReview: true })
        r.documents++
      } catch (e) { r.kept.push({ kind: 'document', ...at(leftDoc(ctx, schema, doc)), ...refused(e) }) }
    }
    for (const { ctx, doc } of f.access ?? []) {
      try {
        app.sharing.update(ctx, baseOf(doc._id), { add: [{ user: input.to, level: 'full' }], dryRun })
        r.access++
      } catch (e) { r.kept.push({ kind: 'access', ...at(leftDoc(ctx, schema, doc)), ...refused(e) }) }
    }
    for (const x of f.plans) {
      const what = x.release ? { release: x.release.id } : { schedule: x.schedule! }
      // The admin gives away only what they could publish too, and the person gets only what they may publish. A document
      // whose full access moves in this same run counts as shared with them (a dry run has not shared it yet).
      const no = svc.mayPublish(x.ctx, what) ?? svc.mayPublish({ ...x.ctx, access: taker }, what)
      const shared = !!no && dryRun && !!x.schedule && (f.access ?? []).some((d) => d.ctx.ds.id === x.ctx.ds.id && baseOf(d.doc._id) === x.schedule!.documentId)
        && can(taker, 'content:publish', x.ctx.ds.name, planOf(app, x).type)
      if (no && !shared) {
        const p = planOf(app, x)
        r.kept.push({ kind: 'planned', dataset: p.dataset, id: p.id, title: p.title, code: 'hand_over_not_allowed', message: `${name} may not publish this` })
        continue
      }
      const planner = { id: input.to }
      // false: it ran or was cancelled meanwhile, so there is nothing to hand over.
      if (dryRun || (x.release ? svc.store.handOverRelease(x.ctx.ds.id, x.release.id, planner) : svc.store.handOverSchedule(x.schedule!.id, planner))) r.planned++
    }
    if (!dryRun && r.planned + r.documents + r.access > 0) {
      const user = app.admin.userById(uid), to = app.admin.userById(input.to)!
      app.activity.record({ action: 'member.handed_over', projectId: pid, actor: access, target: { type: 'user', id: uid },
        details: { email: user?.email, to: to.id, toEmail: to.email, planned: r.planned, documents: r.documents, access: r.access } })
    }
    out.push(r)
  }
  return out
}
const at = (d: LeftDocument) => ({ dataset: d.dataset, id: d.id, title: d.title })

/** The projects a removal from an organization or of an account touches, each with the caller's access there. */
export interface ProjectHandOver { project: { id: string; name: string }; people: HandedOver[]; /** Why nothing moved here. */ skipped?: { code: string; message: string } }

/**
 * Hand over in every project the person is in (leaving an organization, deleting an account): in the projects the caller
 * administers and the other person is in. The others are skipped with the reason: what is planned there waits for a person.
 */
export async function handOverEverywhere(app: App, accessIn: (projectId: string) => Access, projectIds: string[], uid: string, input: HandOverInput, o: { dryRun?: boolean } = {}): Promise<ProjectHandOver[]> {
  // Somebody who is in none of these projects is a mistake in the request, never a removal without a hand-over.
  const inside = (id: string) => { try { target(app, id, [uid], input.to); return true } catch { return false } }
  if (projectIds.length && !projectIds.some(inside)) target(app, projectIds[0], [uid], input.to)
  const out: ProjectHandOver[] = []
  for (const id of projectIds) {
    const p = app.admin.project(id)
    if (!p) continue
    const project = { id, name: p.name }
    try { out.push({ project, people: await handOver(app, accessIn(id), [uid], input, o) }) } catch (e) {
      if (!(e instanceof SepareError) || !['forbidden', 'hand_over_target', 'project_archived', 'organization_suspended'].includes(e.code)) throw e
      out.push({ project, people: [], skipped: { code: e.code, message: e.message } })
    }
  }
  return out
}

/** What GET …/hand-over answers at every level: the projects where something is left or could be, and who can take it. */
export interface HandOverView {
  projects: { project: { id: string; name: string; /** One the caller reads, for links. */ dataset: string | null }; /** The caller is a project admin and the project is not read-only (archived, or its organization suspended). */ canHandOver: boolean; people: Leaves[] }[]
  /** Who can take over, with the projects they are in; empty when the caller may hand over nowhere. */
  candidates: { id: string; name: string; email?: string; projects: string[] }[]
  /** Personal notes are in use on this server: they stay private (nothing about them is counted). */
  notes: boolean
}
export function handOverView(app: App, places: Access[], uids: string[]): HandOverView {
  const by = new Map<string, HandOverView['candidates'][number]>()
  const projects = places.map((access) => {
    const p = app.project(access.projectId)
    const canHandOver = can(access, 'admin') && !app.admin.isArchived(p.id) && !app.admin.suspendedOrganization(p.id)
    if (canHandOver) for (const c of candidates(app, access, uids)) { const hit = by.get(c.id); if (hit) hit.projects.push(p.id); else by.set(c.id, { ...c, projects: [p.id] }) }
    return { project: { id: p.id, name: p.name, dataset: contexts(app, access)[0]?.ds.name ?? null }, canHandOver, people: uids.map((u) => leaves(app, access, u)) }
  })
  return { projects, candidates: [...by.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)), notes: places.some((a) => moduleEnabled(app, 'workspace.notes', a.projectId)) }
}
/** The people of ?users=usr_a,usr_b. */
export function readPeople(v: unknown): string[] {
  const ids = [...new Set((Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x).trim()).filter(Boolean))]
  if (!ids.length) throw badRequest('Say whose things: one or more user ids', undefined, 'GET …/hand-over?users=usr_a,usr_b; GET …/members lists the ids')
  if (ids.length > MAX_HAND_OVER) throw badRequest(`At most ${MAX_HAND_OVER} people per request (got ${ids.length})`)
  return ids
}
