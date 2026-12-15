// TES-556: restricted documents for agents. Every tool calls the access routes in-process as the agent
// (src/server/routes/sharing.ts), so the rules are those of the HTTP API: the agent reads and changes access as its
// person (a project token without a person sees no restricted document and cannot share one), project admins manage
// every restricted document, restricting needs content:publish on the type, and any change to who has access needs
// the full level. Writes take dryRun. TES-852: a lock is the same list with a general access for everyone else
// (share_document { generalAccess: "view" }); unshare_document { open: true } unlocks it.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, str } from './_api.ts'

const LEVELS = ['view', 'comment', 'edit', 'full']
const PEOPLE = {
  type: 'array', description: '[{ user: "<user id or email>", level }]: members who read the dataset. Someone on the list gets the new level.',
  items: { type: 'object', properties: { user: { type: 'string' }, level: { type: 'string', enum: LEVELS } }, required: ['user', 'level'] },
}
const SHAPE = 'Answers { id, restricted, locked, generalAccess, own, inheritedFrom, people: [{ userId, name, level }], level (yours), canEdit, canManage }.'
const GENERAL = { type: 'string', enum: ['restricted', 'view', 'comment'], description: 'What everyone in the project who is not on the list may do. "restricted": nothing (only the list and project admins open it; it becomes private). "view" or "comment": everyone reads it by their role (and comments with "comment"), but only the list with edit or full, and project admins, change it: the document is locked. Gives the document a list of its own (you with full) when it has none.' }

registerToolProvider((tc): Tool[] => {
  const ds = (a: { dataset?: unknown }) => enc(String(a.dataset || tc.project.settings.defaultDataset))
  const base = (a: { dataset?: unknown }) => `/p/${tc.project.id}/v1/access/${ds(a)}`
  const dataset = str('Dataset name (default: the project default dataset)')
  return [
    apiTool(tc, {
      name: 'get_document_access', toolset: 'collaboration', title: 'Get who can open a document', group: 'content.read', perm: 'content:read', ann: 'read',
      description: 'Who may open and change a document: shared with chosen people (restricted, like a private Notion page) or locked (everyone reads it, only chosen people edit it), and your level. ' + SHAPE + ' ' +
        'Pages below a restricted or locked page inherit its list (inheritedFrom). Without id: the restricted and locked documents you may open. Levels: view, comment, edit, full (also changes the list). Project admins always have full. canEdit false: your edits are refused (403 document_locked or document_view_only).',
      props: { id: str('Document id (drafts. prefix optional); leave out to list the restricted and locked documents you may open'), dataset },
      call: (a) => ({ method: 'GET', path: a.id ? `${base(a)}/${enc(String(a.id))}` : base(a) }),
    }),
    apiTool(tc, {
      name: 'share_document', toolset: 'collaboration', title: 'Share or lock a document', group: 'content.publish', perm: 'content:read', ann: 'update',
      policyFor: (a) => ({ group: 'content.publish', readOnly: a?.dryRun === true }),
      description: 'Restrict a document to chosen people (restricted: true; it becomes private), or lock it so everyone still reads it but only chosen people edit it (generalAccess: "view" or "comment"), and add people or change their level (add). ' +
        'Restricting, locking and changing generalAccess need content:publish; you get full. Changing the list needs full (403 sharing_forbidden). Lock a page: { id, generalAccess: "view" }; let Mira edit it: add [{ user: "mira@…", level: "edit" }]. dryRun: true answers the result without saving. ' + SHAPE,
      props: { id: str('Document id (drafts. prefix optional)'), restricted: bool('true: restrict the document (generalAccess "restricted")'), generalAccess: GENERAL, add: PEOPLE, dataset, dryRun: bool('Answer the result without saving') },
      required: ['id'],
      call: (a) => ({ method: 'PATCH', path: `${base(a)}/${enc(String(a.id))}`, body: { ...(a.restricted === true ? { restricted: true } : {}), ...(typeof a.generalAccess === 'string' ? { generalAccess: a.generalAccess } : {}), ...(Array.isArray(a.add) ? { add: a.add } : {}), dryRun: a.dryRun === true } }),
    }),
    apiTool(tc, {
      name: 'unshare_document', toolset: 'collaboration', title: 'Remove people from a document, or open or unlock it', group: 'content.publish', perm: 'content:read', ann: 'destructive',
      policyFor: (a) => ({ group: 'content.publish', readOnly: a?.dryRun === true }),
      description: 'Take people off a restricted or locked document (remove: ids or emails; the last full person stays), or remove its list (open: true): a restricted document opens to every member (it stays private), a locked one is unlocked (everyone whose role edits the type edits it again; the answer\'s editBack names them). ' +
        'Needs full and, for open, content:publish. A page that only inherits is changed on the page it inherits from (409 not_restricted). dryRun: true answers the result without saving. ' + SHAPE,
      props: { id: str('Document id (drafts. prefix optional)'), remove: { type: 'array', items: { type: 'string' }, description: 'User ids or emails to take off the list' }, open: bool('true: remove the list (open a restricted document, unlock a locked one)'), dataset, dryRun: bool('Answer the result without saving') },
      required: ['id'],
      call: (a) => ({ method: 'PATCH', path: `${base(a)}/${enc(String(a.id))}`, body: { ...(a.open === true ? { restricted: false } : {}), ...(Array.isArray(a.remove) ? { remove: a.remove } : {}), dryRun: a.dryRun === true } }),
    }),
  ]
})
