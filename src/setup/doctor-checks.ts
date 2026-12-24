// 2026-12-10: the one shape of a health check, for `separe-server doctor` (--json), GET /v1/instance/doctor, MCP
// get_instance_status { part: "health" } and Server admin › Health. Every check is one entry of CHECKS (title, area, why
// it matters, guide); `describeCheck` adds what a reader needs to act on a result: the Studio screen that fixes it, a
// call that fixes it, the commands of its hint and the guide. The Studio draws whatever is here, so a new check or area
// needs no change to the screen. Reference: docs/self-hosting/install-and-configure.md#the-report.

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'skip'

/** A place in the Studio: where it is ("Server admin › Email") and its path under /admin. */
export interface StudioLink { label: string; path: string; note?: string }

export interface CheckResult {
  id: string
  title: string
  /** The part of the server the check is about (DOCTOR_AREAS); every check of runDoctor has one. */
  area?: DoctorArea
  status: CheckStatus
  message: string
  /** One-line fix, when something is wrong. */
  hint?: string
  /** Why the check matters, in one sentence (warnings and failures). */
  why?: string
  /** The guide: a page of the docs (docs/<path>.md#anchor; the Studio's Help serves it as /help/<path>#anchor). */
  docs?: string
  /** The Studio screen that fixes it (warnings and failures). */
  screen?: StudioLink
  /** One Studio screen per affected item, such as each project (warnings and failures). */
  links?: StudioLink[]
  /** A call of the HTTP API that fixes it, for a button (instance admins). It answers { message, status? }. */
  call?: { label: string; method: 'POST'; path: string }
  /** The shell commands of the hint, to copy and run on the server. */
  commands?: string[]
  details?: Record<string, unknown>
  ms?: number
}

/** TES-750: a check that warns or fails, in the short form a card shows (the Server health widget). */
export interface CheckProblem { id: string; title: string; area: DoctorArea | null; status: 'warn' | 'fail'; message: string; hint: string | null; screen: StudioLink | null }
/** The checks that warn or fail, failures first, in the short form. */
export function problemsOf(checks: readonly CheckResult[]): CheckProblem[] {
  return checks.filter((c): c is CheckResult & { status: 'warn' | 'fail' } => c.status === 'fail' || c.status === 'warn')
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'fail' ? -1 : 1))
    .map((c) => ({ id: c.id, title: c.title, area: c.area ?? null, status: c.status, message: c.message, hint: c.hint ?? null, screen: c.screen ?? null }))
}

/** The areas of the server, in the order Server admin › Health lists them. Stable ids. */
export const AREA_TITLES = {
  configuration: 'Configuration', security: 'Security', database: 'Database', storage: 'Storage', email: 'Email', ai: 'AI',
  network: 'Network', backups: 'Backups', version: 'Version',
} as const
export type DoctorArea = keyof typeof AREA_TITLES
export const DOCTOR_AREAS = Object.keys(AREA_TITLES) as DoctorArea[]

const GUIDE = 'docs/self-hosting/install-and-configure.md'
interface CheckInfo { title: string; area: DoctorArea; why: string; docs: string }

