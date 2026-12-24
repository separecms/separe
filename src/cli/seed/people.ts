// TES-492: the people of the demo. Two to four people for every built-in role and the custom
// Translator role of the Demo site, and for every organization role of the Demo organization and Acme Agency, with
// believable names, a spread of states (an invitation nobody has accepted yet, a disabled account) and some work done
// under their own names: posts written, edited and published, a review that came back with a comment, German drafts by
// the translators. The writers also have author profiles with drawn portraits (./media-posts.ts, ./images.ts), so the
// website (examples/next-site) shows them like the rest of the team. Every login uses the password `demo`; the list
// is in docs/getting-started/demo.md and the seed prints it. Content writes go through ContentService, as the people.
import { applyNames, type NameDisplay } from '../../identity/names.ts'
import { randomBytes } from 'node:crypto'
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { Permission, Role, User } from '../../store/types.ts'
import type { OrganizationRole } from '../../organizations/store.ts'
import { hashPassword } from '../../auth/password.ts'
import { resolveAccess, type CustomRole } from '../../auth/permissions.ts'
import { automations } from '../../automations/service.ts'
import { moduleEnabled } from '../../modules.ts'
import { POST_SEO } from './seo.ts'
import { profiles } from '../../profiles/service.ts'
import { DEMO_AUTHORS } from './media-posts.ts'

/** A person of the Demo site. `role` is a built-in role or `translator` (the custom role). */
export interface DemoPerson {
  key: string
  email: string
  name: string
  role: Role | 'translator'
  does: string
  /** Their role in the Demo organization when it is more than a member's (project members are members). */
  orgRole?: OrganizationRole
  /** A disabled account: still a member, but it cannot sign in. */
  disabled?: boolean
  /** 2026-12-04: name parts beyond the first and last name split from `name` (a middle name, a nickname, the display). */
  names?: { middleName?: string; nickname?: string; display?: NameDisplay }
}

/**
 * The Demo site's team (password `demo`, like the instance admin). The first person of each role is the one the
 * showcase and the handbook name (Mira, Leo, Sam, Lena). Emails use example.com, as the rest of the demo.
 */
export const DEMO_TEAM: readonly DemoPerson[] = [
  { key: 'mira', email: 'mira@example.com', name: 'Mira Novak', role: 'editor', does: 'Editor: writes, reviews and publishes' },
  { key: 'leo', email: 'leo@example.com', name: 'Leo Park', role: 'contributor', does: 'Contributor: writes drafts, never publishes' },
  { key: 'sam', email: 'sam@example.com', name: 'Sam Okafor', role: 'developer', orgRole: 'developer', does: 'Developer: content, schema and modules; no settings, members or tokens' },
  { key: 'lena', email: 'lena@example.com', name: 'Lena Brandt', role: 'translator', does: 'The custom role Translator: German drafts of posts, pages and guide pages' },
  { key: 'henrik', email: 'henrik@example.com', name: 'Henrik Lindqvist', role: 'owner', orgRole: 'administrator', does: 'Owner and administrator of the Demo organization: everything, in every project' },
  { key: 'priya', email: 'priya@example.com', name: 'Priya Raman', role: 'admin', does: 'Admin: members, tokens, webhooks and settings' },
  { key: 'jonas', email: 'jonas@example.com', name: 'Jonas Weber', role: 'admin', does: 'Admin: members, tokens, webhooks and settings', names: { nickname: 'Jo' } },
  { key: 'elif', email: 'elif@example.com', name: 'Elif Yılmaz', role: 'developer', orgRole: 'developer', does: 'Developer: content, schema and modules; creates projects in the organization' },
  { key: 'amara', email: 'amara@example.com', name: 'Amara Mensah', role: 'editor', does: 'Editor: wrote and published "A second pair of eyes"' },
  { key: 'kenji', email: 'kenji@example.com', name: 'Kenji Watanabe', role: 'editor', does: 'Editor: published "Plain words for expert readers" and sent a draft back with a comment' },
  { key: 'sofia', email: 'sofia@example.com', name: 'Sofía Herrera', role: 'contributor', does: 'Contributor: her draft came back from review with a comment' },
  { key: 'marek', email: 'marek@example.com', name: 'Marek Kowalski', role: 'contributor', disabled: true, does: 'Contributor, disabled: left the team, cannot sign in' },
  { key: 'ines', email: 'ines@example.com', name: 'Inês Costa', role: 'viewer', does: 'Viewer: reads what the team reads except private fields, changes nothing', names: { middleName: 'Maria' } },
  { key: 'rahul', email: 'rahul@example.com', name: 'Rahul Mehta', role: 'viewer', does: 'Viewer: reads what the team reads except private fields, changes nothing', names: { nickname: 'Raj', display: 'nickname' } },
  { key: 'anna', email: 'anna@example.com', name: 'Anna Schmid', role: 'translator', does: 'Translator: the German draft of "A second pair of eyes"' },
]
/**
 * 2026-12-04: a demo account made in this run gets its name in parts: the first word of `name` as the first name, the
 * rest as the last name, plus `extra`. An account that was there before (a real person, `separe demo --organization`)
 * keeps its name as it is.
 */
