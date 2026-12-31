// WS-O (onboarding): the "Getting started" checklist of a project, computed from real state every time (nothing is
// ticked by hand). Shown on the Studio dashboard, served by GET /v1/projects/:pid/onboarding and MCP
// get_project_context (setup). Dismissing hides the card for one user in one project (admin `meta` table, no migration).
// Guide: docs/guides/projects.md#getting-started-checklist.
import { untracked } from '../lib/read-tracker.ts'
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import { canReadPrivate } from '../content/visibility.ts'
import { isTemplate } from '../content/templates.ts'
import type { Dataset, Project } from '../store/types.ts'
import type { Doc } from '../query/index.ts'
import { agents } from '../agent/index.ts'
import { providerName, undeliveredText, type EmailDeliveryStatus } from '../email/status.ts'
import { describeSchedule, serverBackups } from '../backups/service.ts'
import { organizationBackups } from '../backups/organization.ts' // TES-925
import { routeBoundary } from '../auth/agent-boundaries.ts' // TES-875: which steps are a person's

export interface ChecklistItem {
  id: 'content_model' | 'first_publish' | 'website' | 'team' | 'email' | 'backups' | 'agent'
  title: string
  description: string
  done: boolean
  /** What made it done (or what is missing), for people and agents. */
  detail: string
  /** Studio path below /p/<pid>/<dataset>/ (or an instance path starting with /). */
  href: string
  /** The guide that explains it (docs/ path). */
  docs: string
  /** Only project admins can do it. */
  adminOnly: boolean
  /** The MCP tools an agent uses for it (empty when it is done outside Separe, e.g. configuring the server). */
  tools: string[]
  /** TES-298: item "email" only: the project's email delivery status (mode, provider, sandbox, last outcome). */
  email?: EmailDeliveryStatus
  /**
   * TES-875: the parts of the step that are a person's by the agent boundaries (src/auth/agent-boundaries.ts):
   * `studio` no agent can do, `approval` an agent's call waits for a person. An agent tells the user what to do and
   * gives them `url`, the Studio screen of the step, instead of trying.
   */
  person?: PersonPart
}

/** `done` (TES-913): this one is taken, read from the same state as the item: an item can stay open after some of its steps. */
export interface PersonPart { steps: { what: string; tier: 'studio' | 'approval'; done: boolean }[]; url: string }

export interface OnboardingStatus {
  projectId: string
  items: ChecklistItem[]
  done: number
  total: number
  complete: boolean
  /** The current user hid the card (it comes back when they restore it). */
  dismissed: boolean
  dismissedAt: string | null
  /** 0.12 WS-B: the first open item (what to do next), or null when everything is done. */
  next: Pick<ChecklistItem, 'id' | 'title' | 'description' | 'href' | 'docs' | 'adminOnly' | 'tools' | 'person'> | null
  /** 0.12 WS-B: problems that need someone (admins and trusted callers only). */
  health?: ProjectHealth
}

export interface HealthIssue { id: 'email' | 'webhooks' | 'backups' | 'archived'; level: 'warning' | 'error'; title: string; detail: string; href: string }
/**
 * `setup` (TES-791): nothing fails, but the project is not in use yet: it has no content model or nothing published
 * (ESSENTIAL_SETUP). Failures and warnings come first: a project that is not set up can still have failing email.
 */
export interface ProjectHealth { status: 'ok' | 'warning' | 'error' | 'setup'; issues: HealthIssue[] }

/** TES-791: the checklist steps without which a project is not in use: a project at 1 of 7 steps is not "Healthy". */
export const ESSENTIAL_SETUP: ChecklistItem['id'][] = ['content_model', 'first_publish']

/**
 * 0.12 WS-B: what needs attention in a project, from data that is cheap to read: failing email delivery, webhooks that
 * keep failing, a backup schedule whose last run failed, and the archived state. Shown on the Projects home.
 * `setUp` false (TES-791): the essential setup steps are not done, so a project without problems is `setup`, not `ok`.
 */
