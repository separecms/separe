// 0.34 (N1, TES-365): a believable activity history for the demo seed (`npm run demo`), so Project › Activity has
// something to show: Studio editors writing and publishing, an MCP agent drafting (coalesced edits, a bulk patch, a
// denied publish and a failed call), an automation, a plugin, a bulk publish, media uploads, sign-ins and admin
// changes over the last weeks. Rows are written to the log directly with past times (they describe what a team would
// have done; the content itself comes from the seed).
import type { App } from '../server/context.ts'
import { documentTitle } from '../schema/title.ts'
import { contentSummary, eventSummary } from './summary.ts'
import { categoryOf, type ActivityActor, type ActivityEvent, type Via } from './types.ts'
import { seedClientDetails } from '../client-details/record.ts' // TES-700
import { agents } from '../agent/index.ts' // 0.121 (H): the owner's agent connection

interface DemoOptions {
  projectId: string
  dataset?: string
  owner: { id: string; email: string }
  agent: { id: string; label: string }
  readToken: { id: string; label: string }
  days?: number
  now?: number
}

/** Insert the demo history; returns the number of events. */
export function generateDemoActivity(app: App, o: DemoOptions): number {
  const store = app.activity.store
  const project = app.project(o.projectId)
  const ds = app.dataset(project, o.dataset)
  const schema = app.schemas.get(project.id)
  const now = o.now ?? Date.now()
  const days = o.days ?? 30
  const docs = [...app.store.load(ds).values()].filter((d) => !d._id.startsWith('drafts.') && ['post', 'page', 'product', 'service', 'event'].includes(d._type))
    .map((d) => ({ id: d._id, type: d._type, label: documentTitle(schema.get(d._type), d, project.settings.i18n.defaultLanguage) || d._id })).filter((d) => d.label)
  if (!docs.length) return 0
  const pick = (i: number) => docs[i % docs.length]
  const organizationId = project.organizationId ?? null
  const owner: ActivityActor = { kind: 'user', id: o.owner.id, label: o.owner.email }
  const editor: ActivityActor = { kind: 'user', id: 'usr_demo_editor', label: 'eva.novak@example.com' }
  const agent: ActivityActor = { kind: 'agent', id: o.agent.id, label: o.agent.label }
  const reader: ActivityActor = { kind: 'token', id: o.readToken.id, label: o.readToken.label }
  const automation: ActivityActor = { kind: 'token', id: 'tok_demo_automation', label: 'Automation: Tag new posts' }
  const credential = { kind: 'token', id: o.agent.id, label: o.agent.label }
  let n = 0, seq = 0
  const at = (day: number, hour: number, minute = 0) => {
    const t = now - (now % 864e5) - day * 864e5 + (hour * 3600 + minute * 60) * 1000
    return new Date(Math.min(t, now - 60_000 * (day === 0 ? 24 - hour : 1))).toISOString() // never in the future
  }
  const rid = () => `demo-${(++seq).toString(36)}`
  const put = (e: Partial<ActivityEvent> & { ts: string; action: string; actor: ActivityActor; via: Via }) => {
    const target = e.target ?? { type: null, id: null, label: null }
    // 0.121 (H): the person an agent acted for is stored with its name at the time, as the recorder does.
    const details = e.actor.onBehalfOf ? { ...(e.details ?? {}), onBehalfOf: { id: e.actor.onBehalfOf.id, name: e.actor.onBehalfOf.name } } : e.details ?? null
    const id = store.insert({
      firstTs: null, count: 1, projectId: project.id, organizationId, dataset: ds.name, category: categoryOf(e.action), outcome: 'success', client: null, requestId: rid(),
      docType: null, revision: null, changes: null, ip: e.via === 'studio' ? '192.0.2.0' : e.via === 'mcp' ? '198.51.100.0' : null, userAgent: null,
      summary: e.summary ?? eventSummary(e.action, e.details ?? null, target), ...e, details, target,
    })
    // TES-700: the client details module's device and country of the Studio's and the agent's entries (the demo has
    // no country database, so the seed names the country).
    const client = e.via === 'studio' ? (e.actor.id === owner.id ? { browser: 'Chrome', os: 'macOS', device: 'desktop', country: 'SK' } : { browser: 'Firefox', os: 'Windows', device: 'desktop', country: 'CZ' })
      : e.via === 'mcp' ? { browser: 'Script', os: null, device: 'script', country: 'DE' } : null
    if (client) seedClientDetails(app, { kind: 'activity', ref: id, area: 'security', projectId: e.projectId === null ? null : project.id, userId: e.actor.kind === 'user' && app.admin.userById(e.actor.id ?? '') ? e.actor.id : null, at: e.ts, ...client })
    n++
  }
  const doc = (e: { ts: string; action: string; actor: ActivityActor; via: Via; d: { id: string; type: string; label: string }; changes?: string[]; count?: number; firstTs?: string; client?: string | null; details?: Record<string, unknown> }) => put({
    ts: e.ts, action: e.action, actor: e.actor, via: e.via, client: e.client ?? (e.via === 'studio' ? 'separe-studio/0.34' : null), target: { type: 'document', id: e.d.id, label: e.d.label }, docType: e.d.type,
    revision: e.action === 'document.deleted' ? null : `demo${seq}rev`, changes: e.changes ?? null, count: e.count ?? 1, firstTs: e.firstTs ?? null,
    summary: contentSummary({ action: e.action, label: e.d.label, type: e.d.type, tool: (e.details?.tool as string | undefined) ?? null }), details: e.details ?? null,
  })

  for (let day = days; day >= 0; day--) {
    const i = days - day
    // A sign-in most mornings.
    if (day % 2 === 0) put({ ts: at(day, 8, 12), action: 'auth.login', actor: owner, via: 'studio', projectId: null, dataset: null, target: { type: 'user', id: owner.id, label: owner.label }, category: 'security' })
    // Studio editors: a coalesced editing session, then a publish.
    const d1 = pick(i)
    doc({ ts: at(day, 9, 40), firstTs: at(day, 9, 5), count: 6 + (i % 5), action: 'document.edited', actor: i % 3 ? editor : owner, via: 'studio', d: d1, changes: ['title', 'body', 'excerpt'].slice(0, 1 + (i % 3)) })
    doc({ ts: at(day, 9, 44), action: 'document.published', actor: i % 3 ? editor : owner, via: 'studio', d: d1, changes: ['body'] })
    // The MCP agent drafts: coalesced edits through edit_document.
    if (day % 3 === 1) {
      const d2 = pick(i + 3)
      doc({ ts: at(day, 11, 20), firstTs: at(day, 11, 2), count: 4, action: 'document.edited', actor: agent, via: 'mcp', client: 'claude-code/2', d: d2, changes: ['excerpt', 'seo.description'], details: { tool: 'edit_document', credential } })
    }
    // An automation tags new posts.
    if (day % 4 === 2) doc({ ts: at(day, 13, 5), action: 'document.edited', actor: automation, via: 'automation', d: pick(i + 5), changes: ['tags'], details: { automation: { id: 'tag-new-posts', name: 'Tag new posts', run: `run_demo${i}`, depth: 1 } } })
    // The SEO plugin fills in a description.
    if (day % 5 === 3) doc({ ts: at(day, 15, 30), action: 'document.edited', actor: owner, via: 'plugin', d: pick(i + 7), changes: ['seo.description'], details: { plugin: 'seo' } })
  }
  // A bulk publish of a release-like batch by the owner.
  const batch = docs.slice(0, Math.min(6, docs.length))
  put({ ts: at(6, 10, 0), action: 'document.published', actor: owner, via: 'studio', client: 'separe-studio/0.34', target: { type: 'documents', id: null, label: `${batch.length} documents` },
    docType: new Set(batch.map((d) => d.type)).size === 1 ? batch[0].type : null, summary: contentSummary({ action: 'document.published', n: batch.length }),
    details: { total: batch.length, documents: batch.map((d, k) => ({ id: d.id, type: d.type, label: d.label, action: 'published', revision: `demobulk${k}`, changes: ['body'] })) } })
  // The agent patches several documents in one call.
  const patched = docs.slice(2, Math.min(7, docs.length))
  put({ ts: at(4, 16, 10), action: 'document.edited', actor: agent, via: 'mcp', client: 'claude-code/2', target: { type: 'documents', id: null, label: `${patched.length} documents` },
    summary: contentSummary({ action: 'document.edited', n: patched.length, tool: 'patch_documents' }),
    details: { tool: 'patch_documents', credential, total: patched.length, documents: patched.map((d, k) => ({ id: d.id, type: d.type, label: d.label, action: 'edited', revision: `demopatch${k}`, changes: ['excerpt'] })) } })
  // Denied and failed attempts.
  put({ ts: at(4, 16, 12), action: 'mcp.tool', actor: agent, via: 'mcp', client: 'claude-code/2', outcome: 'denied', category: 'content', target: { type: 'tool', id: 'publish', label: null },
    details: { tool: 'publish', group: 'content.publish', outcome: 'denied', error: 'forbidden', credential, args: { ids: patched.map((d) => d.id) } } })
  put({ ts: at(2, 10, 3), action: 'mcp.tool', actor: agent, via: 'mcp', client: 'claude-code/2', outcome: 'failed', category: 'content', target: { type: 'tool', id: 'edit_document', label: null },
    details: { tool: 'edit_document', group: 'content.write', outcome: 'error', error: 'not_found', credential, args: { id: 'old-landing-page' } } })
  put({ ts: at(1, 22, 47), action: 'request.denied', actor: reader, via: 'api', outcome: 'denied', category: 'security', target: { type: 'route', id: '/p/:pid/:ver/data/mutate/:dataset', label: null },
    details: { method: 'POST', route: '/p/:pid/:ver/data/mutate/:dataset', error: 'forbidden', required: 'content:write' } })
  // Media, schema, access and settings.
  for (const [k, file] of ['team-offsite.jpg', 'product-shot.png', 'brochure-2026.pdf'].entries()) {
    put({ ts: at(12 - k * 4, 14, 20), action: 'asset.uploaded', actor: k === 1 ? editor : owner, via: 'studio', client: 'separe-studio/0.34', category: 'media',
      target: { type: 'asset', id: `image-demo${k}`, label: file }, docType: file.endsWith('.pdf') ? 'separe.fileAsset' : 'separe.imageAsset', summary: contentSummary({ action: 'asset.uploaded', label: file }) })
  }
  put({ ts: at(20, 10, 30), action: 'schema.saved', actor: owner, via: 'cli', client: 'separe-cli/0.34', dataset: null, target: { type: 'schema', id: '7', label: null }, details: { version: 7, changes: 3, breaking: false, types: ['post'] } })
  put({ ts: at(15, 9, 0), action: 'token.created', actor: owner, via: 'studio', dataset: null, target: { type: 'token', id: o.agent.id, label: o.agent.label }, details: { label: o.agent.label } })
  put({ ts: at(14, 9, 30), action: 'invite.created', actor: owner, via: 'studio', dataset: null, target: { type: 'invitation', id: 'inv_demo', label: null }, details: { email: editor.label, role: 'editor' } })
  put({ ts: at(14, 11, 2), action: 'member.added', actor: editor, via: 'studio', dataset: null, target: { type: 'user', id: editor.id, label: editor.label }, details: { email: editor.label, role: 'editor', via: 'invitation' } })
  put({ ts: at(9, 17, 45), action: 'project.updated', actor: owner, via: 'studio', dataset: null, target: { type: 'project', id: project.id, label: project.name }, details: { settings: ['analytics'] } })
  // 0.121 (H): the owner's own agent connection (a personal access token "Claude Code") at work today: one request that
  // published a page (the tool call folds under the publish), a call_api that failed with its message and hint, a
  // publish the connection was not allowed to make, and a dry run. Then a job of the server itself.
  const ownerUser = app.admin.userById(o.owner.id)
  const pat = agents(app).credentials.createPersonal({ userId: o.owner.id, kind: 'pat', label: 'Claude Code', permissions: ['content:read', 'content:write', 'content:publish', 'admin'], scope: 'organizations',
    organizations: organizationId ? [{ organizationId, projects: [project.id] }] : [] }).token
  const mine: ActivityActor = { kind: 'agent', id: pat.id, label: pat.label, onBehalfOf: { id: o.owner.id, name: ownerUser?.name || o.owner.email } }
  const patCred = { kind: 'personal', id: pat.id, label: pat.label, client: 'Claude Code' }
  const page = docs.find((d) => d.type === 'page') ?? docs[0]
  const call = { via: 'mcp' as const, client: 'claude-code/2.1', actor: mine }
  put({ ...call, ts: at(0, 9, 14), requestId: 'demo-req-publish', action: 'mcp.tool', category: 'content', target: { type: 'tool', id: 'publish', label: null },
    details: { tool: 'publish', title: 'Publish', group: 'content.publish', outcome: 'ok', credential: patCred, args: { ids: [page.id] } } })
  put({ ...call, ts: at(0, 9, 14), requestId: 'demo-req-publish', action: 'document.published', target: { type: 'document', id: page.id, label: page.label }, docType: page.type,
    revision: 'demoagentpub', changes: ['sections[_key=="faq"].intro', 'sections[_key=="faq"].items', '_ai.writtenAt'], summary: contentSummary({ action: 'document.published', label: page.label, type: page.type }),
    details: { tool: 'publish', credential: patCred } })
  put({ ...call, ts: at(0, 9, 21), action: 'mcp.tool', outcome: 'failed', category: 'settings', target: { type: 'tool', id: 'call_api', label: null },
    details: { tool: 'call_api', title: 'Call an HTTP API route', group: 'api', outcome: 'error', error: 'bad_request', status: 400,
      message: 'i18n.locales must be a list of language codes such as "en" or "sk-SK"; "english" is not one',
      hint: 'Send locales as codes (GET /v1/projects/<project>/i18n shows the current ones), e.g. { "i18n": { "locales": ["en", "sk"] } }',
      credential: patCred, args: { method: 'PATCH', path: `/v1/projects/${project.id}/i18n`, body: { keys: ['i18n'] } } } })
  put({ ...call, ts: at(0, 9, 25), action: 'mcp.tool', outcome: 'denied', category: 'access', target: { type: 'tool', id: 'call_api', label: null },
    details: { tool: 'call_api', title: 'Call an HTTP API route', group: 'api', outcome: 'denied', error: 'studio_only', status: 403,
      message: 'API tokens and connections: agents cannot change this; a person makes this change in the Studio',
      hint: 'Tell the user what you wanted to change and why, and give them the link to Settings › API › Tokens', credential: patCred, args: { method: 'POST', path: `/v1/projects/${project.id}/tokens`, body: { label: 'Deploy bot', role: 'editor', currentPassword: '[redacted]' } } } })
  put({ ...call, ts: at(0, 9, 30), action: 'mcp.tool', category: 'content', target: { type: 'tool', id: 'run_document_actions', label: null },
    details: { tool: 'run_document_actions', title: 'Run document and release actions', group: 'content.write', outcome: 'ok', dryRun: true, credential: patCred, args: { actions: '[3 items]', dryRun: true } } })
  put({ ts: at(1, 3, 0), action: 'activity.archived', actor: { kind: 'system', id: null, label: null }, via: 'system', dataset: null, category: 'settings', target: { type: 'activity', id: project.id, label: null },
    details: { events: 1240, month: new Date(now - 100 * 864e5).toISOString().slice(0, 7) } })
  put({ ts: at(8, 12, 0), action: 'automation.enabled', actor: owner, via: 'studio', dataset: null, target: { type: 'automation', id: 'tag-new-posts', label: 'Tag new posts' }, details: { name: 'Tag new posts', version: 2 } })
  return n
}
