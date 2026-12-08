// TES-483: user profiles (the `profiles` module; design in internal/user-profiles.md).
//
// A profile is a view of a user. The account part (basic fields, each with an audience the person chooses, and the
// avatar) is instance-wide; the project part (public on the website, slug, the project's custom fields) is per
// project. One function builds every answer (`view`), for one of four viewers (./model.ts Viewer), so the HTTP API, the
// MCP tools and `->` on a user reference in GROQ cannot disagree about what a reader sees. Emails are never part of it;
// the phone number is, but never in the public view (model.ts NEVER_PUBLIC).
import sharp from 'sharp'
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import { can, isSuperadmin } from '../auth/permissions.ts'
import type { Project, User } from '../store/types.ts'
import type { TypeDef, FieldDef } from '../schema/types.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import { validateDocument, type ValidationContext } from '../schema/validate.ts'
import { normalizeDocument } from '../content/normalize.ts'
import { SepareError, forbidden, notFound } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { randomSecret } from '../lib/ids.ts'
import { slugify } from '../lib/text.ts'
import { moduleEnabled } from '../modules.ts'
import { blobLocalPath } from '../media/media.ts'
import { invalidateProject } from '../cache/index.ts'
import { live } from '../live/index.ts'
import { readFileSync } from 'node:fs'
import { documentTitle } from '../schema/title.ts'
import { authorsOf } from '../schema/byline.ts' // TES-569: an archive says how a document credits the person
import { ProfileStore, type AccountProfile, type ProjectProfile } from './store.ts'
import { effectiveVisibility, patchBasic, patchVisibility, checkSlug, seesBasic, seesCustom, validationFailed, isAudience, type Audience, type BasicData, type BasicField, type ProfileIssue, type ProfileLink, type Viewer } from './model.ts'
import type { ActivityAction } from '../activity/actions.ts'

/** `_type` of a profile wherever one is returned (the API, MCP, `->` in GROQ). */
export const PROFILE_TYPE = 'separe.profile'
const AVATAR_PREFIX = 'private/_avatars/'
const AVATAR_FILE = /^[A-Za-z0-9_-]{16,64}\.webp$/
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024
const AVATAR_SIZE = 512
/** What an avatar upload may be. Raster formats only: an SVG is a document (XML, links to other files), not a picture. */
const AVATAR_FORMATS = new Set(['png', 'jpeg', 'webp', 'gif', 'heif'])
/** From the widest audience to the narrowest. */
const AUDIENCE_RANK: Record<Audience, number> = { public: 0, members: 1, private: 2 }
const ACCOUNT_KEYS = ['displayName', 'title', 'bio', 'pronouns', 'links', 'phone', 'visibility'] as const
const PROJECT_KEYS = ['public', 'slug', 'fields'] as const
const PATCH_KEYS = new Set<string>([...ACCOUNT_KEYS, ...PROJECT_KEYS, 'dryRun', 'dataset'])

/** A profile as a reader sees it. Fields the reader may not see are left out. */
export interface ProfileView {
  _type: typeof PROFILE_TYPE
  /** The user id. */
  _id: string
  name: string | null
  avatar?: { url: string } | null
  title?: string
  bio?: string
  pronouns?: string
  links?: ProfileLink[]
  /** Never in the public view (a website): its audience is members or private. */
  phone?: string
  /** The project part (only in a project). */
  slug?: string | null
  public?: boolean
  fields?: Obj
  updatedAt: string | null
}

/** What the person or an admin needs to edit a profile, next to the view. */
export interface ProfileEdit {
  basic: BasicData
  avatar: { url: string } | null
  visibility: Record<BasicField, Audience>
  /** What the caller may change. */
  can: { account: boolean; project: boolean }
}

export interface CustomFieldInfo { name: string; title: string; type: string; audience: Audience; localized: boolean; required: boolean; description?: string }

const audienceOf = (f: FieldDef): Audience => (isAudience(f.audience) ? f.audience : 'members')
const isRequired = (f: FieldDef): boolean => {
  const v = f.validation
  return (v == null ? [] : Array.isArray(v) ? v : [v]).some((r) => isObj(r) && (r as { required?: unknown }).required === true)
}

export class ProfileService {
  app: App
  store: ProfileStore
  #stamp = 0

  constructor(app: App) {
    this.app = app
    this.store = new ProfileStore(app.admin.db)
  }

