// 0.34 (N1, TES-365): the activity log's vocabulary (internal/PLAN-0.34.md § Data model). One event answers "who did
// what, where and how": the actor, the action and its category, the surface it came through (via), the client and the
// request, the outcome, the target with its label at the time, and for content the document type, revision and the
// changed field paths (never values).

export const CATEGORIES = ['content', 'media', 'schema', 'access', 'settings', 'plugins', 'automations', 'data', 'security', 'agents', 'system'] as const
export type Category = typeof CATEGORIES[number]
/** TES-833: `chat`: a person in a team chat (the chat module): a decision from a card, linking an account. */
export const VIAS = ['studio', 'mcp', 'api', 'cli', 'automation', 'plugin', 'webhook', 'chat', 'system'] as const
export type Via = typeof VIAS[number]
export const OUTCOMES = ['success', 'denied', 'failed'] as const
export type Outcome = typeof OUTCOMES[number]
export const ACTOR_KINDS = ['user', 'token', 'agent', 'system', 'anonymous'] as const
export type ActorKind = typeof ACTOR_KINDS[number]
/**
 * TES-485: actor kinds a filter can ask for beyond the stored ones. They are derived, so they also match events
 * recorded before they existed: the three token kinds by their credential id (whatever the surface: a token over MCP is
 * stored as `agent`), automations and plugins by the surface they acted through (`via`), whoever's permissions they used.
 * `admin_as_user` is an administrator using the Studio as another person (TES-493, "see as another user"): the actor
 * is the administrator (kind `user`), `actor.as` and `details.asUser` name the person whose view they used (column
 * as_user_id). The recorder sets it for every event of a request in the mode (src/activity/log.ts, from the request
 * context's `seeAs`).
 */
export const DERIVED_ACTOR_KINDS = ['admin_as_user', 'project_token', 'organization_token', 'instance_token', 'automation', 'plugin'] as const
export const ACTOR_KIND_FILTERS = [...ACTOR_KINDS, ...DERIVED_ACTOR_KINDS] as const
export const TOKEN_ID_PREFIX: Record<string, string> = { project_token: 'tok_', organization_token: 'otk_', instance_token: 'itk_' }

/** `label` is what the log stored (a person's name, else their email; a token's label). Read routes add `email` for people. */
export interface ActivityActor {
  kind: ActorKind; id: string | null; label: string | null; email?: string | null
  /** TES-371: for an API token, the person who created it (the event detail only; recorded as details.tokenCreatedBy). */
  createdBy?: { id: string; name: string | null; email: string | null } | null
  /** TES-485/TES-493: the person an administrator acted as (actor is the administrator). */
  as?: { id: string; label: string | null } | null
  /**
   * 0.121 (H): the person an agent credential acts for: a personal access token or an OAuth connection (pat_…), a
   * one-project OAuth grant, an instance-level call of a person's credential. Stored as behalf_user_id with the name at
   * the time (details.onBehalfOf); read routes add the current name, the email for readers who see member emails, and
   * `removed` when the account is gone. Project, organization and instance tokens act for nobody (none).
   */
  onBehalfOf?: { id: string; name: string | null; email?: string | null; removed?: boolean } | null
  /**
   * 0.121 (H): the credential of an agent or token event and whether it still exists (the event detail only):
   * personal_token, oauth_connection, personal (gone, kind unknown), oauth_grant, project_token, organization_token, instance_token.
   */
  credential?: { type: string; exists?: boolean } | null
}

/** One document of a bulk event (a transaction or an MCP tool call over several documents). */
export interface ActivityDocument {
  id: string
  type?: string | null
  label?: string | null
  /** published, edited, created, deleted, … (the verb of document.<verb>) */
  action: string
  revision?: string | null
  changes?: string[]
}