export function projectHealth(app: App, projectId: string, email?: EmailDeliveryStatus | null, setUp = true): ProjectHealth {
  const issues: HealthIssue[] = []
  const project = app.project(projectId)
  if (project.archivedAt) issues.push({ id: 'archived', level: 'warning', title: 'Archived', detail: 'The project is read-only until it is unarchived', href: 'settings' })
  if (email === undefined) { try { email = app.email.deliveryStatus(projectId) } catch { email = null } }
  if (email && (email.mode === 'failing' || email.failed24h > 0)) issues.push({ id: 'email', level: 'error', title: 'Emails are failing', detail: email.failed24h ? `${email.failed24h} failed in the last 24 hours` : email.message, href: 'settings/email/delivery' })
  const hooks = app.admin.hooks(projectId).filter((h) => h.enabled && h.consecutiveFailures > 0)
  if (hooks.length) issues.push({ id: 'webhooks', level: 'warning', title: 'Webhooks are failing', detail: `${hooks.map((h) => `"${h.name}"`).join(', ')} failed ${Math.max(...hooks.map((h) => h.consecutiveFailures))} time(s) in a row`, href: 'settings/api/webhooks' })
  const plan = organizationBackups(app).planOf(projectId) // TES-925: the organization's policy; the project's own schedules wait meanwhile
  if (plan) {
    if (plan.status === 'failing' || plan.status === 'late') issues.push({ id: 'backups', level: 'error', title: plan.status === 'late' ? 'Backups are late' : 'Backups are failing', detail: `The organization's backup policy could not back up the project${plan.status === 'late' ? ' on time' : ''}; an administrator of ${plan.organization.name} sees why`, href: 'settings/data/backups' })
  } else try {
    const failed = app.admin.db.prepare("SELECT name, last_error FROM backup_schedules WHERE project_id = ? AND enabled = 1 AND last_status = 'error'").all(projectId) as { name: string; last_error: string | null }[]
    if (failed.length) issues.push({ id: 'backups', level: 'error', title: 'Backups are failing', detail: `"${failed[0].name}": ${failed[0].last_error ?? 'the last run failed'}`, href: 'settings/data/backups' })
  } catch { /* no backup tables */ }
  return { status: issues.some((i) => i.level === 'error') ? 'error' : issues.some((i) => i.id !== 'archived') ? 'warning' : setUp || project.archivedAt ? 'ok' : 'setup', issues }
}

const metaKey = (projectId: string, userId: string) => `onboarding:${projectId}:${userId}`

/**
 * TES-875: the person's part of a step, decided by the agent boundaries table: each candidate names the route an agent
 * would call, and only the ones whose tier is not `agent` are a person's. `href` is the Studio screen of the step.
 */
function personPart(app: App, project: { id: string; settings: { defaultDataset: string } }, href: string, steps: { what: string; done: boolean; method: string; path: string; body?: unknown }[]): PersonPart | undefined {
  const out: PersonPart['steps'] = []
  for (const s of steps) {
    const tier = routeBoundary(app, s.method, s.path.replace(':pid', encodeURIComponent(project.id)), s.body)?.tier ?? 'agent'
    if (tier !== 'agent') out.push({ what: s.what, tier, done: s.done })
  }
  if (!out.length) return undefined
  const url = `${app.config.publicUrl.replace(/\/$/, '')}/admin/p/${encodeURIComponent(project.id)}/${encodeURIComponent(project.settings.defaultDataset)}/${href}`
  return { steps: out, url }
}

/** The user's dismissal of the checklist in a project (null when not dismissed). */
export function dismissedAt(app: App, projectId: string, userId: string | null): string | null {
  if (!userId) return null
  return app.admin.settings.get<{ dismissedAt?: string }>(metaKey(projectId, userId))?.dismissedAt ?? null
}

export function setDismissed(app: App, projectId: string, userId: string, dismissed: boolean) {
  app.admin.settings.set(metaKey(projectId, userId), dismissed ? { dismissedAt: new Date().toISOString() } : null)
}

/** A published document of a type of the project (no draft, no version, nothing of Separe's own). */
const isPublished = (d: Doc) => !d._id.startsWith('drafts.') && !String(d._type).startsWith('separe.') && !d._id.includes('.')

/** How many published documents the caller may read (TES-455: canRead of each). */
export function publishedCount(app: App, project: Project, ds: Dataset, access?: Access): number {
  if (!access) return count(app.store.load(ds).values(), isPublished)
  const ctx = { project, ds, access }
  const readable = (d: Doc) => app.content.canRead(ctx, d)
  // Without private content the caller's view is another perspective (or refused), so each document is asked.
  if (!canReadPrivate(access, ds.name)) return count(app.store.load(ds).values(), (d) => isPublished(d) && readable(d))
  // The caller's view of the dataset is what canRead lets through, except for templates, which no view has. The number
  // is kept with the view: a write, another access, a restricted document and a new schema all lead to a new one.
  const pages = app.content.memo(ctx, 'raw', 'onboarding:published', () => count(app.content.viewFor(ctx, 'raw').all(), isPublished))
  const templates = app.content.templateTypes(ds)
  if (!templates.size) return pages
  return pages + count(app.store.load(ds).values(), (d) => templates.has(d._type) && isTemplate(d) && isPublished(d) && readable(d))
}

function count(docs: Iterable<Doc>, ok: (d: Doc) => boolean): number {
  let n = 0
  for (const d of docs) if (ok(d)) n++
  return n
}