export function seedNameParts(app: App, user: User, name: string, extra: DemoPerson['names'] = {}): User {
  const [firstName, ...rest] = name.trim().split(/\s+/)
  const r = applyNames(null, { firstName, lastName: rest.join(' ') || undefined, ...extra })
  app.admin.updateUser(user.id, { names: r.parts, name: r.name! })
  return app.admin.userById(user.id) ?? user
}
/** The people who sign in (the disabled account does not). */
export const DEMO_LOGINS = DEMO_TEAM.filter((p) => !p.disabled)

/** Pending invitations (Settings › Members): nobody has accepted them yet. */
export const DEMO_INVITES: readonly { email: string; role: Role | 'translator' }[] = [
  { email: 'new.writer@example.com', role: 'contributor' },
  { email: 'jakob@example.com', role: 'translator' },
]

/**
 * feat/org-roles: the Demo organization's role "Client editor" (an organization role, offered in every project of the
 * organization) and the person who has it in the Demo site: she edits and publishes pages, and reads authors and
 * categories to pick them; nothing else.
 */
export const DEMO_CLIENT_EDITOR = { key: 'nora', email: 'nora@example.com', name: 'Nora Fischer', does: 'Client editor (an organization role): edits and publishes the pages, nothing else' } as const
export const CLIENT_EDITOR_ROLE = {
  name: 'Client editor', description: 'For the client\'s own people: edit and publish pages; read authors and categories. Offered in every project of the organization.',
  permissions: ['content:read', 'content:write', 'content:publish', 'assets:write'] as Permission[], types: { read: ['page', 'author', 'category'], write: ['page'] },
}
export async function seedClientEditor(app: App, organizationId: string, projectId: string): Promise<{ roleId: string; user: User }> {
  const store = app.identity.store
  const role = store.orgRoleByName(organizationId, CLIENT_EDITOR_ROLE.name) ?? store.createOrgRole(organizationId, CLIENT_EDITOR_ROLE)
  const p = DEMO_CLIENT_EDITOR
  const user = app.admin.userByEmail(p.email) ?? seedNameParts(app, app.admin.createUser({ email: p.email, name: p.name, passwordHash: await demoPasswordHash() }), p.name)
  store.setMember(projectId, user.id, 'viewer', null, role.id)
  return { roleId: role.id, user }
}

/**
 * TES-583: two project roles of the Demo site with a limit on what they may change, and the person of each. The Journal
 * editor changes the documents of the Journal alone (one on both websites stays read-only); the search editor changes
 * two fields of any post, and publishes when nothing else changed.
 */
