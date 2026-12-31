// TES-861: the role matrix. What each person of the demo sees and may do, written down once as data: the unit test
// (test/role-matrix.test.ts) checks it over HTTP and MCP with each person's session, agent token or OAuth grant, and
// the e2e spec (e2e/tests/role-matrix.spec.ts) signs in as each person and checks the Studio's navigation against it.
// docs/guides/access-control.md#who-sees-whom describes the same facts for people.
//
// Plain data, no imports: the e2e package reads this file too. The people are the demo seed's (src/cli/seed/people.ts,
// src/cli/seed/connections.ts, src/cli/seed.ts); every login uses the password "demo".

export type ProjectKey = 'demo' | 'acme'
export type OrgKey = 'demo' | 'acme'
export type OrgRole = 'administrator' | 'developer' | 'member'

/** Every permission a project can grant, except `ai:use` (no role carries it: each project decides, see `ai` below). */
export const ALL_PERMISSIONS = [
  'activity:read', 'admin', 'analytics:read', 'assets:write', 'automations:read', 'automations:run', 'automations:write', 'content:create',
  'content:private-fields', 'content:publish', 'content:read', 'content:write', 'dictionary:register', 'discussions:read', 'discussions:write',
  'email:manage', 'email:read', 'files:manage', 'firewall:write', 'mcp:manage', 'preview:share', 'schema:write',
] as const
export type Perm = (typeof ALL_PERMISSIONS)[number]

/**
 * The permissions of the built-in roles and of the demo's two custom roles, as GET /v1/projects/:pid answers them
 * (with what they imply: publish implies dictionary:register, every content permission implies content:read).
 */
export const GRANTS: Record<string, readonly Perm[]> = {
  owner: ALL_PERMISSIONS,
  admin: ALL_PERMISSIONS,
  developer: ALL_PERMISSIONS.filter((p) => !['admin', 'activity:read', 'content:create', 'files:manage', 'mcp:manage'].includes(p)),
  editor: ['assets:write', 'automations:read', 'automations:run', 'content:private-fields', 'content:publish', 'content:read', 'content:write', 'dictionary:register', 'discussions:read', 'discussions:write', 'preview:share'],
  contributor: ['assets:write', 'content:private-fields', 'content:read', 'content:write', 'discussions:read', 'discussions:write'],
  viewer: ['content:read', 'discussions:read'],
  /** The Demo site's own role: German drafts of posts, pages and guide pages, production only. */
  Translator: ['assets:write', 'content:read', 'content:write', 'discussions:read', 'discussions:write'],
  /** The Demo organization's role, offered in all its projects: edits and publishes pages. */
  'Client editor': ['assets:write', 'content:publish', 'content:read', 'content:write', 'dictionary:register'],
}

/** A person's place in one project. */
export interface Place {
  /** The built-in role the project names (a custom role's member has the base role `viewer`). */
  role: string
  /** The custom role, when the person has one: its permissions are GRANTS[custom]. */
  custom?: string
  /** Set when the access comes from the organization role (administrators are admin of every project). */
  organizationRole?: OrgRole
  /** The datasets the role reaches (null: all). */
  datasets?: string[] | null
  /** The document types the role reads (null: all). */
  readTypes?: string[] | null
}

