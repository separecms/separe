// WS-O (TES-202), simplified in 0.17 (WS-C): an agent policy says which MCP tools wait for a person ("require
// approval") instead of running. What a credential may do at all is its role (or custom permissions) and its dataset
// scope (src/auth/permissions.ts); the policy never widens that. A call that needs approval becomes a task in the
// Tasks queue (src/agent/tasks.ts) and runs once a person approves it.
import type { AgentPolicy } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'

export type { AgentPolicy }

/** Tool groups, so policies can name an area instead of listing tools. "admin" matches every "admin.*" group. */
export const TOOL_GROUPS: { name: string; title: string; description: string }[] = [
  { name: 'context', title: 'Orientation', description: 'get_project_context, describe_api, list_projects, whoami, search_docs, read_docs. Always allowed.' },
  { name: 'api', title: 'HTTP API (call_api)',description: 'call_api reaches the HTTP routes of the project as the agent; each call is judged by the group of the route it calls (e.g. a POST to /members counts as admin.members). call_tool runs a tool by its name; each call is judged as that tool.' },
  { name: 'content.read', title: 'Read content', description: 'Queries, documents, history, validation, assets, terms, routes, translation status, exports, the knowledge base (search_documents { knowledge }, get_page_tree, get_document { format: "text" }, get_backlinks), comments and their notifications (list_comments, list_comment_notifications).' },
  { name: 'content.write', title: 'Write drafts', description: 'Create, edit and discard drafts, translations, terms, page moves (move_page, sync_page_structure), AI actions, comments (add_comment, edit_comment, resolve_comment, delete_comment). Drafts wait in Tasks for a person.' },
  { name: 'content.publish', title: 'Publish and delete', description: 'Publish, unpublish and delete documents, merge terms. For callers that may publish also page moves (move_page, sync_page_structure), term writes (upsert_terms) and plugin tools that may write, and for everyone asset metadata (update_assets), because these change live content at once.' },
  { name: 'media', title: 'Media', description: 'Upload (URL or data URL), edit and delete assets. Edits and deletes (update_assets, delete_assets) and replace_asset with scope all also count as content.publish: they change live content at once.' },
  { name: 'media.files', title: 'Other files', description: 'Files outside the media library (comment attachments, form uploads, files of private documents, plugin sources): list_other_files, copy_file_to_library, clean_up_orphaned_files, delete_other_files. Needs files:manage. Deleting always waits for a person when an AI agent asks. Covered by "media".' }, // TES-587
  { name: 'forms', title: 'Form submissions', description: 'Read form submissions, change their status, delete them.' },
  { name: 'schema', title: 'Schema', description: 'Create, change and delete content types, rename fields, schema versions.' },
  { name: 'structure', title: 'Desk structure', description: 'Read and change the Studio desk structure.' },
  { name: 'settings', title: 'Project settings', description: 'Project name and settings, sites, languages and URLs (routing, permalinks).' },
  { name: 'plugins.config', title: 'Plugins', description: 'The plugin catalog (list_plugin_catalog, get_plugin), and for instance admins: install and uninstall bundled plugins and their checks (call_api POST /v1/instance/plugins/<name>/install, uninstall, test) and the plugin switches of every level (update_settings section "plugins"); the plugin settings pages of the instance and the project (get_plugin_settings, update_plugin_settings; secrets are write-only). "plugins" covers this and plugin tools.' },
  { name: 'plugins.tools', title: 'Plugin tools', description: 'MCP tools contributed by enabled plugins. Tools that may write also count as content.write, and as content.publish for callers that may publish; tools with a read permission run read-only.' },
  { name: 'admin.schema', title: 'Schema owner and type locks', description: 'Who owns the schema and the Structure: code (deployed from separe.config.ts) or live (set_schema_owner); locking and unlocking document types (set_type_locked).' },
  { name: 'admin.datasets', title: 'Datasets', description: 'Create, change, copy and delete datasets (copy_dataset, delete_dataset; call_api for the other dataset routes).' },
  { name: 'admin.members', title: 'Members and roles', description: 'Members, invitations and custom roles.' },
  { name: 'admin.tokens', title: 'Tokens and connections', description: 'The project\'s API tokens: list, create, change (role, datasets, types, rate limit, agent policy, custom agent) and revoke them (list_tokens, create_token, update_token, revoke_token), and revoking an agent\'s OAuth connection to the project (call_api DELETE /oauth/grants/<id>). Server tokens (scope "instance") are the group instance.' },
  { name: 'admin.discussions', title: 'Discussion moderation', description: 'Pin and lock project discussions (update_discussion with pinned or locked), manage their categories and remove other people\'s posts (call_api /discussions/categories, DELETE /discussions/posts/<id>). Project admins only; covered by "admin", so AI agents always wait for a person here.' }, // TES-585
  { name: 'admin.agents', title: 'AI agents', description: 'The project\'s AI agents: their name, switch, and (with the agents module) tools, autonomy, identity and budgets (upsert_ai_agent, set_ai_agents_paused). Covered by "admin".' }, // TES-551
  { name: 'admin.integrations', title: 'Webhooks and CORS', description: 'Webhooks (deliveries, retries, tests), CORS origins, the notifications module\'s channels and rules (list_notification_channels, upsert_notification_channel, test_notification_channel, upsert_notification_rule, …), chat app connections (upsert_chat_connection, test_chat_connection), and the digests module\'s digests (upsert_digest, preview_digest, send_digest, delete_digest).' },
  { name: 'admin.audit', title: 'Activity log', description: 'The project activity log (list_activity with its exportUrl, get_activity_event), its archives and settings, and the audit of the AI assistant\'s conversations (list_ai_runs kind conversation, or with a conversation id).' },
  { name: 'admin.firewall', title: 'Firewall', description: 'Firewall mode, presets, rules, bans and the test console (get_firewall, update_firewall, test_firewall).' }, // WS-W
  { name: 'ops.backups', title: 'Backups', description: 'Snapshots, restore, backup targets and schedules, import, revision retention (prune_revisions).' },
  { name: 'ops.copy', title: 'Promote and copy to another server', description: 'Promote datasets (promote_dataset) and copy a project to another Separe server (POST /copy-to-server through call_api).' },
  { name: 'analytics', title: 'Analytics', description: 'Traffic, latency, slow and frequent queries, request log, agent usage and alerts; with admin also analytics settings, alert rules and erasing the data.' },
  { name: 'ai', title: 'AI settings, instructions and log', description: 'The project\'s AI governance, its instructions and the AI log (get_settings and update_settings section "ai", test_ai, list_ai_instructions, upsert_ai_instruction, delete_ai_instruction, preview_ai_prompt, list_ai_agents, get_ai_usage, list_ai_calls). Using AI itself (run_agent_action, run_ai_action) is content.write.' }, // 0.37 (TES-372), TES-551
  { name: 'evals', title: 'AI evals', description: 'Eval cases of the custom AI agents and their runs (the agents module): list_ai_eval_cases, upsert_ai_eval_case, delete_ai_eval_case, run_ai_evals (dry runs on the real model; it costs model calls), get_ai_eval_run.' }, // TES-551 (M5)
  { name: 'delegation', title: 'Delegation to agents', description: 'delegate_to_agent, offered to custom agents\' runs only: hand a bounded task to another custom agent of the project and wait for its report. The other agent never has more access than the run that delegates; its own calls are judged by its own groups.' }, // TES-551 (M6)
  { name: 'ai.runs', title: 'AI agent runs', description: 'Runs of the AI agents: list and read them (list_ai_runs), and with the agents module start, pause, take over, cancel and undo background runs (start_ai_run, update_ai_run, cancel_ai_run, revert_ai_run). Covered by "ai".' }, // TES-551 (M2)
  { name: 'dashboards', title: 'Dashboards', description: 'Dashboards and their widget data: get_dashboard, get_widget_data and the starting templates (list_dashboard_templates). Arranging the project dashboard is a settings write (update_settings section "dashboard", apply_dashboard_template).' }, // TES-518, TES-640, TES-725, TES-817
  { name: 'reviews', title: 'Tasks', description: 'The Tasks queue: agent drafts, approval requests and automation approvals waiting for a person.' },
  // TES-281: automations. "automations" covers all four.
  { name: 'automations.read', title: 'Read automations', description: 'Step and trigger types, automation definitions with their failure alerts, runs, templates and version diffs (list_automation_step_types, list_automations, get_automation, list_automation_runs, get_automation_run, list_automation_templates, get_automation_version_diff; call_api: validation, alerts).' },
  { name: 'automations.write', title: 'Build automations', description: 'Save and check automation drafts and dry-run them, start one from a template and roll back to an earlier version (upsert_automation, test_automation, create_automation_from_template, restore_automation_version). Dry runs never perform side effects over MCP.' },
  { name: 'automations.manage', title: 'Enable automations', description: 'Enable and disable automations and rotate their hook keys (set_automation_enabled, rotate_automation_hook_key); with call_api delete them, set their secrets and acknowledge failure alerts. Enabling makes the automation act on its own.' },
  { name: 'automations.run', title: 'Run automations', description: 'Start runs and retry or cancel them (run_automation, retry_automation_run, cancel_automation_run).' },
  // WS-N: email. "email" covers both.
  { name: 'email.read', title: 'Read email', description: 'Email settings (never credentials), the email log, suppressions and the domain check (get_settings, list_email_messages, get_email_message; suppressions and the domain check through call_api).' },
  { name: 'email.manage', title: 'Manage email', description: 'Change email settings, send test emails, resend emails and manage suppressions (update_settings section email, send_test_email, set_email_suppression; resending through call_api).' },
  { name: 'instance', title: 'Instance', description: 'List, invite and update users; optional modules; the sign-in attempts of the security log (list_sign_ins). Instance admins only.' },
  { name: 'organizations', title: 'Organizations', description: 'Create projects in an organization, organization members and invitations, project transfers, usage and quotas, the organization email transport (create_project, get_organization, list_members, update_members, invite_members, list_roles, upsert_role and delete_role with scope "organization", get_settings and update_settings with scope "organization", create_organization for the superadmin; call_api /v1/organizations/<id>/… and POST /v1/projects/<id>/transfer).' }, // 0.18 (WS-O1)
  { name: 'instance.firewall', title: 'Instance firewall', description: 'The instance firewall and the curated lists (get_firewall, update_firewall and test_firewall with scope "instance", get_firewall with listSources and listHistory, update_firewall_lists for the sources, the check and its apply; Live traffic, client details and blocking: list_traffic, block_client, unblock_client). Covered by "instance". Instance admins only.' }, // WS-F
]
const GROUP_NAMES = new Set(TOOL_GROUPS.map((g) => g.name))