export const DEMO_LIMITED = [
  { key: 'felix', email: 'felix@example.com', name: 'Felix Brandt', does: 'Journal editor: changes and publishes what is on the Journal only', role: {
    name: 'Journal editor', description: 'Writes and publishes for the Journal. What is on the main website too stays read-only.',
    permissions: ['content:read', 'content:write', 'content:publish', 'assets:write', 'discussions:read', 'discussions:write'] as Permission[], types: { read: null, write: ['post', 'page'] },
    writeScope: { filter: '_sites[0] == "blog" && count(_sites) == 1', fields: null, locales: null },
  } },
  { key: 'greta', email: 'greta@example.com', name: 'Greta Olsen', does: 'Search editor: changes and publishes the excerpt and the SEO fields of posts', role: {
    name: 'Search editor', description: 'Improves how posts look in search results: the excerpt and the SEO fields, nothing else.',
    permissions: ['content:read', 'content:write', 'content:publish'] as Permission[], types: { read: null, write: ['post'] },
    writeScope: { filter: null, fields: ['excerpt', 'seo'], locales: null },
  } },
  { key: 'hannah', email: 'hannah@example.com', name: 'Hannah Vogel', does: 'German translator: changes the German texts and publishes German documents; English stays read-only', role: {
    name: 'German translator', description: 'Translates into German. The English texts, and what every language shares, stay read-only.',
    permissions: ['content:read', 'content:write', 'content:publish'] as Permission[], types: { read: null, write: ['post', 'page', 'guide', 'author', 'topic', 'category'] },
    writeScope: { filter: null, fields: null, locales: ['de'] },
  } },
] as const
export const limitedOf = (email: string) => DEMO_LIMITED.find((p) => p.email === email)
/** The role of a limited person in a project, made when it is not there. */
export function limitedRole(app: App, projectId: string, p: (typeof DEMO_LIMITED)[number]): CustomRole {
  const r = p.role
  return app.identity.store.roleByName(projectId, r.name) ?? app.identity.store.createRole(projectId, { ...r, types: { read: r.types.read, write: [...r.types.write] },
    writeScope: { filter: r.writeScope.filter, fields: r.writeScope.fields && [...r.writeScope.fields], locales: r.writeScope.locales && [...r.writeScope.locales] } })
}
export async function seedLimitedPeople(app: App, projectId: string): Promise<void> {
  const hash = await demoPasswordHash()
  for (const p of DEMO_LIMITED) {
    const user = app.admin.userByEmail(p.email) ?? seedNameParts(app, app.admin.createUser({ email: p.email, name: p.name, passwordHash: hash }), p.name)
    app.identity.store.setMember(projectId, user.id, 'viewer', limitedRole(app, projectId, p).id)
  }
}

/** Acme Agency's people besides its administrator (acme@example.com, src/cli/seed.ts); password `demo`. */
export const DEMO_ACME_PEOPLE: readonly { key: string; email: string; name: string; orgRole: OrganizationRole; projectRole?: Role }[] = [
  { key: 'daniel', email: 'daniel@example.com', name: 'Daniel Okonkwo', orgRole: 'administrator' },
  { key: 'lucas', email: 'lucas@example.com', name: 'Lucas Silva', orgRole: 'developer', projectRole: 'developer' },
  { key: 'mei', email: 'mei@example.com', name: 'Mei Chen', orgRole: 'developer', projectRole: 'developer' },
  { key: 'freya', email: 'freya@example.com', name: 'Freya Nilsson', orgRole: 'member', projectRole: 'editor' },
  { key: 'mateo', email: 'mateo@example.com', name: 'Mateo Rossi', orgRole: 'member', projectRole: 'contributor' },
]

/** The posts the team wrote, by id (`how-we-review-posts` and `plain-words-for-experts` are published). */
export const TEAM_POSTS = { review: 'how-we-review-posts', plainWords: 'plain-words-for-experts', audit: 'first-content-audit' } as const

let demoHash: Promise<string> | null = null
/** One hash of the demo password for every account (hashing is the slow part). */
export const demoPasswordHash = () => (demoHash ??= hashPassword('demo'))
/**
 * The demo people of this run cannot sign in: one random password nobody knows instead of "demo" (`separe demo
 * --organization`, a demo next to real projects on a server people can reach).
 */
export function demoPeopleWithoutLogin() { demoHash = hashPassword(randomBytes(32).toString('base64url')) }