  enabled(projectId?: string): boolean { return moduleEnabled(this.app, 'profiles', projectId) }
  /**
   * Changes with everything a profile answer in a project depends on (the query cache keys on it): the profile rows
   * (counted here) and the project's members with their accounts (ProfileStore.peopleStamp, read from the tables, so
   * it follows every code path and process that changes them). A person removed from the project or from its
   * organization, or deleted, is gone from cached query results at once.
   */
  stamp(projectId: string): string { return `${this.store.peopleStamp(projectId)}.${this.#stamp}` }
  bump(): void { this.#stamp++ }

  // ------------------------------------------------------------------ the schema's profile type
  /** The object type with `profile: true`, or undefined when the project defines no custom profile fields. */
  definition(projectId: string): TypeDef | undefined {
    return this.app.schemas.get(projectId).expanded.types.find((t) => t.type === 'object' && t.profile === true)
  }
  /** The custom fields as agents and the Studio list them. */
  customFields(projectId: string): CustomFieldInfo[] {
    return (this.definition(projectId)?.fields ?? []).map((f) => ({
      name: f.name, title: f.title ?? f.name, type: f.type, audience: audienceOf(f), localized: !!f.localized, required: isRequired(f),
      ...(f.description ? { description: f.description } : {}),
    }))
  }

  // ------------------------------------------------------------------ who is looking
  /** The person a principal acts as: a session user, or the user of a personal agent credential. */
  personOf(p: Principal): User | null {
    if (p.kind === 'user') return p.user
    if (p.kind === 'token' && p.token.userId) return this.app.admin.userById(p.token.userId) ?? null
    return null
  }
  /**
   * The person whose own profile this is for the principal, or null. "See as another user" started by a project or
   * organization administrator shows the Studio as that person, but never makes the administrator the owner of the
   * person's profile: the private fields and the account part stay with the person and instance admins.
   */
  ownerOf(p: Principal): string | null {
    if (p.kind === 'user' && p.seeAs && p.seeAs.scope !== 'instance') return null
    return this.personOf(p)?.id ?? null
  }
  /** How a caller with access to a project sees the profile of `targetId` there. */
  viewerInProject(a: Access, targetId: string): Viewer {
    const p = a.principal
    if (this.ownerOf(p) === targetId || isSuperadmin(p)) return 'owner'
    if (can(a, 'admin')) return 'admin'
    // People signed in to the Studio (and personal agent credentials, which act as their person) see the team's fields.
    if (this.personOf(p) && a.perms.has('content:read')) return 'members'
    return 'public'
  }
  /**
   * How a caller sees someone's account part outside a project, or null when they may not see it at all: the person,
   * instance admins, and people who share an organization.
   */
  viewerOfAccount(p: Principal, targetId: string): Viewer | null {
    const person = this.personOf(p)
    if (!person) return null
    if (this.ownerOf(p) === targetId || isSuperadmin(p)) return 'owner'
    if (person.id === targetId) return 'members' // seen as this person by an administrator who is not an instance admin
    const orgs = this.app.identity.orgs
    const mine = new Set(orgs.forUser(person.id).map((o) => o.organization.id))
    return orgs.forUser(targetId).some((o) => mine.has(o.organization.id)) ? 'members' : null
  }
  /**
   * May the principal change the account part (basic fields, their visibility, the avatar)? The person, instance admins,
   * and (TES-528) an administrator of the one organization the person belongs to.
   */
  canEditAccount(p: Principal, targetId: string): boolean {
    return this.ownerOf(p) === targetId || isSuperadmin(p) || this.organizationAdminOf(p, targetId)
  }
  /**
   * TES-528 (TES-503): is the principal an administrator of the only organization the account belongs to? Only a person
   * signed in to the Studio (not an agent credential, not "see as"), and only for accounts that belong to no other
   * organization and to no project outside it, and are not instance admins: the basic fields are the same everywhere.
   */
  organizationAdminOf(p: Principal, targetId: string): boolean {
    if (p.kind !== 'user' || p.agent || p.seeAs || p.user.id === targetId) return false
    const target = this.app.admin.userById(targetId)
    if (!target || target.isInstanceAdmin) return false
    const orgs = this.app.identity.orgs
    const theirs = orgs.forUser(targetId)
    if (theirs.length !== 1) return false
    const oid = theirs[0].organization.id
    if (this.app.identity.store.userProjects(targetId).some((m) => this.app.admin.project(m.id)?.organizationId !== oid)) return false
    return orgs.forUser(p.user.id).some((o) => o.organization.id === oid && o.role === 'administrator')
  }
  /** TES-528 (TES-504): an agent credential that acts as a person (a personal agent token, an OAuth grant). */
  isAgentOfPerson(p: Principal): boolean {
    return (p.kind === 'token' && !!p.token.userId) || (p.kind === 'user' && !!p.agent)
  }
  /** May the caller change the project part (public, slug, custom fields)? The person (a member) and project admins. */
  canEditProject(a: Access, targetId: string): boolean {
    return this.ownerOf(a.principal) === targetId || isSuperadmin(a.principal) || can(a, 'admin')
  }

  // ------------------------------------------------------------------ reading
  avatarUrl(file: string | null): { url: string } | null {
    return file ? { url: `${this.app.config.publicUrl}/v1/profiles/avatars/${file}` } : null
  }

  #basic(user: User, acc: AccountProfile, viewer: Viewer): Omit<ProfileView, 'slug' | 'public' | 'fields'> {
    const vis = effectiveVisibility(acc.visibility)
    const sees = (f: BasicField) => seesBasic(vis[f], viewer)
    const out: Omit<ProfileView, 'slug' | 'public' | 'fields'> = {
      _type: PROFILE_TYPE, _id: user.id,
      // The account name stands in for a display name that is not set; people in the Studio know it anyway.
      name: sees('displayName') ? acc.data.displayName || user.name || null : viewer === 'public' ? null : user.name || null,
      updatedAt: acc.updatedAt,
    }
    if (sees('avatar')) out.avatar = this.avatarUrl(acc.avatar)
    for (const f of ['title', 'bio', 'pronouns'] as const) if (sees(f) && acc.data[f]) out[f] = acc.data[f]
    if (sees('links') && acc.data.links?.length) out.links = acc.data.links
    // Contact details never reach a website, whatever is stored (NEVER_PUBLIC).
    if (viewer !== 'public' && sees('phone') && acc.data.phone) out.phone = acc.data.phone
    return out
  }

