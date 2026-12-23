// TES-551 (security review): what one tool call of an agent run does, from its arguments, where the tool's group alone
// does not say it. Used for the fixed floor (src/ai/autonomy.ts `destroys`, `egress`) and for who may approve a held
// call (src/agent/tasks.ts), so the two never disagree.
//
//   destroys   the call deletes data: a delete through run_document_actions, mutate or run_bulk_action (trash), a
//              release delete or a version discard, or discarding the draft of a document that was never published
//              (that discard deletes the document)
//   egress     run_automation and test_automation start automations that may send data out (webhooks, email, HTTP),
//              set_automation_enabled { enabled: true } lets one run, import_project_settings saving webhooks points
//              changes at new addresses, and add_comment or edit_comment with an attachment { url } fetches that URL:
//              after untrusted input they wait for a person (the trifecta rule, src/ai/runtime/taint.ts)
//   exposes    TES-587 (security review D5): copy_file_to_library with visibility "library" gives a private file (a
//              visitor's form upload, a comment attachment) a public address. It is held for a person at every level,
//              and counts as egress too (after untrusted input it is the trifecta rule's case as well)
//   call_api   TES-711: the route decides (src/mcp/api.ts callApiEffects): a DELETE or destructive POST destroys; a
//              write egresses unless its route is known to stay inside Separe, a read when it reaches outside; its body
//              on the document actions and mutations routes destroys what the same actions and mutations would
import { isObj } from '../../lib/json.ts'
import { routePathOf } from '../../lib/route-path.ts'
import { callApiEffects } from '../../mcp/api.ts'

/** Document and release actions that destroy data. */
const DESTROYING_ACTIONS = new Set(['sanity.action.document.delete', 'sanity.action.release.delete', 'sanity.action.document.version.discard', 'delete'])
const DISCARD_ACTIONS = new Set(['sanity.action.document.discard', 'discard'])

const base = (id: unknown) => (typeof id === 'string' ? id.replace(/^drafts\./, '') : '')

/**
 * The facts of one call that its tool's metadata does not carry. `published(id)`: does the document have a published
 * version (in the dataset the call writes)?
 */
export function callEffects(published: (id: string) => boolean, tool: string, args: Record<string, unknown>): { destroys: boolean; egress: boolean; exposes: boolean; launches: boolean } {
  /** Discarding the draft of a document without a published version deletes the document. */
  const discardDeletes = (id: unknown) => { const b = base(id); return !b || !published(b) }
  if (tool === 'call_api') {
    const e = callApiEffects(args)
    // TES-935: the document actions and mutations routes delete by their body, as run_document_actions and mutate do.
    const route = /\/data\/(actions|mutate)\/[^/?]+(\?|$)/.exec(routePathOf(args.path))?.[1]
    const inner = route && isObj(args.body) ? callEffects(published, route === 'actions' ? 'run_document_actions' : 'mutate', args.body) : null
    return { egress: e.egress, destroys: e.destroys || !!inner?.destroys, exposes: false, launches: false }
  }
  let destroys = false
  if (tool === 'discard_draft') destroys = (Array.isArray(args.ids) ? args.ids : []).some((id) => discardDeletes(id))
  else if (tool === 'run_document_actions') {
    for (const a of Array.isArray(args.actions) ? args.actions : []) {
      if (!isObj(a)) { destroys = true; break }
      const t = String(a.actionType ?? '')
      if (DESTROYING_ACTIONS.has(t)) destroys = true
      else if (DISCARD_ACTIONS.has(t) && discardDeletes(a.publishedId ?? a.draftId ?? a.id)) destroys = true
    }
  } else if (tool === 'mutate') {
    destroys = (Array.isArray(args.mutations) ? args.mutations : []).some((m) => !isObj(m) || 'delete' in m)
  } else if (tool === 'run_bulk_action') destroys = args.action === 'trash'
  // feat/comment-attachments: attaching a file by URL fetches that URL (data can leave in it).
  const fetches = (tool === 'add_comment' || tool === 'edit_comment' || tool === 'start_discussion' || tool === 'reply_to_discussion') && Array.isArray(args.attachments) && args.attachments.some((a) => isObj(a) && 'url' in a)
  const exposes = tool === 'copy_file_to_library' && args.visibility === 'library'
  // 2026-11-24 (review): a settings change that tests its transport sends a test email (testTo) or connects to the
  // configured server (verify, test), with or without dryRun.
  const value = isObj(args.value) ? args.value : {}
  const tests = tool === 'update_settings' && ['testTo', 'verify', 'test', 'testConnection'].some((k) => value[k] !== undefined && value[k] !== null && value[k] !== false)
  // TES-551 (M3): turning an automation on lets its steps send data out (webhooks, email, HTTP); a settings file with
  // webhooks (import_project_settings, saved unless dryRun) points the project's changes at new addresses.
  const enables = tool === 'set_automation_enabled' && args.enabled === true
  const hooks = tool === 'import_project_settings' && args.dryRun === false && isObj(args.file) && Array.isArray(args.file.webhooks) && args.file.webhooks.length > 0
  // TES-551 (M3, security review 3): starting another AI run hands it a task written after what this run read.
  const launches = tool === 'start_ai_run' || tool === 'delegate_to_agent' || tool === 'ask_assistant' // TES-551 (M6): a delegation hands its task on too; TES-815: so does a message to the assistant
  return { destroys, egress: tool === 'run_automation' || tool === 'test_automation' || fetches || exposes || tests || enables || hooks, exposes, launches }
}
