// Members and profiles: one member of a project, and the export of the member list.
//   GET /v1/projects/:pid/members/export?format=csv|json&ids=&role=&profile=&twoFactor=   the members, with the profile fields the caller may see
//   GET /v1/projects/:pid/members/:uid                                one member (the Studio's member page; agents)
// Both answer whoever may list the members (GET /v1/projects/:pid/members): people signed in to the Studio with
// content:read, and API tokens with admin (member emails are personal data, WS-S). The profile part follows the profile
// visibility rules (src/profiles/service.ts): private fields only for the person, admins and instance admins, and a
// phone number never on a website.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Access } from '../../auth/permissions.ts'
import { can, isSuperadmin } from '../../auth/permissions.ts'
import { SepareError, badRequest, notFound } from '../../lib/errors.ts'
import { toCsv } from '../../lib/csv.ts'
import type { Obj } from '../../lib/json.ts'
import type { MemberRow } from '../../store/sqlite/identity-store.ts'
import { moduleDisabled, moduleEnabled } from '../../modules.ts'
import { profiles, type ProfileView } from '../../profiles/service.ts'
import { memberForNonAdmin, seesEmailOf, seesMemberAccounts, seesMemberEmails } from '../../identity/member-view.ts'
import { seesCustom, type Audience } from '../../profiles/model.ts'
import type { Env, Http, Helpers } from './shared.ts'

/** The formats of the export. */
export const MEMBER_EXPORT_FORMATS = ['csv', 'json'] as const
/** At most this many ids in `ids` (a selection in the Studio is at most a page of the list). */
export const MAX_EXPORT_IDS = 1000

