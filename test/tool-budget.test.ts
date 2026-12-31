// TES-625: the budget of the whole MCP tool surface (the core list has its own: CORE_LIST_BUDGET in
// test/agent-surface.test.ts). Every built-in tool, with every module on, as `tools/list?toolsets=all` shows it to the
// instance admin's personal agent token: the tool count and the characters of the list, in total and per toolset (the
// one toolset each tool declares, as get_project_context offers it). The limits sit a little above today's numbers, so a new
// tool or a longer description is a decision: raise the number here in the same change and say why in the commit.
// Before adding a tool, check CONTRIBUTING § Agent tools: a tool must add something a route cannot.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { catalogFor } from '../src/mcp/server.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { MODULES, setInstanceModules } from '../src/modules.ts'

/** The whole surface: [tools, characters of the tools/list JSON]. */
const SURFACE: [number, number] = [273, 436_000]; // TES-1012: list_mcp_servers and upsert_mcp_server, the agent path of custom MCP servers (one tool makes and changes them; its text is the shape of a definition). seo_card_template: save, change or delete a share card template (the agent path of the template builder, in one tool); paid for with shorter texts of the SEO plugin's tools, so only the number of tools grew. TES-982: public or private in upload_asset, update_assets and update_asset_folder (arguments, no new tool; 432550 measured). TES-941: list_email_messages and get_email_message read the message log of the whole server (everywhere, its filters and stats: arguments, no new tool; 431742 measured with the relation map). TES-935: check_ai_goal takes the rules of a goal nobody saved (+0.9k), so agents have the form's rules without another tool. TES-856: the agent boundaries remove the write tools of the Studio-only areas (tokens, members and roles, AI agents, goals, instructions and eval cases, notification channels, chat connections, brand images, the firewall and security, updates, destructive data tools): 272 tools, 428381 characters measured. // TES-819: the digests module's six tools (sources, list with the history, upsert with the preview dry run, delete, preview as a recipient, send with test and dryRun; project and organization by scope): the agent path of Settings › Digests, about 7400 characters. // TES-833: upsert_chat_connection (keeps the service account key out of the call logs, with a dry run) and test_chat_connection (egress), and the chat kind of upsert_notification_channel: about 2050 characters (494178 measured with branding, menus and M3); listing, deleting and the link codes stay with call_api. // TES-830: set_brand_image (an image from the media library or an https URL into a brand slot: call_api cannot send an image's bytes; descriptions kept short) and the settings section brand: about 1700 characters (492051 measured with the menus plugin and M3). // TES-763 (M3): the knowledge_issue kind of list_tasks and decide_task (deciding a build's conflict or gap: the value to keep becomes an instruction; no new tool here, start_knowledge_build and get_knowledge_build exist only in a project with a knowledge base), 488273 measured. // TES-727: the menus plugin's menus_location and menus_overview (the resolved menu with the items left out and why, and every site's locations with its menu: the agent path of the Menus page; a menu itself is a document) add about 2200 characters (490356 measured). // TES-844: update_ai_run (pause, resume and take over a run in one tool: the agent path of the run page's controls; the handover is what a route reached by call_api would not explain) and the template params of list_ai_agents and upsert_ai_agent (the gallery without new tools): about 1000 characters (488130 measured with the document lock of main). // TES-556: get_document_access, share_document and unshare_document (the agent path of restricted documents: list, share and unshare with dry runs; descriptions kept short) add about 3400 characters (486883 measured). // TES-772, TES-773: replay_ai_run (a replay with another model or instructions, dry run by default; the agent path of the Studio's Replay), revert_ai_run's step, and the agents' trust, quietHours and the goals' mode and events: about 1900 characters (483368 measured). // TES-774: list_automation_templates, create_automation_from_template (preview with the test run), get_automation_version_diff and restore_automation_version (dry run): the agent paths of templates and rollback, descriptions kept short, about 2600 characters (480560 measured). // TES-771: list_inbox (a combined read: tasks, waiting threads, notifications, the person's work and counts; the Inbox's other routes are reached with call_api) adds about 1300 characters. // the notifications module: its eight tools (channels, rules with the preview dry run, the test send, the delivery log; three levels by scope) add about 10400 characters. // TES-817: list_dashboard_templates and apply_dashboard_template (the apply's dry run with its change list, destructive annotation and the purposes behind the templates; descriptions kept short) pass 465000 (465598 measured). 2026-12-14: get_passages (TES-763, the agent path to a citation), start_update (TES-775, held for approval) and read_user_ai_preferences (TES-551, the audited read: no route reads another person's preferences without the audit) pass 462000 (464059 measured); each sits in its toolset's budget. // 0.123: the same 287 tools as 0.122 plus the six that a taxonomy type (list_terms, upsert_terms, merge_terms) and a form type (the submission tools) add: RICH_TYPES has both since TES-713. TES-712 removes pure route wrappers next

