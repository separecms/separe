// TES-716: every action type of the activity log and its plain-language sentence. One sentence per event ("Published
// “Readable type on small sites” (post)"); the actor is shown next to it, so sentences never name who acted. The keys
// of SUMMARIES are the action types: ActivityAction is their union (plus `plugin.<name>.<action>`, which plugins name),
// and app.activity.record() takes only an ActivityAction, so an action without a sentence does not typecheck
// (test/activity-summaries.test.ts also scans the sources). A family whose events read alike shares one pattern
// (family()); modules that word their own sentence (comments, discussions, notes, releases) pass `summary` and these
// are what an event without one reads.

import { PLATFORM_TITLES, type ChatPlatform } from '../chat/types.ts'

type D = Record<string, any>
/** A sentence from the event's details and its target's label (else its id; '' when it has neither). */
export type Sentence = (d: D, label: string, target: { type?: string | null; id?: string | null; label?: string | null }) => string

export const quote = (s: string | null | undefined) => (s ? `“${s.length > 120 ? s.slice(0, 120) + '…' : s}”` : '')
/** TES-472: a document in a sentence: its title in quotes, else its id (private documents keep no title). */
export const docName = (label: string | null | undefined, id: string | null | undefined) => (label ? quote(label) : id || 'a document')
export const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
/** "3 documents", "1 document". */
const count = (n: unknown, one: string, many = `${one}s`) => { const x = num(n); return x === null ? `some ${many}` : `${x} ${x === 1 ? one : many}` }
const chatTitle = (p: unknown): string => PLATFORM_TITLES[p as ChatPlatform] ?? str(p) ?? 'chat'
/** " (title, slug)": the names of changed fields or settings, never values. */
const fields = (v: unknown, max = 6) => (Array.isArray(v) && v.length ? ` (${v.slice(0, max).map(String).join(', ')}${v.length > max ? ', …' : ''})` : '')
/** The noun with its name: "the webhook “Deploy”", else "a webhook". */
const the = (noun: string, name: unknown, a = 'a') => (str(name) ? `the ${noun} ${quote(str(name))}` : `${a} ${noun}`)
/** TES-561: what a preview link shares: "the release “Spring”", "“Our story”", "logo.svg and 2 more", else "a document". */
const previewTarget = (d: D, l: string) => (d.kind === 'release' ? the('release', l) : d.kind === 'files' ? l || 'files' : l ? quote(l) : 'a document')
/** The first name-like detail, else the target's label. */
const named = (d: D, l: string, ...keys: string[]) => { for (const k of keys) { const v = str(d[k]); if (v) return v } return l || null }
/** TES-889: a part of the notifications module at its place: "the digests of this project". */
const partName = (d: D) => `${d.part === 'digests' ? 'every digest' : d.part === 'chat' ? 'the chat app' : 'the notification rules'} of ${d.level === 'instance' ? 'the server' : `this ${d.level === 'organization' ? 'organization' : 'project'}`}`
/** Modules and plugins switched on and off: { seo: true, forms: false } → "seo on, forms off". */
const switched = (v: unknown) => { const e = v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === 'boolean') : []; return e.length ? `: ${e.slice(0, 6).map(([k, x]) => `${k} ${x ? 'on' : 'off'}`).join(', ')}${e.length > 6 ? ', …' : ''}` : '' }
/** TES-830: a brand image slot in words. */
const brandSlot = (v: unknown) => (v === 'logoDark' ? 'dark logo' : v === 'mark' ? 'brand mark' : 'logo')
const fromTo = (d: D) => (str(d.from) && str(d.to) ? ` from ${d.from} to ${d.to}` : str(d.to) ? ` to ${d.to}` : '')
const errorOf = (d: D) => { const m = str(d.message) ?? str(d.error); return m ? `: ${clip(m.replace(/_/g, m === d.error ? ' ' : '_'), 160)}` : '' }

/**
 * One family: `<ns>.<verb>` for each verb, worded "<Verb words> <what>" (a string) or by its own function.
 * family('webhook', { created: 'Created', … }, (d, l) => the('webhook', named(d, l, 'name'))) → "Created the webhook “Deploy”".
 */
function family<const N extends string, const V extends Record<string, string | Sentence>>(ns: N, verbs: V, what: Sentence = () => ''): { [K in keyof V & string as `${N}.${K}`]: Sentence } {
  const out: Record<string, Sentence> = {}
  for (const [verb, v] of Object.entries(verbs)) out[`${ns}.${verb}`] = typeof v === 'function' ? v : (d, l, t) => `${v} ${what(d, l, t)}`.trim()
  return out as { [K in keyof V & string as `${N}.${K}`]: Sentence }
}

// ------------------------------------------------------------------------------------------------ content and media
const DOC_VERBS: Record<string, string> = {
  published: 'Published', unpublished: 'Unpublished', deleted: 'Deleted', discarded: 'Discarded the draft of', restored: 'Restored', duplicated: 'Duplicated',
  translated: 'Created a translation', created: 'Created', edited: 'Edited', changed: 'Changed', scheduled: 'Scheduled', updated: 'Changed',
  purged: 'Permanently deleted', // 0.40 (TES-387): deleted from the Trash
}
const ASSET_VERBS: Record<string, string> = { uploaded: 'Uploaded', replaced: 'Replaced', updated: 'Updated', deleted: 'Deleted', restored: 'Restored', purged: 'Permanently deleted' }
/** The verbs of document.<verb> and asset.<verb> events (src/activity/content.ts, src/content/trash.ts); bulk = several verbs in one write. */
export const CONTENT_VERBS = ['published', 'unpublished', 'deleted', 'discarded', 'restored', 'duplicated', 'translated', 'replaced', 'uploaded', 'created', 'edited', 'updated', 'purged', 'bulk'] as const
export type ContentVerb = typeof CONTENT_VERBS[number]

/**
 * A content or media event's sentence. `n` documents for bulk events. 0.121 (H): the MCP tool is not part of the
 * sentence (the event's details.tool; the Studio shows it in its own place); `tool` is accepted and ignored.
 */
export function contentSummary(o: { action: string; label?: string | null; type?: string | null; id?: string | null; n?: number; tool?: string | null; untitled?: string | null }): string {
  const [ns, verb] = o.action.split('.')
  if (ns === 'asset') {
    const v = ASSET_VERBS[verb] ?? 'Changed'
    if ((o.n ?? 1) > 1) return `${v} ${o.n} assets`
    return `${v} ${o.label ? quote(o.label) : o.id ?? 'an asset'}`
  }
  if (verb === 'bulk' || (o.n ?? 1) > 1) {
    const v = verb === 'bulk' ? 'Changed' : DOC_VERBS[verb] ?? 'Changed'
    return `${v === 'Discarded the draft of' ? 'Discarded the drafts of' : v} ${o.n ?? 0} documents`
  }
  const v = DOC_VERBS[verb] ?? 'Changed'
  // TES-884: a document without a title reads "Created an untitled post", not its id.
  if (!o.label && o.untitled) return verb === 'translated' ? `Created an untitled ${typeNoun(o.untitled)} translation` : `${v} an untitled ${typeNoun(o.untitled)}`
  const what = o.label ? quote(o.label) : o.id ?? 'a document'
  return `${v} ${what}${o.type ? ` (${o.type})` : ''}`
}
/** A type's title inside a sentence: "Blog post" → "blog post"; an acronym stays ("FAQ entry"). */
export const typeNoun = (title: string) => (/^[A-Z][a-z]/.test(title) ? title.charAt(0).toLowerCase() + title.slice(1) : title)
const content = (ns: 'document' | 'asset') => Object.fromEntries(CONTENT_VERBS.map((v) => [`${ns}.${v}`,
  ((d, _l, t) => contentSummary({ action: `${ns}.${v}`, label: t.label, id: t.id, n: num(d.total) ?? (Array.isArray(d.documents) ? d.documents.length : undefined) })) satisfies Sentence])) as Record<`${typeof ns}.${ContentVerb}`, Sentence>

// ------------------------------------------------------------------------------------------------ agents (MCP)
/** "edit_document" → "Edit document": a tool without a recorded title (events recorded before 0.121). */
const toolWords = (t: string) => { const w = t.replace(/_/g, ' '); return w.charAt(0).toUpperCase() + w.slice(1) }

/**
 * 0.121 (H): an MCP tool call in plain words. call_api names the route it called ("Called PATCH /v1/projects/…/i18n"),
 * other tools their title. A failure or denial adds the error's message (else its code in words) once; the outcome
 * itself is the event's `outcome`, which the Studio shows as a badge.
 */
function toolSummary(d: D, read = false): string {
  const args = (d.args && typeof d.args === 'object' ? d.args : {}) as Record<string, unknown>
  const route = d.tool === 'call_api' && typeof args.method === 'string' && typeof args.path === 'string' ? `${args.method.toUpperCase()} ${clip(args.path, 120)}` : null
  const name = typeof d.title === 'string' && d.title ? `“${d.title}”` : `“${toolWords(String(d.tool ?? 'a tool'))}”`
  const why = typeof d.message === 'string' && d.message ? clip(d.message.replace(/\s+/g, ' ').trim(), 160) : typeof d.error === 'string' && d.error ? d.error.replace(/_/g, ' ') : ''
  const tail = why ? `: ${why}` : ''
  if (d.outcome === 'denied') return `${route ? `Was not allowed to call ${route}` : `Was not allowed to run ${name}`}${tail}`
  if (d.outcome === 'error') return `${route ? `Tried to call ${route}` : `Tried to run ${name}`}${tail}`
  if (d.outcome === 'approval_required') return `Asked a person to approve ${route ?? name}`
  if (d.dryRun) return `Checked ${route ?? name} without saving (dry run)`
  return route ? `Called ${route}` : `${read ? 'Read with' : 'Ran'} ${name}`
}