/** `writes`: every tool that changes something (not annotated read-only). */
export const WRITES = 'writes'

export const EMPTY_POLICY: AgentPolicy = { requireApproval: [] }

/** Ready-made policies for the Studio and docs. */
export const POLICY_PRESETS: Record<string, { title: string; description: string; policy: AgentPolicy }> = {
  publishing: { title: 'Ask before publishing', description: 'Publishing, unpublishing and deleting documents wait for a person, and so do moves and term writes that change published documents, asset metadata edits (live at once) and plugin tools that may write, for callers that may publish.', policy: { requireApproval: ['content.publish'] } },
  admin: { title: 'Ask before admin changes', description: 'Members, tokens, datasets, copies to another server, snapshot restores, organization and instance changes wait for a person.', policy: { requireApproval: ['writes:admin', 'writes:instance', 'writes:organizations', 'ops.copy', 'restore_snapshot'] } },
  everything: { title: 'Ask before every change', description: 'Every tool that changes something waits for a person; reading needs no approval.', policy: { requireApproval: [WRITES] } },
}

/**
 * The tool facts a policy decision needs. `also`: further groups the call counts as (TES-528: update_assets is a media
 * write and also publishing, because asset metadata is live at once).
 */
interface PolicyTool { name: string; group: string; readOnly: boolean; also?: string[]; /** TES-775: every call that changes something waits for a person, whatever the policy says (Tool.hold). */ hold?: boolean }