/** The Demo site's people: accounts, memberships, the Translator role and the invitations. Idempotent per project. */
export async function seedTeam(app: App, pid: string, owner: User): Promise<{ people: Record<string, User>; byKey: Record<string, User>; translatorRole: CustomRole }> {
  const store = app.identity.store
  const translator = store.createRole(pid, { name: 'Translator', description: 'Writes German drafts of posts, pages and guide pages. Never publishes.',
    permissions: ['content:read', 'content:write', 'assets:write', 'discussions:read', 'discussions:write'], types: { read: ['post', 'page', 'guide', 'author', 'category', 'topic', 'country'], write: ['post', 'page', 'guide'] }, datasets: ['production'] }) // TES-585: and the team's discussions
  const hash = await demoPasswordHash()
  const people: Record<string, User> = {}
  const byKey: Record<string, User> = {}
  for (const p of DEMO_TEAM) {
    let user = app.admin.userByEmail(p.email) ?? seedNameParts(app, app.admin.createUser({ email: p.email, name: p.name, passwordHash: hash }), p.name, p.names)
    if (p.disabled && user.status !== 'disabled') { app.admin.updateUser(user.id, { status: 'disabled' }); user = { ...user, status: 'disabled' } }
    people[p.role] ??= user // the first person of each role (the showcase and the handbook name them)
    byKey[p.key] = user
    if (p.role === 'translator') store.setMember(pid, user.id, 'viewer', translator.id)
    else store.setMember(pid, user.id, p.role, null)
  }
  for (const inv of DEMO_INVITES) {
    if (store.pendingInvitation(pid, inv.email)) continue
    const custom = inv.role === 'translator'
    store.createInvitation({ projectId: pid, email: inv.email, role: custom ? 'viewer' : inv.role as Role, roleId: custom ? translator.id : null, invitedBy: owner.id, ttlMs: 14 * 86_400_000 })
  }
  return { people, byKey, translatorRole: translator }
}

/** The organization roles above member: the Demo organization's administrators and developers. */
export function seedDemoOrganizationRoles(app: App, organizationId: string) {
  for (const p of DEMO_TEAM) {
    if (!p.orgRole) continue
    const user = app.admin.userByEmail(p.email)
    if (user) app.identity.orgs.setMember(organizationId, user.id, p.orgRole)
  }
}

/** Acme Agency's people, their projects roles and a little work in the Acme website (a published page, a draft). */
export async function seedAcmePeople(app: App, { organizationId, projectId }: { organizationId: string; projectId: string }) {
  const hash = await demoPasswordHash()
  const by: Record<string, User> = {}
  for (const p of DEMO_ACME_PEOPLE) {
    const user = app.admin.userByEmail(p.email) ?? seedNameParts(app, app.admin.createUser({ email: p.email, name: p.name, passwordHash: hash }), p.name)
    by[p.key] = user
    app.identity.orgs.setMember(organizationId, user.id, p.orgRole)
    if (p.projectRole) app.identity.store.setMember(projectId, user.id, p.projectRole, null)
  }
  const project = app.project(projectId)
  const as = (u: User): Ctx => ({ project, ds: app.dataset(project), access: resolveAccess({ kind: 'user', user: u }, projectId, () => 'owner') })
  app.content.actions(as(by.freya), [
    { actionType: 'create', type: 'page', id: 'acme-work', attributes: { title: 'Our work', body: 'Websites, campaigns and content models for our clients, from a first workshop to the launch.' } },
    { actionType: 'publish', id: 'acme-work' },
  ])
  app.content.actions(as(by.mateo), [{ actionType: 'create', type: 'page', id: 'acme-careers', attributes: { title: 'Careers', body: 'We are hiring a content designer. Draft: Freya reviews it before it goes live.' } }])
}

interface Activity {
  ctx: Ctx
  byKey: Record<string, User>
  /** A drawn picture as an image value (src/cli/seed.ts). */
  img: (key: string, extra?: Record<string, unknown>) => Record<string, unknown>
}

/**
 * The team at work, under their own names (the history names each person): Amara writes a guide, Kenji edits its
 * excerpt, body and SEO description and Amara publishes it; Kenji publishes a post of his own; Anna drafts the German version of Amara's guide;
 * Sofía writes a draft (seedTeamReview sends it to review). Before the automations exist, so no email goes out.
 */
