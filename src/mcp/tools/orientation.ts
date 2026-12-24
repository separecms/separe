// TES-344: orientation tools that do not belong to one project, in the core toolset (group "context", never held for
// approval): whoami (who is this credential, how did it authenticate, what may it do; the first stop for access
// troubleshooting) and search_docs / read_docs over the documentation that ships with the server (docs/, the same pages
// as the Studio's Help and the separe://docs resources). Docs are public text: no project data, no secrets.
import { seeAsView } from '../../identity/see-as.ts' // TES-493
import { existsSync } from 'node:fs'
import { registerGlobalToolProvider, toolHelpers, ANN, type GlobalTool } from '../registry.ts'
import { SepareError } from '../../lib/errors.ts'
import { describePolicy } from '../policy.ts'
import { roleOf } from '../../auth/permissions.ts'
import { reportedScope } from '../../content/write-scope.ts' // TES-583
import { agents } from '../../agent/index.ts'
import { organizationsOf } from '../../organizations/access.ts'
import { searchDocs, resolveDocPath, headingsOf, docsIndex, readDocPage } from '../../server/routes/docs.ts'
import { VERSION } from '../../version.ts'
import { renderSkillFile, skillDir } from '../../skills/index.ts'
import type { App } from '../../server/context.ts'
import type { McpCredential } from '../credential.ts'

/** How a credential authenticated, in words an agent can repeat to the user. */
export function authMethod(app: App, cred: McpCredential): { method: string; detail: string } {
  if (cred.kind === 'local') return { method: 'local', detail: 'An in-process call inside the server: you act with the access of the person or token that started it.' }
  if (cred.kind === 'organization') return { method: 'organization_token', detail: 'An organization token (tsg_…): every project of one organization.' }
  if (cred.kind === 'instance') return { method: 'instance_token', detail: cred.opsPrincipal?.() ? 'An instance token (tsi_…) with the ops scope: health, metrics, analytics summaries, database statistics, backup status and updates of the whole instance; no content.' : 'An instance token (tsi_…) with the read scope: reads the content of every project in its reach (published and drafts; private types only as granted); never writes.' }
  if (cred.client) {
    const multi = cred.kind === 'personal'
    return { method: 'oauth', detail: `OAuth grant approved by ${cred.user?.email ?? 'a user'} for the client "${cred.client}" (${multi ? 'an account connection: several projects, possibly in several organizations' : 'one project'}). Revoke it under Account › Connections or Project settings › API › Connections.` }
  }
  if (cred.kind === 'personal') return { method: 'personal_token', detail: `A personal agent token (tsu_…) of ${cred.user?.email ?? 'a user'}: acts as that user, narrowed by its own scopes, in the organizations it reaches.` }
  return { method: 'project_token', detail: 'A project API token (tsk_…): one project, the permissions set on the token.' }
}

/**
 * TES-624: where the person finds things in the Studio, so an agent can point them there. With one organization on the
 * server (single-organization mode) the Studio has no organization switcher and no All organizations, and an instance
 * admin finds the organization's settings in Server admin; with several, each organization has its own settings.
 */
function studioPlaces(app: App, instanceAdmin: boolean) {
  const single = app.identity.orgs.count() === 1
  return {
    singleOrganization: single,
    organizationSettings: single && instanceAdmin ? 'Server admin › Organization (/admin/instance/organization)' : 'Organization settings (/admin/organizations/<id>/settings)',
    allOrganizations: single ? null : '/admin/organizations',
    connections: 'Account › Connections (/admin/account/connections); a project\'s Settings › API › Connections',
    account: single ? 'Account opens on Profile (/admin/account/profile)' : 'Account opens on an overview (/admin/account)',
  }
}

const MAX_PROJECTS = 25

/** TES-453: the longest docs page read_docs returns whole (characters); longer pages come back cut, with their headings. */
export const READ_DOCS_MAX = 40_000

