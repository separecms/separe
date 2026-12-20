// TES-533: run_bulk_action: one action on many documents with a dry run that says, per document, what changes and what
// is skipped and why. A thin adapter over POST /p/:pid/:ver/data/bulk/:dataset (src/content/bulk.ts), run in-process as
// the agent, so permissions, type scopes, validation and the write pipeline are the HTTP ones. The single-document
// tools (publish, unpublish, delete_document, add_to_release, edit_document, run_ai_action) stay the way to act
// on one document; this tool adds one dry run over many ids with a summary, and per-document outcomes in one call.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, objectArg, str, strs } from './_api.ts'
import { BULK_ACTIONS, MAX_BULK, MAX_BULK_AI, PUBLISHING_BULK } from '../../content/bulk.ts'

registerToolProvider((tc): Tool[] => [
  apiTool(tc, {
    name: 'run_bulk_action', toolset: 'data', title: 'Act on many documents (bulk)', group: 'content.write', perm: 'content:write',
    ann: 'destructiveWrite',
    // Publishing, unpublishing and trashing change the live website ("Ask before publishing" holds them); a dry run reads.
    policyFor: (a) => ({ group: typeof a?.action !== 'string' || PUBLISHING_BULK.has(a.action) ? 'content.publish' : 'content.write', readOnly: a?.dryRun === true }),
    confirmFor: (a) => a?.action === 'trash',
    description: `One action on up to ${MAX_BULK} documents, each written on its own (not all or nothing, unlike publish with several ids): publish, unpublish, trash (to the Trash; needs confirm: true), addToRelease, setField or runAction. ` +
      'Call it with dryRun: true first: { total, ok, skipped, reasons, results: [{ id, type, title, status: ok | skipped, code, message, hint }] } says per document what changes and what is skipped and why; then run it on the ids marked ok. ' +
      'params: publish { correction?: { kind, text } } (a note for readers on types with a corrections log); addToRelease { releaseId } or { release: { title } } (creates it); setField { field, value, locale? } (a top-level scalar or reference field; null clears it; a localized field in locale, default the project default); ' +
      `runAction { actionId, input?, locale? } (a saved AI action, list_ai_actions; at most ${MAX_BULK_AI} documents a run, one model call each; the drafts wait in the Inbox).`,
    props: {
      dataset: str('Dataset name (default: the project default dataset)'),
      ids: strs(`Document ids (published ids; drafts. prefixes are accepted), 1 to ${MAX_BULK}`, {}),
      action: str('The action', { enum: [...BULK_ACTIONS] }),
      params: objectArg('Action parameters: publish { correction?: { kind, text } }; addToRelease { releaseId } or { release: { title } }; setField { field, value, locale? }; runAction { actionId, input?, locale? }'),
      dryRun: bool('Check every document without writing (run this first)'),
    },
    required: ['ids', 'action'],
    call: (a) => ({ method: 'POST', path: `/p/${tc.project.id}/v1/data/bulk/${enc(a.dataset || tc.project.settings.defaultDataset)}`, body: { ids: a.ids, action: a.action, params: a.params, dryRun: a.dryRun === true } }),
  }),
])
