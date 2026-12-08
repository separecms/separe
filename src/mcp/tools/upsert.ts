// TES-488, TES-489: upsert_documents: create or update documents matched by a unique field, from JSON documents or
// from CSV text (TES-517: import_csv is folded in). A thin adapter over POST /p/:pid/:ver/data/upsert/:dataset (both
// forms, 0.121), run in-process as the agent, so permissions, type scopes and validation are the
// HTTP ones (src/content/upsert.ts, src/dataops/csv.ts).
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, objectArg, str } from './_api.ts'
import { SepareError } from '../../lib/errors.ts'

registerToolProvider((tc): Tool[] => {
  const dsOf = (a: { dataset?: string }) => a.dataset || tc.project.settings.defaultDataset
  const dataset = str('Dataset name (default: the project default dataset)')
  const writeGroup = (a: { publish?: boolean; dryRun?: boolean }) => ({ group: a.publish ? 'content.publish' : 'content.write', readOnly: a.dryRun === true }) // publishing is publishing
  return [
    apiTool(tc, {
      name: 'upsert_documents', toolset: 'data', title: 'Create or update documents by a unique field', group: 'content.write', perm: 'content:write', ann: 'update', policyFor: writeGroup,
      description: 'Create or update up to 1000 documents of one type in one transaction, from documents (JSON field values) or csv (CSV text). With matchBy (a field with validation { unique: true }; slugs are unique by default) a document whose value exists is updated (the given fields are set on its draft) and any other is created; ' +
        'a match shares the language (_lang) and a site (_sites), so the same slug in another language or site is a new document. Without matchBy every document is created. publish: true publishes them too (content:publish). ' +
        'Run with dryRun: true first: the answer has created, updated, failed and rows [{ index (csv: row), id, action: create | update | error, key, errors }]; csv adds columns (the mapping used) and preview. Any error writes nothing (422 upsert_failed or csv_import_failed) unless skipErrors: true. ' +
        'Values are normalized like other writes (Markdown for Portable Text, plain ids for references). csv: a header row; "," ";" or tab; columns map to fields by name or title, or by mapping { "<column>": "<field>" | "<field>.<locale>" | "_id" | null }; ' +
        'cells convert by field type (lists split on ";"; references by id, or by a unique field of the referenced type with references: { "<field>": "<unique field>" }); empty cells are left out. export_csv writes the same format.',
      props: {
        dataset, type: str('Document type'), matchBy: str('The unique field to match by, e.g. "email"; leave out to create every document'),
        documents: { type: 'array', description: 'Field values per document, e.g. [{ "email": "ada@example.com", "name": "Ada" }]; _id, _lang and _sites are set only when a document is created', items: { type: 'object' } },
        csv: str('CSV text instead of documents'), mapping: objectArg('csv: column → field ("title", "title.en", "_id") or null to skip; columns left out map automatically'),
        references: objectArg('csv: reference field → the field of the referenced type its cells name, e.g. { "author": "email" } (default: document ids)'),
        lang: str('csv: locale of localized fields mapped without one (default: the project default)'),
        publish: bool('Publish the created and updated documents (content:publish)'), skipErrors: bool('Write the documents without errors and report the others'), dryRun: bool('Plan and validate without writing'),
      },
      required: ['type'],
      call: (a) => {
        const flags = { publish: a.publish === true, skipErrors: a.skipErrors === true, dryRun: a.dryRun === true }
        if (typeof a.csv === 'string' && a.documents !== undefined) throw new SepareError(400, 'bad_request', 'Pass documents or csv, not both', { hint: 'documents: JSON field values; csv: CSV text with a header row' })
        if (typeof a.csv === 'string') return { method: 'POST', path: `/p/${tc.project.id}/v1/data/upsert/${enc(dsOf(a))}`, body: { type: a.type, csv: a.csv, mapping: a.mapping, matchBy: a.matchBy, references: a.references, lang: a.lang, ...flags } }
        if (!Array.isArray(a.documents)) throw new SepareError(400, 'bad_request', 'upsert_documents needs documents (an array of field values) or csv (CSV text)', { hint: 'e.g. { "type": "person", "matchBy": "email", "documents": [{ "email": "ada@example.com", "name": "Ada" }] }' })
        return { method: 'POST', path: `/p/${tc.project.id}/v1/data/upsert/${enc(dsOf(a))}`, body: { type: a.type, matchBy: a.matchBy, documents: a.documents, ...flags } }
      },
    }),
  ]
})