  /** The account part alone (Account › Profile, Server admin › Users). */
  accountView(user: User, viewer: Viewer): ProfileView {
    return this.#basic(user, this.store.account(user.id), viewer)
  }

  /**
   * A profile in a project, or null when the viewer may not see it: a website (`public`) only sees profiles that are
   * public in the project. `row` and `def` save lookups in lists.
   */
  projectView(project: Project, user: User, viewer: Viewer, row?: ProjectProfile, def = this.definition(project.id), account?: AccountProfile): ProfileView | null {
    const part = row ?? this.store.project(project.id, user.id)
    if (viewer === 'public' && !part.public) return null
    const acc = account ?? this.store.account(user.id)
    const fields: Obj = {}
    for (const f of def?.fields ?? []) {
      if (part.fields[f.name] !== undefined && seesCustom(audienceOf(f), viewer)) fields[f.name] = part.fields[f.name]
    }
    const later = part.updatedAt && (!acc.updatedAt || part.updatedAt > acc.updatedAt) ? part.updatedAt : acc.updatedAt
    return { ...this.#basic(user, acc, viewer), slug: part.slug, ...(viewer === 'public' ? {} : { public: part.public }), fields, updatedAt: later }
  }

  /** The edit block for the person or an admin. */
  editBlock(user: User, can: ProfileEdit['can']): ProfileEdit {
    const acc = this.store.account(user.id)
    return { basic: acc.data, avatar: this.avatarUrl(acc.avatar), visibility: effectiveVisibility(acc.visibility), can }
  }

  /** A project member by user id or profile slug, or undefined. */
  member(projectId: string, idOrSlug: string): User | undefined {
    const bySlug = this.store.bySlug(projectId, idOrSlug)
    const uid = bySlug?.userId ?? idOrSlug
    if (!this.app.identity.store.grant(projectId, uid)) return undefined
    return this.app.admin.userById(uid) ?? undefined
  }

  /** The profiles of a project's members as `viewerOf` sees each (a website: the public ones). */
  list(project: Project, viewerOf: (userId: string) => Viewer): ProfileView[] {
    const rows = this.store.projectRows(project.id)
    const def = this.definition(project.id)
    const out: ProfileView[] = []
    const members = this.app.identity.store.members(project.id)
    // TES-507: both parts of every member in two statements (before: two per member, 4,000 for 2,000 members).
    const accounts = this.store.accounts(members.map((m) => m.id))
    for (const m of members) {
      const v = this.projectView(project, m, viewerOf(m.id), rows.get(m.id) ?? this.store.emptyProject(project.id, m.id), def, accounts.get(m.id))
      if (v) out.push(v)
    }
    return out.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a._id.localeCompare(b._id))
  }

