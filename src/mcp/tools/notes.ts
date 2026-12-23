// TES-586: project notes for agents (the `workspace.notes` part, the toolset "collaboration"; src/notes/service.ts,
// docs/guides/notes.md). The tools call the notes routes in-process as the agent (src/server/routes/notes.ts), so the
// rules are those of the HTTP API: a person's agent credential acts as that person (and reads that person's personal
// notes); a project token needs content:write and writes shared notes only; personal notes of others never exist for
// an agent. A note's discussion is the comment tools (list_comments, add_comment with documentId = the note's id).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { badRequest } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { apiTool, bool, enc, str, strs, pagingProps, pagingQuery } from './_api.ts'

export const registerNoteTools = () => registerToolProvider((tc): Tool[] => {
  const base = (dataset?: string) => `/p/${tc.project.id}/v1/notes/${enc(dataset || tc.project.settings.defaultDataset)}`
  const dataset = str('Dataset name (default: the project default dataset)')
  const id = str('Note id (note-…)')
  const BODY = 'The text: Markdown (headings, **bold**, *italic*, lists, links, [Title](doc:<id>) links to documents, @[Name](user:<id>) or <@user id> mentions of people who may read the note) or Portable Text blocks.'
  const VIS = str('personal (only you, the default for a person) or shared (everyone in the project who uses notes)', { enum: ['personal', 'shared'] })
  // A note is a Notion-style page: an emoji icon, a cover image and per-note properties (its own metadata: the project's
  // schema never adds fields to notes).
  const ICON = { type: ['string', 'null'], description: 'One emoji shown before the title in lists, links and notifications, e.g. "📝" (null removes it)' }
  const COVER = { type: ['string', 'object', 'null'], description: 'The cover image: an image asset id, or { "asset": { "_ref": "<id>" }, "hotspot"?: { "x", "y", "width", "height" } } (null removes it). upload_asset { private: true } keeps the file as private as the note' }
  const PROPS = { type: ['array', 'null'], description: 'The note\'s own properties, the full list in order (null removes them): [{ "name": "Status", "kind": "select", "value": "In review", "options": ["Draft", "In review", "Done"] }]. kind: text | number | checkbox | date ("YYYY-MM-DD") | url | select | multiSelect (a list) | person (a user id) | relation (document ids you may read). Names are unique, ignoring case; at most 50', items: { type: 'object' } }
  const shape = '{ id, title, icon, excerpt, notebook: { id, title, icon } | null, visibility, pinned, author: { id, name }, createdAt, updatedAt, rev, comments: { open, resolved, comments }, links: [{ id, type, title }], subscribed, subscribers, reminder: { next, pending }, studioUrl, can }'
  return [
    apiTool(tc, {
      name: 'list_notes', toolset: 'collaboration', title: 'List notes', group: 'content.read', perm: 'content:read', ann: 'read', module: 'workspace.notes', untrustedOutput: 'documents',
      description: `The project's notes you may read: your personal notes and the notes shared with the project, pinned first, then the newest. Notes are private team notes (never on a website or in GROQ). Filters: notebook (an id from notebooks in the answer, or "none"), visibility, pinned, q (words in the title or text), linkedTo (a document id: the notes linked to it). Paged with page and pageSize (default 20, max 200); order asc lists the oldest first. withPages: true adds workedOn: the knowledge base and tree pages you changed lately ([{ id, type, typeTitle, title, readers, status, editedAt }]). { notes: [${shape}], notebooks, page, pageSize, total, pages, sort, order }.`,
      props: { dataset, notebook: str('Notebook id, or "none"'), visibility: VIS, pinned: bool('Only pinned (true) or unpinned (false) notes'), q: str('Words in the title or text'), linkedTo: str('Notes linked to this document id'), withPages: bool('Also the pages you work with'), ...pagingProps(['created'], 20, 200) },
      call: (a) => ({ method: 'GET', path: base(a.dataset), query: { notebook: a.notebook, visibility: a.visibility, pinned: a.pinned === undefined ? undefined : String(a.pinned), q: a.q, linkedTo: a.linkedTo, withPages: a.withPages ? 'true' : undefined, ...pagingQuery(a), pageSize: a.pageSize ?? 20 } }),
    }),
    {
      name: 'get_note', toolset: 'collaboration', title: 'Read a note', group: 'content.read', perm: 'content:read', module: 'workspace.notes', untrustedOutput: 'documents',
      annotations: { title: 'Read a note', ...ANN.read },
      description: `One note with its page and its people: ${shape.slice(0, -2)}, body (Portable Text), cover: { asset: { _ref }, hotspot? } | null, properties: [{ name, kind, value, options? }], subscriberList: [{ id, name }], reminders: [{ id, at, text, by, sentAt }] }. people: true adds people: who may be added as subscribers. Its discussion: list_comments { documentId: <note id> }. Its versions: get_history and get_revision_diff with the note id.`,
      inputSchema: toolHelpers.obj({ dataset, id, people: bool('Also return the people who may follow it') }, ['id']),
      run: async (a) => {
        const note = await callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base(a.dataset)}/${enc(a.id)}` }) as Record<string, unknown>
        if (!a.people) return note
        const people = await callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base(a.dataset)}/${enc(a.id)}/people` }) as { people: unknown[] }
        return { ...note, people: people.people }
      },
    },
    apiTool(tc, {
      name: 'write_note', toolset: 'collaboration', title: 'Write a note', group: 'content.write', perm: 'content:write', ann: 'write', module: 'workspace.notes',
      policyFor: (a) => ({ group: 'content.write', readOnly: a?.dryRun === true }),
      description: `Write a new note: a page with a title, an icon, a cover, properties and the text (body). visibility: personal (yours alone; needs a person's credential) or shared. notebook: an id from list_notes (notebooks). links: ids of documents the note is about (list_notes { linkedTo } finds the notes of a document). subscribers: user ids of people who may read it and should hear about changes and comments (you follow it anyway). Returns { note }. dryRun: true checks without writing.`,
      props: { dataset, title: str('Title (at most 200 characters)'), body: { description: BODY }, icon: ICON, cover: COVER, properties: PROPS, visibility: VIS, notebook: str('Notebook id'), pinned: bool('Pin it to the top'), links: strs('Document ids it is about'), subscribers: strs('User ids who follow it'), dryRun: bool('Check without writing') },
      call: (a) => ({ method: 'POST', path: base(a.dataset), body: { title: a.title, body: a.body, icon: a.icon, cover: a.cover, properties: a.properties, visibility: a.visibility, notebook: a.notebook, pinned: a.pinned, links: a.links, subscribers: a.subscribers, dryRun: a.dryRun === true } }),
    }),
    apiTool(tc, {
      name: 'update_note', toolset: 'collaboration', title: 'Change a note', group: 'content.write', perm: 'content:write', ann: 'update', module: 'workspace.notes',
      policyFor: (a) => ({ group: 'content.write', readOnly: a?.dryRun === true }),
      description: `Change a note you may edit: title, body (the whole text is replaced), icon, cover, properties (the full list replaces the old one; get_note first to keep the others), notebook (null: none), visibility (the author only), pinned, links (the full list). ifRevisionID refuses the write when the note changed since you read it (409 revision_mismatch). Each change is a revision (get_history). Returns { note }. copyTo, alone, copies your own note into a new draft page instead (a page tree or Notion-style type) and changes nothing in the note: call with dryRun: true first, tell the author who will read the page (page.readers: people, project, or website once published) and what does not fit (page.leftOut), then pass what needs lists. Returns { page }.`,
      props: { dataset, id, title: str('New title'), body: { description: BODY }, icon: ICON, cover: COVER, properties: PROPS, notebook: { type: ['string', 'null'], description: 'Notebook id, or null for none' }, visibility: VIS, pinned: bool('Pinned to the top'), links: strs('Document ids (the full list)'), ifRevisionID: str('The rev you read (get_note)'),
        copyTo: { type: 'object', description: 'Copy into a page: { type, parent?: page id, site?, lang?, personal?: true (the author agrees to show a personal note), leaveOut?: true (without what does not fit) }' }, dryRun: bool('Check without writing') },
      required: ['id'],
      call: (a) => {
        if (a.copyTo !== undefined) {
          const mixed = Object.keys(a).filter((k) => !['copyTo', 'id', 'dataset', 'dryRun', 'project'].includes(k) && a[k] !== undefined)
          if (!isObj(a.copyTo) || mixed.length) throw badRequest(mixed.length ? `copyTo goes alone, without ${mixed.join(', ')}` : 'copyTo must be an object', undefined, '{ "id": "note-…", "copyTo": { "type": "handbook" }, "dryRun": true }')
          return { method: 'POST', path: `${base(a.dataset)}/${enc(a.id)}/copy`, body: { ...a.copyTo, dryRun: a.dryRun === true } }
        }
        return { method: 'PATCH', path: `${base(a.dataset)}/${enc(a.id)}`, body: { title: a.title, body: a.body, icon: a.icon, cover: a.cover, properties: a.properties, notebook: a.notebook, visibility: a.visibility, pinned: a.pinned, links: a.links, ifRevisionID: a.ifRevisionID, dryRun: a.dryRun === true } }
      },
    }),
    apiTool(tc, {
      name: 'delete_note', toolset: 'collaboration', title: 'Delete a note', group: 'content.write', perm: 'content:write', ann: 'destructive', module: 'workspace.notes', confirm: true,
      description: 'Delete a note: your own, or a shared note as a project admin. It goes to the Trash (list_deleted_documents and restore_deleted_document with kind "notes" bring it back) and its pending reminders are cancelled. Call with dryRun: true first, then confirm: true. AI agents wait for a person\'s approval.',
      props: { dataset, id, dryRun: bool('Check without deleting'), confirm: bool('Required to delete') },
      required: ['id'],
      call: (a) => ({ method: 'DELETE', path: `${base(a.dataset)}/${enc(a.id)}`, query: a.dryRun ? { dryRun: 'true' } : undefined }),
    }),
    apiTool(tc, {
      name: 'set_note_reminder', toolset: 'collaboration', title: 'Set or remove a note reminder', group: 'content.write', perm: 'content:write', ann: 'write', module: 'workspace.notes',
      policyFor: (a) => ({ group: 'content.write', readOnly: a?.dryRun === true }),
      description: 'A reminder on a note: at that date and time (ISO 8601, in the future, e.g. "2026-12-01T09:00:00Z") every follower of the note is notified once, in the Studio and by email. text: one line of what to do. remove: a reminder id from get_note to delete it instead. At most 10 pending reminders per note; deleting the note cancels them. Returns { note }.',
      props: { dataset, id, at: str('When (ISO 8601 date and time)'), text: str('What to do (one line)'), remove: str('A reminder id (nrm_…) to remove'), dryRun: bool('Check without writing') },
      required: ['id'],
      call: (a) => (a.remove
        ? { method: 'DELETE', path: `${base(a.dataset)}/${enc(a.id)}/reminders/${enc(a.remove)}` }
        : { method: 'POST', path: `${base(a.dataset)}/${enc(a.id)}/reminders`, body: { at: a.at, text: a.text, dryRun: a.dryRun === true } }),
    }),
  ]
})
