// TES-396 (0.42), TES-517 (B15): the first-run setup of a server.
// The Studio's wizard asks only for what cannot wait: the setup token, the first admin's account and the site address.
// POST /v1/auth/setup { wizard: true } starts it; its one server step, `site`, is done (the address was changed) or
// skipped (the current address is kept), and the wizard ends when `completed` is set. Instances set up by
// `separe init`, the seed or the API without the Studio never see it.
// Everything else is the server's "Getting started" checklist, computed from real state every time: site address,
// email, the first project and backups. Instance admins see it on the organization dashboard and hide it for
// themselves; agents read it with get_instance_status { part: "setup" } and act with the tools each item names.
// HTTP: GET/PATCH /v1/instance/setup (src/server/routes/site-address.ts) · MCP: get_instance_status · Studio: /admin/setup
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { nowIso } from '../lib/ids.ts'
import { serverBackups, describeSchedule } from '../backups/service.ts'
import { siteAddressView } from './site-address.ts'
import { providerName, undeliveredText } from '../email/status.ts'
import { env, type Environment } from '../config.ts'
import { inContainer } from '../updates/install.ts'
import { envFileOf } from './env-origin.ts'

export const WIZARD_KEY = 'instance.setup_wizard'
export const WIZARD_STEPS = ['site'] as const
export type WizardStep = (typeof WIZARD_STEPS)[number]
export type StepStatus = 'todo' | 'done' | 'skipped'

interface Stored { startedAt: string; steps: Partial<Record<WizardStep, 'done' | 'skipped'>>; completedAt: string | null }

const read = (app: App): Stored | null => {
  const v = app.admin.settings.get<Stored>(WIZARD_KEY)
  if (!v || typeof v !== 'object') return null
  const site = v.steps?.site
  return { startedAt: v.startedAt, steps: site === 'done' || site === 'skipped' ? { site } : {}, completedAt: v.completedAt ?? null }
}
const write = (app: App, s: Stored) => app.admin.settings.set(WIZARD_KEY, s)

/** The wizard was started in the Studio and is not finished (GET /v1/auth/me tells instance admins, so sign-in resumes it). */
export const wizardActive = (app: App): boolean => { const s = read(app); return !!s && !s.completedAt }

/**
 * Site address guard: the wizard is open, was started within `ms`, and the server's first instance admin was created
 * within `ms` (the account was made in the same flow): its site step may change the address without confirming again.
 * TES-537 (second review): only setup creates the wizard (startWizard), and the grace runs from the first admin's
 * creation, so reopening or creating the wizard later never lifts the confirmation.
 */
export const wizardStartedWithin = (app: App, ms: number): boolean => {
  const s = read(app)
  const started = s ? Date.parse(s.startedAt) : NaN
  const first = app.admin.listUsers().filter((u) => u.isInstanceAdmin).map((u) => Date.parse(u.createdAt)).filter(Number.isFinite).sort((a, b) => a - b)[0]
  return !!s && !s.completedAt && Number.isFinite(started) && Date.now() - started < ms && first !== undefined && Date.now() - first < ms
}

/** Called by POST /v1/auth/setup: the Studio's first admin exists, the site address step follows. */
export function startWizard(app: App) {
  if (!read(app)) write(app, { startedAt: nowIso(), steps: {}, completedAt: null })
}

/**
 * TES-758: where the person setting up finds the setup token (never the token itself), for the wizard's first step
 * (GET /v1/auth/status: setup) and the invalid_setup_token error. `tokenSource`: SEPARE_SETUP_TOKEN read from the .env
 * file the CLI loaded (`file`, e.g. written by `separe init`), set in the environment (`env`: Docker Compose passes the
 * install folder's .env this way), or generated and printed on this start (`log`). `runsIn` says where that output is.
 */
export interface SetupTokenWhere { tokenSource: 'env' | 'file' | 'log'; runsIn: 'docker' | 'systemd' | 'other'; hint: string }