/** Per toolset (TES-713: the one toolset each tool declares; plugins by their name): [tools, characters]. A new toolset needs a row. */
const TOOLSETS: Record<string, [number, number]> = {
  'content': [45, 66500], // TES-771: get_settings and update_settings list the approvals section. TES-561: the four preview link tools (the brief's agent path: create, list, update, revoke). // TES-713: documents beyond core, revisions, corrections, redirects and routes, embeds, previews, profiles, the calendar
  'pages': [21, 37500], // TES-763: get_passages (the brief's agent path to a citation: the passages of a document or file with their provenance, one by key with its revision check, and the file text search) and, in a project with a knowledge base, the three knowledge tools (outline, entry, search). TES-713: the page tree, views, templates, synced blocks and taxonomy terms (out of content, so every toolset fits the assistant and an agent)
  'data': [10, 25200], // TES-856: purge_deleted_document is Studio only (24701 measured). // TES-713: imports, export, upserts, bulk actions, the trash and data integrity (out of content)
  'releases': [9, 10000], // TES-772: draft_release_summary (a model call that drafts the summary for review; no route does it without the model)
  'media': [13, 25300], // TES-982: public or private in update_assets and update_asset_folder (25145 measured). TES-856: delete_other_files is Studio only (24417 measured)
  'schema': [8, 12600],
  'i18n': [12, 14100],
  'collaboration': [25, 44000], // TES-890: the calls outside projects are in list_tasks and decide_task (two tools less). TES-556: get_document_access, share_document and unshare_document (sharing a document with chosen people, like Notion's Share; content was full), 44686 measured
  'forms': [7, 18000], // TES-713: create_form and update_form, and the submission tools of the form type; TES-799: list_submissions' period, field filters and the search across forms (17954 measured)
  'automations': [21, 21300], // TES-856: notification channels are Studio only (20802 measured). // TES-774: templates (list, create from one) and versions (diff, restore), 25137 measured. the notifications module: its eight tools (channels, rules, the test send, the delivery log) sit with the automations, the other way activity leaves Separe
  'email': [10, 17000], // TES-941: the message log of the whole server in the two log tools (16732 measured). TES-819: the digests module's six tools (digests are email)
  'analytics': [10, 26000], // TES-817: list_dashboard_templates and apply_dashboard_template (25600 measured); K2: the tab of get_dashboard and apply_dashboard_template (25865); K3: the scope of the template tools and saved templates (25990)
  'ai': [28, 40000], // TES-935: the rules of check_ai_goal (39879 measured). TES-856: AI agents, goals, instructions, eval cases and chat connections are changed in the Studio only (38474 measured). // TES-833: upsert_chat_connection and test_chat_connection (57085 measured). TES-844: update_ai_run and the template params of list_ai_agents and upsert_ai_agent. TES-772: replay_ai_run (the agent path of Replay; a new run linked to the original, dry run by default), revert_ai_run's step; TES-773: upsert_ai_agent's trust and quietHours, the goals' mode and events (54102 measured). TES-773: the five standing-goal tools (list, upsert, delete, check now, run the fixes as proposals): the check's report with plan and estimate, and the fix workflow (report → run at autonomy suggest) are what the brief's agent path needs; descriptions kept short (51068 measured). TES-815: ask_assistant (the assistant's turn as one JSON answer, with media assets as attachments: call_api cannot read the chat stream). TES-770: draft_ai_action and the documents of start_ai_run (delegate); the AI log's filters on list_ai_calls and get_ai_usage (range, provider, agent, cost, latency, q, run, exclude, sort, compare): no new tool, descriptions shortened
  'admin': [19, 36000], // TES-1012: list_mcp_servers, upsert_mcp_server. TES-856: tokens, members, roles, brand images, the firewall and destructive data tools are Studio only (32591 measured). // TES-830: set_brand_image and the section brand (61397 measured). TES-767: update_settings names the instance section security
  'instance': [8, 12000], // TES-856: users' roles, sign-ins, others' AI preferences, the security log and updates are Studio only (11800 measured)
  'organizations': [4, 5400], // TES-925: get_organization { backups } (the agent path to the backup policy and its overview, 5263 measured). TES-856: members, invitations and roles are Studio only (4857 measured)
  'seo': [18, 28600], // the bundled plugins, by their name
  'seo-insights': [6, 5300],
  'menus': [2, 2300],
}

