// WS-O (TES-200, TES-201): tools that do not belong to one project: where can this credential act (list_projects),
// and instance administration for instance admins' personal credentials:
// create projects, plugin details, a provider's models, user roles and sign-ins. TES-712: the instance routes without
// added logic (users, invitations, plugin install, …) are call_api on /v1/instance/… (describe_api describes them).
import { registerGlobalToolProvider, toolHelpers, ANN, type GlobalTool } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { describePolicy } from '../policy.ts'
import { agents } from '../../agent/index.ts'
import { SepareError } from '../../lib/errors.ts'
import { inDatasetScope } from '../../auth/permissions.ts'
import { str, int, bool } from './_api.ts'
import { NEXT_STEPS } from '../../setup/project.ts'
import { pluginCatalog } from '../../plugins/catalog.ts' // 0.18 (TES-323)
import { organizationRef } from '../../server/routes/organizations.ts' // 0.18 (WS-O1)
import { canCreateIn } from './organizations.ts' // 0.18 (WS-O1)

const noInstance = () => new SepareError(403, 'forbidden', 'Instance tools need a personal agent token of an instance admin (with admin permission and no organization scope)', { details: { required: 'instance:admin' }, hint: 'Create one under Account → Connections, or ask an instance admin' })
const noOrganization = () => new SepareError(403, 'forbidden', 'Creating projects needs an organization token, or a personal agent token of an organization administrator or developer', { details: { required: 'organization:developer' }, hint: 'Create an organization token under Organization settings › Tokens, or a personal agent token under Account → Connections' })