export function setupTokenWhere(o: { env?: Environment; container?: boolean; fileOf?: (key: string) => string | null } = {}): SetupTokenWhere {
  const file = (o.fileOf ?? envFileOf)('SEPARE_SETUP_TOKEN')
  const tokenSource = file ? 'file' : env.isSet('SEPARE_SETUP_TOKEN', o.env) ? 'env' : 'log'
  const runsIn = (o.container ?? inContainer()) ? 'docker' : env.isSet('INVOCATION_ID', o.env) ? 'systemd' : 'other'
  const again = 'Restarting the server prints a new one.'
  const hint = tokenSource === 'file' ? `It is \`SEPARE_SETUP_TOKEN\` in the server's \`${file}\` file.`
    : tokenSource === 'env' ? (runsIn === 'docker'
      ? 'It is `SEPARE_SETUP_TOKEN` in the server\'s environment: with Docker Compose, in the `.env` file of the install folder.'
      : 'It is `SEPARE_SETUP_TOKEN` in the environment the server was started with.')
    : runsIn === 'docker' ? `The install script showed it at the end. It is also in the server log: \`docker compose logs separe\` in the install folder. ${again}`
    : runsIn === 'systemd' ? `It is in the server log: \`journalctl -u separe\` (or the name of your service). ${again}`
    : `It is in the output of the server, where it was started (\`npx separe-server serve\`, \`npm start\` or your process manager's log). ${again}`
  return { tokenSource, runsIn, hint }
}

/** One item of the server's Getting started checklist (the shape of a project's checklist item, src/setup/onboarding.ts). */
export interface SetupChecklistItem {
  id: 'site_address' | 'email' | 'project' | 'backups'
  title: string
  description: string
  done: boolean
  /** What made it done (or what is missing), for people and agents. */
  detail: string
  /** Studio path (below /admin). */
  href: string
  /** The guide that explains it (docs/ path). */
  docs: string
  /** The MCP tools an agent uses for it. */
  tools: string[]
}
export interface SetupChecklist { items: SetupChecklistItem[]; done: number; total: number; complete: boolean; /** The caller hid the card. */ dismissed: boolean; dismissedAt: string | null }

const dismissKey = (userId: string) => `onboarding:instance:${userId}`

/** The server's Getting started checklist. `userId` decides the dismissal flag only. */
export function setupChecklist(app: App, userId: string | null = null): SetupChecklist {
  const s = read(app)
  const site = siteAddressView(app)
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(site.host.replace(/:\d+$/, ''))
  const mailer = app.identity.mailer
  const projects = app.admin.listProjects().filter((p) => !p.archivedAt)
  const backups = (() => { try { return serverBackups(app).settings() } catch { return null } })()
  const scheduled = !!backups && backups.frequency !== 'off'
  const items: SetupChecklistItem[] = [
    {
      id: 'site_address', title: 'Give the server its address', href: '/instance/site', docs: 'self-hosting/site-address.md', tools: ['get_instance_status', 'call_api'],
      description: 'The domain people and websites use. Links in emails, OAuth and the delivery API are built from it.',
      // Decided in the wizard (changed or kept), set in the environment, or simply not a local address.
      done: site.source === 'env' || !!s?.steps.site || !local,
      detail: `${site.url}${site.locked ? ' (set by SEPARE_PUBLIC_URL)' : ''}`,
    },
    {
      id: 'email', title: 'Send real email', href: '/instance/email', docs: 'self-hosting/email.md', tools: ['get_settings', 'update_settings', 'send_test_email'],
      description: 'Invitations, password resets and alerts need a transport: SMTP or an email API. Until then they stay on the server.',
      done: mailer.delivers,
      // TES-758: plain words, never the transport's internal name ("capture").
      detail: mailer.delivers ? `Sent with ${providerName(mailer.transport.name)}` : `Not set up yet. ${undeliveredText(mailer.transport.name, 'Server admin › Email')}`,
    },
    {
      id: 'project', title: 'Create your first project', href: '/new', docs: 'self-hosting/install-and-configure.md', tools: ['create_project'],
      description: 'A project holds the content, schema and settings of one website. Name it here, or let an agent create it and model the content from the website\'s code.',
      done: projects.length > 0,
      detail: projects.length ? `${projects.length} project${projects.length === 1 ? '' : 's'}` : 'No project yet',
    },
    {
      id: 'backups', title: 'Schedule server backups', href: '/instance/backups/settings', docs: 'self-hosting/server-backups.md', tools: ['get_settings', 'update_settings'],
      description: 'A regular backup of the whole server: the databases and the media, kept on the server or sent to your storage.',
      done: scheduled,
      detail: scheduled ? describeSchedule(backups!) : 'No backup schedule: backups run only when you start one',
    },
  ]
  const done = items.filter((i) => i.done).length
  const dismissedAt = userId ? app.admin.settings.get<{ dismissedAt?: string }>(dismissKey(userId))?.dismissedAt ?? null : null
  return { items, done, total: items.length, complete: done === items.length, dismissed: !!dismissedAt, dismissedAt }
}