export interface Person {
  key: string
  email: string
  name: string
  /** One line: who this person is in the demo. */
  is: string
  /** `disabled`: still a member, cannot sign in. `invited`: an invitation nobody accepted, no account. */
  account: 'active' | 'disabled' | 'invited'
  instanceAdmin?: boolean
  /** Organization roles beyond the plain membership a project gives. */
  organizations: Partial<Record<OrgKey, OrgRole>>
  /** The projects the person opens; any other project answers 404. */
  projects: Partial<Record<ProjectKey, Place>>
  /** What the person learns about others (Studio sessions). */
  sees: {
    /** The emails of the Demo site's members (lists, the member page, pickers, mentions). TES-865: admins and who may publish; the project setting members.showEmails (off in the demo) shows them to everyone. */
    memberEmails: boolean
    /** Account details of members: status, last sign-in, two-factor, instance admin. */
    memberAccounts: boolean
    /** The organizations whose member list the person opens, and how much of it. */
    orgMembers: Partial<Record<OrgKey, 'all' | 'shared-projects'>>
    /** Form submissions of the Demo site (private types: the form types must be readable, and TES-865 content:private-fields). */
    submissions: boolean
    /** The values of private fields (the Internal tab of a client project). */
    privateFields: boolean
    /** The private type `handbook` of the Demo site. */
    handbook: boolean
  }
  /** Whom the person may mention in a post of the Demo site (`null`: may not mention; needs content:write). */
  mentions: 'readers' | null
  /** Project sidebar tools of the Demo site (rows and More). Only for people who sign in to it. */
  nav?: readonly string[]
  /** Server admin in the account menu. */
  serverAdmin: boolean
}

/** The Demo site's sidebar tools by permission (the Demo site has forms, a preview, two languages and every module on). */
const NAV_READ = ['dashboard', 'content', 'media', 'craft', 'releases', 'calendar', 'relations', 'presentation', 'translations', 'trash', 'notes', 'inbox', 'query']
const NAV_ALL = [...NAV_READ, 'submissions', 'discussions', 'automations', 'analytics', 'activity', 'email', 'schema']
const without = (list: readonly string[], ...out: string[]) => list.filter((x) => !out.includes(x))

const everything = { memberEmails: true, memberAccounts: true, submissions: true, privateFields: true, handbook: true }
const member = { memberEmails: false, memberAccounts: false, submissions: true, privateFields: true, handbook: true }
/** TES-865: who may publish (editors, developers, the Client editor) sees the members' emails too. */
const publisher = { ...member, memberEmails: true }

