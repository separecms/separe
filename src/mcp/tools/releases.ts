// TES-010: releases and scheduled publishing for agents. Reads are content.read, versions content.write, and
// publishing, scheduling, archiving, reverting and document schedules content.publish (same permissions as the HTTP API).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { str, strs, objectArg } from './_api.ts'
import { releases, MAX_BULK_VERSIONS } from '../../releases/service.ts'
import { CORRECTION_KINDS, CORRECTION_TEXT_MAX } from '../../schema/corrections.ts' // TES-688
import { draftReleaseSummary } from '../../ai/release-summary.ts' // TES-770

const ds = toolHelpers.dataset
const dry = toolHelpers.dryRun
const STATES = ['active', 'scheduled', 'published', 'archived']
const TYPES = ['asap', 'scheduled', 'undecided']
const at = (what: string) => str(`${what}: ISO date-time in UTC or with an offset, e.g. 2026-12-01T09:00:00Z`)
const tz = str('IANA time zone the time was picked in, e.g. Europe/Bratislava (recorded for display; the time itself is absolute)')

registerToolProvider((tc): Tool[] => {
  const svc = releases(tc.app)
  const t = (name: string, title: string, group: string, perm: string, ann: keyof typeof ANN, description: string, props: Record<string, unknown>, required: string[], run: Tool['run'], extra: Partial<Tool> = {}): Tool =>
    ({ name, title, group, perm, toolset: 'releases', annotations: { title, ...ANN[ann] }, description, inputSchema: toolHelpers.obj({ ...props, dataset: ds }, required), run, ...extra }) // TES-551 (M3), TES-713: the toolset "releases"
  return [
    t('list_releases', 'List releases', 'content.read', 'content:read', 'read',
      'Content releases of the dataset: id, title, releaseType (asap | scheduled | undecided), state (active | scheduled | published | archived), publishAt, documentCount and the query perspective ("release:<id>"). waiting: why its time passed and nothing was published. ' +
      'Query a release with the query tool and perspective "release:<id>" to see the site as it will be once the release publishes.',
      { state: strs('Only these states', { enum: STATES }) }, [],
      (a, ctx) => svc.list(ctx, { states: a.state })),
    t('get_release', 'Get release', 'content.read', 'content:read', 'read',
      'One release with its documents (action upsert/unpublish, whether the document is new, outdated versions). With documentId: that version\'s content, the published and draft documents, a field diff against published and validation.',
      { id: str('Release id'), documentId: str('A document in the release (returns its version, diff and validation)') }, ['id'],
      (a, ctx) => (a.documentId ? svc.version(ctx, a.id, a.documentId) : svc.get(ctx, a.id))),
    t('create_release', 'Create release', 'content.write', 'content:write', 'write',
      'Create a release to group changes that publish together. releaseType: asap (default), scheduled (with publishAt) or undecided. Then add documents with add_to_release, check it with validate_release, and publish or schedule it with run_document_actions (sanity.action.release.publish / .schedule).',
      { title: str('Title, e.g. "Spring campaign"'), description: str('What the release is for'), releaseType: str('asap | scheduled | undecided', { enum: TYPES }), publishAt: at('Intended publish time (scheduled releases)'), timezone: tz, id: str('Release id (default: generated)') }, ['title'],
      (a, ctx) => svc.create(ctx, a)),
    t('add_to_release', 'Add documents to a release', 'content.write', 'content:write', 'update',
      `Put versions of one or many documents into an active release, or change the versions that are there (one transaction, up to ${MAX_BULK_VERSIONS}; all or nothing). ` +
      'Each item: documentId, and full content (document) or set/unset/setIfMissing/inc/insert like edit_document; without content the version starts from the draft (or published) document. ' +
      'action "unpublish" makes the release take the document offline. A document that does not exist yet needs type. Use dryRun: true to check without writing. ' +
      'Publish, schedule, archive, revert or delete the release, or drop a version, with run_document_actions (sanity.action.release.*, sanity.action.document.version.discard).',
      { id: str('Release id'), documents: { type: 'array', description: 'The versions: [{ documentId, document? | set?/unset?/setIfMissing?/inc?/insert?, from?, action?, type?, ifRevisionID? }]', minItems: 1, maxItems: MAX_BULK_VERSIONS,
        items: { type: 'object', properties: { documentId: str('Document id (base id)'), document: objectArg('Full content of the version'), set: objectArg('Paths to set'), unset: strs('Paths to unset'),
          setIfMissing: objectArg('Paths to set when missing'), inc: objectArg('Paths to increment'), insert: objectArg('Array insert {before|after|replace, items}'),
          from: str('Start from the draft (default) or the published document', { enum: ['draft', 'published'] }), action: str('upsert (default) or unpublish', { enum: ['upsert', 'unpublish'] }),
          type: str('Type of a new document'), ifRevisionID: str('Only if the version is still at this rev') }, required: ['documentId'] } },
        dryRun: dry }, ['id', 'documents'],
      (a, ctx) => {
        const list = Array.isArray(a.documents) ? a.documents as Record<string, any>[] : a.documents
        const items = Array.isArray(list) ? list.map((x) => {
          if (!x || typeof x !== 'object') return x
          const patch = x.set || x.unset || x.setIfMissing || x.inc || x.insert ? { set: x.set, unset: x.unset, setIfMissing: x.setIfMissing, inc: x.inc, insert: x.insert } : undefined
          return { documentId: x.documentId, document: x.document, patch, from: x.from, action: x.action, type: x.type, ifRevisionID: x.ifRevisionID }
        }) : list
        return svc.putVersions(ctx, a.id, items, { dryRun: a.dryRun })
      }),
    t('validate_release', 'Validate release', 'content.read', 'content:read', 'read',
      'Check whether a release can publish: every version validated as published content with the other versions applied (references between them resolve), plus reference integrity and URL conflicts.',
      { id: str('Release id') }, ['id'],
      (a, ctx) => svc.validate(ctx, a.id)),
    // TES-770: the release's summary, drafted by the project's model from what the release does (read with your access).
    t('draft_release_summary', 'Draft a release summary', 'content.read', 'content:read', 'read',
      'Draft the summary of a release with the project\'s AI model: what it adds, changes and removes, with the notable field changes, from its versions read with your access. ' +
      'Versions you cannot read are counted (unreadable) and the text says so in plain words; their content is never used. Nothing is stored and each call is a model call (ai:use, the AI budget). ' +
      'Review and edit the text, then store it with run_document_actions: sanity.action.release.edit { releaseId, patch: { set: { metadata: { summary: { text, draftedAt, model, unreadable } } } } } (content:write; an active or scheduled release). get_release shows the stored summary.',
      { id: str('Release id') }, ['id'],
      (a, ctx) => draftReleaseSummary(tc.app, ctx, a.id),
      { covers: ['POST /p/:pid/:ver/releases/:dataset/:id/summary/draft'], module: 'ai', annotations: { title: 'Draft a release summary', ...ANN.read, idempotentHint: false, openWorldHint: true } }),
    t('schedule_document', 'Schedule publish/unpublish', 'content.publish', 'content:publish', 'write',
      'Publish (the draft as it is at that time) or unpublish one document at a given time, without a release. For a future published date (options.dates.published), set it on the draft first. ' +
      'Types with options.schedule false refuse it (422 scheduling_disabled); get_schema shows "no scheduling". A publish before the draft\'s embargo (options.embargo) is refused (409 embargoed, details.until): schedule it at or after that time. ' +
      'Optional correction { kind, text } (types with a corrections log): a note for readers, added to the draft now and dated the scheduled time; a refused schedule adds none. ' +
      'It runs while you may still publish the document; else it waits for a person.',
      { documentId: str('Document id'), action: str('publish (default) or unpublish', { enum: ['publish', 'unpublish'] }), at: at('When'), timezone: tz,
        correction: { type: 'object', description: 'Optional note for readers', properties: { kind: str('Kind of change', { enum: [...CORRECTION_KINDS] }), text: str('What changed', { maxLength: CORRECTION_TEXT_MAX }) }, required: ['kind', 'text'], additionalProperties: false } }, ['documentId', 'at'],
      (a, ctx) => svc.scheduleDocument(ctx, a), { covers: ['POST /p/:pid/:ver/schedules/:dataset'] }),
    t('list_schedules', 'List document schedules', 'content.read', 'content:read', 'read',
      'Single-document schedules (scheduled, done, failed, cancelled), optionally for one document. plannedBy: whose right to publish it runs with. waiting: why nothing ran at its time, and what to do.',
      { documentId: str('Only this document'), state: strs('Only these states', { enum: ['scheduled', 'done', 'failed', 'cancelled'] }) }, [],
      (a, ctx) => svc.listSchedules(ctx, { documentId: a.documentId, states: a.state })),
    t('cancel_schedule', 'Cancel document schedule', 'content.publish', 'content:publish', 'update',
      'Cancel a pending, waiting or failed schedule.',
      { id: str('Schedule id (sch_…)') }, ['id'],
      (a, ctx) => svc.cancelSchedule(ctx, a.id), { covers: ['DELETE /p/:pid/:ver/schedules/:dataset/:id'] }),
  ]
})
