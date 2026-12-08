// TES-482 (N4): history for agents beyond get_history. get_revision_diff: two versions of a document field by field,
// rich text as a block and word diff in a compact text form (GET …/data/history/:dataset/documents/:id/diff).
// restore_revision: a whole revision, some fields or one block of it, back into the draft (the restore action through
// POST …/data/actions, so the write pipeline, history and permissions apply as over HTTP).
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, str, strs } from './_api.ts'
import { compactFieldDiff, type RevisionDiff } from '../../content/revision-diff.ts'

registerToolProvider((tc): Tool[] => {
  const dsOf = (a: { dataset?: string }) => a.dataset || tc.project.settings.defaultDataset
  const dataset = str('Dataset name (default: the project default dataset)')
  return [
    apiTool(tc, {
      name: 'get_revision_diff', toolset: 'content', title: 'Compare two versions of a document', group: 'content.read', perm: 'content:read', ann: 'read',
      description: 'What changed between a revision of a document and its current version (or another revision: toRevision). Answers changed (how many fields differ), fields ' +
        '([{ field, changed, kind }]) and diff: a compact text, one section per changed field. Rich text (Portable Text) is compared block by block: "+" added, "-" removed, "~" changed, "↕" moved, ' +
        'each with its label and [_key]; changed words show as [-old-]{+new+}, mentions as ⟦@doc:<id>⟧, and marks or links that changed on the same text are listed ("bold" +strong, +link https://…). ' +
        'Other fields show the old value (-) and the new one (+). format: "json" also returns the structured block diff per field. Take revisions from get_history. ' +
        'To bring a field or one block back, call restore_revision with fields or block.',
      props: {
        id: str('Document id'), fromRevision: str('The older revision (a rev from get_history)'), toRevision: str('The newer revision (default: the current version, draft over published)'),
        format: str('text (default) or json (adds the structured diff per field)', { enum: ['text', 'json'] }), dataset,
      },
      required: ['id', 'fromRevision'],
      call: (a) => ({ method: 'GET', path: `/p/${tc.project.id}/v1/data/history/${enc(dsOf(a))}/documents/${enc(String(a.id))}/diff`, query: { from: a.fromRevision, to: a.toRevision, changed: 1 } }),
      out: (r: RevisionDiff, a) => a.format === 'json'
        ? { id: r.id, from: r.from, to: r.to, changed: r.changed, fields: r.fields.map(compactFieldDiff), diff: r.text }
        : { id: r.id, from: r.from, to: r.to, changed: r.changed, fields: r.fields.map((f) => ({ field: f.field, changed: f.changed, kind: f.kind })), diff: r.text },
    }),
    apiTool(tc, {
      name: 'restore_revision', toolset: 'content', title: 'Restore a revision, a field or a block', group: 'content.write', perm: 'content:write', ann: 'destructive', // replaces the draft (undone by restoring again)
      description: 'Bring back an older version into the draft (nothing is published). Without fields or block the whole revision becomes the draft. ' +
        'fields: only these top-level fields take the revision\'s value (a field the revision did not have is removed); the rest of the draft stays. ' +
        'block: { field, key }: only that block of a rich-text field (its _key from get_revision_diff), replaced where it is, or put back after the block that preceded it. ' +
        'The restore is a revision of its own (kind restore), so it can be undone the same way. dryRun: true checks without saving. Take revisions from get_history; see what differs with get_revision_diff.',
      props: {
        id: str('Document id'), revision: str('The revision to restore from (a rev from get_history)'),
        fields: strs('Only these top-level fields (e.g. ["title", "summary"])'),
        block: { type: 'object', description: 'Only this block of a rich-text field', properties: { field: { type: 'string', description: 'The rich-text field, e.g. body' }, key: { type: 'string', description: 'The block\'s _key' } }, required: ['field', 'key'] },
        dryRun: bool('Check the restore without saving'), dataset,
      },
      required: ['id', 'revision'],
      call: (a) => ({ method: 'POST', path: `/p/${tc.project.id}/v1/data/actions/${enc(dsOf(a))}`, query: a.dryRun ? { dryRun: 1 } : undefined,
        body: { actions: [{ actionType: 'separe.action.document.restore', publishedId: a.id, revision: a.revision, ...(a.fields ? { fields: a.fields } : {}), ...(a.block ? { block: a.block } : {}) }], ...(a.dryRun ? { dryRun: true } : {}) } }),
      // A dry run's documents are the whole restored draft: get_revision_diff shows what differs.
      out: (r: { documents?: unknown[] } & Record<string, unknown>) => { const { documents: _d, ...rest } = r; return rest },
    }),
  ]
})