registerGlobalToolProvider(({ app, credential: cred }): GlobalTool[] => [
  {
    name: 'whoami', toolset: 'content', title: 'Who am I?', group: 'context', annotations: { title: 'Who am I?', ...ANN.read },
    description: 'The identity behind this connection: the user (or token), how it authenticated (oauth, personal_token, project_token, organization_token, instance_token, local) and with which client, ' +
      'the organizations it reaches (an account connection can span several; each with its status: active, revoked by that organization, or disabled there), the connection\'s default project (?project=), ' +
      'per project your role, effective permissions, datasets and organization, the agent policy, ' +
      'and seeAs (whether one of the user\'s Studio sessions sees Separe as another user right now; agents cannot start that mode). ' +
      'studio says where the person finds things in the Studio: with one organization on the server (singleOrganization) there is no organization switcher and no All organizations, and instance admins find the organization\'s settings in Server admin › Organization. ' +
      'Call it first when a tool answers forbidden, a project is missing or the user asks which account is connected, and report name, email and auth method so the user can check the identity.',
    inputSchema: toolHelpers.obj({}),
    run: () => {
      const projects = cred.projects()
      const auth = authMethod(app, cred)
      const user = cred.user
      const orgPrincipal = cred.organizationPrincipal()
      const organizations = orgPrincipal ? organizationsOf(app, orgPrincipal).map(({ organization: o, role }) => ({ id: o.id, name: o.name, role })) : []
      const org = cred.organizationId ? app.identity.orgs.get(cred.organizationId) : undefined
      // TES-446: an account connection spans organizations: each with the status of its part (and its limits).
      const reach = cred.organizations?.()
      const defaultProject = cred.pinned ? cred.defaultProjectId() : null
      return {
        server: { url: app.config.publicUrl, version: VERSION, singleOrganization: app.identity.orgs.count() === 1 },
        user: user ? { id: user.id, name: user.name || null, email: user.email, instanceAdmin: !!user.isInstanceAdmin } : null,
        credential: { kind: cred.kind, id: cred.id, label: cred.label, client: cred.client },
        auth,
        organization: org ? { id: org.id, name: org.name } : null,
        organizations: reach ? reach.map((o) => ({ id: o.id, name: o.name, role: o.role, status: o.status, projects: o.projects ?? 'all', permissions: o.permissions ?? 'role' }))
          : organizations.length ? organizations : undefined,
        ...(cred.scope ? { scope: cred.scope } : {}),
        defaultProject,
        instanceAdmin: !!cred.instancePrincipal(),
        // TES-493: "See as another user" is for people in the Studio. This connection is never in the mode and cannot
        // start it; the state of the user's Studio sessions is shown so an agent can explain what the person sees.
        seeAs: {
          active: false, canStart: false,
          note: 'Agents and tokens cannot see Separe as another user: a person starts it in the Studio (Server admin › Users, a project\'s Members, an organization\'s members). This connection always acts as itself.',
          ...(user ? { studio: app.identity.seeAs.activeOf(user.id).map((s) => { const v = seeAsView(app, s); return { user: v.user.email, scope: v.scope, readOnly: v.readOnly, expiresAt: v.expiresAt } }) } : {}),
        },
        projects: projects.slice(0, MAX_PROJECTS).map((p) => {
          const a = cred.access(p.id)
          const ua = user ? app.identity.userAccess(p.id, user) : null
          return { id: p.id, name: p.name, organizationId: p.organizationId, role: ua?.customRole?.name ?? ua?.role ?? (a ? roleOf(a) : null), permissions: a ? [...a.perms] : [], datasets: a?.datasets ?? null,
            ...(a?.writeScopes.length ? { writeScopes: reportedScope(app.content, p, a).writeScopes } : {}), // TES-583: the documents and fields it may change
            ...(p.id === defaultProject ? { default: true } : {}), ...(p.archivedAt ? { archived: true } : {}) }
        }),
        ...(projects.length > MAX_PROJECTS ? { moreProjects: projects.length - MAX_PROJECTS, hint: 'list_projects lists every project' } : {}),
        studio: studioPlaces(app, !!user?.isInstanceAdmin),
        policy: describePolicy(cred.policy),
        pendingApprovals: projects.length === 1 ? agents(app).credentials.pendingCount(projects[0].id) : undefined,
        troubleshooting: [
          'A tool answers forbidden: compare its permission (docs: reference/permissions.md) with the permissions above; the user can widen the grant or the token, an admin can change your role.',
          'A project is missing: the credential is limited to some organizations or projects, or an organization revoked it or turned off personal agent access (organizations[].status); reconnect and choose it on the consent screen, or ask for a token of that project.',
          'Limited to some projects of an organization (organizations[].projects is a list): its reads (get_organization, members, list_activity scope organization) show those projects only, and organization-wide settings and changes answer 403 limited_to_projects.',
          'Every project tool needs "project" unless the connection has a default project (…/mcp?project=<id>); never change a project the user did not ask about.',
          'Expired or revoked: reconnect (OAuth) or ask for a new token; disabled users lose every credential at once.',
        ],
      }
    },
  },
  {
    name: 'search_docs', toolset: 'content', title: 'Search the Separe docs', group: 'context', annotations: { title: 'Search the Separe docs', ...ANN.read },
    description: 'Ranked full-text search over the Separe documentation of this server version (guides, reference, framework and self-hosting pages; the Studio\'s Help shows the same pages). ' +
      'Returns sections with path, heading, anchor and a snippet, and total; read one with read_docs { path, anchor }. Use it before guessing how a feature, route, field type, CLI command or setting works.',
    inputSchema: toolHelpers.obj({
      q: { type: 'string', description: 'Words to find, e.g. "schema deploy breaking", "signed urls private dataset"' },
      page: { type: 'integer', minimum: 1 },
      pageSize: { type: 'integer', minimum: 1, maximum: 25, description: 'Default 8' },
    }, ['q']),
    run: (a) => {
      const q = typeof a.q === 'string' ? a.q.trim().slice(0, 200) : ''
      if (!q) throw new SepareError(400, 'bad_request', 'q is required', { hint: 'Pass a few words, e.g. { "q": "schema deploy" }' })
      // TES-715 (CON-3): page and pageSize, as every list; the sections are ranked once and cut.
      const pageSize = Math.min(Math.max(Math.trunc(Number(a.pageSize)) || 8, 1), 25)
      const page = Math.max(Math.trunc(Number(a.page)) || 1, 1)
      const all = searchDocs(q, Number.MAX_SAFE_INTEGER)
      const results = all.slice((page - 1) * pageSize, page * pageSize).map(({ path, title, heading, anchor, snippet }) => ({ path, title, heading: heading || null, anchor: anchor || null, snippet, uri: `separe://docs/${path}${anchor ? `#${anchor}` : ''}` }))
      return { version: VERSION, q, results, page, pageSize, total: all.length, pages: Math.max(1, Math.ceil(all.length / pageSize)), ...(all.length ? {} : { hint: 'No section matches every word: try fewer or different words, or read_docs { path: "README.md" } for the index.' }) }
    },
  },
  {
    name: 'read_docs', toolset: 'content', title: 'Read a Separe docs page', group: 'context', annotations: { title: 'Read a Separe docs page', ...ANN.read },
    description: 'One page of the Separe documentation as Markdown, by its path relative to docs/ ("guides/content-modeling.md"; "README.md" is the index). ' +
      'anchor returns only that section (from search_docs). A page over 40,000 characters comes back cut before a heading (truncated: true, with every heading and its anchor): read the rest section by section. updated: when the page last changed. Links inside a page are relative to it. ' +
      'path also takes the links of MCP resources: separe://docs/<path>, separe://skill/<name>, separe://skill/<name>/references/<topic>.md (Agent Skills).',
    inputSchema: toolHelpers.obj({
      path: { type: 'string', description: 'Page path relative to docs/, e.g. "getting-started/ai-coding-agents.md", or a separe:// link' },
      anchor: { type: 'string', description: 'A heading anchor from search_docs: return only that section' },
    }, ['path']),
    run: (a) => {
      // TES-1000: a skill's file, for the assistant's Craft screen and for clients that cannot read MCP resources.
      const skill = typeof a.path === 'string' ? /^separe:\/\/skill\/([a-z0-9-]+)(?:\/([^#]+))?(?:#.*)?$/.exec(a.path.trim()) : null
      if (skill) {
        const file = skill[2] ?? 'SKILL.md'
        const markdown = renderSkillFile(skill[1], file, skillDir(skill[1], app.plugins.skillSources()), { served: true })
        return { uri: `separe://skill/${skill[1]}${skill[2] ? `/${file}` : ''}`, title: headingsOf(markdown).find((h) => h.depth === 1)?.text ?? skill[1], version: VERSION, markdown }
      }
      const raw = typeof a.path === 'string' ? a.path.trim().replace(/^separe:\/\/docs\//, '').replace(/^\/+/, '').replace(/^docs\//, '').split('#') : ['']
      const anchor = typeof a.anchor === 'string' && a.anchor ? a.anchor.replace(/^#/, '') : raw[1]
      const r = resolveDocPath(raw[0] || 'README.md')
      if (!r || !existsSync(r.file)) {
        const pages = docsIndex().flatMap((s) => s.pages.map((p) => p.path))
        const near = pages.filter((p) => p.includes((raw[0] ?? '').split('/').pop()?.replace(/\.md$/, '') ?? '')).slice(0, 5)
        throw new SepareError(404, 'not_found', `No documentation page "${raw[0]}"`, { details: near.length ? { didYouMean: near } : undefined, hint: 'search_docs finds pages; read_docs { path: "README.md" } is the index' })
      }
      const { updated, body: markdown } = readDocPage(r.file)!
      const headings = headingsOf(markdown)
      const title = headings.find((h) => h.depth === 1)?.text ?? r.path
      const toc = headings.filter((h) => h.depth <= 3).map((h) => ({ depth: h.depth, text: h.text, anchor: h.anchor }))
      // TES-453: the longest pages (the HTTP API, the MCP tools, the Studio) are bigger than clients accept in one tool
      // result (Claude Code refused the Studio guide): return the start, cut before a heading, and the sections to ask for.
      if (!anchor && markdown.length > READ_DOCS_MAX) {
        const cut = markdown.lastIndexOf('\n## ', READ_DOCS_MAX)
        return { path: r.path, title, updated, version: VERSION, ...(r.redirectedFrom ? { redirectedFrom: r.redirectedFrom } : {}), markdown: markdown.slice(0, cut > 0 ? cut : READ_DOCS_MAX), truncated: true, chars: markdown.length, headings: toc,
          hint: 'This page is long: only its start is here. Read one section with read_docs { path, anchor } (headings lists the anchors), or search_docs for the part you need.' }
      }
      const moved = r.redirectedFrom ? { redirectedFrom: r.redirectedFrom } : {} // TES-721: the page moved (docs/redirects.json)
      if (!anchor) return { path: r.path, title, updated, version: VERSION, markdown, headings: toc, ...moved }
      const i = headings.findIndex((h) => h.anchor === anchor)
      if (i < 0) throw new SepareError(404, 'not_found', `No heading #${anchor} in ${r.path}`, { details: { anchors: headings.filter((h) => h.depth <= 3).map((h) => h.anchor).slice(0, 40) }, hint: 'Pass one of the listed anchors, or leave anchor out for the whole page' })
      return { path: r.path, title, anchor, updated, version: VERSION, markdown: sectionOf(markdown, headings[i].depth, i), ...moved }
    },
  },
])

/** The text of heading number `index` (outside code fences) up to the next heading of the same or a higher level. */
function sectionOf(md: string, depth: number, index: number): string {
  const lines = md.split('\n')
  let fence = false, seen = -1, start = -1
  for (let n = 0; n < lines.length; n++) {
    if (/^\s*(```|~~~)/.test(lines[n])) fence = !fence
    if (fence) continue
    const h = /^(#{1,6})\s+/.exec(lines[n])
    if (!h) continue
    seen++
    if (seen === index) { start = n; continue }
    if (start >= 0 && h[1].length <= depth) return lines.slice(start, n).join('\n').trimEnd() + '\n'
  }
  return start >= 0 ? lines.slice(start).join('\n').trimEnd() + '\n' : md
}
