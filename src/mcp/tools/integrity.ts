// TES-514: check_data_integrity and clean_up_document_data. Thin adapters over the /data/integrity routes
// (src/server/routes/data.ts, src/content/integrity.ts), run in-process as the agent: the read scope, private types,
// write permissions and validation are the HTTP ones.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, int, str, strs } from './_api.ts'
import { can } from '../../auth/permissions.ts'
import { INTEGRITY_KINDS, CLEANABLE_KINDS } from '../../schema/integrity.ts'

registerToolProvider((tc): Tool[] => {
  const dsOf = (a: { dataset?: string }) => a.dataset || tc.project.settings.defaultDataset
  const dataset = str('Dataset name (default: the project default dataset)')
  const base = (a: { dataset?: string }) => `/p/${tc.project.id}/v1/data/integrity/${enc(dsOf(a))}`
  // A clean-up patches published versions when the caller may publish and did not narrow it to drafts: that is
  // publishing for the agent policy ("Ask before publishing" holds it for a person).
  const cleanGroup = (a: { dataset?: string; versions?: string; dryRun?: boolean }) => ({
    group: a.versions !== 'drafts' && can(tc.access, 'content:publish', dsOf(a)) ? 'content.publish' : 'content.write', readOnly: a.dryRun === true })
  return [
    apiTool(tc, {
      name: 'check_data_integrity', toolset: 'data', title: 'Check stored data against the schema', group: 'content.read', perm: 'content:read', ann: 'read',
      description: 'Find what stored documents hold that the schema does not describe (a schema change never removes data). Kinds: unknown_field (a value without a field, also nested and in array items), wrong_type (a value that does not fit the field type), ' +
        'unknown_member (an array item of a type the list does not allow), missing_key (array items without _key), invalid_option (a value outside the field\'s options), unknown_type (a document of a type the schema no longer has), ' +
        'missing_reference (a reference to a document that does not exist; weak ones are severity info). ' +
        'Without id: the report of the dataset or of one type: scanned, affected, kinds, types [{ type, affected, issues, kinds }] and documents (one entry per stored version, drafts and published separately) with issues [{ kind, severity, path, keyedPath, message, hint, fix }]; when next is set, ask again with cursor: next. ' +
        'With id: both stored versions of one document, with the stored values. With documents: check JSON you are about to write (nothing is stored; moveTargets lists the empty fields that would accept each unknown value). ' +
        'The keyedPath of an issue works in a patch unset and in clean_up_document_data paths. Only documents you may read are checked; referencesChecked false means this credential does not see every document, so references were not checked.',
      props: {
        dataset, id: str('One document: both stored versions with values'), type: str('Only documents of this type'),
        kinds: strs('Only these kinds', { enum: [...INTEGRITY_KINDS] }),
        limit: int('Stored versions per answer (default 50, max 200)', { minimum: 1, maximum: 200 }), cursor: str('The next value of the previous answer'),
        details: bool('false: counts only, no issue lists (default true)'), values: bool('Include the stored value of each issue (default: only with id or documents)'),
        documents: { type: 'array', items: { type: 'object' }, maxItems: 100, description: 'Check these documents as given instead of stored ones (each needs _type)' },
        moveTargets: bool('With documents: per unknown field, the empty top-level fields that accept its value'),
      },
      call: (a) => a.documents ? { method: 'POST', path: `${base(a)}/check`, body: { documents: a.documents, moveTargets: a.moveTargets === true, values: a.values } }
        : a.id ? { method: 'GET', path: `${base(a)}/${enc(a.id)}`, query: { kinds: a.kinds?.join(','), values: a.values } }
        : { method: 'GET', path: base(a), query: { type: a.type, kinds: a.kinds?.join(','), limit: a.limit, cursor: a.cursor, details: a.details, values: a.values } },
    }),
    apiTool(tc, {
      name: 'clean_up_document_data', toolset: 'data', title: 'Clean up data the schema does not describe', group: 'content.write', perm: 'content:write', ann: 'destructive', policyFor: cleanGroup,
      description: 'Resolve data integrity issues of stored documents (see check_data_integrity). Pass ids (those documents) or type (every affected document of the type, 200 stored versions per call: repeat with cursor: next while remaining > 0), and kinds: ' +
        'unknown_field and wrong_type unset the value, unknown_member removes the array item, missing_key assigns keys, invalid_option unsets the value or removes the item, missing_reference removes references to documents that do not exist (strong ones; needs a credential that reads every type). ' +
        'With exactly one id, paths (keyedPath of single issues) resolves just those, and move [{ from, to }] moves an unknown field\'s value to a field that accepts it (422 integrity_move_refused otherwise). ' +
        'Each stored version is patched as it is: a draft stays a draft, a published version stays published (content:publish; the clean-up may not add an error at a path that had none, or the version is skipped with the reason). versions: "drafts" touches drafts only. ' +
        'Always run with dryRun: true first: the answer lists per stored version { id, version, status: would_clean | cleaned | skipped, fixed: [{ kind, keyedPath, fix }], reason }. Every write is a history entry (restorable), fires webhooks and shows in Activity. Documents of a removed type are never touched.',
      props: {
        dataset, ids: strs('Documents to clean (both stored versions of each)', { }), type: str('Or: every affected document of this type'),
        kinds: strs('What to resolve', { enum: [...CLEANABLE_KINDS] }),
        paths: strs('One id only: the keyedPath of the issues to resolve'),
        move: { type: 'array', maxItems: 50, description: 'One id only: move unknown values to fields, e.g. [{ "from": "subtitle", "to": "tagline" }]', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } },
        versions: str('all (default), drafts or published', { enum: ['all', 'drafts', 'published'] }),
        limit: int('Stored versions per call for a type (default 200, max 1000)', { minimum: 1, maximum: 1000 }), cursor: str('The next value of the previous answer'),
        dryRun: bool('Report what would change without writing'),
      },
      call: (a) => ({ method: 'POST', path: `${base(a)}/clean`, body: { ids: a.ids, type: a.type, kinds: a.kinds, paths: a.paths, move: a.move, versions: a.versions, limit: a.limit, cursor: a.cursor, dryRun: a.dryRun === true } }),
    }),
  ]
})