/** `writes:<group>`: the tools of a group that change something; its read-only tools run without approval (TES-694). */
const WRITES_OF = 'writes:'

/** Does a policy entry ("publish", "content.write", "admin", "writes:admin", "writes", "*") cover the tool? */
export function covers(entry: string, t: PolicyTool): boolean {
  if (entry === WRITES) return !t.readOnly
  if (entry.startsWith(WRITES_OF)) return !t.readOnly && covers(entry.slice(WRITES_OF.length), t)
  const inGroup = (g: string) => entry === g || g.startsWith(`${entry}.`)
  return entry === '*' || entry === t.name || inGroup(t.group) || (!t.readOnly && !!t.also?.some(inGroup))
}

type PolicyDecision = { ok: true; approval: boolean }

/** Must this tool wait for a person? Orientation tools (group "context") never do. */
export function decide(policy: AgentPolicy | null | undefined, t: PolicyTool): PolicyDecision {
  if (t.hold && !t.readOnly) return { ok: true, approval: true } // TES-775: no policy runs it without a person
  if (!policy || t.group === 'context') return { ok: true, approval: false }
  return { ok: true, approval: policy.requireApproval.some((e) => covers(e, t)) }
}

const PUBLISHING_ACTION = /^(sanity\.action\.document\.(publish|unpublish|delete)|sanity\.action\.release\.[a-z]+|separe\.action\.release\.revert|separe\.action\.document\.visibility)$/
const isDraft = (id: unknown) => typeof id === 'string' && id.startsWith('drafts.')
/**
 * Does a transaction change what is published? The facts for the "content.publish" policy group of the calls whose
 * payload decides it: the mutate and run_document_actions tools and the same routes through call_api (/data/mutate,
 * /data/actions). The rule is the write pipeline's (src/content/service.ts): only ids under `drafts.` are draft writes.
 *   - actions: publish, unpublish, delete, every release action, the release revert and the visibility action (TES-455);
 *   - mutations: every delete, a create or replace of a document that is not a draft (or has no `_id`), a patch of a
 *     document that is not a draft, and a patch by query (it may match published documents).
 * Anything that cannot be read counts as publishing: an agent that waits for approval before publishing waits here too.
 */