export const PEOPLE: readonly Person[] = [
  { key: 'demo', email: 'demo@example.com', name: 'Demo Admin', is: 'Instance admin: every project and organization, Server admin', account: 'active', instanceAdmin: true,
    organizations: { demo: 'administrator' }, projects: { demo: { role: 'owner' }, acme: { role: 'owner' } },
    sees: { ...everything, orgMembers: { demo: 'all', acme: 'all' } }, mentions: 'readers', nav: NAV_ALL, serverAdmin: true },
  { key: 'henrik', email: 'henrik@example.com', name: 'Henrik Lindqvist', is: 'Owner of the Demo site and administrator of the Demo organization', account: 'active',
    organizations: { demo: 'administrator' }, projects: { demo: { role: 'owner' } },
    sees: { ...everything, orgMembers: { demo: 'all' } }, mentions: 'readers', nav: NAV_ALL, serverAdmin: false },
  { key: 'priya', email: 'priya@example.com', name: 'Priya Raman', is: 'Admin of the Demo site: members, tokens, webhooks and settings', account: 'active',
    organizations: {}, projects: { demo: { role: 'admin' } },
    sees: { ...everything, orgMembers: { demo: 'shared-projects' } }, mentions: 'readers', nav: NAV_ALL, serverAdmin: false },
  { key: 'sam', email: 'sam@example.com', name: 'Sam Okafor', is: 'Developer of the Demo site and of the Demo organization', account: 'active',
    organizations: { demo: 'developer' }, projects: { demo: { role: 'developer' } },
    sees: { ...publisher, orgMembers: { demo: 'shared-projects' } }, mentions: 'readers', nav: without(NAV_ALL, 'activity'), serverAdmin: false },
  { key: 'mira', email: 'mira@example.com', name: 'Mira Novak', is: 'Editor: writes, reviews and publishes', account: 'active',
    organizations: {}, projects: { demo: { role: 'editor' } },
    sees: { ...publisher, orgMembers: { demo: 'shared-projects' } }, mentions: 'readers', nav: without(NAV_ALL, 'analytics', 'activity', 'email', 'schema'), serverAdmin: false },
  { key: 'leo', email: 'leo@example.com', name: 'Leo Park', is: 'Contributor in the Demo site only: drafts, never publishes', account: 'active',
    organizations: {}, projects: { demo: { role: 'contributor' } },
    sees: { ...member, orgMembers: { demo: 'shared-projects' } }, mentions: 'readers', nav: without(NAV_ALL, 'automations', 'analytics', 'activity', 'email', 'schema'), serverAdmin: false },
  { key: 'ines', email: 'ines@example.com', name: 'Inês Costa', is: 'Viewer: reads, changes nothing', account: 'active',
    organizations: {}, projects: { demo: { role: 'viewer' } },
    // TES-865 (the owner's decision, 2026-12-19): viewers and contributors see the members' names, not their emails, and a
    // viewer reads no form submissions (visitors' personal data: no content:private-fields).
    sees: { ...member, submissions: false, privateFields: false, orgMembers: { demo: 'shared-projects' } }, mentions: null, nav: without(NAV_ALL, 'submissions', 'automations', 'analytics', 'activity', 'email', 'schema'), serverAdmin: false },
  { key: 'lena', email: 'lena@example.com', name: 'Lena Brandt', is: 'The custom project role Translator: German drafts in production', account: 'active',
    organizations: {}, projects: { demo: { role: 'viewer', custom: 'Translator', datasets: ['production'], readTypes: ['post', 'page', 'guide', 'author', 'category', 'topic', 'country'] } },
    sees: { ...member, submissions: false, privateFields: false, handbook: false, orgMembers: { demo: 'shared-projects' } }, mentions: 'readers',
    nav: without(NAV_ALL, 'submissions', 'automations', 'analytics', 'activity', 'email', 'schema'), serverAdmin: false },
  { key: 'nora', email: 'nora@example.com', name: 'Nora Fischer', is: 'The organization role Client editor: edits and publishes pages, nothing else', account: 'active',
    organizations: {}, projects: { demo: { role: 'viewer', custom: 'Client editor', readTypes: ['page', 'author', 'category'] } },
    // She cannot read posts, so she mentions nobody in one (in a page she may: the people who read pages).
    sees: { ...publisher, submissions: false, privateFields: false, handbook: false, orgMembers: { demo: 'shared-projects' } }, mentions: null,
    nav: without(NAV_ALL, 'submissions', 'discussions', 'automations', 'analytics', 'activity', 'email', 'schema'), serverAdmin: false },
  { key: 'freya', email: 'freya@example.com', name: 'Freya Nilsson', is: 'In both organizations: editor of the Acme website, contributor in the Demo site', account: 'active',
    organizations: { acme: 'member' }, projects: { demo: { role: 'contributor' }, acme: { role: 'editor' } },
    sees: { ...member, orgMembers: { demo: 'shared-projects', acme: 'shared-projects' } }, mentions: 'readers', nav: without(NAV_ALL, 'automations', 'analytics', 'activity', 'email', 'schema'), serverAdmin: false },
  { key: 'daniel', email: 'daniel@example.com', name: 'Daniel Okonkwo', is: 'Administrator of Acme Agency without a project role: admin of the Acme website through it', account: 'active',
    organizations: { acme: 'administrator' }, projects: { acme: { role: 'admin', organizationRole: 'administrator' } },
    sees: { ...everything, orgMembers: { acme: 'all' } }, mentions: null, serverAdmin: false },
  { key: 'mateo', email: 'mateo@example.com', name: 'Mateo Rossi', is: 'Contributor in the Acme website only', account: 'active',
    organizations: { acme: 'member' }, projects: { acme: { role: 'contributor' } },
    sees: { ...member, orgMembers: { acme: 'shared-projects' } }, mentions: null, serverAdmin: false },
  { key: 'marek', email: 'marek@example.com', name: 'Marek Kowalski', is: 'Disabled contributor: still listed as a member, cannot sign in', account: 'disabled',
    organizations: {}, projects: {}, sees: { ...member, memberEmails: false, orgMembers: {} }, mentions: null, serverAdmin: false },
  { key: 'new-writer', email: 'new.writer@example.com', name: '', is: 'Invited as a contributor, has not accepted: no account', account: 'invited',
    organizations: {}, projects: {}, sees: { ...member, memberEmails: false, orgMembers: {} }, mentions: null, serverAdmin: false },
]