  /**
   * `->` on a user reference in GROQ: the public profile of a member, or null. Always the public view, whoever runs
   * the query, so a cached result is the same for every reader. Undefined while the module is off for the project.
   */
  resolver(project: Project): ((userId: string) => Doc | null) | undefined {
    if (!this.enabled(project.id)) return undefined
    const seen = new Map<string, Doc | null>()
    let def: TypeDef | undefined | null = null
    return (userId) => {
      if (seen.has(userId)) return seen.get(userId)!
      if (def === null) def = this.definition(project.id)
      const user = this.member(project.id, userId)
      const doc = user && user.id === userId ? this.projectView(project, user, 'public', undefined, def) as unknown as Doc | null : null
      seen.set(userId, doc)
      return doc
    }
  }

  // ------------------------------------------------------------------ author archives
  /** Top-level `user` fields per document type: where content names a person. */
  #userFields(projectId: string): { type: string; field: string; multiple: boolean }[] {
    const out: { type: string; field: string; multiple: boolean }[] = []
    for (const t of this.app.schemas.get(projectId).documentTypes()) {
      for (const f of t.fields ?? []) {
        if (f.type === 'user') out.push({ type: t.name, field: f.name, multiple: !!(f.multiple ?? f.options?.multiple) })
      }
    }
    return out
  }

  /**
   * The content of a person in a dataset, as the caller may read it (published perspective): `linked` are the
   * documents whose top-level `user` fields name the person (an author document), `documents` the ones that name the
   * person themselves or reference a linked document (the author's posts), newest first. TES-569: a document that
   * credits a linked document in its byline (or author field) says how: `roles` (["author"], ["photos"], …), read
   * with authorsOf; documents without it only mention or link the person.
   */
  content(ctx: Ctx, userId: string, opts: { types?: string[]; limit: number; offset: number }): { linked: Obj[]; documents: Obj[]; total: number } {
    const fields = this.#userFields(ctx.project.id)
    if (!fields.length) return { linked: [], documents: [], total: 0 }
    const names = /^[a-zA-Z][a-zA-Z0-9_]*$/
    const cond = fields.filter((f) => names.test(f.type) && names.test(f.field))
      .map((f) => `(_type == "${f.type}" && ${f.multiple ? `count(${f.field}[id == $uid]) > 0` : `${f.field}.id == $uid`})`).join(' || ')
    const schema = this.app.schemas.get(ctx.project.id)
    const locale = ctx.project.settings.i18n.defaultLanguage
    const brief = (d: Doc): Obj => {
      const roles = [...new Set(authorsOf(d, schema.get(d._type)).filter((c) => ids.includes(c.ref)).map((c) => c.role))] // TES-569
      return { _id: d._id, _type: d._type, _createdAt: d._createdAt, _updatedAt: d._updatedAt, title: documentTitle(schema.get(d._type), d, locale),
        ...(isObj(d.slug) && typeof d.slug.current === 'string' ? { slug: d.slug.current } : {}), ...(roles.length ? { roles } : {}) }
    }
    const direct = this.app.content.query(ctx, `*[${cond}]`, { uid: userId }, 'published').result as Doc[]
    const ids = direct.map((d) => d._id)
    const directIds = new Set(ids)
    const referring = ids.length ? this.app.content.query(ctx, '*[references($ids)]', { ids }, 'published').result as Doc[] : []
    // Documents that only link the person to their content (an author document) are `linked`; everything else that
    // names the person, directly or through a linked document, is their content.
    const referenced = new Set<string>()
    for (const d of referring) for (const id of ids) if (JSON.stringify(d).includes(`"_ref":"${id}"`)) referenced.add(id)
    const linked = direct.filter((d) => referenced.has(d._id))
    const all = [...direct.filter((d) => !referenced.has(d._id)), ...referring.filter((d) => !directIds.has(d._id))]
      .filter((d) => !opts.types?.length || opts.types.includes(d._type))
      .sort((a, b) => String(b._createdAt ?? '').localeCompare(String(a._createdAt ?? '')) || a._id.localeCompare(b._id))
    return { linked: linked.map(brief), documents: all.slice(opts.offset, opts.offset + opts.limit).map(brief), total: all.length }
  }

  // ------------------------------------------------------------------ writing
  /**
   * After a profile changed: new query cache keys everywhere, and fresh caches (in process and CDN) for the websites that
   * read it. TES-528 (TES-503): `changed` (the field names, never values) goes to the `profile.updated` webhooks of those
   * projects: where the profile is public, and the project whose part changed (also when it just stopped being public).
   */
  #changed(userId: string, alsoProject?: string, changed: string[] = []) {
    this.bump()
    const pids = new Set(this.store.publicProjects(userId))
    if (alsoProject) pids.add(alsoProject)
    for (const pid of pids) {
      const project = this.app.admin.project(pid)
      if (!project || !this.enabled(pid)) continue
      if (changed.length) this.#webhook(pid, userId, changed)
      void invalidateProject(this.app, project, { purgeCdn: true }).catch(() => { /* a failed purge is retried by the purger's own schedule */ })
      // Live websites hear a dataset-wide change (tags: project, dataset, untyped), so pages that read a profile refresh.
      for (const ds of this.app.admin.datasets(pid)) {
        try { live(this.app).publish({ projectId: pid, datasetId: ds.id, dataset: ds.name, changes: [], coarse: { publicChange: ds.visibility === 'public' } }) } catch { /* no listeners */ }
      }
    }
  }

  /** TES-528: `profile.updated` to the project's webhooks that subscribe to it, on every dataset. */
  #webhook(projectId: string, userId: string, changed: string[]) {
    const part = this.store.project(projectId, userId)
    const body = JSON.stringify({ _operation: 'profile.updated', projectId, profile: { _id: userId, slug: part.slug, public: part.public }, changed, updatedAt: new Date().toISOString() })
    const tx = `profile-${randomSecret(9)}`
    for (const ds of this.app.admin.datasets(projectId)) {
      for (const h of this.app.admin.hooksForDataset(ds.id)) {
        if ((h.events as string[]).includes('profile.updated')) this.app.admin.enqueueDelivery({ webhookId: h.id, transactionId: tx, documentId: `profile.${userId}`, operation: 'profile.updated', body }, h.debounceSeconds)
      }
    }
  }

  #actorId(actor: Principal | Access): string | null {
    const p = 'principal' in actor ? actor.principal : actor
    return this.personOf(p)?.id ?? (p.kind === 'token' ? p.token.id : null)
  }

  /**
   * Change a profile. Account keys (basic fields, `visibility`) need `allow.account`; project keys (`public`, `slug`,
   * `fields`) need a project and `allow.project`. Everything is checked before anything is saved; `dryRun` saves nothing.
   */
  update(target: User, patch: Obj, opts: { actor: Principal | Access; allow: { account: boolean; project: boolean }; project?: Project; dryRun?: boolean }): { changed: string[]; dryRun: boolean } {
    const issues: ProfileIssue[] = []
    for (const k of Object.keys(patch)) {
      if (PATCH_KEYS.has(k)) continue
      // TES-513: language and time zone are no longer basic fields; a project that needs them adds custom fields.
      issues.push({ path: k, code: 'unknown_field', level: 'error', message: `"${k}" is not a profile field`, hint: k === 'locale' || k === 'timeZone'
        ? `${k} is not a basic profile field. Add a custom field to the project's profile type (the object type with profile: true) and send it inside "fields"`
        : `Basic fields: ${ACCOUNT_KEYS.join(', ')}. Project part: ${PROJECT_KEYS.join(', ')} (custom fields go inside "fields")` })
    }
    const wantsAccount = ACCOUNT_KEYS.some((k) => k in patch)
    const wantsProject = PROJECT_KEYS.some((k) => k in patch)
    if (wantsAccount && !opts.allow.account) {
      throw new SepareError(403, 'forbidden', 'Only the person, instance admins and the administrators of the person\'s only organization change the basic profile fields', {
        details: { fields: ACCOUNT_KEYS.filter((k) => k in patch) },
        hint: 'A project admin changes the project part of a member (public, slug, fields). The basic fields belong to the account, which can be a member of other organizations and projects too',
      })
    }
    if (wantsProject && !opts.project) {
      throw new SepareError(400, 'bad_request', 'public, slug and fields belong to a project', { hint: 'Send them to PATCH /v1/projects/<projectId>/profiles/<userId> (MCP update_profile)' })
    }
    if (wantsProject && !opts.allow.project) throw forbidden('admin')

    const changed: string[] = []
    const acc = this.store.account(target.id)
    let nextAcc: AccountProfile | null = null
    if (wantsAccount) {
      const basic = patchBasic(acc.data, patch, issues)
      const vis = 'visibility' in patch ? patchVisibility(acc.visibility, patch.visibility, issues) : { visibility: acc.visibility, changed: [] }
      changed.push(...basic.changed, ...vis.changed.map((f) => `visibility.${f}`))
      if (basic.changed.length || vis.changed.length) nextAcc = { ...acc, data: basic.data, visibility: vis.visibility }
    }

    let nextPart: ProjectProfile | null = null
    let publicBefore = false
    if (wantsProject && opts.project) {
      const project = opts.project
      const part = this.store.project(project.id, target.id)
      publicBefore = part.public
      const next: ProjectProfile = { ...part, fields: { ...part.fields } }
      if ('public' in patch) {
        if (typeof patch.public !== 'boolean') issues.push({ path: 'public', code: 'type_mismatch', level: 'error', message: 'public must be true or false' })
        else next.public = patch.public
      }
      if ('slug' in patch) {
        if (patch.slug === null || patch.slug === '') next.slug = null
        else { const s = checkSlug(patch.slug, issues); if (s) next.slug = s }
      }
      if ('fields' in patch) this.#patchFields(project, target, next, patch.fields, issues, typeof patch.dataset === 'string' ? patch.dataset : undefined)
      // A public profile needs a slug: the website addresses it by one.
      if (next.public && !next.slug && !issues.length) next.slug = this.#freeSlug(project.id, target, acc.data.displayName ?? (nextAcc?.data.displayName))
      if (next.slug && next.slug !== part.slug) {
        const other = this.store.bySlug(project.id, next.slug)
        if (other && other.userId !== target.id) {
          const suggestion = this.#freeSlug(project.id, target, undefined, next.slug.replace(/-\d+$/, ''))
          throw new SepareError(409, 'profile_slug_taken', `Another profile of this project uses the slug "${next.slug}"`, { details: { slug: next.slug, suggestion }, hint: `Choose another slug, for example "${suggestion}"` })
        }
      }
      if (next.public !== part.public) changed.push('public')
      if (next.slug !== part.slug) changed.push('slug')
      for (const k of new Set([...Object.keys(part.fields), ...Object.keys(next.fields)])) {
        if (JSON.stringify(part.fields[k] ?? null) !== JSON.stringify(next.fields[k] ?? null)) changed.push(`fields.${k}`)
      }
      if (changed.some((c) => c === 'public' || c === 'slug' || c.startsWith('fields.'))) nextPart = next
    }
    if (issues.length) throw validationFailed(issues)
    if (opts.dryRun || !changed.length) return { changed, dryRun: !!opts.dryRun }

    const by = this.#actorId(opts.actor)
    if (nextAcc) this.store.saveAccount(target.id, nextAcc, by)
    if (nextPart && opts.project) this.store.saveProject(opts.project.id, target.id, nextPart, by)
    // The log names the fields that changed, never their values (personal data).
    const label = target.name || target.email
    const record = (action: ActivityAction, details: Obj) => this.app.activity.record({ action, actor: opts.actor, projectId: opts.project?.id ?? null, target: { type: 'user', id: target.id, label }, details })
    const fieldChanges = changed.filter((c) => c !== 'public')
    if (fieldChanges.length) record('profile.updated', { fields: fieldChanges, self: by === target.id })
    if (nextPart && nextPart.public !== publicBefore) record(nextPart.public ? 'profile.published' : 'profile.unpublished', { slug: nextPart.slug })
    this.#changed(target.id, opts.project?.id, changed)
    return { changed, dryRun: false }
  }

  /**
   * `update`, and a new avatar URL when the picture's audience got narrower. The file name is the only key to an
   * avatar (the URL is public), so a picture that was public and is now for the team or private moves to a new name:
   * the address people already have stops working.
   */
  async change(target: User, patch: Obj, opts: Parameters<ProfileService['update']>[2]): Promise<{ changed: string[]; dryRun: boolean }> {
    const before = effectiveVisibility(this.store.account(target.id).visibility).avatar
    const r = this.update(target, patch, opts)
    if (r.dryRun || !r.changed.includes('visibility.avatar')) return r
    const acc = this.store.account(target.id)
    if (acc.avatar && AUDIENCE_RANK[effectiveVisibility(acc.visibility).avatar] > AUDIENCE_RANK[before]) {
      const path = await this.avatarPath(acc.avatar)
      if (path) {
        const file = `${randomSecret(18)}.webp`
        this.app.privateBlobs.put(`${AVATAR_PREFIX}${file}`, readFileSync(path))
        this.store.saveAccount(target.id, { ...acc, avatar: file }, this.#actorId(opts.actor))
        this.#deleteAvatarFile(acc.avatar)
        this.#changed(target.id, opts.project?.id)
      }
    }
    return r
  }

  /** The first free slug of the project: `base`, then `base-2`, `base-3`, … (the base from the name unless given). */
  #freeSlug(projectId: string, target: User, displayName?: string, given?: string): string {
    const base = given || slugify(displayName || target.name || '', 80) || `member-${target.id.slice(-6).toLowerCase()}`
    for (let i = 1; ; i++) {
      const slug = i === 1 ? base : `${base}-${i}`
      const other = this.store.bySlug(projectId, slug)
      if (!other || other.userId === target.id) return slug
    }
  }

  /** Merge a `fields` patch into the project part and validate the result against the profile type, like a document. */
  #patchFields(project: Project, target: User, next: ProjectProfile, patch: unknown, issues: ProfileIssue[], dataset?: string) {
    const def = this.definition(project.id)
    if (!isObj(patch)) { issues.push({ path: 'fields', code: 'type_mismatch', level: 'error', message: 'fields must be an object of custom field values' }); return }
    if (!def) {
      issues.push({ path: 'fields', code: 'no_profile_type', level: 'error', message: 'This project defines no custom profile fields',
        hint: 'Add an object type with "profile": true to the schema (Schema › Profile fields, MCP upsert_type); docs/guides/profiles.md#custom-fields' })
      return
    }
    const known = new Set(def.fields.map((f) => f.name))
    for (const [k, v] of Object.entries(patch)) {
      if (!known.has(k)) { issues.push({ path: `fields.${k}`, code: 'unknown_field', level: 'error', message: `"${k}" is not a profile field of this project`, hint: `Custom fields: ${[...known].join(', ') || 'none'}` }); continue }
      if (v === null || v === undefined) delete next.fields[k]
      else next.fields[k] = v
    }
    // Values of fields the schema no longer has are dropped with the next save.
    for (const k of Object.keys(next.fields)) if (!known.has(k)) delete next.fields[k]
    const schema = this.app.schemas.get(project.id)
    const doc: Obj = { ...structuredClone(next.fields), _id: `profile.${target.id}`, _type: def.name }
    normalizeDocument(doc, this.app.content.normalizeCtx(project))
    // References and images resolve against what a website can read in the dataset: a profile never points at private content.
    const ds = this.app.dataset(project, dataset)
    const pub = this.app.content.publicView(ds, project.id)
    const vctx: ValidationContext = {
      locales: project.settings.i18n.languages.map((l) => l.id), defaultLocale: project.settings.i18n.defaultLanguage, forPublish: true,
      fallbacks: project.settings.i18n.fallbacks,
      member: (id) => { const g = this.app.identity.store.grant(project.id, id); return g ? { role: g.custom?.name ?? g.role } : undefined },
      lookup: (ref) => { const d = pub.byId(ref); return d ? { _type: d._type, mimeType: d.mimeType as string | undefined, size: typeof d.size === 'number' ? d.size : undefined } : undefined },
      isUnique: () => true,
    }
    const result = validateDocument(doc, schema, vctx)
    for (const e of result.errors) issues.push({ path: `fields.${e.path}`, code: e.code, level: 'error', message: e.message, ...(e.hint ? { hint: e.hint } : {}) })
    const { _id, _type, ...values } = doc
    next.fields = values
  }

  // ------------------------------------------------------------------ avatar
  /** Store an avatar: any image the server reads, cropped to a 512 px square WebP without metadata. Returns its URL. */
  async setAvatar(target: User, bytes: Uint8Array, actor: Principal | Access): Promise<{ url: string }> {
    if (!bytes.byteLength) throw new SepareError(400, 'bad_request', 'The request body is empty', { hint: 'Send the image bytes as the body (Content-Type: image/png, image/jpeg, image/webp or image/avif)' })
    if (bytes.byteLength > MAX_AVATAR_BYTES) throw new SepareError(413, 'payload_too_large', `An avatar is at most ${MAX_AVATAR_BYTES / 1024 / 1024} MB`, { details: { maxBytes: MAX_AVATAR_BYTES } })
    let out: Buffer
    try {
      const format = (await sharp(bytes, { limitInputPixels: 50e6 }).metadata()).format
      if (!format || !AVATAR_FORMATS.has(format)) throw new Error('not a raster image')
      out = await sharp(bytes, { limitInputPixels: 50e6 }).rotate().resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover', position: 'attention' }).webp({ quality: 84 }).toBuffer()
    } catch {
      throw new SepareError(415, 'unsupported_media_type', 'The avatar must be an image (PNG, JPEG, WebP, AVIF or GIF)', { hint: 'Send the image bytes as the request body. An SVG is not accepted: export it as PNG first' })
    }
    const file = `${randomSecret(18)}.webp`
    this.app.privateBlobs.put(`${AVATAR_PREFIX}${file}`, out)
    const acc = this.store.account(target.id)
    this.store.saveAccount(target.id, { ...acc, avatar: file }, this.#actorId(actor))
    if (acc.avatar) this.#deleteAvatarFile(acc.avatar)
    this.app.activity.record({ action: 'profile.avatar_updated', actor, target: { type: 'user', id: target.id, label: target.name || target.email }, details: { self: this.#actorId(actor) === target.id } })
    this.#changed(target.id, undefined, ['avatar'])
    return this.avatarUrl(file)!
  }

  removeAvatar(target: User, actor: Principal | Access): boolean {
    const acc = this.store.account(target.id)
    if (!acc.avatar) return false
    this.store.saveAccount(target.id, { ...acc, avatar: null }, this.#actorId(actor))
    this.#deleteAvatarFile(acc.avatar)
    this.app.activity.record({ action: 'profile.avatar_removed', actor, target: { type: 'user', id: target.id, label: target.name || target.email }, details: { self: this.#actorId(actor) === target.id } })
    this.#changed(target.id, undefined, ['avatar'])
    return true
  }

  /** A deleted account leaves no avatar file behind. */
  dropAvatarOf(userId: string) {
    const file = this.store.account(userId).avatar
    if (file) this.#deleteAvatarFile(file)
  }

  #deleteAvatarFile(file: string) {
    try { this.app.privateBlobs.delete(`${AVATAR_PREFIX}${file}`) } catch { /* a leftover file is harmless: nothing links to it */ }
  }

  /** The local file of a stored avatar, or null. The file name is the capability: it is random and only told to readers of the avatar. */
  async avatarPath(file: string): Promise<string | null> {
    if (!AVATAR_FILE.test(file)) return null
    return blobLocalPath(this.app.privateBlobs, `${AVATAR_PREFIX}${file}`)
  }

  /** A user by id for the instance routes; 404 for callers who may not see the account. */
  target(p: Principal, userId: string): { user: User; viewer: Viewer } {
    const person = this.personOf(p)
    const id = userId === 'me' ? person?.id : userId
    const user = id ? this.app.admin.userById(id) : undefined
    const viewer = user ? this.viewerOfAccount(p, user.id) : null
    // One answer for "no such user" and "not yours to see": the route never tells which accounts exist.
    if (!user || !viewer) throw notFound('Profile')
    return { user, viewer }
  }
}

const services = new WeakMap<App, ProfileService>()
/** The app's profile service. */
export function profiles(app: App): ProfileService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new ProfileService(app)))
  return s
}

/**
 * Wire profiles into the app: `->` on user references in GROQ and the query cache stamp (ProfileService.stamp, which
 * also follows every change of an account or a membership: a public profile shows the account name and exists only
 * for members).
 */
export function installProfiles(app: App) {
  const svc = profiles(app)
  app.content.profiles = { resolver: (project) => svc.resolver(project), stamp: (project) => (svc.enabled(project.id) ? svc.stamp(project.id) : '') }
  // The rows go with the user (foreign keys); the avatar file is removed here, before them.
  const deleteUser = app.admin.deleteUser.bind(app.admin)
  app.admin.deleteUser = (id) => { svc.dropAvatarOf(id); deleteUser(id) }
}
