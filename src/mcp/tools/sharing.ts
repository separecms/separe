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
const SHAPE = 'Answers { id, restricted, locked, generalAccess, inheritedFrom, people: [{ userId, name, level }], level, canEdit, canManage }.'
const GENERAL = { type: 'string', enum: ['restricted', 'view', 'comment'], description: 'Members not on the list: restricted (hidden) or view/comment (they read; only the list edits: locked)' }

registerToolProvider((tc): Tool[] => {
  const ds = (a: { dataset?: unknown }) => enc(String(a.dataset || tc.project.settings.defaultDataset))
  const base = (a: { dataset?: unknown }) => `/p/${tc.project.id}/v1/access/${ds(a)}`
  const dataset = str('Dataset name (default: the project default dataset)')
  return [
    apiTool(tc, {
      name: 'get_document_access', toolset: 'collaboration', title: 'Get who can open a document', group: 'content.read', perm: 'content:read', ann: 'read',
      description: 'Who may open and change a restricted or locked document, and your level. ' + SHAPE + ' ' +
        'Pages below inherit it (inheritedFrom). Without id: those you may open. Levels: view, comment, edit, full (also changes the list); project admins have full.',
      props: { id: str('Document id (drafts. prefix optional); leave out to list them'), dataset },
      call: (a) => ({ method: 'GET', path: a.id ? `${base(a)}/${enc(String(a.id))}` : base(a) }),
    }),
    apiTool(tc, {
      name: 'share_document', toolset: 'collaboration', title: 'Share or lock a document', group: 'content.publish', perm: 'content:read', ann: 'update',
      policyFor: (a) => ({ group: 'content.publish', readOnly: a?.dryRun === true }),
      description: 'Restrict a document to chosen people (restricted: true; it becomes private) or lock it (generalAccess: "view"), and add people or change levels (add). ' +
        'Both need content:publish; you get full. Changing the list needs full (403 sharing_forbidden). dryRun: true answers without saving. ' + SHAPE,
      props: { id: str('Document id (drafts. prefix optional)'), restricted: bool('true: restrict the document'), generalAccess: GENERAL, add: PEOPLE, dataset, dryRun: bool('Answer the result without saving') },
      required: ['id'],
      call: (a) => ({ method: 'PATCH', path: `${base(a)}/${enc(String(a.id))}`, body: { ...(a.restricted === true ? { restricted: true } : {}), ...(typeof a.generalAccess === 'string' ? { generalAccess: a.generalAccess } : {}), ...(Array.isArray(a.add) ? { add: a.add } : {}), dryRun: a.dryRun === true } }),
    }),
    apiTool(tc, {
      name: 'unshare_document', toolset: 'collaboration', title: 'Remove people from a document, or unlock it', group: 'content.publish', perm: 'content:read', ann: 'destructive',
      policyFor: (a) => ({ group: 'content.publish', readOnly: a?.dryRun === true }),
      description: 'Take people off a restricted or locked document (remove: ids or emails; the last full person stays), or open or unlock it (open: true; it stays private; editBack: who edits again). ' +
        'Needs full. A page that only inherits is changed on the page it inherits from (409 not_restricted). dryRun: true answers without saving. ' + SHAPE,
      props: { id: str('Document id (drafts. prefix optional)'), remove: { type: 'array', items: { type: 'string' }, description: 'User ids or emails to take off the list' }, open: bool('true: open or unlock it'), dataset, dryRun: bool('Answer the result without saving') },
      required: ['id'],
      call: (a) => ({ method: 'PATCH', path: `${base(a)}/${enc(String(a.id))}`, body: { ...(a.open === true ? { restricted: false } : {}), ...(Array.isArray(a.remove) ? { remove: a.remove } : {}), dryRun: a.dryRun === true } }),
    }),
  ]
})