/**
 * TES-893: what `?toolsets=all` costs, as docs/reference/mcp-tools.md says it, between its markers. Round numbers, so
 * they may drift by a twentieth; then UPDATE_COST=1 npm test -- test/tool-budget.test.ts writes the measured ones.
 */
function checkCost(tools: number, chars: number) {
  const file = resolve(import.meta.dirname, '../docs/reference/mcp-tools.md')
  const page = readFileSync(file, 'utf8')
  const said = /<!-- toolsets-all:start -->\n.*?\*\*(\d+) tools\*\*.*?\*\*([\d,]+) tokens\*\*[^\n]*\n<!-- toolsets-all:end -->/.exec(page)
  assert.ok(said, 'docs/reference/mcp-tools.md § Toolsets says what toolsets=all costs, between its toolsets-all markers')
  const tokens = chars / 4 // the usual estimate for English and JSON
  const near = (a: number, b: number) => Math.abs(a - b) <= b / 20
  if (near(Number(said[1]), tools) && near(Number(said[2].replaceAll(',', '')), tokens)) return
  const line = said[0].replace(/\*\*\d+ tools\*\*/, `**${Math.round(tools / 10) * 10} tools**`).replace(/\*\*[\d,]+ tokens\*\*/, `**${(Math.round(tokens / 1000) * 1000).toLocaleString('en-US')} tokens**`)
  if (process.env.UPDATE_COST) return writeFileSync(file, page.replace(said[0], line))
  assert.fail(`toolsets=all is ${tools} tools and about ${Math.round(tokens)} tokens now, and docs/reference/mcp-tools.md says ${said[1]} and ${said[2]}. Run UPDATE_COST=1 npm test -- test/tool-budget.test.ts`)
}

const h = await securityHarness({}, { rich: true }) // 0.121 (DEAD-6): every bundled plugin and a page tree and Notion-style type
test.after(() => h.cleanup())

test('the whole tool surface and each toolset stay within their budget', async () => {
  setInstanceModules(h.app, Object.fromEntries(MODULES.map((m) => [m, true])))
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'budget' } })).json.secret as string
  const listed = (await h.call('POST', '/mcp?toolsets=all', { token: pat, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as { name: string }[]
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const toolsetOf = new Map<string, string>(catalogFor(h.app, h.app.project(h.pid), resolveAccess({ kind: 'user', user: owner }, h.pid, () => undefined)).map((t) => [t.name, t.toolset]))
  const total = listed.reduce((n, t) => n + JSON.stringify(t).length, 0)
  const raise = 'Shorten a description, use an argument of an existing tool, or write a call_api recipe instead of a tool (CONTRIBUTING § Agent tools: which actions get a tool). Only then raise the budget in test/tool-budget.test.ts, with the reason in the commit'
  assert.ok(listed.length <= SURFACE[0], `${listed.length} tools, budget ${SURFACE[0]}. ${raise}`)
  assert.ok(total <= SURFACE[1], `${total} characters, budget ${SURFACE[1]}. ${raise}`)
  const by: Record<string, [number, number]> = {}
  for (const t of listed) {
    const g = toolsetOf.get(t.name)
    assert.ok(g, `${t.name} is in the catalog`)
    const row = (by[g] ??= [0, 0])
    row[0]++
    row[1] += JSON.stringify(t).length
  }
  checkCost(listed.length, total)
  for (const [g, [n, chars]] of Object.entries(by)) {
    const budget = TOOLSETS[g]
    assert.ok(budget, `toolset ${g} (${n} tools, ${chars} characters) has no budget. Add a row to TOOLSETS`)
    assert.ok(n <= budget[0], `toolset ${g}: ${n} tools, budget ${budget[0]}. ${raise}`)
    assert.ok(chars <= budget[1], `toolset ${g}: ${chars} characters, budget ${budget[1]}. ${raise}`)
  }
})

test('TES-638: list tools page with page and pageSize: no offset, and no limit next to page', async () => {
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'paging' } })).json.secret as string
  const listed = (await h.call('POST', '/mcp?toolsets=all', { token: pat, body: { jsonrpc: '2.0', id: 2, method: 'tools/list' } })).json.result.tools as { name: string; inputSchema: { properties?: Record<string, { type?: unknown }> } }[]
  for (const t of listed) {
    const props = t.inputSchema.properties ?? {}
    assert.ok(!('offset' in props), `${t.name} takes offset: page with pagingProps (src/mcp/tools/_api.ts)`)
    // A page number (query_view's page is a page document's id).
    const paged = props.page?.type === 'integer'
    assert.ok(!(paged && 'limit' in props), `${t.name} mixes limit with page`)
  }
})

