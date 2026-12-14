// TES-556: restricted documents for agents. Every tool calls the access routes in-process as the agent
// (src/server/routes/sharing.ts), so the rules are those of the HTTP API: the agent reads and changes access as its
// person (a project token without a person sees no restricted document and cannot share one), project admins manage
// every restricted document, restricting needs content:publish on the type, and any change to who has access needs
// the full level. Writes take dryRun.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, str } from './_api.ts'

const LEVELS = ['view', 'comment', 'edit', 'full']
const PEOPLE = {
  type: 'array', description: 'People and their level: [{ user: "<user id or email>", level: "view" | "comment" | "edit" | "full" }]. A person already on the list gets the new level. They must be members who read the dataset.',
  items: { type: 'object', properties: { user: { type: 'string' }, level: { type: 'string', enum: LEVELS } }, required: ['user', 'level'] },
}
const SHAPE = 'Answers { id, type, restricted, own, inheritedFrom, people: [{ userId, name, email?, level }], level (yours), canManage, canRestrict, unavailable? }.'

registerToolProvider((tc): Tool[] => {
  const ds = (a: { dataset?: unknown }) => enc(String(a.dataset || tc.project.settings.defaultDataset))
  const base = (a: { dataset?: unknown }) => `/p/${tc.project.id}/v1/access/${ds(a)}`
  const dataset = str('Dataset name (default: the project default dataset)')
  return [
    apiTool(tc, {
      name: 'get_document_access', toolset: 'content', title: 'Get who can open a document', group: 'content.read', perm: 'content:read', ann: 'read',
      description: 'Who may open a restricted document (one shared with chosen people, like a private page in Notion): with id, that document\'s access. ' + SHAPE + ' ' +
        'A page below a restricted page inherits its people (inheritedFrom names the page). Without id: the restricted documents of the dataset you may open, { dataset, documents: [{ id, type, own, inheritedFrom, level }] }. ' +
        'A restricted document you are not invited to does not exist for you (404). Levels: view (read), comment (read and comment), edit (change the content), full (also change who has access). Project admins always have full access.',
      props: { id: str('Document id (drafts. prefix optional); leave out to list the restricted documents you may open'), dataset },
      call: (a) => ({ method: 'GET', path: a.id ? `${base(a)}/${enc(String(a.id))}` : base(a) }),
    }),
    apiTool(tc, {
      name: 'share_document', toolset: 'content', title: 'Share a document with chosen people', group: 'content.publish', perm: 'content:read', ann: 'update',
      policyFor: (a) => ({ group: 'content.publish', readOnly: a?.dryRun === true }),
      description: 'Restrict a document to chosen people, or add people to a restricted document, or change their level. restricted: true makes an open document restricted ' +
        '(needs content:publish on its type; you get full access; it becomes private, so it never reaches the website, feeds or the public API; a page below a restricted page starts with the people it inherits). ' +
        'add: [{ user, level }] invites people (user id or email; they must read the dataset). Changing who has access needs the full level (403 sharing_forbidden). ' +
        'Types that are always public cannot be restricted (422 sharing_not_available). dryRun: true answers the access the call would leave without saving. ' + SHAPE,
      props: { id: str('Document id (drafts. prefix optional)'), restricted: bool('true: restrict the document (only for a document that is not restricted yet)'), add: PEOPLE, dataset, dryRun: bool('Answer the result without saving') },
      required: ['id'],
      call: (a) => ({ method: 'PATCH', path: `${base(a)}/${enc(String(a.id))}`, body: { ...(a.restricted === true ? { restricted: true } : {}), ...(Array.isArray(a.add) ? { add: a.add } : {}), dryRun: a.dryRun === true } }),
    }),
    apiTool(tc, {
      name: 'unshare_document', toolset: 'content', title: 'Remove people from a document, or open it', group: 'content.publish', perm: 'content:read', ann: 'destructive',
      policyFor: (a) => ({ group: 'content.publish', readOnly: a?.dryRun === true }),
      description: 'remove: [user ids or emails] takes people off a restricted document\'s list (the last person with full access stays: 409 sharing_last_full, unless you are a project admin). ' +
        'open: true lifts the restriction: everyone who reads the dataset (and its type) may open the document again; it stays private until someone makes it public. ' +
        'A page below a restricted page cannot be opened on its own (409 not_restricted names the page it inherits from). Needs the full level; dryRun: true answers the result without saving. ' + SHAPE,
      props: { id: str('Document id (drafts. prefix optional)'), remove: { type: 'array', items: { type: 'string' }, description: 'User ids or emails to take off the list' }, open: bool('true: lift the restriction'), dataset, dryRun: bool('Answer the result without saving') },
      required: ['id'],
      call: (a) => ({ method: 'PATCH', path: `${base(a)}/${enc(String(a.id))}`, body: { ...(a.open === true ? { restricted: false } : {}), ...(Array.isArray(a.remove) ? { remove: a.remove } : {}), dryRun: a.dryRun === true } }),
    }),
  ]
})