export function seedTeamActivity(app: App, { ctx, byKey, img }: Activity) {
  const pid = ctx.project.id
  const as = (k: string): Ctx => ({ ...ctx, access: resolveAccess({ kind: 'user', user: byKey[k] }, pid, () => 'owner') })
  // TES-950: Kenji's edit changes a text, a part of the SEO object and two sentences of the body, for the History screen.
  const finalSeo = POST_SEO[TEAM_POSTS.review]
  app.content.actions(as('amara'), [{ actionType: 'create', type: 'post', id: TEAM_POSTS.review, attributes: {
    _lang: 'en', title: 'A second pair of eyes: how we review every post', slug: 'how-we-review-posts', publishedAt: '2026-11-13T09:00:00Z', author: 'amara-mensah',
    categories: ['writing'], topics: ['editorial-workflow', 'content-strategy'], tags: ['review', 'workflow'], _sites: ['blog'],
    mainImage: img('workshop'), excerpt: 'Every post gets a second reader before it goes live.', body: EDITED.reduce((t, [first, final]) => t.replace(final, first), REVIEW_BODY),
    seo: { ...finalSeo, metaDescription: 'How our second reader reviews every post: facts with sources, headings that tell the story and plain words.' } } }])
  // The stored blocks with his words, so they keep their keys and the history compares them word by word.
  const first = app.store.revision(ctx.ds, TEAM_POSTS.review, app.store.history(ctx.ds, TEAM_POSTS.review, 1)[0].rev)!
  const body = JSON.parse(EDITED.reduce((t, [was, final]) => t.replace(was, final), JSON.stringify(first.body)))
  app.content.actions(as('kenji'), [{ actionType: 'edit', id: TEAM_POSTS.review, patch: { set: { excerpt: 'Every post gets a second reader before it goes live. Here is what the second reader checks, and what they leave alone.', body, seo: finalSeo } } }])
  app.content.actions(as('amara'), [{ actionType: 'publish', id: TEAM_POSTS.review }])
  app.content.actions(as('kenji'), [
    { actionType: 'create', type: 'post', id: TEAM_POSTS.plainWords, attributes: {
      _lang: 'en', title: 'Plain words for expert readers', slug: 'plain-words-for-expert-readers', publishedAt: '2026-11-14T09:00:00Z', author: 'kenji-watanabe',
      categories: ['writing'], topics: ['content-strategy', 'ux-design'], tags: ['writing', 'style'], _sites: ['main', 'blog'],
      mainImage: img('pages'), excerpt: 'Experts read faster when the text is plain. Four habits that make a technical page easier for everyone.', body: PLAIN_WORDS_BODY, seo: POST_SEO[TEAM_POSTS.plainWords] } },
    { actionType: 'publish', id: TEAM_POSTS.plainWords },
  ])
  // The second translator's German draft of Amara's guide (Lena's is in ./showcase.ts).
  app.content.actions(as('anna'), [{ actionType: 'translate', id: TEAM_POSTS.review, lang: 'de', attributes: { title: 'Ein zweites Augenpaar: wie wir jeden Beitrag prüfen',
    slug: 'wie-wir-beitraege-pruefen', excerpt: 'Jeder Beitrag bekommt eine zweite Leserin, bevor er live geht.' } }])
  // Sofía's draft: ./showcase.ts asks for its review once the review automation exists (seedTeamReview).
  app.content.actions(as('sofia'), [{ actionType: 'create', type: 'post', id: TEAM_POSTS.audit, attributes: {
    _lang: 'en', title: 'What our first content audit found', slug: 'first-content-audit', publishedAt: '2026-11-20T09:00:00Z', author: 'sofia-herrera',
    categories: ['news'], topics: ['content-strategy'], tags: ['audit'], _sites: ['blog'], mainImage: img('chart'), seo: POST_SEO[TEAM_POSTS.audit],
    excerpt: 'We read all 214 pages of a client\'s website in a week. A third of them had not changed in three years.',
    body: '## Why we started\n\nA client asked why nobody found their price list. So we read every page of the site, in one week, with a spreadsheet open.\n\n## What we found\n\nA third of the pages had not changed in three years, and eleven said the same thing in different words.' } }])
}

/** Sofía asks for a review of her draft and Kenji sends it back with a comment (Tasks › Closed). After the automations exist. */
export async function seedTeamReview(app: App, { ctx, byKey }: Pick<Activity, 'ctx' | 'byKey'>) {
  const pid = ctx.project.id
  if (!moduleEnabled(app, 'automations', pid)) return
  const as = (k: string): Ctx => ({ ...ctx, access: resolveAccess({ kind: 'user', user: byKey[k] }, pid, () => 'owner') })
  const auto = automations(app)
  const run = await auto.run(as('sofia'), 'review-before-publishing', { documentId: TEAM_POSTS.audit })
  const task = (run as { waiting?: { taskId?: string } }).waiting?.taskId
  if (!task) return
  await auto.decide(as('kenji'), task, { decision: 'rejected', comment: 'A good start. Add the numbers from the audit spreadsheet and link the style rules in the handbook, then ask again.' })
  await auto.engine.drain() // the run ends now (the post stays a draft), not on the server's first tick
}