registerGlobalToolProvider(({ app, credential: cred, catalog }): GlobalTool[] => {
  const list: GlobalTool[] = [
    {
      name: 'list_projects', toolset: 'content', title: 'List my projects', group: 'context', annotations: { title: 'List my projects', ...ANN.read },
      description: 'Projects this agent credential can act in, with your role, effective permissions and the datasets you may use in each (a credential can be limited to different datasets per project). ' +
        'Archived projects (read-only) are hidden unless archived is "include" or "only". Pass the id as "project" to other tools.',
      inputSchema: toolHelpers.obj({ archived: str('exclude (default): active projects; include: all; only: archived projects', { enum: ['exclude', 'include', 'only'] }) }),
      run: (a) => {
        const projects = cred.projects()
        const mode = a.archived ?? 'exclude'
        const shown = projects.filter((p) => mode === 'include' || (mode === 'only') === !!p.archivedAt)
        return {
          credential: { kind: cred.kind, label: cred.label, user: cred.user?.email ?? null, client: cred.client, policy: describePolicy(cred.policy) },
          projects: shown.map((p) => {
            const acc = cred.access(p.id)
            const ua = cred.user ? app.identity.userAccess(p.id, cred.user) : null
            return {
              id: p.id, name: p.name, default: p.id === cred.defaultProjectId(), role: ua?.customRole?.name ?? ua?.role ?? null, permissions: acc ? [...acc.perms] : [],
              organization: organizationRef(app, p.organizationId), // 0.18 (WS-O1)
              datasets: app.admin.datasets(p.id).filter((d) => inDatasetScope(acc, d.name)).map((d) => d.name),
              ...(p.archivedAt ? { archived: true, archivedAt: p.archivedAt } : {}), // WS-G (TES-209)
            }
          }),
          ...(mode === 'exclude' && projects.length > shown.length ? { archivedHidden: projects.length - shown.length } : {}),
          canCreateProjects: canCreateIn(app, cred).length > 0, // 0.18 (WS-O1): organizations where the credential may create projects
        }
      },
    },
    {
      // 0.18 (TES-323): group plugins.config; TES-713: the toolset "instance".
      name: 'list_plugin_catalog', toolset: 'instance', title: 'Plugin catalog', group: 'plugins.config', annotations: { title: 'Plugin catalog', ...ANN.read },
      description: 'Every plugin installed on this server (and built-ins it does not load). A whole entry: the manifest (title, description, category, author, version), permissions, network hosts, ' +
        'extension points, MCP tools and skills, whether it is on for the instance and why, load errors, and with an instance admin\'s credential the projects where it is on. ' +
        'Bundled plugins that are not installed have origin "bundled" and install.installable (call_api POST /v1/instance/plugins/<name>/install, no restart). changelog: true when it ships one (call_api GET /v1/plugins/:name/changelog). ' +
        'Turn plugins on or off with update_settings section "plugins" ({ "<plugin>": true | false }; scope "project", "organization" or "instance"); get_plugin has the details of one. ' +
        'Without name each plugin comes as a summary (name, title, version, category, origin, status, its instance state, install, tool and project counts); name or detail: true returns the whole entries.',
      inputSchema: toolHelpers.obj({ name: str('Only this plugin (its whole entry)'), detail: bool('Every plugin\'s whole entry (manifest, tools, extension points, settings, projects)') }),
      run: (a) => {
        const r = pluginCatalog(app, { withProjects: !!cred.instancePrincipal() })
        const plugins = a.name ? r.plugins.filter((p) => p.name === a.name) : r.plugins
        if (a.name && !plugins.length) throw new SepareError(404, 'not_found', `No plugin "${a.name}" is installed`, { hint: `Installed: ${r.plugins.map((p) => p.name).join(', ') || '(none)'}` })
        // 0.31 (TES-356): the icon's data URL is for the Studio; agents get the declared icon (a lucide name or "./icon.svg").
        if (a.name || a.detail === true) return { ...r, plugins: plugins.map(({ iconUrl: _drop, ...p }) => p) }
        // 0.121: the whole catalog was about 33,000 characters on the demo: a summary per plugin by default.
        return { ...r, plugins: plugins.map((p) => {
          const x = p as unknown as Record<string, unknown> & { tools?: unknown[]; projects?: unknown[] }
          return { name: p.name, title: x.title, version: x.version, category: x.category, origin: x.origin, status: x.status, instance: x.instance, install: x.install, health: x.health,
            tools: Array.isArray(x.tools) ? x.tools.length : 0, ...(Array.isArray(x.projects) ? { projects: x.projects.length } : {}), changelog: x.changelog, ...(Array.isArray(x.warnings) && x.warnings.length ? { warnings: x.warnings } : {}) }
        }), hint: 'list_plugin_catalog { name } or get_plugin { name } for one plugin; detail: true for every whole entry' }
      },
    },
  ]
  // 0.18 (WS-O1): create_project needs an organization where the credential is administrator or developer (organization
  // tokens, personal tokens of organization administrators and developers, the superadmin); it is no longer instance-only.
  const creatable = canCreateIn(app, cred)
  if (creatable.length || catalog) {
    list.push({
      name: 'create_project', toolset: 'organizations', title: 'Create project', group: 'organizations', perm: 'admin', annotations: { title: 'Create project', ...ANN.write },
      description: 'Create a new, empty project in an organization: a name and, optionally, the name of its first dataset (default "production", public). ' +
        `organizationId names the organization (needed when you can create projects in several; list_organizations lists them${creatable.length ? `; you can create in: ${creatable.map((o) => `${o.name} (${o.id})`).join(', ')}` : ''}). The organization's project quota applies (409 quota_exceeded). ` +
        'Then build it for the website: read the site\'s code (or ask the person), model the content in its separe.config.ts and run `separe schema deploy` (or, for a live schema, upsert_type; get_schema format "field-types" lists the field types), ' +
        'add its forms with create_form, set the preview URL and languages with update_settings, and allow its origin, add datasets and invite the team with call_api (describe_api lists the routes). ' +
        'Needs an organization token, or a personal agent token (with admin permission) of an organization administrator or developer. The new project is added to this credential\'s projects; call tools/list again afterwards to load its project tools (this server does not push tools/list_changed).',
      inputSchema: toolHelpers.obj({ name: str('Project name'), dataset: str('Name of the first dataset (default "production"; lowercase letters, digits, - and _)'),
        organizationId: str('Organization id (list_organizations); default: the only organization you can create projects in') }, ['name']),
      run: async (a) => {
        const p = cred.organizationPrincipal() ?? cred.instancePrincipal()
        if (!p) throw noOrganization()
        const body = Object.fromEntries(Object.entries(a).filter(([k, v]) => !k.startsWith('_') && v !== undefined))
        // A credential that can create in exactly one organization needs no organizationId (even if it belongs to several).
        if (body.organizationId === undefined && creatable.length === 1) body.organizationId = creatable[0].id
        // Every argument goes to the route, so a removed input (site, starter, forms, …) gets its 400 with a hint.
        const r = await callApi(app, p, { method: 'POST', path: '/v1/projects', body })
        if (cred.kind === 'personal') agents(app).credentials.addProject(cred.id, r.project.id, r.project.organizationId) // TES-446
        // TES-698: /mcp is stateless HTTP without a stream to the client, so it cannot send notifications/tools/list_changed.
        // 0.121: a connection that started without a project keeps its first instructions ("no project yet"); the
        // project tools answer by name at once, and get_project_context is the start the instructions would have named.
        const pr = r.project
        return { project: { id: pr.id, name: pr.name, organizationId: pr.organizationId, defaultDataset: pr.settings?.defaultDataset ?? null, schemaOwner: pr.settings?.schemaOwner ?? null },
          hint: `Call get_project_context { "project": "${pr.id}" } next: it replaces the "no project yet" instructions this connection may have started with. Project tools work by name at once; call tools/list again (or reconnect if your client keeps its first list) to see them, as this server does not push tools/list_changed. Pass "project": "${pr.id}" to project tools when you reach several. Next: ${NEXT_STEPS.join('; ')}.` }
      },
    })
  }
  const ip = cred.instancePrincipal()
  if (!ip && !catalog) return list
  const as = () => { const p = cred.instancePrincipal(); if (!p) throw noInstance(); return p }
  list.push(
    // 0.21 (WS-W): Server admin › Modules & plugins › <plugin>: details (install, uninstall and the check: call_api on
    // /v1/instance/plugins/<name>/…). TES-637: its instance options are its instance settings pages (update_plugin_settings).
    {
      name: 'get_plugin', toolset: 'instance', title: 'Plugin details', group: 'plugins.config', perm: 'admin', annotations: { title: 'Plugin details', ...ANN.read },
      description: 'Everything Server admin › Modules & plugins › <plugin> shows (instance admins only): the catalog entry (origin: builtin, config, admin or bundled; install.installable / uninstallable; tools with titles; permissions; hosts with their purposes; llm requirement), ' +
        'its README as Markdown, its changelog (changelog.entries: version, date and Markdown, newest first; the version in plugin.version), the options schema, the instance options (which secrets are set, never their values; keys separe.config sets; keys projects cannot override), the server LLM status when it needs one, where it is on, health and recent errors. ' +
        'plugin.settings lists its settings pages (scope instance: Server admin › Plugin settings; scope project: each project\'s Settings); read and change a page with get_plugin_settings and update_plugin_settings { scope, plugin, section }.',
      inputSchema: toolHelpers.obj({ name: str('Plugin name (list_plugin_catalog lists them)'), detail: bool('Also the README, every changelog entry and the whole options schema') }, ['name']),
      run: async (a) => {
        const r = await callApi<Record<string, any>>(app, as(), { method: 'GET', path: `/v1/instance/plugins/${encodeURIComponent(a.name)}` })
        const { iconUrl: _i, ...plugin } = (r.plugin ?? {}) as Record<string, unknown>
        if (a.detail === true) return { ...r, plugin }
        // 0.121: about 48,000 characters for one plugin (README, changelog, options schema): those on request.
        const entries = Array.isArray(r.changelog?.entries) ? r.changelog.entries : []
        const props = r.optionsSchema?.properties && typeof r.optionsSchema.properties === 'object' ? Object.keys(r.optionsSchema.properties) : null
        return { ...r, plugin, readme: typeof r.readme === 'string' ? { chars: r.readme.length } : r.readme ?? null,
          changelog: r.changelog ? { ...r.changelog, entries: entries.slice(0, 1), more: Math.max(entries.length - 1, 0) } : null,
          optionsSchema: props ? { keys: props } : r.optionsSchema ?? null, hint: 'detail: true adds the README, every changelog entry and the whole options schema' }
      },
    },
    {
      name: 'list_ai_models', toolset: 'instance', title: 'List a provider\'s models', group: 'instance', module: 'ai', perm: 'admin', annotations: { title: 'List a provider\'s models', ...ANN.read, openWorldHint: true },
      sensitiveArgs: ['secrets'],
      description: 'The models an LLM provider offers, to pick model ids for the "ai" settings sections (update_settings; instance admins only). It costs nothing and proves the key works. ' +
        'provider: the id of a saved provider (get_settings { scope: "instance", section: "ai" }), or a provider not saved yet: { kind, baseUrl?, referer?, title?, headers? } with secrets { apiKey, headers }. ' +
        'Each model has id, name, vision (OpenRouter and Anthropic say whether it accepts images; null = unknown), priceInput/priceOutput (USD per million tokens, OpenRouter) and contextLength. q filters by id or name. ' +
        '422 llm_models_unavailable when the provider refuses the key or offers no list (some custom endpoints: type the model id by hand).',
      inputSchema: toolHelpers.obj({
        provider: { description: 'A saved provider id, or { kind, baseUrl, referer, title, headers }', anyOf: [{ type: 'string' }, { type: 'object', required: ['kind'], properties: {
          id: { type: 'string' }, kind: { type: 'string', enum: ['anthropic', 'openai', 'openrouter', 'openai-compatible'] }, baseUrl: { type: 'string' }, referer: { type: 'string' }, title: { type: 'string' }, headers: { type: 'array', items: { type: 'string' } } } }] },
        secrets: { type: 'object', description: 'For a provider not saved yet: { apiKey, headers: { <name>: <value> } } (kept out of the audit log)', properties: { apiKey: { type: 'string' }, headers: { type: 'object', additionalProperties: { type: 'string' } } } },
        q: str('Only models whose id or name contains this'), vision: bool('Only models that accept images'),
        page: int('Page to return, from 1 (default 1)', { minimum: 1 }), pageSize: int('Models per page (default 50, max 500)', { minimum: 1, maximum: 500 }),
      }, ['provider']),
      run: async (a) => {
        const r = await callApi(app, as(), { method: 'POST', path: '/v1/instance/ai/models', body: { provider: a.provider, ...(a.secrets ? { secrets: a.secrets } : {}) } })
        const q = typeof a.q === 'string' ? a.q.toLowerCase() : ''
        const models = (r.models as { id: string; name: string | null; vision: boolean | null }[]).filter((m) => (!q || m.id.toLowerCase().includes(q) || (m.name ?? '').toLowerCase().includes(q)) && (!a.vision || m.vision === true))
        // TES-715 (CON-3): page and pageSize, as every list (total: the models that match q and vision).
        const pageSize = Math.min(Math.max(Math.trunc(Number(a.pageSize)) || 50, 1), 500)
        const page = Math.max(Math.trunc(Number(a.page)) || 1, 1)
        return { ...r, models: models.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: models.length, pages: Math.max(1, Math.ceil(models.length / pageSize)) }
      },
    },
    {
      // TES-517: one tool with scope (was set_user_project_role, set_user_organization_role, remove_user_from_project
      // and remove_user_from_organization); role: null removes the membership.
      name: 'set_user_role', toolset: 'instance', title: 'Set or remove a user\'s role', group: 'instance', perm: 'admin', confirmFor: (a) => a.role === null && !a.roleId,
      annotations: { title: 'Set or remove a user\'s role', ...ANN.destructive },
      description: 'A user\'s membership of one project or one organization (instance admins only). scope "project" with projectId: role (owner, admin, developer, editor, contributor, viewer) or roleId ' +
        '(a custom role of that project; list_roles lists them) adds the user to the project or changes their role there; a project keeps at least one owner (400 with a hint); giving owner or admin is for people only (403 human_required). ' +
        'scope "organization" with organizationId: role member or developer adds the user to the organization or changes their role; granting or removing administrator is for people only (403 human_required). ' +
        'A user who has not set a password yet (invited) gets an invitation instead (the answer has invitation, member null). ' +
        'role: null removes the membership (confirm: true; the account stays): from a project, or from an organization together with the memberships of its projects. The last owner and the last administrator cannot be removed (409 sole_owner for an organization member who is a project\'s only owner); removing a project owner from an organization is for people only (403 human_required).',
      inputSchema: toolHelpers.obj({ id: str('User id (call_api GET /v1/instance/users)'), scope: str('project or organization', { enum: ['project', 'organization'] }), projectId: str('Project id (scope project; list_projects)'), organizationId: str('Organization id (scope organization; list_organizations)'),
        role: { type: ['string', 'null'], enum: ['owner', 'admin', 'developer', 'editor', 'contributor', 'viewer', 'administrator', 'member', null], description: 'Project: owner, admin, developer, editor, contributor or viewer. Organization: administrator, developer or member. null removes the membership' },
        roleId: str('Custom role id of the project (scope project)') }, ['id', 'scope']),
      run: async (a) => {
        const uid = encodeURIComponent(a.id)
        if (a.scope !== 'project' && a.scope !== 'organization') throw new SepareError(400, 'bad_request', 'scope must be "project" or "organization"')
        const target = a.scope === 'project' ? a.projectId : a.organizationId
        if (typeof target !== 'string' || !target) throw new SepareError(400, 'bad_request', a.scope === 'project' ? 'scope "project" needs projectId' : 'scope "organization" needs organizationId', { hint: a.scope === 'project' ? 'list_projects lists the projects' : 'list_organizations lists the organizations' })
        const members = `/v1/${a.scope === 'project' ? 'projects' : 'organizations'}/${encodeURIComponent(target)}/members`
        if (a.role === null && !a.roleId) { await callApi(app, as(), { method: 'DELETE', path: `${members}/${uid}` }); return { ok: true, removed: true } }
        if (!a.role && !a.roleId) throw new SepareError(400, 'bad_request', 'Pass role (or roleId for a custom project role), or role: null to remove the membership', { hint: 'Project roles: owner, admin, developer, editor, contributor, viewer; organization roles: administrator, developer, member' })
        const body = a.scope === 'project' && a.roleId ? { roleId: a.roleId } : { role: a.role }
        const d = await callApi(app, as(), { method: 'GET', path: `/v1/instance/users/${uid}` })
        const current = (a.scope === 'project' ? d.projects : d.organizations) as { id: string }[]
        if (current.some((x) => x.id === target)) return callApi(app, as(), { method: 'PATCH', path: `${members}/${uid}`, body })
        const { inviteUrl: _u, ...rest } = await callApi(app, as(), { method: 'POST', path: members, body: { email: d.user.email, ...body } })
        return rest
      },
    },
    {
      name: 'list_user_sign_ins', toolset: 'instance', title: 'User sign-ins and sessions', group: 'instance', perm: 'admin', annotations: { title: 'User sign-ins and sessions', ...ANN.read },
      description: 'A user\'s sign-in history, newest first (instance admins only): time, result (signed_in, failed, blocked, two_factor_failed, locked), method (password, password+totp, password+recovery_code, invitation, setup), ' +
        'IP as the activity log stores it (the server\'s client details IP policy: truncated, hashed or none), device (browser, operating system, desktop/mobile/tablet) and country (only behind a trusted proxy that sends a geo header). ' +
        'Also the active sessions with device, IP, country, created and last seen. Paged with page and pageSize. Sign one session out with call_api DELETE /v1/instance/users/<id>/sessions/<session id>.',
      inputSchema: toolHelpers.obj({ id: str('User id'), page: int('Page (default 1)', { minimum: 1 }), pageSize: int('Sign-ins per page (default 20)', { minimum: 1, maximum: 100 }) }, ['id']),
      run: async (a) => {
        const uid = encodeURIComponent(a.id)
        const history = await callApi(app, as(), { method: 'GET', path: `/v1/instance/users/${uid}/sign-ins`, query: { page: a.page, pageSize: a.pageSize } })
        const { sessions } = await callApi(app, as(), { method: 'GET', path: `/v1/instance/users/${uid}/sessions` })
        return { ...history, sessions }
      },
    },
    {
      // TES-551 (design §7.2): the audited read of a person's AI preferences.
      name: 'read_user_ai_preferences', toolset: 'instance', title: 'Read a user\'s AI preferences', group: 'instance', perm: 'admin', annotations: { title: 'Read a user\'s AI preferences', ...ANN.read },
      description: 'A user\'s AI preferences (the instructions every AI they use follows) and the proposals waiting for them (instance admins only), for support or an abuse report. ' +
        'Every read is recorded (activity user.ai_preferences_read) with your reason, and the user sees who read them, when and why in Account › AI. Read only when you need to; reason: one sentence, 3 to 300 characters. ' +
        'adminReads lists the earlier reads.',
      inputSchema: toolHelpers.obj({ id: str('User id'), reason: str('Why you read them; the user sees it, e.g. "Support request: answers come in the wrong language"') }, ['id', 'reason']),
      run: async (a) => callApi(app, as(), { method: 'GET', path: `/v1/instance/users/${encodeURIComponent(a.id)}/ai/preferences`, query: { reason: a.reason } }),
    },
  )
  return list
})