export function registerMemberDetail(http: Http, app: App, h: Helpers) {
  const { access, need } = h
  const store = app.identity.store

  /** Who may read the member list: a person with content:read, a token only with admin. */
  const lister = (c: Context<Env>): Access => {
    const a = access(c, c.req.param('pid')!)
    need(a, a.principal.kind === 'token' ? 'admin' : 'content:read')
    return a
  }
  /** The role of a member in the organization of the project, or null. */
  const organizationOf = (pid: string, uid: string) => {
    const oid = app.project(pid).organizationId
    const m = oid ? app.identity.orgs.forUser(uid).find((o) => o.organization.id === oid) : undefined
    return m ? { id: m.organization.id, name: m.organization.name, role: m.role } : null
  }
  /** The profiles of the project's members as the caller sees them (null while the module is off). */
  const profilesFor = (a: Access): Map<string, ProfileView> | null => {
    if (!moduleEnabled(app, 'profiles', a.projectId)) return null
    const svc = profiles(app)
    return new Map(svc.list(app.project(a.projectId), (uid) => svc.viewerInProject(a, uid)).map((p) => [p._id, p]))
  }
  /** TES-743 (F4): account details for admins only; TES-865: emails for admins and editors, or everyone when the project shows them (src/identity/member-view.ts). */
  const memberOut = (a: Access, m: MemberRow, organization?: ReturnType<typeof organizationOf>) => seesMemberAccounts(a) ? {
    id: m.id, name: m.name, names: m.names ?? null, email: m.email, role: m.role, roleId: m.roleId, roleName: m.roleName, roleSource: m.roleSource ?? null,
    status: m.status, isInstanceAdmin: m.isInstanceAdmin, twoFactor: m.twoFactor, joinedAt: m.joinedAt, createdAt: m.createdAt,
    lastLoginAt: m.lastLoginAt, emailVerifiedAt: m.emailVerifiedAt, ...(organization !== undefined ? { organization } : {}),
  } : { ...memberForNonAdmin(m, seesEmailOf(a, seesMemberEmails(a, app.project(a.projectId).settings), m.id)), ...(organization !== undefined ? { organization } : {}) }

  // ================================================================ export (registered before /members/:uid)
  http.get('/v1/projects/:pid/members/export', (c) => {
    const a = lister(c)
    // TES-743 (F4): the account columns (status, last sign-in, second factor) for admins; TES-865: emails as the list shows them.
    const admin = seesMemberAccounts(a)
    const emails = seesMemberEmails(a, app.project(a.projectId).settings)
    const q = c.req.query()
    const format = (q.format ?? 'csv').trim().toLowerCase()
    if (!(MEMBER_EXPORT_FORMATS as readonly string[]).includes(format)) throw badRequest(`Unknown format "${format}"`, { allowed: MEMBER_EXPORT_FORMATS }, 'format=csv (a spreadsheet) or format=json')
    // ids: the selected members (comma separated or repeated); none = every member (with role=, the members of a role).
    const ids = [...new Set((c.req.queries('ids') ?? []).flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean))]
    if (ids.length > MAX_EXPORT_IDS) throw badRequest(`Too many ids (${ids.length}, at most ${MAX_EXPORT_IDS})`, undefined, 'Leave ids out to export every member')
    const roleQ = q.role?.trim()
    const ref = roleQ ? app.identity.roleRef(a.projectId, roleQ) : null
    const want = ref?.source === 'builtin' ? null : ref ? (ref.roleId ?? ref.orgRoleId) : null
    // profile=public|private (the profiles module on): the members whose profile is (not) public, as in the list.
    const profQ = q.profile?.trim()
    if (profQ && !['public', 'private'].includes(profQ)) throw badRequest(`Unknown profile filter "${profQ}"`, { allowed: ['public', 'private'] }, 'profile=public or profile=private')
    if (profQ && !moduleEnabled(app, 'profiles', a.projectId)) throw moduleDisabled('profiles', a.projectId)
    const publicRows = profQ ? profiles(app).store.projectRows(a.projectId) : null
    // TES-846: twoFactor=on|off (admins), as in the list: the members with two-factor authentication on or off.
    const tfQ = q.twoFactor?.trim()
    if (tfQ && tfQ !== 'on' && tfQ !== 'off') throw badRequest(`Unknown twoFactor filter "${tfQ}"`, { allowed: ['on', 'off'] }, 'twoFactor=on or twoFactor=off')
    if (tfQ && !admin) throw new SepareError(403, 'forbidden', 'Only project admins see who has two-factor authentication', { hint: 'Leave twoFactor out' })
    const pick = new Set(ids)
    const rows = store.members(a.projectId)
      .filter((m) => !ids.length || pick.has(m.id))
      .filter((m) => !ref || (want ? m.roleId === want : !m.roleId && m.role === ref.role))
      .filter((m) => !publicRows || !!publicRows.get(m.id)?.public === (profQ === 'public'))
      .filter((m) => !tfQ || m.twoFactor === (tfQ === 'on'))
      .sort((x, y) => (x.name || (emails ? x.email : '')).localeCompare(y.name || (emails ? y.email : '')) || x.id.localeCompare(y.id))
    const views = profilesFor(a)
    const project = app.project(a.projectId)
    const svc = profiles(app)
    // The custom fields the caller may read on other members: every one for admins, the public and team ones otherwise.
    const level = can(a, 'admin') || isSuperadmin(a.principal) ? 'admin' : 'members'
    const custom = views ? svc.customFields(a.projectId).filter((f) => seesCustom(f.audience as Audience, level)) : []
    app.activity.record({ action: 'member.exported', category: 'data', projectId: a.projectId, actor: a, target: { type: 'project', id: a.projectId, label: project.name },
      details: { format, count: rows.length, selected: ids.length > 0, ...(roleQ ? { role: ref?.label ?? roleQ } : {}), ...(profQ ? { profile: profQ } : {}), ...(tfQ ? { twoFactor: tfQ } : {}) } })
    c.header('Cache-Control', 'private, no-store')
    const stamp = new Date().toISOString()
    const file = `members-${project.id}-${stamp.slice(0, 10)}.${format}`
    c.header('Content-Disposition', `attachment; filename="${file}"`)
    if (format === 'json') {
      const members = rows.map((m) => {
        const p = views?.get(m.id)
        return { ...memberOut(a, m), ...(views ? { profilePublic: !!p?.public, profile: p ?? null } : {}) }
      })
      return c.json({ project: { id: project.id, name: project.name }, exportedAt: stamp, count: members.length, members,
        ...(views ? { definition: custom.map((f) => ({ name: f.name, title: f.title, audience: f.audience })) } : {}) })
    }
    // CSV: one row per member; nested values (links, localized fields, arrays) as text or JSON. Cells that a
    // spreadsheet would run as a formula (= + - @) are kept as text.
    const phoneSeen = views ? rows.some((m) => views.get(m.id)?.phone) : false
    const header = ['id', 'name', 'firstName', 'middleName', 'lastName', 'nickname', 'nameDisplay', ...(emails ? ['email'] : []), 'role', ...(admin ? ['status'] : []), 'joined',
      ...(admin ? ['lastSignIn', 'twoFactor'] : []),
      ...(views ? ['profileName', 'title', 'pronouns', 'bio', 'links', ...(phoneSeen ? ['phone'] : []), 'profile', 'slug', ...custom.map((f) => `fields.${f.name}`)] : [])]
    const out: Obj[] = rows.map((m) => {
      const n = m.names
      const row: Obj = { id: m.id, name: m.name, firstName: n?.firstName ?? '', middleName: n?.middleName ?? '', lastName: n?.lastName ?? '', nickname: n?.nickname ?? '', nameDisplay: n?.display ?? '', role: m.roleName ?? m.role, joined: m.joinedAt }
      if (seesEmailOf(a, emails, m.id)) row.email = m.email
      if (admin) Object.assign(row, { status: m.status, lastSignIn: m.lastLoginAt ?? '', twoFactor: m.twoFactor ? 'yes' : 'no' })
      const p = views?.get(m.id)
      if (p) {
        Object.assign(row, { profileName: p.name ?? '', title: p.title ?? '', pronouns: p.pronouns ?? '', bio: p.bio ?? '', links: (p.links ?? []).map((l) => `${l.label} <${l.url}>`).join('; '),
          phone: p.phone ?? '', profile: p.public ? 'public' : 'private', slug: p.slug ?? '' })
        for (const f of custom) {
          const v = p.fields?.[f.name]
          row[`fields.${f.name}`] = Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.join('; ') : v
        }
      }
      return row
    })
    return c.body(`﻿${toCsv(header, out, { formulaSafe: true })}`, 200, { 'content-type': 'text/csv; charset=utf-8' })
  })

  // ================================================================ one member
  http.get('/v1/projects/:pid/members/:uid', (c) => {
    const a = lister(c)
    const uid = c.req.param('uid') === 'me' ? (a.principal.kind === 'user' ? a.principal.user.id : '') : c.req.param('uid')
    const m = store.members(a.projectId).find((x) => x.id === uid)
    if (!m) throw notFound('Member', 'GET /v1/projects/<projectId>/members lists the members with their ids')
    c.header('Cache-Control', 'private, no-store')
    const pub = moduleEnabled(app, 'profiles', a.projectId) ? { profilePublic: !!profiles(app).store.project(a.projectId, m.id).public } : {}
    return c.json({ member: { ...memberOut(a, m, organizationOf(a.projectId, m.id)), ...pub } })
  })
}