export function changesPublished(payload: { mutations?: unknown; actions?: unknown }): boolean {
  const { mutations, actions } = payload
  if (actions !== undefined) {
    if (!Array.isArray(actions)) return true
    if (actions.some((a) => !a || typeof a !== 'object' || typeof (a as { actionType?: unknown }).actionType !== 'string' || PUBLISHING_ACTION.test((a as { actionType: string }).actionType))) return true
  }
  if (mutations !== undefined) {
    if (!Array.isArray(mutations)) return true
    for (const m of mutations as Record<string, any>[]) {
      if (!m || typeof m !== 'object') return true
      const doc = m.create ?? m.createOrReplace ?? m.createIfNotExists
      if (doc !== undefined) { if (!doc || typeof doc !== 'object' || !isDraft(doc._id)) return true }
      else if (m.patch !== undefined) { if (!m.patch || typeof m.patch !== 'object' || !isDraft(m.patch.id)) return true }
      else return true // delete, and kinds this function does not know
    }
  }
  return actions === undefined && mutations === undefined
}

/** True when nothing waits for approval (no need to store the policy). */
export const isEmptyPolicy = (p: AgentPolicy | null | undefined): boolean => !p || !p.requireApproval.length

const ENTRY = /^(\*|(writes:)?[a-z][a-z0-9_]{0,63}(\.[a-z][a-z0-9_]{0,63})*)$/
function entries(v: unknown): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw new SepareError(400, 'bad_request', 'policy.requireApproval must be an array of tool or group names', { hint: 'e.g. { "requireApproval": ["content.publish"] }, or ["writes"] for every change' })
  for (const e of v) {
    if (typeof e !== 'string' || !ENTRY.test(e)) throw new SepareError(400, 'bad_request', `policy.requireApproval: "${String(e)}" is not a tool or group name`, { details: { groups: [...GROUP_NAMES] } })
    const group = e.startsWith(WRITES_OF) ? e.slice(WRITES_OF.length) : e
    // "writes:<group>" names a group, never a tool: a tool is read-only or it is not.
    if (group !== e && !GROUP_NAMES.has(group) && ![...GROUP_NAMES].some((g) => g.startsWith(`${group}.`))) throw new SepareError(400, 'bad_request', `policy.requireApproval: "${e}" must name a tool group after "writes:"`, { hint: 'e.g. "writes:admin": the admin tools that change something wait, its read-only tools do not', details: { groups: [...GROUP_NAMES] } })
    if (group.includes('.') && !GROUP_NAMES.has(group)) throw new SepareError(400, 'bad_request', `policy.requireApproval: unknown tool group "${e}"`, { details: { groups: [...GROUP_NAMES] } })
  }
  return [...new Set(v as string[])]
}