export interface ActivityEvent {
  id: string
  /** The time of the event; for coalesced edits the last save. */
  ts: string
  /** Coalesced edits: the first save (null otherwise). */
  firstTs: string | null
  /** Coalesced edits: the number of saves (1 otherwise). */
  count: number
  projectId: string | null
  organizationId: string | null
  dataset: string | null
  category: Category
  action: string
  outcome: Outcome
  via: Via
  client: string | null
  requestId: string | null
  actor: ActivityActor
  target: { type: string | null; id: string | null; label: string | null }
  docType: string | null
  revision: string | null
  summary: string
  /** Changed field paths (content events), never values. */
  changes: string[] | null
  ip: string | null
  userAgent: string | null
  /** Redacted details; bulk events carry `documents` (ActivityDocument[]) and `total`. */
  details: Record<string, unknown> | null
  /** TES-700: browser, system, device and country of the client (the client details module; added when read, never stored in the event). */
  clientDetails?: { browser: string | null; os: string | null; device: string | null; country: string | null; at: string }
}

/** The prefix of an action before its first dot, mapped to a category; a few actions are categorized by name. */
const BY_ACTION: Record<string, Category> = {
  'dataset.copied': 'data', 'dataset.promote': 'data', 'dataops.copied_to_server': 'data', 'analytics.erased': 'data', 'submissions.erased': 'data', 'activity.exported': 'data', 'activity.archived': 'data', 'activity.purged': 'data',
  'instance.plugin_installed': 'plugins', 'instance.plugin_uninstalled': 'plugins', 'instance.plugin_options_updated': 'plugins', 'instance.plugins': 'plugins',
  'request.denied': 'security',
  'instance.sign_in_methods_updated': 'security', // TES-537: which ways to sign in are on
  'instance.security_log_updated': 'security', 'security.exported': 'data', // TES-767: Security › Sign-ins and Live traffic
  'instance_token.denied': 'security', // TES-475: a refused use (expired, revoked, outside the IP allowlist)
  'ai.settings_updated': 'settings', // 0.37 (TES-372)
  'plugin_settings.updated': 'plugins', // 2026-11-17: a project's plugin settings page
  // TES-485
  'project.plugins': 'plugins', 'project.settings_file_pushed': 'settings', 'project.plugin_job_cancelled': 'plugins', 'translation.settings_updated': 'settings',
  'redirect.settings_updated': 'settings', 'submissions.exported': 'data',
  'search.reindexed': 'data', // TES-432: a rebuild of the search index
  'type.locked': 'schema', 'type.unlocked': 'schema', // TES-684: type locks
  'task.approval_recorded': 'content', // TES-771: an approval that waits for more people
  'knowledge.settings_updated': 'settings', 'knowledge.build_started': 'agents', 'knowledge.build_finished': 'agents', 'knowledge.build_cancelled': 'agents', 'knowledge.issue_resolved': 'content', 'knowledge.issue_dismissed': 'content', // TES-763
}
const BY_PREFIX: Record<string, Category> = {
  document: 'content', release: 'content', schedule: 'content', history: 'content', dictionary: 'content',
  asset: 'media', media: 'media', visibility: 'media' /* TES-509: file moves */,
  schema: 'schema',
  member: 'access', role: 'access', invite: 'access', token: 'access', agent_token: 'access', instance_token: 'access', oauth: 'access', user: 'access', cors: 'access',
  profile: 'access', // TES-483: user profiles
  preview_link: 'access', // TES-561: who shared what with someone outside
  plugin: 'plugins',
  automation: 'automations', automation_secret: 'automations',
  dataops: 'data', snapshot: 'data', backup_schedule: 'data', backup_target: 'data', items: 'data', activity: 'settings',
  auth: 'security', firewall: 'security', see_as: 'security',
  mcp: 'agents', agent: 'agents', agent_approval: 'agents', ai: 'agents', chat: 'agents' /* TES-833 */,
  project: 'settings', dataset: 'settings', webhook: 'settings', notification: 'settings', email: 'settings', analytics: 'settings', instance: 'settings', organization: 'settings',
  // TES-485
  translation: 'content', redirect: 'content', view: 'content', calendar: 'content' /* TES-501 */, comment: 'content' /* TES-521 */, template: 'content', discussion: 'content' /* TES-585 */, structure: 'settings', form: 'settings', cache: 'settings', feeds: 'settings' /* 0.99 (TES-557) */, dashboard: 'settings' /* TES-725 */,
}

export function categoryOf(action: string): Category {
  if (BY_ACTION[action]) return BY_ACTION[action]
  if (/^organization\.(member|invite|token)\./.test(action)) return 'access'
  return BY_PREFIX[action.split('.')[0]] ?? 'system'
}