/** TES-693: why a remembered confirmation ended early (auth.step_up_remember_ended details.reason). */
const REMEMBER_ENDS: Record<string, string> = {
  asked: 'chose "Ask me again"', password_changed: 'the password changed', two_factor_changed: 'two-factor authentication changed',
  signed_out_everywhere: 'signed out everywhere', email_changed: 'the email address changed', admin_changed_account: 'an administrator changed the account',
}
const person = (d: D, l: string) => named(d, l, 'email', 'user') ?? 'someone'
/** TES-835: the level of a two-factor policy entry (an organization's or project's entry is scoped already). */
const levelText = (v: unknown) => (v === 'instance' ? ' for the server' : '')
const automation = (d: D, l: string) => the('automation', named(d, l, 'title', 'name'), 'an')
const release = (_d: D, l: string) => the('release', l)

// ------------------------------------------------------------------------------------------------ the catalogue
const SUMMARIES = {
  ...content('document'),
  ...content('asset'),
  'document.mentioned': (d, l, t) => `Mentioned ${num(d.mentioned) === 1 ? 'a person' : count(d.mentioned, 'person', 'people')} in ${docName(t.label, t.id)}`,

  // Activity log
  'activity.exported': (d) => d.archive ? `Downloaded the activity archive of ${d.archive}` : `Exported ${d.rows ?? 'the'} activity events${d.format ? ` as ${String(d.format).toUpperCase()}` : ''}`,
  'activity.archived': (d) => `Archived ${d.events ?? 0} activity events of ${d.month ?? 'a month'}`,
  'activity.purged': (d) => `Deleted ${d.events ?? 0} activity events past the retention period (archive off)`,
  'activity.settings_updated': (d, _l, t) => `${d.reset ? 'Reset' : 'Changed'} the activity log settings${t.type === 'instance' ? ' of the server' : t.type === 'organization' ? ' of the organization' : ''}`,
  'instance.logging_limits_updated': (d) => `${d.reset ? 'Reset' : 'Changed'} what projects and organizations may log (logging limits)`,

  // Agents, agent credentials and approvals
  'mcp.tool': (d) => toolSummary(d),
  'mcp.read': (d) => toolSummary(d, true),
  'request.denied': (d) => `Was not allowed to ${d.method ?? 'call'} ${d.route ?? ''}${d.required ? `: needs ${d.required}` : typeof d.message === 'string' && d.message ? `: ${clip(d.message, 160)}` : d.error ? `: ${String(d.error).replace(/_/g, ' ')}` : ''}`.replace(/\s+/g, ' ').trim(),
  'agent.action': (d) => `Ran the agent action ${d.details?.action ?? d.action ?? ''}`.trim(),
  'agent.review_approved': (d) => `Approved an agent's change${d.details?.proposedBy ? ` by ${d.details.proposedBy}` : ''}`,
  'agent.review_rejected': (d) => `Rejected an agent's change${d.details?.proposedBy ? ` by ${d.details.proposedBy}` : ''}`,
  ...family('agent_approval', {
    approved: (d) => `Approved a held agent call${str(d.tool) ? ` to ${d.tool}` : ''}${str(d.agent) ? ` by ${quote(d.agent)}` : ''}`,
    rejected: (d) => `Rejected a held agent call${str(d.tool) ? ` to ${d.tool}` : ''}${str(d.agent) ? ` by ${quote(d.agent)}` : ''}`,
    failed: (d) => `Approved a held agent call${str(d.tool) ? ` to ${d.tool}` : ''} that then failed${str(d.error) ? `: ${String(d.error).replace(/_/g, ' ')}` : ''}`,
  }),
  'agent_connection.revoked': (d, l) => `Revoked the agent connection ${quote(named(d, l, 'label', 'client'))}${str(d.user) ? ` of ${d.user}` : ''}`,
  ...family('agent_token', { created: 'Created', revoked: 'Revoked', updated: (d, l) => `Changed ${the('personal access token', named(d, l, 'label'))}${fields(d.fields)}` },
    (d, l) => the('personal access token', named(d, l, 'label'))),
  'token.agent_linked': (d, l) => (d.agent?.name ? `Linked the API token ${quote(named(d, l, 'label'))} to the agent ${quote(d.agent.name)}` : `Unlinked the API token ${quote(named(d, l, 'label'))} from its agent`),
  'token.created': (d, l) => `Created the API token ${quote(d.label ?? l)}`,
  'token.deleted': (d, l) => `Deleted the API token ${quote(d.label ?? l)}`,
  'token.policy_changed': (d, l) => `Changed what agents may do with the API token ${quote(named(d, l, 'label'))}`,
  'token.write_scope_changed': (d, l) => `${d.writeScope ? 'Changed' : 'Removed'} the write limit of the API token ${quote(named(d, l, 'label'))}`,
  'token.types_changed': (d, l) => `Changed the document types of the API token ${quote(named(d, l, 'label'))}${fields(d.types)}`,
  ...family('oauth', {
    grant_updated: (d, l) => `${d.writeScope ? 'Changed' : 'Removed'} the write limit of ${quote(named(d, l, 'client')) || 'a connected app'}`,
    grant_revoked: (d, l) => `Revoked the OAuth access of ${quote(named(d, l, 'client')) || 'an app'}`,
    grant_replaced: (d, l) => `Replaced the earlier OAuth access of ${quote(named(d, l, 'client')) || 'an app'} with its new connection`, // TES-899
    request_approved: (_d, l) => `Approved the connection request of ${quote(l) || 'an agent'}`,
    request_denied: (_d, l) => `Denied the connection request ${l}`.trim(),
  }),

  // AI
  'ai.settings_updated': (d) => `Changed the AI settings${fields(d.fields)}`, // 0.37 (TES-372)
  'ai.log_viewed': (d, l) => `Viewed the AI call ${d.callId ?? l}${d.feature ? ` (${d.feature})` : ''}`,
  ...family('ai', {
    action_created: 'Added', action_updated: 'Changed', action_deleted: 'Deleted',
  }, (_d, l) => the('saved AI action', l)),
  'ai.action_run': (d, _l, t) => `Ran a saved AI action on ${docName(t.label, t.id)}${num(d.changes) !== null ? ` (${count(d.changes, 'change')})` : ''}`,
  ...family('ai', { agent_created: 'Created', agent_updated: 'Changed', agent_deleted: 'Deleted' }, (_d, l) => the('AI agent', l, 'an')),
  'ai.agent_paused': (d, l) => `Turned off ${the('AI agent', l, 'an')}${str(d.code) ? `: ${String(d.code).replace(/_/g, ' ')}` : ''}`,
  'ai.agents_paused': (_d, l) => `Paused ${l ? `the ${l}` : 'the AI agents'}`,
  'ai.agents_resumed': (_d, l) => `Resumed ${l ? `the ${l}` : 'the AI agents'}`,
  'ai.personas_updated': (_d, l) => `Changed ${l ? `the ${l}` : "the AI assistant's personas"}`,
  'ai.built_in_instructions_updated': (d, l) => `Switched “Write like a person” ${d.enabled === false ? 'off' : d.enabled === true ? 'on' : 'back to the inherited setting'}${l ? ` for ${l}` : ''}`,
  'ai.assistant_message': () => 'Asked the AI assistant',
  'ai.call_approved': (d) => `Approved an AI agent's call${str(d.tool) ? ` to ${d.tool}` : ''}`,
  'ai.call_rejected': (d) => `Rejected an AI agent's call${str(d.tool) ? ` to ${d.tool}` : ''}`,
  'ai.conversation_deleted': () => 'Deleted an AI assistant conversation',
  'ai.conversation_moved': () => 'Opened an assistant conversation in Craft', // TES-1000
  'ai.conversation_viewed': () => 'Viewed an AI assistant conversation',
  ...family('ai', { eval_case_created: 'Added', eval_case_updated: 'Changed', eval_case_deleted: 'Deleted' }, (_d, l) => the('eval case', l, 'an')),
  'ai.eval_run_started': (d) => `Started an AI eval run${num(d.cases) !== null ? ` (${count(d.cases, 'case')})` : ''}`,
  'ai.eval_run_finished': () => 'Finished an AI eval run',
  'ai.eval_run_cancelled': () => 'Cancelled an AI eval run',
  'ai.feedback_added': (d) => `Rated an AI answer${d.rating === 'up' ? ' helpful' : d.rating === 'down' ? ' not helpful' : ''}`,
  ...family('ai', {
    instruction_created: 'Added', instruction_updated: 'Changed', instruction_deleted: 'Deleted', instruction_restored: 'Restored an earlier version of',
    instruction_proposed: 'Proposed', instruction_accepted: 'Accepted', instruction_rejected: 'Rejected',
    instruction_expired: (_d, l) => `${l ? `The AI instruction ${quote(l)}` : 'An AI instruction'} expired`,
  }, (_d, l) => the('AI instruction', l, 'an')),
  'ai.proposal_applied': (d, _l, t) => `Applied an AI schema proposal${t.id ? ` to ${t.id}` : ''}${fields(d.types)}`,
  'ai.proposal_discarded': () => 'Discarded an AI proposal',
  'ai.proposal_undone': (_d, l) => `Undid an AI schema change${l ? `: ${l}` : ''}`,
  'ai.assistant_mode_changed': (d) => (d.mode === 'do' ? 'Let the assistant make safe changes without a click' : 'Set the assistant to ask before every change'),
  'ai.proposal_sent_to_tasks': (_d, l) => `Sent an AI schema proposal to the Inbox${l ? `: ${l}` : ''}`,
  'ai.run_started': (d, l) => `Started ${l && l !== 'AI run' ? `the AI agent ${quote(l)}` : 'an AI agent run'}${d.dryRun ? ' (dry run)' : ''}`,
  'ai.run_finished': (d) => str(d.stoppedAt) ? 'An AI agent run stopped at a limit before it finished' : `An AI agent run ended${str(d.status) ? ` (${String(d.status).replace(/_/g, ' ')})` : ''}`,
  'ai.run_cancelled': () => 'Cancelled an AI agent run',
  'ai.run_paused': () => 'Paused an AI agent run', // TES-844
  'ai.run_resumed': () => 'Resumed a paused AI agent run', // TES-844
  'ai.run_taken_over': (d) => `Took over an AI agent run${num(d.drafts) ? ` (${d.drafts} ${d.drafts === 1 ? 'draft' : 'drafts'} to finish)` : ''}`, // TES-844
  'ai.run_reverted': (d) => `Reverted ${num(d.step) !== null ? `step ${d.step} of ` : 'the changes of '}an AI agent run`,
  'ai.run_replayed': (d, l) => `Replayed a run of ${l ? `the AI agent ${quote(l)}` : 'an AI agent'}${str(d.mode) ? ` (${String(d.mode).replace(/_/g, ' ')})` : ''}`, // TES-772
  'ai.run_continued': (_d, l) => `Continued a stopped run of ${l ? `the AI agent ${quote(l)}` : 'an AI agent'}`, // TES-932
  'ai.agent.escalated': (d, l) => `${l ? `The AI agent ${quote(l)}` : 'An AI agent'} asked a person${str(d.reason) ? `: ${String(d.reason)}` : ''}`, // TES-773
  'ai.agent.acted': (d, l) => `${l ? `The AI agent ${quote(l)}` : 'An AI agent'} ran ${str(d.tool) ?? 'a tool'} and notified its starter`, // TES-773
  'ai.run_viewed': () => 'Viewed an AI agent run',
  'ai.agent_template_created': (_d, l) => `Added the AI agent template ${l ? quote(l) : ''}`.trim(), // TES-551 (M6)
  'ai.agent_template_updated': (_d, l) => `Changed the AI agent template ${l ? quote(l) : ''}`.trim(),
  'ai.agent_template_deleted': (_d, l) => `Deleted the AI agent template ${l ? quote(l) : ''}`.trim(),
  'ai.recipe_installed': (d, l) => `Installed the workflow recipe ${l ? quote(l) : ''}${Array.isArray(d.created) && d.created.length ? ` (${d.created.length} new agents)` : ''}`.replace(/\s+/g, ' ').trim(),
  'ai.agent_template_copied': (d, l) => `Added the AI agent ${l ? quote(l) : ''} from the ${d.builtIn ? 'built-in' : 'organization'} template ${str(d.template) ? quote(String(d.template)) : ''}`.replace(/\s+/g, ' ').trim(), // TES-844: builtIn
  // TES-773: standing goals of agents (the label is the goal's title).
  ...family('ai', { goal_created: 'Added', goal_updated: 'Changed', goal_deleted: 'Deleted' }, (_d, l) => the('standing goal', l)),
  'ai.goal_checked': (d, l) => `Checked ${the('standing goal', l)}${num(d.missing) !== null ? `: ${count(d.missing, 'document')} miss it` : ''}`,
  'ai.goal_fix_started': (d, l) => `Started the fixes of ${the('standing goal', l)}${d.mode === 'act' ? '' : ' as proposals'}${Array.isArray(d.documents) ? ` (${count(d.documents.length, 'document')})` : ''}`,
  'ai.goal.issues_found': (d, l) => `${((x: string) => x[0].toUpperCase() + x.slice(1))(the('standing goal', l))} found ${num(d.count) !== null ? count(d.count, 'document') : 'documents'} that miss it`, // TES-773
  'ai.run_delegated': (d, l) => `An AI agent${str(d.from) ? ` (${String(d.from)})` : ''} handed a task to ${l ? `the AI agent ${quote(l)}` : 'another AI agent'}`, // TES-551 (M6)
  ...family('instance', {
    ai_updated: (d) => `Changed the server's AI settings${fields(d.fields)}`, ai_reset: () => 'Reset the server\'s AI settings',
    ai_telemetry_updated: (d) => `${d.enabled === false ? 'Turned off' : 'Changed'} the AI trace export`, ai_telemetry_tested: () => 'Tested the AI trace export',
  }),
  'user.ai_data_exported': () => 'Downloaded their AI data',
  'user.ai_preferences_read': (d, l) => `Read the AI preferences of ${l ?? 'a user'}${str(d.reason) ? ` (${String(d.reason)})` : ''}`, // TES-551: an instance admin's audited read

  // Analytics and client details
  'analytics.alert_tested': () => 'Sent a test analytics alert',
  'analytics.erased': (d) => `Erased the analytics data${num(d.rows) !== null ? ` (${count(d.rows, 'row')})` : ''}`,
  'analytics.exported': (d) => `Exported analytics${str(d.view) ? ` (${d.view})` : ''}${str(d.format) ? ` as ${String(d.format).toUpperCase()}` : ''}`,
  'analytics.settings_updated': (d) => `Changed the analytics settings${fields(d.fields)}`,
  'client_details.settings_updated': () => 'Changed the client details settings',

  // Sign-in and accounts
  'auth.login': () => 'Signed in',
  'auth.login_failed': (d) => `Failed sign-in${d.email ? ` for ${d.email}` : ''}${d.method === 'sso' ? ' with single sign-on' : ''}${str(d.explanation) ? `: ${d.explanation}` : ''}`,
  'auth.logout': () => 'Signed out',
  'auth.step_up_link_sent': (d) => `Asked for a confirmation link${d.action ? ` to ${d.action}` : ''}`, // TES-537
  'auth.step_up': () => 'Confirmed it was them with a link sent by email', // TES-537
  'auth.step_up_remembered': (d) => `Confirmed it was them and chose not to be asked again for ${typeof d.minutes === 'number' ? `${d.minutes} minutes` : 'a while'} in this session`, // TES-693
  'auth.step_up_remember_ended': (d) => `Is asked to confirm sensitive changes again${REMEMBER_ENDS[String(d.reason)] ? ` (${REMEMBER_ENDS[String(d.reason)]})` : ''}`, // TES-693
  'auth.magic_link_sent': (d) => `Asked for a sign-in link${d.email ? ` for ${d.email}` : ''}`, // TES-537
  'auth.magic_link_requested': (d) => `Asked for a sign-in link${d.email ? ` for ${d.email}` : ''}; none was sent (no active account)`, // TES-767: the security log only
  'auth.address_refused': () => 'Refused outside the allowed addresses', // TES-993: the security log only
  'auth.token_address_refused': (d) => `Refused ${d.token ? `the token "${d.token}"` : 'a token or an agent'} outside the allowed addresses`, // TES-993: the security log only
  'auth.2fa.enabled': () => 'Turned on two-factor authentication',
  'auth.2fa.disabled': () => 'Turned off two-factor authentication',
  'auth.2fa.recovery_regenerated': () => 'Made new two-factor recovery codes',
  'auth.2fa.recovery_used': (d) => `Signed in with a two-factor recovery code${num(d.remaining) !== null ? ` (${count(d.remaining, 'code')} left)` : ''}`,
  'auth.2fa.reset': (d, l) => `Reset the two-factor authentication of ${person(d, l)}`,
  // TES-835: required two-factor authentication.
  'auth.2fa.policy_updated': (d) => d.required === false ? `Stopped requiring two-factor authentication${levelText(d.level)}` : `Required two-factor authentication${levelText(d.level)} for ${Array.isArray(d.roles) && d.roles.length ? d.roles.join(', ') : 'everyone'}${num(d.graceDays) !== null ? ` (${count(d.graceDays, 'day')} to set it up)` : ''}${num(d.affected) !== null ? `: ${count(d.affected, 'person', 'people')} without it` : ''}`,
  'auth.2fa.reminders_sent': (d) => `Sent ${count(d.count, 'two-factor reminder')}${levelText(d.level)}`,
  'auth.email.change_requested': (d) => `Asked to change their email address${str(d.newEmail) ? ` to ${d.newEmail}` : ''}`,
  'auth.email.changed': (d) => `Changed their email address${fromTo(d)}`,
  'auth.password.changed': () => 'Changed their password',
  'auth.password.reset': () => 'Set a new password with a reset link',
  'auth.password.reset_requested': (d) => `Asked for a password reset link${d.email ? ` for ${d.email}` : ''}`,
  'auth.session.revoked': () => 'Signed out a session',
  'instance.sign_in_methods_updated': (d) => { const ch = (d.changes ?? {}) as Record<string, boolean>; const name = (k: string) => (k === 'magic_link' ? 'the magic link' : k === 'password' ? 'password sign-in' : k); return `Turned ${Object.entries(ch).map(([k, v]) => `${name(k)} ${v ? 'on' : 'off'}`).join(' and ') || 'sign-in methods'}` },
  // TES-993: how many addresses, never which: agents may read the activity log and not the list.
  'instance.allowed_addresses_updated': (d) => {
    const parts = [
      d.enabled !== undefined ? `turned the limit ${d.enabled ? 'on' : 'off'}` : null, d.credentials !== undefined ? `${d.credentials ? 'extended it to' : 'took it off'} tokens and agents` : null,
      num(d.added) ? `added ${count(d.added, 'entry', 'entries')}` : null, num(d.removed) ? `removed ${count(d.removed, 'entry', 'entries')}` : null, num(d.notes) ? `changed ${count(d.notes, 'note')}` : null,
    ].filter(Boolean)
    return `Changed the allowed addresses${parts.length ? `: ${parts.join(', ')}` : ''}${num(d.entries) !== null ? ` (${count(d.entries, 'entry', 'entries')} on the list)` : ''}`
  },
  ...family('user', {
    created: (d, l) => `Created the account of ${person(d, l)}${d.instanceAdmin ? ' (instance admin)' : ''}`,
    deleted: (d, l) => `Deleted the account of ${person(d, l)}`,
    disabled: (d, l) => `Disabled the account of ${person(d, l)}`,
    enabled: (d, l) => `Enabled the account of ${person(d, l)}`,
    promoted: (d, l) => `Made ${person(d, l)} an instance admin`,
    demoted: (d, l) => `Took instance admin rights from ${person(d, l)}`,
    email_changed: (d, l) => `Changed the email address of ${d.from ?? l}${d.to ? ` to ${d.to}` : ''}`, // TES-377
    password_set: (d, l) => `Set a new password for ${d.email ?? l}`, // TES-377
    reset_link: (d, l) => `Made a password reset link for ${person(d, l)}${d.emailed ? ' and emailed it' : ''}`,
    notifications_updated: () => 'Changed their email notifications',
    unsubscribed: (d) => `Unsubscribed from ${str(d.kind) ? `${String(d.kind).replace(/_/g, ' ')} ` : ''}emails`,
    updated: (d) => `Changed the account${str(d.name) ? ` name to ${quote(d.name)}` : ''}`,
  }),
  // TES-483: user profiles (the fields that changed are named, never their values)
  'profile.updated': (d, l) => `${d.self ? 'Updated their profile' : `Updated the profile of ${quote(l)}`}${fields(d.fields)}`,
  'profile.avatar_updated': (d, l) => (d.self ? 'Changed their profile picture' : `Changed the profile picture of ${quote(l)}`),
  'profile.avatar_removed': (d, l) => (d.self ? 'Removed their profile picture' : `Removed the profile picture of ${quote(l)}`),
  'profile.published': (d, l) => `Made the profile of ${quote(l)} public on the website${d.slug ? ` (${d.slug})` : ''}`,
  'profile.unpublished': (_d, l) => `Made the profile of ${quote(l)} no longer public on the website`,
  // TES-493: See as another user (the target is the person; the actor is the admin).
  'see_as.started': (d, l) => `Started seeing Separe as ${quote(l ?? d.user)}${d.readOnly === false ? ', with changes allowed' : ' (read-only)'}`,
  'see_as.ended': (d, l) => `Stopped seeing Separe as ${quote(l ?? d.user)}${d.reason === 'expired' ? ' (time limit)' : d.reason === 'signed_out' ? ' (signed out)' : d.reason === 'revoked' ? ' (no longer allowed)' : ''}`,
  'see_as.changes_allowed': (d, l) => `Allowed changes as ${quote(l ?? d.user)}`,
  'see_as.changes_disallowed': (d, l) => `Back to read-only as ${quote(l ?? d.user)}`,

  // Members, roles and invitations of a project
  'member.added': (d, l) => `Added ${d.email ?? l} as ${d.role ?? 'member'}`,
  'member.removed': (d, l) => `Removed ${d.email ?? l} from the project`,
  'member.handed_over': (d, l) => `Handed over what ${d.email ?? l} had to ${str(d.toEmail) ?? 'somebody else'}: ${[num(d.planned) && count(d.planned, 'planned publish', 'planned publishes'), num(d.documents) && count(d.documents, 'document'), num(d.access) && `full access to ${count(d.access, 'document')}`].filter(Boolean).join(', ')}`, // TES-985
  'member.exported': (d) => `Exported ${d.selected ? 'the selected' : 'the'} members${typeof d.count === 'number' ? ` (${d.count})` : ''}${d.format ? ` as ${String(d.format).toUpperCase()}` : ''}`,
  'member.role_changed': (d, l) => `Changed the role of ${d.email ?? l}${d.role ?? d.to ? ` to ${d.role ?? d.to}` : ''}`,
  'member.onboarding_reset': (d, l) => `Showed the welcome to ${d.email ?? l} again`, // TES-778
  'invite.created': (d, l) => `Invited ${d.email ?? l}${str(d.role) ? ` as ${d.role}` : ''}`,
  'invite.resent': (d, l) => `Sent the invitation to ${d.email ?? l} again`,
  'invite.revoked': (d, l) => `Withdrew the invitation of ${d.email ?? l}`,
  'invite.accepted': (d) => `Accepted the invitation${str(d.role) ? ` as ${d.role}` : ''}`,
  ...family('role', { created: 'Created', updated: (d, l) => `Changed ${the('role', named(d, l, 'name'))}${fields(d.changed)}`, deleted: 'Deleted' }, (d, l) => the('role', named(d, l, 'name'))),

  // Organizations
  'organization.created': (d, l) => `Created the organization ${quote(named(d, l, 'name'))}`,
  'organization.deleted': (d, l) => `Deleted the organization ${quote(named(d, l, 'name'))}`,
  'organization.updated': (d) => `Changed the organization${fields(d.fields)}`,
  'organization.suspended': () => 'Suspended the organization',
  'organization.unsuspended': () => 'Lifted the suspension of the organization',
  'organization.modules': (d) => `Changed the modules of the organization${switched(d.changes)}`,
  'organization.plugins': (d) => `Changed the plugins of the organization${switched(d.changes)}`,
  'organization.email_updated': (d) => `Changed the organization's email settings${fields(d.fields)}`,
  // TES-864: the organization's AI connections (never a key's value)
  'organization.ai_updated': (d) => `Changed the organization's AI connections${fields(d.fields)}`,
  'organization.ai_reset': () => 'Removed the organization\'s AI connections',
  'organization.email_reset': () => 'Reset the organization\'s email settings',
  // TES-925: the organization backup policy
  'organization.backup.policy': (d) => d.enabled === false ? 'Turned the organization\'s backup policy off' : d.turnedOn ? 'Turned the organization\'s backup policy on' : `Changed the organization's backup policy${fields(d.fields)}`,
  'organization.backup.failed': (d) => `Backups of ${count(d.projects, 'project')} failed or are late`,
  'organization.sign_in_alert': (d) => `${d.failures ? count(d.failures, 'failed sign-in') : 'Many failed sign-ins'} in ${count(d.minutes, 'minute')} against ${str(d.account) ? d.account : 'a member'}`,
  ...family('organization.backup.target', { created: 'Added', updated: 'Changed', deleted: 'Deleted' }, (d) => the('organization backup target', d.name, 'an')),
  'organization.backup.kept_deleted': (d) => `${d.forgotten ? 'Took' : 'Deleted'} ${count(d.snapshots, 'snapshot')} of the deleted project ${quote(d.name)}${d.forgotten ? ' off the list' : ''}`,
  'organization.brand_updated': (d) => `${d.removed ? 'Removed' : 'Changed'} the organization's ${brandSlot(d.slot)}`, // TES-830
  'organization.invite.created': (d, l) => `Invited ${d.email ?? l} to the organization${str(d.role) ? ` as ${d.role}` : ''}`,
  'organization.invite.resent': (d, l) => `Sent the organization invitation to ${d.email ?? l} again`,
  'organization.invite.revoked': (d, l) => `Withdrew the organization invitation of ${d.email ?? l}`,
  // TES-582: single sign-on. The reasons are sentences of src/auth/sso/reasons.ts.
  'organization.sso_updated': (d) => `Changed single sign-on${fields(d.fields)}`,
  'organization.sso_enabled': (d) => (d.settings ? 'Switched single sign-on to the tested settings' : 'Turned single sign-on on'),
  'organization.sso_disabled': (d) => `Turned single sign-on off${d.via === 'cli' ? ' on the server' : ''}`,
  'organization.sso_deleted': () => 'Deleted the single sign-on connection',
  'organization.sso_required': (d) => (d.required === false ? `Stopped requiring single sign-on${str(d.because) ? `: ${d.because}` : ''}` : 'Required single sign-on'),
  'organization.sso_tested': (d) => (d.ok ? 'Tested single sign-on: it works' : `Tested single sign-on: it failed${str(d.explanation) ? ` (${d.explanation})` : ''}`),
  'organization.sso_domain_added': (d) => `Added the domain ${str(d.domain) ? d.domain : ''} to single sign-on`,
  'organization.sso_domain_verified': (d) => `${d.by === 'admin' ? 'Confirmed' : 'Verified'} the domain ${str(d.domain) ? d.domain : ''} for single sign-on`,
  'organization.sso_domain_removed': (d) => `Removed the domain ${str(d.domain) ? d.domain : ''} from single sign-on`,
  'organization.sso_reach_updated': (d) => (d.reach === 'server' ? 'Let single sign-on open the whole server' : 'Limited single sign-on to its organization'),
  'organization.sso_linked': (d, l) => `Connected ${person(d, l)} to their sign-in at the provider`,
  'organization.sso_unlinked': (d, l) => `Disconnected ${person(d, l)} from their sign-in at the provider`,
  'organization.sso_emergency_sign_in': (d, l) => `Signed in without single sign-on as an emergency administrator: ${person(d, l)}`,
  'organization.member.added': (d, l) => `Added ${person(d, l)} to the organization${str(d.role) ? ` as ${d.role}` : ''}`,
  'organization.member.removed': (d, l) => `Removed ${person(d, l)} from the organization`,
  'organization.member.role_changed': (d, l) => `Changed the organization role of ${person(d, l)}${str(d.to) ? ` to ${d.to}` : ''}`,
  'organization.role.created': (d, l) => `Created the organization role ${quote(named(d, l, 'name'))}`,
  'organization.role.updated': (d, l) => `Changed the organization role ${quote(named(d, l, 'name'))}${fields(d.changed)}`,
  'organization.role.deleted': (d, l) => `Deleted the organization role ${quote(named(d, l, 'name'))}`,
  'organization.token.created': (d, l) => `Created the organization token ${quote(named(d, l, 'label'))}`,
  'organization.token.updated': (d, l) => `Changed the organization token ${quote(named(d, l, 'label'))}`,
  'organization.token.deleted': (d, l) => `Deleted the organization token ${quote(named(d, l, 'label'))}`,

  // Projects, datasets and their settings
  'project.created': (d) => `Created the project ${quote(d.name)}${str(d.snapshot) ? ` from a snapshot${str(d.sourceName) ? ` of ${quote(d.sourceName)}` : ''}` : ''}`,
  'project.updated': (d) => `Changed the project${Array.isArray(d.settings) && d.settings.length ? ` settings (${d.settings.join(', ')})` : ''}`,
  'project.trashed': (d) => `Deleted the project ${quote(d.name)}`.trim() + (str(d.restoreUntil) ? ` (it can be restored until ${str(d.restoreUntil)!.slice(0, 10)})` : ''),
  'project.restored': (d) => `Restored the deleted project ${quote(d.name)}`.trim(),
  'project.deleted': (d) => `Deleted the project ${quote(d.name)} for good`.replace('  ', ' '),
  'project.archived': (d) => `Archived the project ${quote(d.name)}`.trim(),
  'project.unarchived': (d) => `Took the project ${quote(d.name)} out of the archive`.replace('  ', ' '),
  'project.transferred': (d) => `Moved the project ${quote(d.name)} to another organization`.replace('  ', ' '),
  'project.i18n_updated': (d) => `Changed the language settings${fields(d.fields)}`,
  'project.sites_updated': (d) => `Changed the sites of the project${fields(d.sites)}${num(d.assigned) ? ` and gave ${count(d.assigned, 'document')} to a site` : ''}`,
  'project.brand_updated': (d) => `${d.removed ? 'Removed' : 'Changed'} the project's ${brandSlot(d.slot)}`, // TES-830
  // TES-771: approval rules, approvals that wait for more people, review requests.
  'project.approval_rules_updated': (d) => `Changed the approval rules${num(d.count) !== null ? ` (${count(d.count, 'rule')})` : ''}`,
  'organization.approval_rules_updated': (d) => `Changed the organization's approval rules${num(d.count) !== null ? ` (${count(d.count, 'rule')})` : ''}`,
  'instance.approval_rules_updated': (d) => `Changed the server's approval rules${num(d.count) !== null ? ` (${count(d.count, 'rule')})` : ''}`,
  'task.approval_recorded': (d, l) => `Approved ${l ? quote(l) : 'a task'}${num(d.need) !== null ? ` (${num(d.have)} of ${d.need} approvals)` : ''}`,
  // TES-584: the review before a document goes live.
  'review.requested': (_d, l, t) => `Asked for the review of ${docName(l ?? t.label, t.id)} before it is published`,
  'review.approved': (d, l, t) => `Approved ${docName(l ?? t.label, t.id)}${d.published ? ' and published it' : ' for publishing'}`,
  'review.rejected': (d, l, t) => `Did not approve ${docName(l ?? t.label, t.id)}${str(d.comment) ? `: ${d.comment}` : ''}`,
  'review.cancelled': (_d, l, t) => `Withdrew the review request of ${docName(l ?? t.label, t.id)}`,
  'review.exception': (d, l, t) => `Allowed ${docName(l ?? t.label, t.id)} to be published without the review${str(d.reason) ? `: ${d.reason}` : ''}`,
  'document.review_requested': (d, _l, t) => `Asked ${count(Array.isArray(d.users) ? d.users.length : d.users, 'person', 'people')} to review ${docName(t.label, t.id)}`,
  // TES-725: the project dashboard's definition.
  'dashboard.updated': (d) => `${d.via === 'code' ? 'Deployed' : 'Changed'} the ${d.scope === 'organization' ? 'organization' : 'project'} dashboard${d.via === 'code' ? ' from code' : ''}${num(d.widgets) !== null ? ` (${count(d.widgets, 'widget')} in ${count(d.sections, 'section')})` : ''}`,
  'dashboard.reset': (d) => `Reset the ${d.scope === 'organization' ? 'organization' : 'project'} dashboard to the default`,
  // TES-817 (K3): the dashboards an organization saves as templates.
  'dashboard.template_saved': (d, l) => `${d.replaced ? 'Updated' : 'Saved'} the dashboard template ${quote(l)}`,
  'dashboard.template_deleted': (_d, l) => `Deleted the dashboard template ${quote(l)}`,
  // TES-725 (0.135): who arranges the dashboard: code (separe.config.ts) or live (the Studio).
  'dashboard.owner_changed': (d) => `Changed where the project dashboard is arranged${str(d.owner) ? ` (${d.owner})` : ''}`,
  'project.routes_rebuilt': () => 'Rebuilt the URL routes of the documents',
  'project.modules': (d) => `Changed the modules of the project${switched(d.changes)}`,
  'project.plugins': (d) => `Changed the plugins of the project${switched(d.changes)}`,
  'project.plugin_job_cancelled': (d) => `Cancelled the plugin job ${quote(d.name) || d.job || ''}${str(d.plugin) ? ` of ${d.plugin}` : ''}`.replace(/\s+/g, ' ').trim(),
  'project.settings_file_pushed': (d) => `Applied a settings file${num(d.changes) !== null ? ` (${count(d.changes, 'change')})` : ''}`,
  'project.embed_token_set': () => 'Set the project\'s Meta embed token',
  'project.embed_token_removed': () => 'Removed the project\'s Meta embed token',
  'plugin_settings.updated': (d, l) => `Changed the settings of ${d.plugin ?? l}${d.page ? ` (${d.page})` : ''}`, // 2026-11-17
  'dataset.created': (d, l) => `Created the dataset ${l}${str(d.visibility) ? ` (${d.visibility})` : ''}`.trim(),
  'dataset.updated': (_d, l) => `Changed the dataset ${l}`.trim(),
  'dataset.deleted': (_d, l) => `Deleted the dataset ${l}`.trim(),
  'dataset.copied': (d, l) => `Copied the dataset ${d.from ?? '?'} to ${d.to ?? l}`,
  'dataset.promote': (d, l) => `Promoted the dataset ${d.from ?? '?'} to ${l}`,
  ...family('mcp_server', { // TES-1012
    created: (d, l) => `Made the MCP server ${quote(named(d, l, 'title'))}`,
    updated: (d, l) => (d.enabled === false ? `Turned off the MCP server ${quote(named(d, l, 'title'))}` : `Changed the MCP server ${quote(named(d, l, 'title'))}${fields(d.changed)}`),
    deleted: (d, l) => `Deleted the MCP server ${quote(named(d, l, 'title'))}`,
    token_created: (d, l) => `Made the token ${quote(d.label)} for the MCP server ${quote(named(d, l, 'title'))}${d.writes ? ' (it can write)' : ''}`,
    token_deleted: (d, l) => `Deleted the token ${quote(d.label)} of the MCP server ${quote(named(d, l, 'title'))}`,
    disconnected: (d, l) => `Disconnected ${d.client ?? 'an app'}${str(d.user) ? ` of ${d.user}` : ''} from the MCP server ${quote(named(d, l, 'title'))}`,
  }),
  'cors.added': (d, l) => `Allowed requests from ${d.origin ?? l}${d.allowCredentials ? ' (with credentials)' : ''}`,
  'cors.removed': (d, l) => `Stopped allowing requests from ${d.origin ?? l}`,
  'cache.invalidated': (d) => `Cleared the cached responses${str(d.dataset) ? ` of ${d.dataset}` : ''}`,
  'search.reindexed': (d) => `Rebuilt the search index${fields(d.datasets)}`, // TES-432
  'history.pruned': (d) => `Removed ${count(d.deleted, 'revision')} past the history retention`,
  'data_integrity.cleaned': (d) => `Cleaned up ${count(d.cleaned, 'data problem')}${fields(d.kinds)}`,
  'template.default_set': (d, l) => `Set the default template of ${l}${str(d.template) ? ` to ${quote(d.template)}` : ''}`,
  'structure.updated': (d) => `Changed the Studio structure${num(d.version) !== null ? ` (version ${d.version})` : ''}`,
  'structure.reset': () => 'Reset the Studio structure to the default',
  'feeds.settings_updated': (d) => `Changed the feed settings${fields(d.fields)}`, // 0.99 (TES-557)
  'feeds.websub_failed': (d) => `Could not notify the WebSub hub${str(d.hub) ? ` ${d.hub}` : ''}${errorOf(d)}`,
  'form.created': (_d, l) => `Created the form ${quote(l)}`.trim(),
  'form.updated': (d, l) => `Changed the form ${quote(l)}${fields(d.fields)}`,
  'submissions.erased': (d) => `Erased ${count(d.count, 'form submission')}${str(d.type) ? ` of ${d.type}` : ''}${d.reason === 'retention' ? ' (retention)' : ''}`,
  'submissions.exported': (d, l) => `Exported ${count(d.submissions, 'form submission')}${l ? ` of ${l}` : ''}`,

  // Schema
  'schema.saved': (d) => `Saved the schema (version ${d.version ?? '?'}${num(d.changes) ? `, ${count(d.changes, 'change')}` : ''})`,
  'schema.owner_changed': (d) => `Changed where the schema is edited${str(d.owner) ? ` (${d.owner})` : ''}`,
  'schema.rename_field': (d, l) => `Renamed the field ${d.from ?? '?'} to ${d.to ?? '?'}${l ? ` in ${l}` : ''}`,
  // TES-684: type locks (the Studio's override; the schema's options.locked is a schema.saved)
  'type.locked': (d, l) => d.reset ? `Returned ${quote(d.type ?? l)} to the schema's lock (locked)` : `Locked the document type ${quote(d.type ?? l)}${d.note ? `: ${d.note}` : ''}`,
  'type.unlocked': (d, l) => d.reset ? `Returned ${quote(d.type ?? l)} to the schema's setting (unlocked)` : `Unlocked the document type ${quote(d.type ?? l)}${d.until ? ` until ${d.until}` : ''}${d.note ? `: ${d.note}` : ''}`,
  ...family('view', {
    saved: 'Saved', deleted: 'Deleted',
    exported: (d) => `Exported a view${num(d.rows) !== null ? ` (${count(d.rows, 'row')})` : ''}${d.format ? ` as ${String(d.format).toUpperCase()}` : ''}`,
    header_saved: (_d, l) => `Changed the list columns of ${l || 'a document type'}`,
  }, (_d, l) => the('view', l)),

  // Releases and schedules (the release service words its own sentences; these read events without one)
  ...family('release', {
    created: 'Created', updated: 'Changed', published: 'Published', scheduled: 'Scheduled', unscheduled: 'Unscheduled', rescheduled: 'Moved the date of',
    archived: 'Archived', unarchived: 'Took out of the archive', deleted: 'Deleted', reverted: 'Reverted',
    document_added: (_d, l) => `Added a document to ${release(_d, l)}`, document_removed: (_d, l) => `Removed a document from ${release(_d, l)}`,
    failed: (d, l) => `Could not publish ${release(d, l)}${errorOf(d)}`,
    waiting: (d, l) => `Held back ${release(d, l)} at its time: whoever scheduled it may not publish it`, // TES-981
  }, release),
  ...family('schedule', {
    created: 'Scheduled the publishing of', cancelled: 'Cancelled the scheduled publishing of', rescheduled: 'Moved the scheduled publishing of',
    published: 'Published as scheduled', unpublished: 'Unpublished as scheduled',
    failed: (d, l) => `Could not run the scheduled change of ${l || 'a document'}${errorOf(d)}`,
    waiting: (_d, l) => `Held back the scheduled change of ${l || 'a document'}: whoever planned it may not publish it`, // TES-981
  }, (d, l) => (l || str(d.documentId) || 'a document')),
  // TES-556: restricted documents (who may open a document; the people are in details, never in the sentence)
  ...family('document_access', {
    restricted: (_d, l, t) => `Restricted ${docName(t.label, t.id ?? l)} to chosen people`,
    updated: (_d, l, t) => `Changed who has access to ${docName(t.label, t.id ?? l)}`,
    opened: (_d, l, t) => `Opened ${docName(t.label, t.id ?? l)} to every member`,
    // TES-852: a lock (everyone reads it, only its people edit it)
    locked: (_d, l, t) => `Locked ${docName(t.label, t.id ?? l)}`,
    unlocked: (_d, l, t) => `Unlocked ${docName(t.label, t.id ?? l)}`,
  }, (_d, l) => l || 'a document'),
  'calendar.rescheduled': (d, l, t) => `Moved the planned date of ${docName(t.label, t.id ?? l)}${str(d.to) ? ` to ${d.to}` : ''}`,
  ...family('calendar', { feed_created: 'Created', feed_revoked: 'Revoked' }, (_d, l) => the('calendar feed', l)),
  // TES-561: preview links. The target's label is the shared document's or release's title; the link's own label
  // ("for whom") is in the details. The secret of the link is never part of an event.
  ...family('preview_link', {
    // TES-821: no time in the sentence (the reader's zone is not the server's); details.expiresAt has it as data.
    created: (d, l) => `Shared a preview link of ${previewTarget(d, l)}`,
    updated: (d, l) => `Changed a preview link of ${previewTarget(d, l)}`,
    revoked: (d, l) => (d.reason === 'target_deleted' ? `Revoked the preview links of ${previewTarget(d, l)} (it was deleted)` : `Revoked a preview link of ${previewTarget(d, l)}`),
    settings_updated: () => 'Changed the preview link settings',
  }),

  // Collaboration: comments, discussions, notes
  'comment.created': (_d, _l, t) => `Commented on ${docName(t.label, t.id)}`,
  ...family('comment', {
    edited: 'Edited a comment', resolved: 'Resolved a comment thread', reopened: 'Reopened a comment thread', trashed: 'Moved a comment to the Trash',
    restored: 'Restored a comment from the Trash', purged: 'Deleted a comment for good',
  }, (_d, _l, t) => (t.label || t.id ? `on ${docName(t.label, t.id)}` : '')),
  ...family('discussion', {
    started: 'Started', updated: 'Changed', trashed: 'Moved to the Trash', restored: 'Restored', purged: 'Deleted for good',
    pinned: 'Pinned', unpinned: 'Unpinned', locked: 'Locked', unlocked: 'Unlocked',
    replied: (_d, l) => `Replied in ${the('discussion', l)}`, answered: (_d, l) => `Marked the answer of ${the('discussion', l)}`,
    unanswered: (_d, l) => `Took back the answer of ${the('discussion', l)}`, post_edited: (_d, l) => `Edited a reply in ${the('discussion', l)}`,
    post_trashed: (_d, l) => `Moved a reply of ${the('discussion', l)} to the Trash`, post_restored: (_d, l) => `Restored a reply of ${the('discussion', l)}`,
    post_purged: (_d, l) => `Deleted a reply of ${the('discussion', l)} for good`,
  }, (_d, l) => the('discussion', l)),
  ...family('discussion', { category_created: 'Created', category_updated: 'Changed', category_deleted: 'Deleted' }, (_d, l) => the('discussion category', l)),
  ...family('note', {
    created: 'Wrote', updated: 'Updated', deleted: 'Deleted', purged: 'Deleted for good', restored: 'Restored', moved: 'Moved to another notebook',
    linked: 'Changed the documents linked from', pinned: 'Pinned', unpinned: 'Unpinned', shared: 'Shared', made_personal: 'Made personal',
    subscribers_added: 'Added subscribers to', subscribers_removed: 'Removed subscribers from',
    reminder_set: 'Set a reminder on', reminder_removed: 'Removed a reminder from', reminder_sent: 'Sent the reminder of',
  }, (_d, l) => the('note', l)),
  ...family('notebook', { created: 'Created', updated: 'Changed', deleted: 'Deleted' }, (_d, l) => the('notebook', l)),
  'notes.erased': (d) => `Erased ${count(d.notes, 'personal note')} of a deleted account`,

  // Translation, redirects, dictionary
  'translation.settings_updated': () => 'Changed the translation settings',
  ...family('translation', { glossary_created: 'Added', glossary_updated: 'Changed', glossary_deleted: 'Deleted' }, (_d, l) => (l ? `the glossary entry ${quote(l)}` : 'a glossary entry')),
  ...family('translation', { job_created: 'Started', job_cancelled: 'Cancelled', job_resumed: 'Resumed' }, (_d, l) => (l ? `the translation job ${quote(l)}` : 'a translation job')),
  'redirect.settings_updated': () => 'Changed the redirect settings',
  'redirect.created': (d, l) => `Added a redirect${str(d.from) ? ` from ${d.from}` : l ? ` from ${l}` : ''}${str(d.to) ? ` to ${d.to}` : ''}`,
  'redirect.updated': (d, l) => `Changed the redirect${str(d.from) ? ` from ${d.from}` : l ? ` ${l}` : ''}`,
  'redirect.deleted': (d) => `Deleted ${num(d.count) !== null ? count(d.count, 'redirect') : 'redirects'}`,
  'redirect.imported': (d) => `Imported ${num(d.created) !== null ? count(d.created, 'redirect') : num(d.count) !== null ? count(d.count, 'redirect') : 'redirects'}`,
  'dictionary.updated': (d) => `Changed the dictionary${Array.isArray(d.updated) || Array.isArray(d.created) ? ` (${count((d.created?.length ?? 0) + (d.updated?.length ?? 0), 'entry', 'entries')})` : ''}`,
  'dictionary.deleted': (d) => `Deleted ${Array.isArray(d.deleted) ? count(d.deleted.length, 'dictionary entry', 'dictionary entries') : 'dictionary entries'}`,
  'dictionary.register': (d) => `Added ${Array.isArray(d.created) ? count(d.created.length, 'new dictionary key') : 'new dictionary keys'}`,

  // Media
  ...family('media', { folder_created: 'Created', folder_deleted: 'Deleted', folder_moved: 'Moved', folder_visibility: (d, l) => `Made ${the('media folder', l)} ${d.visibility === 'private' ? 'private' : 'public'}`, folder_renamed: (_d, l) => `Renamed a media folder to ${quote(l) || 'a new name'}` }, (_d, l) => the('media folder', l)),
  'file.copied_to_library': (_d, l) => `Copied ${quote(l) || 'a file'} to the media library`,
  'file.deleted': (d, l) => `Deleted ${count(d.count, 'file')}${l ? ` of ${l}` : ''}`,
  'files.orphans_cleaned': (d) => `Deleted ${count(d.count, 'orphaned file')}`,
  // TES-509: file moves (files follow the visibility of their documents)
  'visibility.files_failed': (d) => `Files could not follow their document's visibility after ${d.attempts ?? 'several'} tries${d.stillPublic ? '; a private document\'s file may still be public' : ''}${d.error ? `: ${d.error}` : ''}`,
  'visibility.files_retried': (d) => `Retried ${d.retried ?? 0} waiting file move${d.retried === 1 ? '' : 's'}: ${d.done ?? 0} done${d.failed ? `, ${d.failed} failed again` : ''}`,

  // Automations
  'automation.saved': (d, l) => `Saved ${automation(d, l)}${num(d.version) !== null ? ` (version ${d.version})` : ''}`,
  'automation.enabled': (d, l) => `Enabled ${automation(d, l)}`,
  'automation.disabled': (d, l) => `Disabled ${automation(d, l)}`,
  'automation.deleted': (d, l) => `Deleted ${automation(d, l)}`,
  'automation.paused': (d, l) => `Paused ${automation(d, l)}${str(d.code) ? `: ${String(d.code).replace(/_/g, ' ')}` : ''}`,
  'automation.approval_requested': (d, l) => `Asked for approval to turn on ${automation(d, l)}`,
  'automation.hook_secret_set': (d, l) => `Set the webhook secret of ${automation(d, l)}`,
  'automation.hook_secret_cleared': (d, l) => `Removed the webhook secret of ${automation(d, l)}`,
  'automation.hook_key_rotated': (d, l) => `Made a new webhook address for ${automation(d, l)}`,
  'automation.run': (d, l) => { const n = named(d, l, 'title', 'name'); return `${n ? `Automation ${quote(n)}` : 'An automation'} changed ${d.documents ?? 'some'} document${d.documents === 1 ? '' : 's'}` },
  'automation.retried': (d, l) => `Retried a run of ${automation(d, l)}`,
  // TES-774: a run ended failed after its retries (or timed out); the Inbox notifies about it.
  'automation.run.failed': (d, l) => `A run of ${automation(d, l)} ${d.status === 'timed_out' ? 'timed out' : 'failed'}${str(d.stepId) ? ` at step ${d.stepId}` : ''}${str(d.errorCode) ? ` (${String(d.errorCode).replace(/_/g, ' ')})` : ''}`,
  'automation.version_restored': (d, l) => `Restored version ${d.from ?? '?'} of ${automation(d, l)} as version ${d.version ?? '?'}`,
  'automation.created_from_template': (d, l) => `Created ${automation(d, l)} from the template ${quote(str(d.templateTitle) ?? str(d.template) ?? '')}`,
  'automation.run_cancelled': (d, l) => `Cancelled a run of ${automation(d, l)}`,
  'automation.task_decided': (d, l) => `Decided a task of ${automation(d, l)}${str(d.decision) ? ` (${d.decision})` : ''}`,
  'automation.alert_acknowledged': (d, l) => `Acknowledged the failure alert of ${automation(d, l)}`,
  ...family('automation_secret', { created: 'Added', updated: 'Changed', deleted: 'Deleted' }, (d, l) => the('automation secret', named(d, l, 'name'), 'an')),

  // Backups, snapshots, data operations
  ...family('backup_schedule', {
    create: (d) => `Created a backup schedule${str(d.cron) ? ` (${d.cron})` : ''}`, update: (d) => `Changed a backup schedule${d.enabled === false ? ' (off)' : ''}`,
    delete: 'Deleted a backup schedule', run: 'Ran a backup schedule now',
  }),
  ...family('backup_target', { create: 'Added', update: 'Changed', delete: 'Deleted' }, (d) => the('backup target', d.name)),
  ...family('snapshot', {
    // TES-736: the kind, and the label a person gave it.
    create: (d) => d.kind === 'safety' ? 'Made a safety snapshot' : d.kind === 'deploy' ? 'Made a snapshot to copy to another server' : d.kind === 'migration' ? 'Made a snapshot before a migration'
      : d.schedule ? 'Made a scheduled snapshot' : `Made a snapshot${str(d.label) ? ` ${quote(String(d.label))}` : ''}`,
    copy: (d) => `Copied a snapshot${str(d.to) ? ` to ${d.to}` : ''}`, delete: 'Deleted a snapshot', download: 'Downloaded a snapshot',
    prune: (d) => `Pruned old snapshots${num(d.deleted) !== null ? ` (${count(d.deleted, 'snapshot')})` : ''}`, restore: 'Restored a snapshot',
  }),
  ...family('dataops', {
    export: (d) => `Exported ${d.kind === 'dataset' ? 'a dataset' : 'content'}`, import: (d) => `Imported content${str(d.format) ? ` (${d.format})` : ''}`,
    import_notion: (d) => `Imported ${count(d.documents, 'document')} from Notion`, copied_to_server: (d) => `Copied a snapshot to another server${str(d.target) ? ` (${d.target})` : ''}`,
  }),
  'backups.project.on': () => 'Included the project in the server backups',
  'backups.project.off': () => 'Left the project out of the server backups',
  'backups.settings': (d) => `Changed the server backup settings${fields(d.changed)}`,
  'backups.server.create': () => 'Made a server backup',
  'backups.server.delete': () => 'Deleted a server backup',
  'backups.server.download': () => 'Downloaded a server backup',
  'backups.server.verify': (d) => `Checked a copy of a server backup${d.ok === true ? ' (intact)' : d.ok === false ? ' (damaged)' : ''}`,
  'backups.server.restore.requested': () => 'Asked to restore a server backup',
  'backups.server.restore.started': () => 'Started restoring a server backup',
  'backups.server.restore.finished': () => 'Restored a server backup',
  'backups.server.restore.failed': (d) => `Could not restore a server backup${errorOf({ message: d.error, error: d.code })}`,
  'backups.server.restore.cancelled': () => 'Cancelled the restore of a server backup',
  'backups.server.restore.confirmed': () => 'Confirmed the restored server backup',
  ...family('backups.target', { create: 'Added', update: 'Changed', delete: 'Deleted' }, () => 'a server backup target'),
  'database.maintenance': (_d, l) => `Ran database maintenance${l && l !== 'main' ? `: ${l}` : ''}`,
  'database.maintenance_unlocked': () => 'Cleared the database maintenance lock',

  // Email
  'email.settings_updated': (d) => `Changed the email settings${fields(d.fields)}`,
  'email.test_sent': (d) => `Sent a test email${str(d.provider) ? ` with ${d.provider}` : ''}`,
  'email.resent': () => 'Sent an email again',
  'email.suppression_added': () => 'Stopped emails to an address',
  'email.suppression_removed': () => 'Allowed emails to an address again',
  'email.events_token_rotated': () => 'Made a new address for email delivery events',
  'instance.email_updated': () => 'Changed the server\'s email settings',
  'instance.email_reset': () => 'Reset the server\'s email settings',

  // Webhooks
  ...family('webhook', {
    created: 'Created', updated: (d, l) => `Changed ${the('webhook', named(d, l, 'name'))}${fields(d.fields)}`, deleted: 'Deleted',
    secret_rotated: 'Made a new secret for', tested: (d, l) => `Sent a test delivery to ${the('webhook', named(d, l, 'name'))}${num(d.status) !== null ? ` (HTTP ${d.status})` : ''}`,
    delivery_retried: () => 'Retried a webhook delivery',
  }, (d, l) => the('webhook', named(d, l, 'name'))),

  // The notifications module: channels and rules that send activity outside Separe
  ...family('notification', {
    channel_created: (d, l) => `Added the notification channel ${quote(named(d, l, 'name'))}${str(d.provider) ? ` (${d.provider})` : str(d.kind) ? ` (${d.kind})` : ''}`,
    channel_updated: (d, l) => `${d.resumed === true ? 'Resumed' : 'Changed'} the notification channel ${quote(named(d, l, 'name'))}${d.resumed === true ? '' : fields(d.fields)}`,
    channel_deleted: (d, l) => `Deleted the notification channel ${quote(named(d, l, 'name'))}`,
    channel_tested: (d, l) => `Sent a test message to the notification channel ${quote(named(d, l, 'name'))}${d.ok === false ? ' (it failed)' : ''}`,
    paused: (d) => `Paused ${partName(d)}${str(d.until) ? ` until ${String(d.until).slice(0, 16).replace('T', ' ')} UTC` : ''}`,
    resumed: (d) => `Resumed ${partName(d)}`,
    channel_paused: (d, l) => `Paused the notification channel ${quote(named(d, l, 'name'))} after repeated failures`,
    rule_created: (d, l) => `Added the notification rule ${quote(named(d, l, 'name'))}`,
    rule_updated: (d, l) => `Changed the notification rule ${quote(named(d, l, 'name'))}${fields(d.fields)}`,
    rule_deleted: (d, l) => `Deleted the notification rule ${quote(named(d, l, 'name'))}`,
    delivery_retried: () => 'Sent a notification again',
  }),
  // TES-819: digests an administrator defines (src/digest/service.ts), and people's own choices about them.
  ...family('digest', {
    created: (d, l) => `Added the digest ${quote(named(d, l, 'name'))}${str(d.schedule) ? ` (${String(d.schedule).replace(/ \(.*\)$/, '').toLowerCase()})` : ''}`,
    updated: (d, l) => `Changed the digest ${quote(named(d, l, 'name'))}${fields(d.fields)}`,
    deleted: (d, l) => `Deleted the digest ${quote(named(d, l, 'name'))}`,
    previewed: (d, l) => `Previewed the digest ${quote(named(d, l, 'name'))} as one of its recipients`,
    test_sent: (d, l) => `Sent themselves a test of the digest ${quote(named(d, l, 'name'))}`,
    sent: (d, l) => `${d.kind === 'manual' ? 'Sent' : 'Ran'} the digest ${quote(named(d, l, 'name'))}: ${count(d.sent, 'email')} sent${num(d.skipped) ? `, ${d.skipped} skipped` : ''}${num(d.failed) ? `, ${d.failed} failed` : ''}`,
    subscribed: (d, l) => `Subscribed to the digest ${quote(named(d, l, 'name'))}`,
    unsubscribed: (d, l) => `Unsubscribed from the digest ${quote(named(d, l, 'name'))}`,
  }),

  // TES-833: connected chat apps and people's chat accounts
  ...family('chat', {
    connection_created: (d, l) => `Connected the chat app ${quote(named(d, l, 'name'))}${str(d.platform) ? ` (${chatTitle(d.platform)})` : ''}`,
    connection_updated: (d, l) => `Changed the chat connection ${quote(named(d, l, 'name'))}${fields(d.fields)}`,
    connection_deleted: (d, l) => `Removed the chat connection ${quote(named(d, l, 'name'))}`,
    connection_tested: (d, l) => `Tested the chat connection ${quote(named(d, l, 'name'))}${d.ok === false ? ' (it failed)' : ''}`,
    account_linked: (d) => `Linked a ${chatTitle(d.platform)} account`,
    account_unlinked: (d) => `Unlinked a ${chatTitle(d.platform)} account`,
  }),

  // Security: firewall, instance tokens
  'firewall.ban': (d, l) => `Banned ${d.ip ?? l}${num(d.seconds) !== null ? ` for ${Math.round(d.seconds / 60)} minutes` : ''}${str(d.reason) ? ` (${d.reason})` : ''}`,
  'firewall.unban': (d, l) => `Lifted the ban on ${d.ip ?? l}`,
  'firewall.update': (d) => `Changed the firewall${str(d.mode) ? ` (${d.mode} mode)` : ''}`,
  'firewall.lists.update': (d) => `Updated the firewall block lists${str(d.version) ? ` to ${d.version}` : ''}`,
  'firewall.lists.apply': (d) => (d.changed === false ? 'Checked the firewall block lists: already up to date' : 'Applied new firewall block lists'),
  'firewall.lists.check': () => 'Checked the firewall block lists for updates',
  'firewall.lists.reset': () => 'Went back to the previous firewall block lists',
  'firewall.lists.sources': () => 'Changed the sources of the firewall block lists',
  'instance_token.created': (d, l) => `Created the instance token ${quote(d.label ?? l)} (${d.scope ?? 'read'})`, // TES-475
  'instance_token.revoked': (d, l) => `Revoked the instance token ${quote(d.label ?? l)}`,
  'instance_token.purged': (d) => `Deleted ${d.count ?? 0} instance token${d.count === 1 ? '' : 's'} revoked or expired more than 90 days ago`, // TES-528
  'instance_token.denied': (d, l) => `Refused the instance token ${quote(d.label ?? l)}: ${d.reason === 'ip_not_allowed' ? 'address not allowed' : d.reason ?? 'denied'}`,

  // The server (instance settings and plugins)
  'instance.modules': (d) => `Changed the modules of the server${switched(d.changes)}`,
  'instance.plugins': (d) => `Changed the plugins of the server${switched(d.changes)}`,
  'instance.plugin_installed': (d, l) => `Installed the plugin ${l}${str(d.version) ? ` ${d.version}` : ''}`,
  'instance.plugin_uninstalled': (_d, l) => `Uninstalled the plugin ${l}`,
  'instance.plugin_options_updated': (_d, l) => `Changed the options of the plugin ${l}`,
  'instance.sessions_updated': (d) => `Changed the session settings${fields(d.fields)}`,
  'instance.project_trash_updated': (d) => (num(d.days) === 0 ? 'Turned the trash of projects off (a delete is for good)' : `Set how long a deleted project can be restored to ${count(d.days, 'day')}`), // TES-925
  'instance.sessions_reset': () => 'Reset the session settings',
  'instance.security_log_updated': (d) => `Changed the security log settings${fields(d.changed)}`, // TES-767
  'security.exported': (d) => `Exported ${d.view === 'traffic' ? 'Live traffic' : 'the sign-ins'} of the security log${d.format ? ` as ${String(d.format).toUpperCase()}` : ''}`,
  'security.sign_in_alert': (d) => `${d.failures ? count(d.failures, 'failed sign-in') : 'Many failed sign-ins'} in ${count(d.minutes, 'minute')} ${str(d.account) ? `against ${d.account}` : `against ${count(d.accounts, 'account')}`}`,
  'instance.geocode_updated': (d) => `${d.enabled === false ? 'Turned off' : 'Changed'} address lookup (geocoding)`,
  'instance.search_engines_updated': (d) => (d.hideMedia === true ? 'Hid the media from search engines' : 'Let search engines index the media'), // TES-765
  'instance.embed_token_set': () => 'Set the server\'s Meta embed token',
  'instance.embed_token_removed': () => 'Removed the server\'s Meta embed token',
  'instance.site_address_changed': (d) => `Changed the site address${fromTo(d)}`,
  'instance.site_address_redirect_ended': () => 'Ended the redirect from the previous site address',
  'instance.base_domain_changed': (d) => `Changed the base domain${fromTo(d)}`,
  'instance.update_started': (d) => `Started the update${str(d.from) && str(d.version) ? ` from ${d.from} to ${d.version}` : str(d.version) ? ` to ${d.version}` : ''} (updater)`, // TES-775
  'instance.update_finished': (d) => `${d.outcome === 'updated' ? 'Updated' : d.outcome === 'rolled_back' ? 'Rolled back the update' : d.outcome === 'unchanged' ? 'Stopped the update before it changed anything,' : 'Failed to update'} ${str(d.from) && str(d.version) ? `from ${d.from} to ${d.version}` : str(d.version) ? `to ${d.version}` : ''}`.trim().replace(/,$/, ''), // TES-775
  'instance.reach_probe_changed': (d) => `Changed the reachability check${str(d.to) ? ` to ${d.to}` : ' (off)'}`,
  'instance.serve_probe_changed': (d) => (d.enabled ? 'Turned on answering other servers\' checks from outside' : 'Turned off answering other servers\' checks from outside'), // TES-888
} satisfies Record<string, Sentence>