/** Validate a policy from JSON (HTTP body, MCP arguments): `{ requireApproval: [...] }`. */
export function normalizePolicy(input: unknown): AgentPolicy {
  if (input === undefined || input === null) return { ...EMPTY_POLICY }
  if (typeof input !== 'object' || Array.isArray(input)) throw new SepareError(400, 'bad_request', 'policy must be an object: { requireApproval: [tool or group names] }')
  const o = input as Record<string, unknown>
  const unknown = Object.keys(o).filter((k) => k !== 'requireApproval')
  if (unknown.length) {
    throw new SepareError(400, 'bad_request', `Unknown policy fields: ${unknown.join(', ')}`, {
      hint: 'A policy only lists the tools that wait for approval ({ "requireApproval": [...] }). Limit what a token can do with its role (viewer for read-only) and its datasets',
    })
  }
  return { requireApproval: entries(o.requireApproval) }
}

/** Parse a stored policy without throwing (unknown fields are ignored). */
export function storedPolicy(raw: unknown): AgentPolicy {
  if (raw === null || raw === undefined || raw === '') return { ...EMPTY_POLICY }
  try {
    const o = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { requireApproval?: unknown }
    return { requireApproval: Array.isArray(o?.requireApproval) ? o.requireApproval.filter((e): e is string => typeof e === 'string') : [] }
  } catch { return { requireApproval: [WRITES] } }
}

/**
 * No escalation: a credential an agent creates or changes waits for approval at least where the agent itself does.
 * People (no creator policy) set the policy as requested.
 */
export function withCreator(requested: AgentPolicy, creator: AgentPolicy | null | undefined): AgentPolicy {
  if (isEmptyPolicy(creator)) return requested
  return { requireApproval: [...new Set([...requested.requireApproval, ...creator!.requireApproval])] }
}

/**
 * TES-791: a group in a sentence. `noun` follows "changes to" (a `writes:<group>` entry); `act` names using the whole
 * group (a `<group>` entry). Groups not listed use their title. admin/src/lib/agent.ts (describePolicy) has the same words.
 */
const POLICY_WORDS: Record<string, { noun: string; act: string }> = {
  admin: { noun: 'project administration', act: 'project administration' },
  'admin.members': { noun: 'members', act: 'managing members' },
  'admin.tokens': { noun: 'tokens', act: 'managing tokens' },
  instance: { noun: 'the server', act: 'server administration' },
  organizations: { noun: 'organizations', act: 'organization administration' },
  'content.write': { noun: 'drafts', act: 'writing drafts' },
  'content.publish': { noun: 'published content', act: 'publishing' },
  schema: { noun: 'the content model', act: 'changing the content model' },
  'ops.copy': { noun: 'copies to another server', act: 'copying to another server' },
  'ops.backups': { noun: 'backups', act: 'backups and restores' },
}
const groupWords = (g: string) => POLICY_WORDS[g] ?? (() => { const t = TOOL_GROUPS.find((x) => x.name === g)?.title ?? g; const n = t.charAt(0).toLowerCase() + t.slice(1); return { noun: n, act: `using ${n}` } })()
/** "a", "a and b", "a, b and c". */
const listText = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/** Short human-readable summary of a policy (Studio lists, audit details), in plain words, never group keys. */
export function describePolicy(p: AgentPolicy | null | undefined): string {
  if (isEmptyPolicy(p)) return 'Runs every tool its role allows'
  const parts: string[] = []
  const changes: string[] = []
  for (const e of p!.requireApproval) {
    if (e === WRITES) parts.push('every change')
    else if (e === '*') parts.push('every tool')
    else if (e.startsWith(WRITES_OF)) changes.push(groupWords(e.slice(WRITES_OF.length)).noun)
    else parts.push(groupWords(e).act)
  }
  if (changes.length) parts.push(`changes to ${listText([...new Set(changes)])}`)
  return `Asks a person before ${listText([...new Set(parts)])}`
}
