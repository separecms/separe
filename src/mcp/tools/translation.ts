// WS-T (TES-246) MCP tools: the translation workflow (bulk jobs, the agent provider, review). 0.121: the glossary and
// cancelling a job only forwarded to one route each: call_api reaches them.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { SepareError } from '../../lib/errors.ts'
import { assertCan } from '../../auth/permissions.ts'
import { translation } from '../../i18n/translation/index.ts'
import { REVIEW_DECISIONS, SCOPES } from '../../i18n/translation/service.ts'

const { obj, dataset, dryRun } = toolHelpers

export const registerTranslationTools = () => registerToolProvider(({ app, project }): Tool[] => {
  // The tools carry module "translation": while it is off they are not listed and a call answers 404 module_disabled.
  const svc = translation(app)
  const locales = project.settings.i18n.languages.map((l) => l.id)
  const loc = { type: 'string', enum: locales }
  const providers = svc.providers(project).map((p) => p.name)
  const selection = {
    type: { type: 'string', description: 'Document type to translate (a document-level i18n type, or a type with localized fields)' },
    ids: { type: 'array', items: { type: 'string' }, description: 'Document ids (sources); combine with type to narrow' },
    fromLang: { ...loc, description: `Source language (default ${project.settings.i18n.defaultLanguage})` },
    scope: { type: 'string', enum: SCOPES, description: 'missing (default): only missing translations; outdated: also translations whose source changed; all: everything' },
  }
  const refs = { type: 'array', items: obj({ jobId: { type: 'string' }, documentId: { type: 'string' }, locale: { type: 'string', description: 'The item\'s targetLocale' } }, ['jobId']), description: 'Items to decide; omit documentId to decide every item of the job that waits for review' }

  const list: Tool[] = [
    {
      name: 'start_translation_job', toolset: 'i18n', egress: true, perm: 'content:write', title: 'Start translation job', group: 'content.write', annotations: { ...ANN.write, openWorldHint: true },
      covers: ['POST /v1/projects/:pid/translation/jobs'],
      description: `Translate many documents in the background ("translate everything"): a type, a list of ids, into one or more locales. Providers: ${providers.join(', ')} (default ${svc.defaultProvider(project)}). ` +
        'Glossary terms are given to the translator and the results are checked against them. Results are drafts in the review queue (list_translation_reviews). With provider "agent" the job waits for you: ' +
        'read the work with get_translation_work and submit it with submit_translations. Use dryRun:true first to see the item count and characters. ' +
        'Providers, recent jobs and reviews: get_translation_status without arguments. The glossary (…/translation/glossary) and cancelling a job (POST …/translation/jobs/<id>/cancel) are call_api routes.',
      inputSchema: obj({ ...selection, toLangs: { type: 'array', items: loc, description: 'Target languages (default: every other project locale)' }, provider: { type: 'string', enum: providers }, dryRun, dataset }),
      run: (a, ctx) => svc.startJob(ctx, { type: a.type, ids: a.ids, sourceLocale: a.fromLang, targetLocales: a.toLangs, scope: a.scope, provider: a.provider }, { dryRun: a.dryRun }),
    },
    {
      name: 'list_translation_jobs', toolset: 'i18n', title: 'Translation jobs', group: 'content.read', annotations: ANN.read,
      description: 'Translation jobs with progress (counts per item status: pending, waiting, translated = in review, accepted, rejected, skipped, failed, cancelled). Pass id for one job with its items.',
      inputSchema: obj({ id: { type: 'string' }, status: { type: 'string', enum: ['queued', 'running', 'waiting', 'review', 'done', 'cancelled', 'failed'] }, dataset }),
      run: (a, ctx) => (a.id ? svc.job(ctx, a.id) : { jobs: svc.jobs(ctx, { status: a.status }) }),
    },
    {
      name: 'get_translation_work', toolset: 'i18n', perm: 'content:write', title: 'Pending translation work', group: 'content.write', annotations: ANN.read,
      description: 'Work of jobs that use the "agent" provider: per document and target locale, the segments to translate ({ id, text, format }), the glossary and instructions. ' +
        'format "markdown" means inline Markdown (bold, italic, links) that must be kept. Translate every segment, then call submit_translations.',
      inputSchema: obj({ jobId: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Items to return (default 5)' }, dataset }),
      // TES-309: the same checks as GET …/translation/work (content:write and content:read on the dataset).
      run: (a, ctx) => {
        assertCan(ctx.access, 'content:read', ctx.ds.name)
        return svc.pendingWork(ctx, { jobId: a.jobId, limit: a.limit })
      },
    },
    {
      name: 'submit_translations', toolset: 'i18n', perm: 'content:write', title: 'Submit translations', group: 'content.write', annotations: ANN.write,
      covers: ['POST /v1/projects/:pid/translation/jobs/:id/submit'],
      description: 'Submit the translations of one waiting item (from get_translation_work): translations maps each segment id to its translated text. ' +
        'Writes a draft and puts it in the review queue; dryRun:true only checks completeness and the glossary.',
      inputSchema: obj({ jobId: { type: 'string' }, documentId: { type: 'string' }, lang: { ...loc, description: 'The work item\'s targetLocale' }, translations: { type: 'object', additionalProperties: { type: 'string' }, description: '{ "<segment id>": "translated text" }' }, dryRun, dataset }, ['jobId', 'documentId', 'lang', 'translations']),
      run: (a, ctx) => svc.submit(ctx, { jobId: a.jobId, documentId: a.documentId, locale: a.lang, translations: a.translations }, { dryRun: a.dryRun }),
    },
    {
      name: 'list_translation_reviews', toolset: 'i18n', title: 'Translations to review', group: 'reviews', annotations: ANN.read,
      description: 'Translated drafts that wait for an editor (from translation jobs), with glossary issues. Decide them with review_translation: accept keeps the draft, publish makes it live, reject reverts the localized values or discards the new translation.',
      inputSchema: obj({ jobId: { type: 'string' }, dataset }),
      run: (a, ctx) => ({ items: svc.review(ctx, { jobId: a.jobId }) }),
    },
    {
      // TES-517: one tool with a decision (was accept_translation and reject_translation).
      name: 'review_translation', toolset: 'i18n', perm: 'content:write', title: 'Accept, publish or reject translations', group: 'content.write', annotations: { ...ANN.destructive, idempotentHint: false },
      covers: ['POST /v1/projects/:pid/translation/review'],
      policyFor: (a) => ({ group: a.decision === 'publish' ? 'content.publish' : 'content.write', readOnly: a.dryRun === true }),
      description: 'Decide translated drafts that wait for review. decision "accept" keeps them as drafts and closes the review (tokens need content:publish). "publish" makes the whole drafts live, also of items accepted before (content:publish; only when the user asked; dryRun: true first). ' +
        '"reject": a new translation document is discarded, localized values written by the job are reverted (dryRun: true first).',
      inputSchema: obj({ items: refs, decision: { type: 'string', enum: REVIEW_DECISIONS }, dryRun, dataset }, ['items', 'decision']),
      run: (a, ctx) => {
        if (!REVIEW_DECISIONS.includes(a.decision)) throw new SepareError(400, 'bad_request', 'decision must be "accept", "publish" or "reject"')
        return svc.decide(ctx, a.decision, a.items, { dryRun: a.dryRun })
      },
    },
  ]
  return list.map((t) => ({ ...t, module: 'translation' as const })) // 0.17: offered only while the translation module is on
})