/** The person by key. */
export const person = (key: string): Person => {
  const p = PEOPLE.find((x) => x.key === key)
  if (!p) throw new Error(`No person "${key}" in the role matrix`)
  return p
}
/** The permissions a person holds in a project (empty when the project is out of reach). */
export const permissionsIn = (p: Person, project: ProjectKey): readonly Perm[] => {
  const place = p.projects[project]
  return place ? GRANTS[place.custom ?? place.role] : []
}

/**
 * Who is listed where, for the people the matrix names: members of the Demo site (the people a member sees in its
 * member list), people one may mention in a post of the Demo site (who may read posts, active accounts only), and the
 * Acme Agency people a member of the Acme website sees in the organization (those they share a project with, and TES-865
 * the organization's administrators, by name).
 */
export const LISTED = {
  demoMembers: ['demo', 'henrik', 'priya', 'sam', 'mira', 'leo', 'ines', 'lena', 'nora', 'freya', 'marek'],
  notDemoMembers: ['daniel', 'mateo', 'new-writer'],
  mentionableInPost: ['demo', 'henrik', 'priya', 'sam', 'mira', 'leo', 'ines', 'lena', 'freya'],
  notMentionableInPost: ['nora', 'marek', 'daniel', 'mateo'],
  acmeSharedProject: ['freya', 'mateo'],
  acmeAdministrators: ['daniel'],
}

/**
 * The checks over HTTP, each with the permission it needs in the Demo site (`perm`), or who may do it (`who`). A
 * person without it gets a machine-readable error and a hint: 403 forbidden in the project (or organization) they are
 * in, 404 for one they are outside of, the same answer as for an unknown id (TES-902). `{pid}` is the project, `{oid}`
 * its organization.
 */
export interface Area { id: string; label: string; method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown; perm?: Perm; who?: 'instance-admin' | 'org-administrator' }
export const AREAS: readonly Area[] = [
  { id: 'drafts', label: 'Read drafts and private documents', method: 'GET', path: '/p/{pid}/v1/data/query/production?perspective=raw&query=count(*%5B_id%20in%20path(%22drafts.**%22)%5D)', perm: 'content:read' },
  { id: 'media', label: 'Media library', method: 'GET', path: '/p/{pid}/v1/assets/production', perm: 'content:read' },
  { id: 'draft-write', label: 'Write a draft', method: 'POST', path: '/p/{pid}/v1/data/mutate/production?dryRun=true', body: { mutations: [{ createOrReplace: { _id: 'drafts.role-matrix-page', _type: 'page', title: 'Role matrix' } }] }, perm: 'content:write' },
  { id: 'publish', label: 'Publish', method: 'POST', path: '/p/{pid}/v1/data/actions/production', body: { dryRun: true, actions: [{ actionType: 'sanity.action.document.publish', draftId: 'drafts.role-matrix-page', publishedId: 'role-matrix-page' }] }, perm: 'content:publish' },
  { id: 'trash', label: 'Trash', method: 'GET', path: '/p/{pid}/v1/trash/production', perm: 'content:read' },
  { id: 'releases', label: 'Releases', method: 'GET', path: '/p/{pid}/v1/releases/production', perm: 'content:read' },
  { id: 'notes', label: 'Notes', method: 'GET', path: '/p/{pid}/v1/notes/production', perm: 'content:read' },
  { id: 'members', label: 'Members', method: 'GET', path: '/v1/projects/{pid}/members', perm: 'content:read' },
  { id: 'discussions', label: 'Discussions', method: 'GET', path: '/v1/projects/{pid}/discussions', perm: 'discussions:read' },
  { id: 'automations', label: 'Automations', method: 'GET', path: '/v1/projects/{pid}/automations', perm: 'automations:read' },
  { id: 'analytics', label: 'Analytics', method: 'GET', path: '/v1/projects/{pid}/analytics/overview', perm: 'analytics:read' },
  { id: 'activity', label: 'Activity', method: 'GET', path: '/v1/projects/{pid}/activity?pageSize=1', perm: 'activity:read' },
  { id: 'email-log', label: 'Email log (suppressions)', method: 'GET', path: '/v1/projects/{pid}/email/suppressions', perm: 'email:read' },
  { id: 'invitations', label: 'Invitations', method: 'GET', path: '/v1/projects/{pid}/invitations', perm: 'admin' },
  { id: 'tokens', label: 'API tokens', method: 'GET', path: '/v1/projects/{pid}/tokens', perm: 'admin' },
  { id: 'webhooks', label: 'Webhooks', method: 'GET', path: '/v1/projects/{pid}/hooks', perm: 'admin' },
  { id: 'digests', label: 'Digests', method: 'GET', path: '/v1/projects/{pid}/digests', perm: 'admin' },
  { id: 'notification-rules', label: 'Notification rules', method: 'GET', path: '/v1/projects/{pid}/notification-rules', perm: 'admin' },
  { id: 'retention', label: 'Data retention', method: 'GET', path: '/v1/projects/{pid}/retention', perm: 'admin' },
  { id: 'settings', label: 'Change project settings', method: 'PATCH', path: '/v1/projects/{pid}', body: { name: 'Demo site' }, perm: 'admin' },
  { id: 'org-tokens', label: 'Organization tokens', method: 'GET', path: '/v1/organizations/{oid}/tokens', who: 'org-administrator' },
  { id: 'org-activity', label: 'Organization activity', method: 'GET', path: '/v1/organizations/{oid}/activity?pageSize=1', who: 'org-administrator' },
  { id: 'server-users', label: 'Server admin › Users', method: 'GET', path: '/v1/instance/users', who: 'instance-admin' },
]

