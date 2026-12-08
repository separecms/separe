// 0.40 (T, TES-387): the Trash for agents: list_deleted_documents, restore_deleted_document (with a dry run) and
// purge_deleted_document (destructive, confirm). They call the data-plane routes in-process as the agent
// (src/server/routes/trash.ts), so the dataset scope, the type scope and the private-type rule apply as over HTTP.
// TES-649: kind comments, notes or discussions reaches the team's deleted things through the same tools.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, int, str, strs } from './_api.ts'

registerToolProvider((tc): Tool[] => {
  const dsOf = (a: { dataset?: string }) => a.dataset || tc.project.settings.defaultDataset
  const path = (a: { dataset?: string }, rest = '') => `/p/${tc.project.id}/v1/trash/${enc(dsOf(a))}${rest}`
  const dataset = str('Dataset name (default: the project default dataset)')
  /** One id or a list. */
  const target = (a: { id?: string; ids?: string[] }) => (a.ids?.length ? { ids: a.ids } : { id: a.id })
  const KIND = 'kind: documents (default: documents and media), comments, notes (yours; a project admin also the shared ones) or discussions (discussions and their replies; the project\'s, in every dataset)'
  const kind = str(KIND, { enum: ['documents', 'comments', 'notes', 'discussions'] })
  const team = (a: { kind?: string }) => (a.kind && a.kind !== 'documents' ? a.kind : undefined)
  return [
    apiTool(tc, {
      name: 'list_deleted_documents', toolset: 'data', title: 'List deleted documents (Trash)', group: 'content.read', perm: 'content:read', ann: 'read',
      description: 'The Trash of a dataset, newest first: documents and media deleted completely. Items: { id, type, title, kind (document | asset), deletedAt, deletedBy { id, label }, via, published, draft, ' +
        'restoreAs (published | draft: what restore_deleted_document does for you), expiresAt (kept as long as revision history, settings.history.days) }, with facets (types, deletedBy). Only types you may read. ' +
        'Filter by types, deletedBy, from and to, or q (text in the title or id). With id: that item with its last versions (document, versions.published, versions.draft) and, for a tree page, children (state back | moved | missing). ' +
        'kind comments, notes or discussions lists the team\'s deleted things instead (each needs its module): items [{ id, kind, title, on, author, deletedAt, deletedBy, expiresAt, can: { restore, purge } }], only what you may restore; q and paging apply, the document filters do not.',
      props: {
        dataset, kind, id: str('Return this item with its last versions instead of the list'), q: str('Text in the title or the id (case-insensitive)'),
        types: strs('Only these document types (e.g. ["post"]; media: separe.imageAsset, separe.fileAsset)'), deletedBy: str('Only items deleted by this user or token id (facets.deletedBy lists them)'),
        from: str('Deleted at or after (ISO date)'), to: str('Deleted before (ISO date)'),
        page: int('Page, from 1', { minimum: 1 }), pageSize: int('Items per page (default 50, max 500)', { minimum: 1, maximum: 500 }),
        sort: str('deletedAt (default), title or type', { enum: ['deletedAt', 'title', 'type'] }), order: str('desc (default) or asc', { enum: ['desc', 'asc'] }),
      },
      call: (a) => team(a)
        ? { method: 'GET', path: path(a), query: { kind: team(a), q: a.q, page: a.page, pageSize: a.pageSize, order: a.order } }
        : a.id
        ? { method: 'GET', path: path(a, `/${enc(String(a.id))}`) }
        : { method: 'GET', path: path(a), query: { q: a.q, type: a.types?.join(','), deletedBy: a.deletedBy, from: a.from, to: a.to, page: a.page, pageSize: a.pageSize, sort: a.sort, order: a.order } },
    }),
    apiTool(tc, {
      name: 'restore_deleted_document', toolset: 'data', title: 'Restore a deleted document from the Trash', group: 'content.write', perm: 'content:write', ann: 'write',
      // Restoring a document as it was publishes it again when it was published: publishing for the agent policy.
      policyFor: (a) => ({ group: a.as === 'draft' || team(a) ? 'content.write' : 'content.publish', readOnly: false }),
      description: 'Bring Trash items back with the same id, so references and URLs work again. By default as they were: published again when they were published (needs content:publish; the draft comes back too), else a draft. ' +
        'as: "draft" restores only the draft; a published version left out is named in a published_version_not_restored warning (restore_revision brings it into the draft). ' +
        'A published restore must be valid: restore_conflict names a slug or URL another document took meanwhile (restore as a draft, change it, then publish). ' +
        'A tree page takes back the child pages its deletion moved up (children: { movedBack, skipped }); a document goes back into its releases that are still open (releases: { restored, skipped }); cancelled schedules do not come back. ' +
        'id: one item; ids (at most 100): one result per id. kind comments, notes or discussions restores those (the author, or a project admin; as and dryRun apply to documents only). Run with dryRun: true first.',
      props: {
        dataset, kind, id: str('Document id to restore'), ids: strs('Several document ids (bulk restore; one result per id)'),
        as: str('auto (default: as it was, published again if it was published) or draft', { enum: ['auto', 'draft'] }),
        dryRun: bool('Check what the restore would do without changing anything'),
      },
      call: (a) => ({ method: 'POST', path: path(a, '/restore'), body: { ...target(a), ...(team(a) ? { kind: team(a) } : { as: a.as, dryRun: a.dryRun === true }) } }),
    }),
    apiTool(tc, {
      // TES-660: listed for writers (the route decides: documents and comments need admin, notes and discussions the people who may restore them).
      name: 'purge_deleted_document', toolset: 'data', title: 'Delete permanently from the Trash', group: 'content.publish', perm: 'content:write', ann: 'destructive', confirm: true,
      description: 'Delete Trash items for good (cannot be undone): the item, every revision of the document (transactions that held it are redacted) and, for a media asset no other dataset holds, its file. Documents and media need admin. ' +
        'kind comments, notes or discussions purges those (comments: project admins; notes: the author, a project admin also shared notes; discussions and replies: the author or a project admin; can.purge in list_deleted_documents says whether you may). ' +
        'Pass id or ids (at most 100). Run with dryRun: true, tell the user what goes, then confirm: true.',
      props: { dataset, kind, id: str('Document id to delete permanently'), ids: strs('Several document ids'), dryRun: bool('Check that the items exist without deleting anything') },
      call: (a) => ({ method: 'POST', path: path(a, '/purge'), body: { ...target(a), ...(team(a) ? { kind: team(a) } : {}), dryRun: a.dryRun === true } }),
    }),
  ]
})