export interface WizardView {
  /** The wizard was started in the Studio and is not finished: the Studio opens it after sign-in. */
  active: boolean
  startedAt: string | null
  completedAt: string | null
  steps: { id: WizardStep; status: StepStatus; summary: string }[]
  /** What is left to set up after the wizard, from real state. */
  checklist: SetupChecklist
}

export function wizardView(app: App, userId: string | null = null): WizardView {
  const s = read(app)
  const site = siteAddressView(app)
  return {
    active: !!s && !s.completedAt,
    startedAt: s?.startedAt ?? null,
    completedAt: s?.completedAt ?? null,
    steps: [{ id: 'site', status: s?.steps.site ?? (site.source === 'env' ? 'done' : 'todo'), summary: `${site.url}${site.locked ? ' (set by SEPARE_PUBLIC_URL)' : ''}` }],
    checklist: setupChecklist(app, userId),
  }
}

/** PATCH /v1/instance/setup: { steps: { site: 'skipped' }, completed: true, dismissed: true }. */
export function updateWizard(app: App, body: Record<string, unknown>, userId: string | null = null): WizardView {
  const steps = body.steps
  if (steps !== undefined || body.completed !== undefined) {
    // TES-537 (second review): only setup starts the wizard; without one there is nothing to update.
    const s = read(app)
    if (!s) throw new SepareError(409, 'wizard_not_started', 'The first-run wizard was not started on this server', { hint: 'The wizard belongs to the first-run setup (POST /v1/auth/setup with wizard: true). The Getting started checklist needs no wizard' })
    if (steps !== undefined) {
      if (!steps || typeof steps !== 'object' || Array.isArray(steps)) throw new SepareError(400, 'bad_request', 'steps must be an object', { hint: '{ "steps": { "site": "skipped" } }' })
      for (const [k, v] of Object.entries(steps)) {
        if (!(WIZARD_STEPS as readonly string[]).includes(k)) throw new SepareError(400, 'bad_request', `Unknown step "${k}"`, { details: { steps: WIZARD_STEPS }, hint: 'The wizard has one server step, "site". Email, the first project and backups are items of the checklist in the same answer: they are done when the server is set up, not marked' })
        if (v !== 'done' && v !== 'skipped' && v !== 'todo') throw new SepareError(400, 'bad_request', `A step is "done", "skipped" or "todo" (got ${JSON.stringify(v)})`)
        if (v === 'todo') delete s.steps[k as WizardStep]
        else s.steps[k as WizardStep] = v
      }
    }
    if (body.completed !== undefined) {
      if (typeof body.completed !== 'boolean') throw new SepareError(400, 'bad_request', 'completed must be true or false')
      s.completedAt = body.completed ? nowIso() : null
    }
    write(app, s)
  }
  // The checklist card is hidden per person, like a project's.
  if (body.dismissed !== undefined) {
    if (typeof body.dismissed !== 'boolean') throw new SepareError(400, 'bad_request', 'dismissed must be true or false')
    if (!userId) throw new SepareError(400, 'bad_request', 'Only a person hides the checklist', { hint: 'Tokens and agents read the checklist as it is; omit "dismissed"' })
    app.admin.settings.set(dismissKey(userId), body.dismissed ? { dismissedAt: nowIso() } : null)
  }
  return wizardView(app, userId)
}