/** The agents acting for people (the seed's personal agent tokens and Freya's OAuth grant) and what they may do over MCP. */
export interface Agent {
  key: string
  /** The person it acts for. */
  for: string
  kind: 'personal agent token' | 'OAuth grant'
  /** Tools listed in the Demo site (tools/list with ?project=). */
  tools: { has: readonly string[]; lacks: readonly string[] }
  publish: boolean
  /** The member list over call_api needs admin: agents of other people are refused (403 forbidden). */
  listsMembers: boolean
  /** The Acme website (another organization) answers its queries. */
  reachesAcme: boolean
}
export const AGENTS: readonly Agent[] = [
  { key: 'mira', for: 'mira', kind: 'personal agent token', tools: { has: ['query', 'create_document', 'publish', 'call_api'], lacks: ['upsert_type', 'list_members'] }, publish: true, listsMembers: false, reachesAcme: false },
  { key: 'leo', for: 'leo', kind: 'personal agent token', tools: { has: ['query', 'create_document', 'call_api'], lacks: ['publish', 'upsert_type', 'list_members'] }, publish: false, listsMembers: false, reachesAcme: false },
  { key: 'priya', for: 'priya', kind: 'personal agent token', tools: { has: ['query', 'create_document', 'publish', 'upsert_type', 'call_api'], lacks: [] }, publish: true, listsMembers: true, reachesAcme: false },
  { key: 'freya', for: 'freya', kind: 'OAuth grant', tools: { has: ['query', 'create_document', 'call_api'], lacks: ['publish', 'upsert_type', 'list_members'] }, publish: false, listsMembers: false, reachesAcme: true },
]

/** What every agent is refused, whatever its person's role (docs/reference/permissions.md#agent-boundaries). */
export const STUDIO_ONLY = [
  { label: 'Add a member', method: 'POST', path: '/v1/projects/{pid}/members', body: { email: 'role-matrix@example.com', role: 'viewer' } },
  { label: 'Rename the project', method: 'PATCH', path: '/v1/projects/{pid}', body: { name: 'Demo site' } },
] as const
