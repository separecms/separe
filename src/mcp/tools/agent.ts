// WS-D MCP tools: run_agent_action (TES-050). Drafts agents write are tasks in the Tasks queue (list_tasks).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { agents } from '../../agent/index.ts'
import { AGENT_ACTIONS } from '../../agent/actions.ts'
import { aiStatus } from '../../ai/access.ts' // 0.37 (TES-372)

const { obj, dataset, dryRun } = toolHelpers

registerToolProvider(({ app, project, access }) => {
  const svc = agents(app)
  const list: Tool[] = []
  const locales = project.settings.i18n.languages.map((l) => l.id)
  // 0.37 (TES-372): listed when the caller may use AI in this project (an exhausted budget still lists it: the call says why).
  const ai = aiStatus(app, access)
  if (ai.available && (ai.canUse || ai.reason === 'ai_budget_exceeded')) {
    list.push({
      name: 'run_agent_action', toolset: 'ai', group: 'content.write', perm: 'content:write', module: 'ai', // 0.54
      annotations: { title: 'Run an AI content action', ...ANN.write, openWorldHint: true },
      description: `Server-side AI content actions with schema-validated output; results are always written to DRAFTS (dryRun returns the proposed patch only). Model: ${ai.model}.\n` +
        '- generate: {type, instruction} creates a new draft; {documentId, instruction?, paths?} fills the given (or all empty) fields\n' +
        '- transform: {documentId, paths, instruction} rewrites fields (e.g. "shorten to 2 sentences", "more formal")\n' +
        `- translate: {documentId, to: [locales], from?, paths?, protectedPhrases?} fills field.<locale> for localized fields (locales: ${locales.join(', ')}); types with i18n "document" get linked translation drafts\n` +
        '- summarize: {documentId, paths?, maxLength?} writes a summary into excerpt/summary/description\n' +
        '- seo: {documentId, paths?} writes meta title/description\n' +
        '- altText: {documentId, path} (image field) writes alt text from the image; {assetId} returns a suggestion only\n' +
        '- describeImage: {assetId, paths?: ["title", "description"], locale?, instruction?} proposes a title and a description for an image asset from the image; a suggestion only, nothing is written (write it with update_assets)\n' +
        '- points: {documentId, path, instruction?} (an image field with options.points) adds points on the image: the model marks the items it sees, each with a label, linked to a document of the allowed types found by keyword search (review the links); dryRun: true returns the proposal only\n' +
        'Paths look like "title", "seo.metaDescription" or "title.en"; localized fields without a locale use `locale` (default: project default).',
      inputSchema: obj({
        action: { type: 'string', enum: [...AGENT_ACTIONS] }, type: { type: 'string' }, documentId: { type: 'string' }, instruction: { type: 'string' },
        paths: { type: 'array', items: { type: 'string' } }, locale: { type: 'string', enum: locales }, from: { type: 'string', enum: locales },
        to: { type: 'array', items: { type: 'string', enum: locales } }, protectedPhrases: { type: 'array', items: { type: 'string' } },
        assetId: { type: 'string' }, path: { type: 'string' }, maxLength: { type: 'number' }, dryRun, dataset,
      }, ['action']),
      run: async (a, ctx) => {
        svc.takeActionSlot(ctx.access)
        const { dataset: _d, ...req } = a
        const r = await svc.actions.run(ctx, req, { via: 'mcp' })
        // The proposal id is a Studio preview handle; MCP clients re-run without dryRun instead.
        const { proposalId: _p, ...rest } = r
        return rest
      },
    })
  }
  return list
})