/** TES-950: what Kenji's edit changes in the body: Amara's words, his words. */
const EDITED = [['never long, and', 'usually fifteen minutes, and'], ['gets a source. Second', 'gets a source, and a link when the source is public. Second']] as const
const REVIEW_BODY = 'Every post on the Separe Journal has two readers before it goes live: the person who wrote it and a second reader from the team. The review is short, usually fifteen minutes, and it follows the same checklist every time.\n\n' +
  '## What the second reader checks\n\n' +
  'First, the facts. Every number, name and date gets a source, and a link when the source is public. Second, the structure. A reader who only scans the headings should still learn what the post says. Third, the words. We cut sentences that repeat the heading, and we replace jargon with the plain word when one exists. Finally, the details that are easy to forget: alt text for every image, a meta description, and an excerpt that makes sense on its own.\n\n' +
  '## What the review is not\n\n' +
  'A review is not a rewrite. The second reader suggests, and the writer decides. When the two disagree about style, the [editorial handbook](/guide) decides, and when the handbook says nothing, the writer wins. That rule keeps reviews fast, and it keeps each writer\'s voice in the post.\n\n' +
  '## How it works in the Studio\n\n' +
  'The writer saves a draft and asks for a review with one button. The editors get a task, open the draft next to the published version and either publish it or send it back with a comment. Because the history names every person, nobody has to ask who changed a sentence last week. Agents follow the same review: their drafts wait for a person, like everyone else\'s.\n\n' +
  '## Start small\n\n' +
  'If your team does not review yet, start with one rule: nobody publishes their own post. The checklist can come later. The [GOV.UK guide to content design](https://www.gov.uk/guidance/content-design) is a good, free place to borrow one from, and our own list grew out of it.'

const PLAIN_WORDS_BODY = 'Plain words are not only for beginners. Experts read a lot, and they read fast, so they reward text that gets to the point. Here are four habits from our editing desk that make a technical page easier to read for everyone, experts included.\n\n' +
  '## Lead with the answer\n\n' +
  'Put the answer in the first sentence, and the reasons after it. An expert who already knows the background stops reading once they have what they came for; a beginner reads on. Both are happy.\n\n' +
  '## One idea per sentence\n\n' +
  'Long sentences hide the verb. When a sentence carries two ideas, split it. Our rule of thumb is twenty words, and the [style rules in our handbook](/guide) have more examples. Short sentences also translate better, which helps our German edition.\n\n' +
  '## Name things once, then keep the name\n\n' +
  'If a page calls something a release, it should not call it a bundle two paragraphs later. Readers, and the AI agents that read our pages, assume a new word means a new thing. A shared glossary keeps the names the same across every page and every language.\n\n' +
  '## Show the example\n\n' +
  'An example says in one line what a definition says in five. Show the command, the field or the result, then explain it. Experts check the example first and skip the explanation when they do not need it.\n\n' +
  '## Plain words are faster\n\n' +
  'Plain language is a well-studied field: [plainlanguage.gov](https://www.plainlanguage.gov/guidelines/) collects the research and the guidelines. None of it makes a text simpler than its subject. It only removes the work a reader should not have to do.'

/**
 * TES-483: the team's profiles (the profiles module). What each writer says about themselves beyond the author
 * document: a tagline in both languages, what they write about, links, and for the team their working hours. A phone
 * number (the account's, private by default) and an emergency contact (a private custom field) only they and
 * administrators see. `author` is their author document (./media-posts.ts).
 */
