// TES-556: restricted documents for agents. Every tool calls the access routes in-process as the agent
// (src/server/routes/sharing.ts), so the rules are those of the HTTP API: the agent reads and changes access as its
// person (a project token without a person sees no restricted document and cannot share one), project admins manage
// every restricted document, restricting needs content:publish on the type, and any change to who has access needs
// the full level. Writes take dryRun.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, str } from './_api.ts'

const LEVELS = ['view', 'comment', 'edit', 'full']
const PEOPLE = {
  type: 'array', description: '[{ user: "<user id or email>", level }]: members who read the dataset. Someone on the list gets the new level.',
  items: { type: 'object', properties: { user: { type: 'string' }, level: { type: 'string', enum: LEVELS } }, required: ['user', 'level'] },
}
const SHAPE = 'Answers { id, restricted, own, inheritedFrom, people: [{ userId, name, level }], level (yours), canManage }.'

registerToolProvider((tc): Tool[] => {
  const ds = (a: { dataset?: unknown }) => enc(String(a.dataset || tc.project.settings.defaultDataset))
  const base = (a: { dataset?: unknown }) => `/p/${tc.project.id}/v1/access/${ds(a)}`
  const dataset = str('Dataset name (default: the project default dataset)')
  return [
    apiTool(tc, {
      name: 'get_document_access', toolset: 'collaboration', title: 'Get who can open a document', group: 'content.read', perm: 'content:read', ann: 'read',
      description: 'Who may open a document shared with chosen people (restricted, like a private Notion page), and your level. ' + SHAPE + ' ' +
        'Pages below a restricted page inherit its people (inheritedFrom). Without id: the restricted documents you may open. Levels: view, comment, edit, full (also changes the list). Project admins always have full.',
      props: { id: str('Document id (drafts. prefix optional); leave out to list the restricted documents you may open'), dataset },
      call: (a) => ({ method: 'GET', path: a.id ? `${base(a)}/${enc(String(a.id))}` : base(a) }),
    }),
    apiTool(tc, {
      name: 'share_document', toolset: 'collaboration', title: 'Share a document with chosen people', group: 'content.publish', perm: 'content:read', ann: 'update',
      policyFor: (a) => ({ group: 'content.publish', readOnly: a?.dryRun === true }),
      description: 'Restrict a document to chosen people (restricted: true; needs content:publish; you get full; it becomes private) and add people or change their level (add). ' +
        'Changing the list needs full (403 sharing_forbidden). dryRun: true answers the result without saving. ' + SHAPE,
      props: { id: str('Document id (drafts. prefix optional)'), restricted: bool('true: restrict the document (only for a document that is not restricted yet)'), add: PEOPLE, dataset, dryRun: bool('Answer the result without saving') },
      required: ['id'],
      call: (a) => ({ method: 'PATCH', path: `${base(a)}/${enc(String(a.id))}`, body: { ...(a.restricted === true ? { restricted: true } : {}), ...(Array.isArray(a.add) ? { add: a.add } : {}), dryRun: a.dryRun === true } }),
    }),
    apiTool(tc, {
      name: 'unshare_document', toolset: 'collaboration', title: 'Remove people from a document, or open it', group: 'content.publish', perm: 'content:read', ann: 'destructive',
      policyFor: (a) => ({ group: 'content.publish', readOnly: a?.dryRun === true }),
      description: 'Take people off a restricted document (remove: ids or emails; the last full person stays) or lift the restriction (open: true; it stays private). ' +
        'Needs full. A page that only inherits is changed on the page it inherits from (409 not_restricted). dryRun: true answers the result without saving. ' + SHAPE,
      props: { id: str('Document id (drafts. prefix optional)'), remove: { type: 'array', items: { type: 'string' }, description: 'User ids or emails to take off the list' }, open: bool('true: lift the restriction'), dataset, dryRun: bool('Answer the result without saving') },
      required: ['id'],
      call: (a) => ({ method: 'PATCH', path: `${base(a)}/${enc(String(a.id))}`, body: { ...(a.open === true ? { restricted: false } : {}), ...(Array.isArray(a.remove) ? { remove: a.remove } : {}), dryRun: a.dryRun === true } }),
    }),
  ]
})
