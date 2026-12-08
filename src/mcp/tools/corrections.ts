// TES-567: add_correction, a note for readers on the corrections log of a document (types with options.corrections).
// The same write as the action separe.action.document.correction (POST /data/actions): the note goes to the top of the
// draft's log, and publish: true publishes the draft with it in the same transaction.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { CORRECTION_KINDS, CORRECTION_TEXT_MAX } from '../../schema/corrections.ts'

const { obj, dataset, dryRun } = toolHelpers

registerToolProvider(({ app }): Tool[] => [{
  name: 'add_correction', toolset: 'content', perm: 'content:write', group: 'content.write', annotations: { title: 'Add correction', ...ANN.write },
  policyFor: (a) => (a?.publish === true ? { group: 'content.publish', readOnly: false } : undefined),
  description: 'Add a note for readers to a document\'s corrections log (types with options.corrections; get_schema lists them under "Corrections logs"): ' +
    'kind "correction" (a factual error fixed), "update" (new information) or "clarification", and text (what changed). The note goes to the top of the draft ' +
    '(made from the published version if needed); publish: true publishes the draft with it, else publish later. date defaults to now. A typo fix needs no note. ' +
    'Types without the option: 422 corrections_not_enabled.',
  inputSchema: obj({ id: { type: 'string' }, kind: { type: 'string', enum: [...CORRECTION_KINDS] }, text: { type: 'string', maxLength: CORRECTION_TEXT_MAX },
    date: { type: 'string', description: 'ISO date-time' }, publish: { type: 'boolean' }, dryRun, dataset }, ['id', 'kind', 'text']),
  run: (a, ctx) => app.content.actions(ctx, [
    { actionType: 'addCorrection', id: a.id, kind: a.kind, text: a.text, date: a.date },
    ...(a.publish === true ? [{ actionType: 'publish' as const, id: a.id }] : []),
  ], { dryRun: a.dryRun === true }),
}])
