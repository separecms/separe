// Server admin › Database & storage (2026-11-16): which part of Separe owns a table, from its name. Used for the size-by-area bar, the
// area filter of the table browser and the MCP tool get_instance_status { part: "database" }. One list, in sidebar order; a table that
// matches nothing is "other". Tables of analytics.db are always "analytics", of firewall-shared.db always "firewall".

export type AreaId = 'content' | 'history' | 'identity' | 'activity' | 'analytics' | 'ai' | 'automations' | 'email' | 'webhooks' | 'backups' | 'firewall' | 'plugins' | 'forms' | 'system' | 'other'

export interface AreaDef { id: AreaId; label: string; description: string }

export const AREAS: AreaDef[] = [
  { id: 'content', label: 'Content', description: 'Documents, projects, datasets, releases, routes, redirects, translations, schema versions and the search index' },
  { id: 'history', label: 'History', description: 'Revisions and transactions of every document' },
  { id: 'identity', label: 'Identity', description: 'Users, sessions, roles, tokens, OAuth, organizations' },
  { id: 'activity', label: 'Activity', description: 'The activity log and its archives' },
  { id: 'analytics', label: 'Analytics', description: 'Requests, rollups, queries and alerts (analytics.db)' },
  { id: 'ai', label: 'AI', description: 'AI calls, conversations, proposals and agent approvals' },
  { id: 'automations', label: 'Automations', description: 'Automations, their versions, runs, steps and tasks' },
  { id: 'email', label: 'Email', description: 'Email log, events, settings and suppressions' },
  { id: 'webhooks', label: 'Webhooks', description: 'Webhooks and their deliveries' },
  { id: 'backups', label: 'Backups', description: 'Backup history, targets, schedules and snapshots' },
  { id: 'firewall', label: 'Firewall', description: 'Firewall settings, lists, bans and the shared state of several processes' },
  { id: 'plugins', label: 'Plugins', description: 'Plugin storage and plugin secrets' },
  { id: 'forms', label: 'Forms', description: 'Form submissions bookkeeping' },
  { id: 'system', label: 'System', description: 'Migrations, settings and the database\'s own tables' },
  { id: 'other', label: 'Other', description: 'Tables no area claims (plugins may add their own)' },
]

const BY_ID = new Map(AREAS.map((a) => [a.id, a]))
export const areaLabel = (id: AreaId) => BY_ID.get(id)?.label ?? id

/** Exact names first, then prefixes; the first match wins. */
const EXACT: Record<string, AreaId> = {
  documents: 'content', datasets: 'content', projects: 'content', releases: 'content', release_documents: 'content', trash: 'content',
  redirects: 'content', route_paths: 'content', i18n_dictionary: 'content', schema_versions: 'content', structure_versions: 'content',
  asset_uploads: 'content', asset_folders: 'content', asset_phashes: 'content', document_schedules: 'content', saved_views: 'content',
  presence: 'content', // TES-434: who has a document open (ephemeral)
  preview_links: 'content', // TES-561
  revisions: 'history', transactions: 'history', revision_retention_runs: 'history',
  users: 'identity', sessions: 'identity', client_details: 'identity', // TES-700
  user_tickets: 'identity', user_totp: 'identity', recovery_codes: 'identity', two_factor_prompts: 'identity', // TES-835
  email_changes: 'identity',
  invitations: 'identity', memberships: 'identity', roles: 'identity', api_tokens: 'identity', cors_origins: 'identity',
  audit_log: 'activity', activity_archives: 'activity',
  snapshots: 'backups',
  meta: 'system', scheduler_leases: 'system', _migrations: 'system', _migrations_applied: 'system',
}
const PREFIXES: [string, AreaId][] = [
  ['translation_', 'content'], ['search_', 'content'], // TES-432: the search index
  ['personal_token', 'identity'], ['oauth_', 'identity'], ['organization', 'identity'],
  ['ai_', 'ai'], ['agent_', 'ai'], ['knowledge_', 'ai'], // TES-763: knowledge builds and issues
  ['automation', 'automations'],
  ['email_', 'email'],
  ['webhook', 'webhooks'],
  ['backup_', 'backups'],
  ['firewall_', 'firewall'],
  ['plugin_', 'plugins'],
  ['form_', 'forms'],
  ['sqlite_', 'system'], ['pg_', 'system'],
]

/** The area of a table of database `db` ('main', 'analytics' or 'firewall'). */
export function areaOf(db: string, table: string): AreaId {
  if (db === 'analytics') return 'analytics'
  if (db === 'firewall') return 'firewall'
  const t = table.toLowerCase()
  // organization_email is the email settings of an organization, not identity.
  if (t === 'organization_email') return 'email'
  if (EXACT[t]) return EXACT[t]
  for (const [p, a] of PREFIXES) if (t.startsWith(p)) return a
  return 'other'
}