/** Every action type of the activity log (plugins name their own: plugin.<name>.<action>). */
export type ActivityAction = keyof typeof SUMMARIES | `plugin.${string}`
/** The action types with a sentence of their own (test/activity-summaries.test.ts checks each). */
export const ACTION_TYPES = Object.keys(SUMMARIES) as (keyof typeof SUMMARIES)[]

/** A plugin's own events: plugin.<name>.configure, plugin.<name>.llm, or what the plugin named (ctx.audit). */
function pluginSummary(action: string, label: string): string | null {
  const m = /^plugin\.([a-z0-9-]+)\.(.+)$/.exec(action)
  if (!m) return null
  if (m[2] === 'configure') return `Changed the options of the plugin ${m[1]}`
  if (m[2] === 'llm') return `The plugin ${m[1]} asked the AI model`
  const words = m[2].replace(/[._]/g, ' ').trim()
  return `Plugin ${m[1]}: ${words}${label ? ` (${label})` : ''}`
}

/** "Webhook deleted: wh_1": what an action without a sentence reads (actions recorded by a newer server, or gone). */
export function genericSummary(action: string, target: { type?: string | null; id?: string | null; label?: string | null }): string {
  const words = action.replace(/^plugin\.([a-z0-9-]+)\./, 'plugin $1 ').replace(/[._]/g, ' ').trim()
  const text = words.charAt(0).toUpperCase() + words.slice(1)
  const label = target.label ?? target.id ?? ''
  // 0.121 (H): a project's own id says nothing (the project is shown next to the event).
  if (target.type === 'project' && !target.label) return text
  return label ? `${text}: ${label}` : text
}

/** The sentence of an event (content events are worded by contentSummary when they are recorded). */
export function eventSummary(action: string, details: Record<string, unknown> | null, target: { type?: string | null; id?: string | null; label?: string | null }): string {
  const t = (SUMMARIES as Record<string, Sentence | undefined>)[action]
  const label = target.label ?? target.id ?? ''
  if (typeof t === 'function') { try { return t(details ?? {}, label, target).replace(/\s+/g, ' ').trim() } catch { /* fall through */ } }
  return pluginSummary(action, label) ?? genericSummary(action, target)
}

/** Is there a sentence for this action (not the generic one)? */
export const hasSummary = (action: string) => typeof (SUMMARIES as Record<string, unknown>)[action] === 'function' || /^plugin\.[a-z0-9-]+\../.test(action)