/** Compute the checklist of a project. `userId` decides the dismissal flag only. */
/** `access` limits what the checklist reveals (TES-302): counts only cover types the caller may read, and token labels
 *  are shown to admins only. Omit it for trusted callers (the instance doctor, tests). */
export function onboardingStatus(app: App, projectId: string, userId: string | null, access?: Access): OnboardingStatus {
  const project = app.project(projectId)
  const types = app.schemas.get(projectId).def.types
  const docTypes = types.filter((t) => t.type === 'document' && !t.form?.enabled)
  const datasets = app.admin.datasets(projectId)
  const ds = datasets.find((d) => d.name === project.settings.defaultDataset) ?? datasets[0]
  // TES-935: untracked, a count is not a read of what the documents say.
  const published = ds ? untracked(() => publishedCount(app, project, ds, access)) : 0
  const showLabels = !access || can(access, 'admin')
  const label = (t: { label: string }) => showLabels ? `"${t.label}"` : 'a token'
  const tokens = app.admin.tokens(projectId)
  const cors = app.admin.cors(projectId)
  const previewUrl = project.settings.preview?.url || (project.settings.sites ?? []).find((s) => s.previewUrl || s.url)?.url
  const readTokens = tokens.filter((t) => t.permissions.every((p) => p === 'content:read'))
  const readTokenUsed = readTokens.find((t) => t.lastUsedAt)
  const members = app.admin.members(projectId)
  const invites = app.identity.store.invitations(projectId, 'pending')
  let oauth = 0
  try { oauth = agents(app).oauth.grants(projectId).length } catch { /* no OAuth store */ }
  const agentTokens = tokens.filter((t) => t.permissions.some((p) => p !== 'content:read' && p !== 'content:create'))
  const agentToken = agentTokens.find((t) => t.lastUsedAt)
  const schedules = (() => { try { return (app.admin.db.prepare('SELECT enabled FROM backup_schedules WHERE project_id = ?').all(projectId) as { enabled: number }[]).filter((s) => Number(s.enabled) === 1) } catch { return [] } })()
  const policy = organizationBackups(app).policyFor(projectId) // TES-925
  // TES-652: scheduled server backups cover every project, so the project needs no snapshot schedule of its own.
  const server = (() => { try { const s = serverBackups(app).settings(); return s.frequency === 'off' ? null : describeSchedule(s) } catch { return null } })()
  // TES-298: the project's email settings and its email log, not only the instance transport.
  let email: EmailDeliveryStatus | null = null
  try { email = app.email.deliveryStatus(projectId) } catch { /* no email tables */ }
  const mailer = app.identity.mailer
  // In sandbox mode the transport is set and works; what is left is to turn the sandbox off. After a failure the
  // credentials may be the reason, so the step is open again.
  const transportSet = email ? email.ok || email.mode === 'sandbox' : mailer.delivers
  const accountNote = email && email.ok && !email.instance.delivers ? `; invitations and password resets use the server transport (${providerName(email.instance.transport)})` : ''

  const items: ChecklistItem[] = [
    {
      id: 'content_model', title: 'Define your content model', adminOnly: true, tools: ['get_schema', 'upsert_type'], href: 'schema', docs: 'guides/content-modeling.md',
      description: 'The document types your website needs, such as Page or Blog post, and their fields. Add them on the Schema screen, or let an agent read the website and write them (upsert_type). Developers can keep them in the website\'s code instead (defineType in separe.config.ts, then separe schema deploy): the first deploy makes the code the owner.',
      done: docTypes.length > 0, detail: docTypes.length ? `${docTypes.length} document type${docTypes.length === 1 ? '' : 's'}` : 'No document types yet',
    },
    {
      id: 'first_publish', title: 'Publish your first document', adminOnly: false, tools: ['create_document', 'publish'], href: 'content', docs: 'guides/studio.md',
      description: 'Published documents are what the website and the delivery API see.',
      done: published > 0, detail: published ? `${published} published in ${ds?.name}` : `Nothing published in ${ds?.name ?? 'the default dataset'} yet`,
    },
    {
      id: 'website', title: 'Connect your website', adminOnly: true, tools: ['update_settings'], href: 'settings/websites', docs: 'guides/frontend-integration.md',
      description: 'Its address and framework: allow its origin (CORS), set the preview URL and give it a read token. An agent sets the preview URL (update_settings); a person creates the read token, and allowing the origin waits for a person\'s approval.',
      person: personPart(app, project, 'settings/websites', [
        { what: 'Create a read token for the website (Settings › API › Tokens)', done: readTokens.length > 0, method: 'POST', path: '/v1/projects/:pid/tokens' },
        { what: 'Allow the website\'s origin (CORS): an agent\'s request waits for a person\'s approval in the Inbox', done: cors.length > 0, method: 'POST', path: '/v1/projects/:pid/cors' },
      ]),
      done: cors.length > 0 || !!previewUrl || !!readTokenUsed,
      detail: [cors.length ? `${cors.length} CORS origin${cors.length === 1 ? '' : 's'}` : '', previewUrl ? 'preview URL set' : '', readTokenUsed ? `read token ${label(readTokenUsed)} in use` : ''].filter(Boolean).join(', ') || 'No CORS origin, preview URL or read token traffic yet',
    },
    {
      id: 'team', title: 'Invite your team', adminOnly: true, tools: [], href: 'settings/members', docs: 'guides/access-control.md',
      description: 'Editors, reviewers and developers, each with a role. A person invites them in the Studio.',
      person: personPart(app, project, 'settings/members', [{ what: 'Invite people and choose their roles', done: members.length > 1 || invites.length > 0, method: 'POST', path: '/v1/projects/:pid/invitations' }]),
      done: members.length > 1 || invites.length > 0,
      detail: members.length > 1 ? `${members.length} members` : invites.length ? `${invites.length} pending invitation${invites.length === 1 ? '' : 's'}` : 'Only you so far',
    },
    {
      id: 'email', title: 'Send real email', adminOnly: true, tools: ['get_settings', 'send_test_email'], href: 'settings/email/delivery', docs: 'self-hosting/email.md',
      description: 'Form notifications, automation emails and alerts go out through the project\'s email settings (SMTP or an email API). A person sets the transport and its credentials; an agent checks it (get_settings) and sends a test email.',
      person: personPart(app, project, 'settings/email/delivery', [{ what: 'Choose the email transport and enter its credentials', done: transportSet, method: 'PATCH', path: '/v1/projects/:pid/email', body: { provider: 'smtp' } }]),
      done: email ? email.ok : mailer.delivers,
      detail: email ? `${email.message}${accountNote}` : mailer.delivers ? `Sent with ${providerName(mailer.transport.name)}` : undeliveredText(mailer.transport.name),
      ...(email ? { email } : {}),
    },
    {
      id: 'backups', title: 'Schedule backups', adminOnly: true, tools: ['create_snapshot', 'call_api'], href: 'settings/data/backups', docs: 'self-hosting/backups-and-migration.md',
      description: 'Automatic snapshots to S3, a git repository or another server. The organization\'s backup policy and scheduled server backups cover the project too.',
      done: schedules.length > 0 || !!server || !!policy,
      detail: [policy ? 'the organization\'s backup policy' : schedules.length ? `${schedules.length} schedule${schedules.length === 1 ? '' : 's'}` : '', server ? `server backups: ${server.charAt(0).toLowerCase()}${server.slice(1)}` : ''].filter(Boolean).join(', ') || 'No snapshot schedule and no scheduled server backups',
    },
    {
      id: 'agent', title: 'Connect an AI agent', adminOnly: true, tools: [], href: 'settings/api/connections', docs: 'getting-started/connect-an-agent.md',
      description: 'Claude Code, Claude Desktop or any MCP client drafts content; people review and publish.',
      // TES-905: a person connects with their account (the project's Connect an agent flow, then the consent screen);
      // the project token is for robots only, so it comes second and says so.
      person: personPart(app, project, 'settings/api/connections', [
        { what: 'Connect your agent with your account: copy its setup from Connect an agent, then allow it on the consent screen', done: oauth > 0, method: 'POST', path: '/v1/oauth/requests/:id/approve' },
        { what: 'For CI, builds or a shared bot only: create a project agent token (Settings › API › Tokens)', done: agentTokens.length > 0, method: 'POST', path: '/v1/projects/:pid/tokens' },
      ]),
      done: oauth > 0 || !!agentToken, detail: oauth ? `${oauth} OAuth connection${oauth === 1 ? '' : 's'}` : agentToken ? `Token ${label(agentToken)} in use` : 'No agent has connected yet',
    },
  ]
  const done = items.filter((i) => i.done).length
  const at = dismissedAt(app, projectId, userId)
  // The next step for this caller: items they can act on first (admin-only items need admin).
  const admin = !access || can(access, 'admin')
  const open = items.find((i) => !i.done && (admin || !i.adminOnly))
  const next = open ? { id: open.id, title: open.title, description: open.description, href: open.href, docs: open.docs, adminOnly: open.adminOnly, tools: open.tools, ...(open.person ? { person: open.person } : {}) } : null
  return { projectId, items, done, total: items.length, complete: done === items.length, dismissed: !!at, dismissedAt: at, next, ...(admin ? { health: projectHealth(app, projectId, email, ESSENTIAL_SETUP.every((id) => items.find((i) => i.id === id)?.done)) } : {}) }
}