/** Every check, in the order they run (docs/self-hosting/install-and-configure.md#doctor-checks lists them). */
export const CHECKS = {
  node: { title: 'Node.js version', area: 'configuration', docs: `${GUIDE}#setup`, why: 'Separe runs its TypeScript directly on Node.js 24 or newer; an older Node.js cannot start it.' },
  config: { title: 'Configuration', area: 'configuration', docs: `${GUIDE}#setup`, why: 'A misspelt or wrong variable is ignored or stops the server, so a setting you expect may not apply.' },
  env_file: { title: '.env file', area: 'security', docs: `${GUIDE}#setup`, why: 'The .env file holds the database password and other secrets.' },
  data_dir: { title: 'Data directory', area: 'storage', docs: `${GUIDE}#setup`, why: 'The data directory holds the database, the uploads and the keys.' },
  secret_key: { title: 'Secret key', area: 'security', docs: `${GUIDE}#the-secret-key`, why: 'The secret key protects stored credentials, sessions and two-factor secrets.' },
  setup_token: { title: 'Setup token', area: 'security', docs: `${GUIDE}#the-setup-token`, why: 'Until the first admin exists, whoever has the setup token can take the server over.' },
  database: { title: 'Database', area: 'database', docs: `${GUIDE}#data`, why: 'Without its database the server cannot start or answer.' },
  migrations: { title: 'Migrations', area: 'database', docs: `${GUIDE}#data`, why: 'The database must match this version of Separe: the server applies new migrations when it starts and refuses a database it does not know.' },
  postgres: { title: 'Postgres settings', area: 'database', docs: 'docs/self-hosting/storage.md#postgres-role', why: 'These settings decide how safe the connection is and whether the server sees changes made by other processes.' },
  analytics: { title: 'Analytics database', area: 'database', docs: 'docs/self-hosting/analytics.md#keep-the-analytics-in-postgres', why: 'While this database does not answer, the Studio shows no analytics; what is counted waits in memory, which is limited.' }, // TES-995
  search: { title: 'Search', area: 'database', docs: 'docs/guides/search.md#postgres', why: 'Search still works, but it corrects fewer typos and does not find words inside words.' },
  media: { title: 'Media storage', area: 'storage', docs: 'docs/self-hosting/storage.md', why: 'Uploads and image delivery fail while the media storage cannot be reached.' },
  file_moves: { title: 'File visibility moves', area: 'storage', docs: 'docs/guides/access-control/private-content.md#when-a-file-move-fails', why: 'Files of a document that became private can stay reachable at their public address until the move succeeds.' },
  data_integrity: { title: 'Data integrity', area: 'database', docs: 'docs/guides/data-integrity.md', why: 'Nothing is lost or removed on its own; the extra data stays until someone reviews it and cleans it up.' },
  single_sign_on: { title: 'Single sign-on', area: 'security', docs: 'docs/guides/single-sign-on.md#when-something-does-not-work', why: 'People of these organizations sign in with their identity provider; where it is required, they have no other way in.' },
  email: { title: 'Email transport', area: 'email', docs: 'docs/self-hosting/email.md', why: 'Invitations, password resets and sign-in links go out with this transport.' },
  project_email: { title: 'Project email', area: 'email', docs: 'docs/self-hosting/email.md', why: 'Email of these projects, such as form notifications, may not arrive.' },
  email_send: { title: 'Test email', area: 'email', docs: 'docs/self-hosting/email.md', why: 'If the test message does not go out, real email does not either.' },
  ai: { title: 'AI provider', area: 'ai', docs: 'docs/guides/ai/operations.md#doctor', why: 'AI actions, AI automation steps and AI plugins fail while the provider refuses the key.' },
  public_url: { title: 'Public URL', area: 'network', docs: 'docs/self-hosting/site-address.md', why: 'People, agents, links in emails and webhooks all use this address.' },
  project_hosts: { title: 'Project hosts', area: 'network', docs: 'docs/self-hosting/project-hosts.md#dns', why: 'Project addresses under the base domain work only with a wildcard DNS record.' },
  clock: { title: 'Clock', area: 'configuration', docs: `${GUIDE}#network-and-version`, why: 'Two-factor codes, signed URLs and schedules depend on an accurate clock.' },
  disk: { title: 'Disk space', area: 'storage', docs: `${GUIDE}#data`, why: 'Uploads, backups and the database stop working when the disk is full.' },
  memory: { title: 'Memory', area: 'configuration', docs: 'docs/self-hosting/performance-and-caching.md#heap-size-and-large-datasets', why: 'The server can run out of memory once it has loaded the datasets.' },
  backups: { title: 'Backups', area: 'backups', docs: 'docs/self-hosting/backups-and-migration.md', why: 'Snapshot schedules keep recent copies of each project\'s content to restore from.' },
  server_backups: { title: 'Server backups', area: 'backups', docs: 'docs/self-hosting/server-backups.md', why: 'A server backup is what you restore from when the machine or its disk is lost.' },
  rclone: { title: 'rclone', area: 'backups', docs: `${GUIDE}#data`, why: 'SFTP, FTP and rclone backup targets do not run without it.' },
  studio: { title: 'Studio build', area: 'configuration', docs: `${GUIDE}#setup`, why: 'Without a build, /admin/ shows a hint page instead of the Studio.' },
  network: { title: 'Network exposure', area: 'network', docs: `${GUIDE}#network-and-version`, why: 'A server reached around its proxy, or one that does not see real client addresses, weakens rate limits and the firewall.' },
  geoip: { title: 'Country database', area: 'network', docs: 'docs/self-hosting/deployment.md#country-database', why: 'An old country database puts addresses that moved in the wrong country.' },
  version: { title: 'Version', area: 'version', docs: 'docs/self-hosting/deployment.md#upgrading', why: 'New releases bring fixes; install security fixes soon.' },
  updater: { title: 'Updater', area: 'version', docs: 'docs/self-hosting/updater.md', why: 'Update in Server admin › Updates works only while the updater answers; the upgrade command on the server works without it.' }, // TES-775
} satisfies Record<string, CheckInfo>
export type CheckId = keyof typeof CHECKS
/** Every check id, in the order they run. */
export const DOCTOR_CHECKS = Object.keys(CHECKS) as CheckId[]
export const isCheckId = (id: string): id is CheckId => Object.hasOwn(CHECKS, id)

// ------------------------------------------------------------------------------------------------ acting on a result

/** A `code` span or a whole hint that is a shell command. */
const COMMAND = /^(sudo |npx |npm |node |separe(-server)? |git |docker |chmod |chown |mkdir |timedatectl |openssl |cat |ufw |systemctl |curl |cd |sqlite3 |pg_dump |CREATE )/