export const DEMO_PROFILES: readonly { key: string; author?: string; pronouns?: string; links?: { label: string; url: string }[]
  tagline?: { en: string; de: string }; expertise?: string[]; workingHours?: string; phone?: string; emergencyContact?: string }[] = [
  { key: 'mira', author: 'mira-novak', pronouns: 'she/her', links: [{ label: 'Website', url: 'https://example.com/mira' }, { label: 'Mastodon', url: 'https://example.social/@mira' }],
    tagline: { en: 'Every post gets a second reader.', de: 'Jeder Beitrag bekommt eine zweite Leserin.' }, expertise: ['Editorial workflow', 'Content strategy'], workingHours: 'Mon–Fri, 9:00–17:00 CET', phone: '+421 2 5550 0101', emergencyContact: 'Tomas Novak, +421 2 5550 0199' },
  { key: 'leo', author: 'leo-park', pronouns: 'he/him', links: [{ label: 'Podcast', url: 'https://example.com/sessions' }],
    tagline: { en: 'Guides you can follow in one sitting.', de: 'Anleitungen für eine Sitzung.' }, expertise: ['Guides', 'Podcasts', 'Agents'], workingHours: 'Tue–Fri, 10:00–18:00 CET' },
  { key: 'sam', author: 'sam-okafor', links: [{ label: 'Code', url: 'https://example.com/sam/code' }],
    tagline: { en: 'Fast websites, boring deploys.', de: 'Schnelle Websites, langweilige Deployments.' }, expertise: ['Next.js', 'Performance', 'Integrations'], workingHours: 'Mon–Thu, 8:00–16:00 CET', phone: '+43 1 5550 0144' },
  { key: 'lena', author: 'lena-brandt', pronouns: 'she/her',
    tagline: { en: 'German that reads as if it was written in German.', de: 'Deutsch, das sich liest wie auf Deutsch geschrieben.' }, expertise: ['Translation', 'Glossaries'], workingHours: 'Mon–Wed, 9:00–15:00 CET' },
  { key: 'amara', author: 'amara-mensah', pronouns: 'she/her', links: [{ label: 'Website', url: 'https://example.com/amara' }],
    tagline: { en: 'Reviews are a service to the writer.', de: 'Ein Review ist ein Dienst an der Autorin.' }, expertise: ['Editing', 'Review'], workingHours: 'Mon–Fri, 9:00–17:00 GMT' },
  { key: 'kenji', author: 'kenji-watanabe', pronouns: 'he/him',
    tagline: { en: 'Plain words for expert readers.', de: 'Klare Worte für Fachleute.' }, expertise: ['Plain language', 'UX writing'], workingHours: 'Mon–Fri, 8:30–16:30 CET' },
  { key: 'sofia', author: 'sofia-herrera', pronouns: 'she/her', links: [{ label: 'Notes', url: 'https://example.com/sofia' }],
    tagline: { en: 'Counts pages so you do not have to.', de: 'Zählt Seiten, damit Sie es nicht müssen.' }, expertise: ['Content audits'] },
  { key: 'anna', author: 'anna-schmid',
    tagline: { en: 'Translates the Journal from Vienna.', de: 'Übersetzt das Journal, von Wien aus.' }, expertise: ['Translation'] },
  // Not writers: a profile for the team only (not public on the website).
  { key: 'priya', workingHours: 'Mon–Fri, 9:00–17:00 GMT', phone: '+44 20 7946 0321' },
  { key: 'henrik', workingHours: 'Mon–Fri, 8:00–16:00 CET' },
]

/**
 * The profiles of the team and the link from each author document to its person. Every profile is written as the
 * person (the activity log says "Updated their profile"); the author documents are edited and published by the owner.
 * Writers' profiles are public on the Demo site's websites (the author pages of examples/next-site read them).
 */
export async function seedTeamProfiles(app: App, { ctx, byKey, faces }: { ctx: Ctx; byKey: Record<string, User>; faces: Record<string, Uint8Array> }) {
  const svc = profiles(app)
  const project = app.project(ctx.project.id)
  if (!svc.enabled(project.id)) return
  const authors = new Map(DEMO_AUTHORS.map((a) => [a.id, a]))
  for (const p of DEMO_PROFILES) {
    const user = byKey[p.key]
    if (!user) continue
    const actor = { kind: 'user' as const, user }
    const author = p.author ? authors.get(p.author) : undefined
    const fields = Object.fromEntries(Object.entries({ tagline: p.tagline, expertise: p.expertise, workingHours: p.workingHours, emergencyContact: p.emergencyContact }).filter(([, v]) => v !== undefined))
    svc.update(user, {
      ...(author ? { title: author.role, bio: author.bio.en } : {}), ...(p.pronouns ? { pronouns: p.pronouns } : {}), ...(p.links ? { links: p.links } : {}), ...(p.phone ? { phone: p.phone } : {}),
      ...(Object.keys(fields).length ? { fields } : {}), ...(author ? { public: true } : {}),
    }, { actor, allow: { account: true, project: true }, project })
    if (author && faces[author.face]) await svc.setAvatar(user, faces[author.face], actor)
    if (author) {
      app.content.actions(ctx, [
        { actionType: 'edit', id: author.id, patch: { set: { profile: { _type: 'userRef', id: user.id } } } },
        { actionType: 'publish', id: author.id },
      ])
    }
  }
}