test('TES-715 (CON-2): one vocabulary of argument names (CONTRIBUTING § Agent tools: argument names and answers)', async () => {
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'vocabulary' } })).json.secret as string
  const listed = (await h.call('POST', '/mcp?toolsets=all', { token: pat, body: { jsonrpc: '2.0', id: 3, method: 'tools/list' } })).json.result.tools as { name: string; inputSchema: { properties?: Record<string, { type?: unknown }> } }[]
  // A language is lang (several: langs, fromLang, toLang, toLangs).
  const LANGUAGE = ['locale', 'locales', 'language', 'languages', 'sourceLocale', 'targetLocale', 'targetLocales']
  // from and to are date ranges only.
  const DATE_RANGES = new Set(['list_assets', 'list_other_files', 'list_deleted_documents', 'list_calendar', 'list_activity', 'get_analytics_overview', 'query_analytics',
    'list_analytics_queries', 'list_analytics_requests', 'get_ai_usage', 'list_ai_calls', 'list_ai_runs', 'list_submissions', 'get_server_backups', 'list_sign_ins', 'list_traffic'])
  // TES-715: limit is the size of one answer of a stream (next to cursor), or of an answer that has no next page; each
  // tool of the second kind is listed with the reason.
  const LIMITS: Record<string, string> = {
    get_translation_work: 'a work queue: the next items to translate; each submit_translations takes one off it, so a page number would skip work',
    get_firewall: 'a settings read with a snapshot of the newest events; the paged event log is list_analytics_requests with filters.firewall',
    geocode_address: 'the geocoder answers its best matches (at most 10), with no further pages',
    seo_insights_links: 'the best link suggestions (at most 20), ranked, with no further pages',
    seo_card_regenerate: 'a write: how many share images one call renders',
  }
  const extraLimits = []
  for (const t of listed) {
    const props = t.inputSchema.properties ?? {}
    for (const k of LANGUAGE) if (k in props) assert.fail(`${t.name} takes ${k}: a language is lang (langs, fromLang, toLang, toLangs)`)
    for (const k of ['from', 'to']) if (k in props && !DATE_RANGES.has(t.name)) assert.fail(`${t.name} takes ${k}: from and to are date ranges; otherwise source and target, fromLang and toLang, fromRevision and toRevision`)
    // page is a page number; a page document is pageId, a settings page is section.
    if ('page' in props) assert.equal(props.page.type, 'integer', `${t.name}: page is a page number; a page document is pageId, a settings page section`)
    assert.ok(!('search' in props), `${t.name} takes search: search text is q`)
    if ('limit' in props && !('cursor' in props) && !LIMITS[t.name]) extraLimits.push(t.name)
  }
  assert.deepEqual(extraLimits, [], 'lists page with page and pageSize (pageProps or pagingProps in src/mcp/tools/_api.ts); a tool that cannot page goes into LIMITS with the reason')
})