/** The shell commands of a hint: its `code` spans that are commands, or the whole hint when it is one (`chmod 600 .env`). */
export function commandsOf(hint: string): string[] {
  const spans = [...hint.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((s) => COMMAND.test(s))
  if (spans.length) return [...new Set(spans)]
  return !hint.includes('`') && !hint.includes('(') && !hint.includes(', ') && COMMAND.test(hint) ? [hint] : []
}

const projectIds = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const p = (id: string) => `/p/${encodeURIComponent(id)}`

/**
 * TES-791: where the backups of `count` projects are fixed: one project's own Settings › Data › Backups, or Server
 * admin › Backups › Projects for several. The check's hint names the same screen as its button.
 */
export const backupsScreenLabel = (count: number) => (count === 1 ? 'Settings › Data › Backups' : 'Server admin › Backups › Projects')

/** The Studio screens that fix a result that warns or fails, from its id and details. */
function screensOf(c: CheckResult): Pick<CheckResult, 'screen' | 'links' | 'call'> {
  const d = c.details ?? {}
  switch (c.id) {
    case 'backups': {
      const ids = projectIds(d.projects)
      const names = (d.names && typeof d.names === 'object' ? d.names : {}) as Record<string, string>
      return ids.length === 1 ? { screen: { label: backupsScreenLabel(1), path: `${p(ids[0])}/settings/data/backups` } }
        : { screen: { label: backupsScreenLabel(ids.length), path: '/instance/backups/projects' }, links: ids.slice(0, 12).map((id) => ({ label: names[id] ?? id, path: `${p(id)}/settings/data/backups` })) }
    }
    case 'server_backups': return { screen: /schedule|media|copy/i.test(c.message) ? { label: 'Server admin › Backups › Settings', path: '/instance/backups/settings' } : { label: 'Server admin › Backups', path: '/instance/backups/server' } }
    case 'version': case 'updater': return { screen: { label: 'Server admin › Updates', path: '/instance/updates' } }
    case 'email': return { screen: { label: 'Server admin › Email', path: '/instance/email' } }
    case 'project_email': {
      const list = (Array.isArray(d.projects) ? d.projects : []) as { id?: string; name?: string; mode?: string; ok?: boolean }[]
      const bad = list.filter((x) => x.id && (x.mode === 'failing' || x.mode === 'not_configured'))
      const shown = bad.length ? bad : list.filter((x) => x.id)
      return shown.length ? { screen: { label: 'Settings › Email', path: `${p(shown[0].id!)}/settings/email` }, ...(shown.length > 1 ? { links: shown.slice(0, 12).map((x) => ({ label: x.name ?? x.id!, path: `${p(x.id!)}/settings/email` })) } : {}) } : {}
    }
    case 'single_sign_on': return { screen: { label: 'Server admin › Sign-in methods', path: '/instance/sign-in' } }
    case 'ai': return { screen: { label: 'Server admin › AI', path: '/instance/ai/providers' } }
    case 'public_url': case 'project_hosts': return { screen: { label: 'Server admin › Site address', path: '/instance/site' } }
    case 'migrations': return { screen: { label: 'Server admin › Database & storage', path: '/instance/database' } }
    case 'media': return { screen: { label: 'Server admin › Database & storage › Stored files', path: '/instance/database/files' } }
    case 'file_moves': return { call: { label: 'Retry now', method: 'POST', path: '/v1/instance/file-moves/retry' } }
    case 'data_integrity': {
      const list = (Array.isArray(d.projects) ? d.projects : []) as { id: string; name: string; dataset: string; affected: number }[]
      const at = (x: (typeof list)[number]) => `${p(x.id)}/${encodeURIComponent(x.dataset)}/schema`
      return list.length === 1 ? { screen: { label: 'Schema › Data check', path: at(list[0]) } }
        : list.length ? { links: list.slice(0, 12).map((x) => ({ label: `${x.name} (${x.dataset})`, path: at(x), note: `${x.affected} document ${x.affected === 1 ? 'version' : 'versions'}` })) } : {}
    }
    default: return {}
  }
}

/** A result with its area, guide, the commands of its hint and, when it warns or fails, why it matters and what fixes it. */
export function describeCheck(c: CheckResult): CheckResult {
  const info: CheckInfo | undefined = isCheckId(c.id) ? CHECKS[c.id] : undefined
  const problem = c.status === 'warn' || c.status === 'fail'
  const commands = c.hint ? commandsOf(c.hint) : []
  return {
    ...c,
    ...(info ? { area: info.area, docs: info.docs } : {}),
    ...(problem && info ? { why: info.why } : {}),
    ...(problem ? screensOf(c) : {}),
    ...(commands.length ? { commands } : {}),
  }
}
