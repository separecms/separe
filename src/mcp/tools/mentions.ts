// TES-482 (N3): mentions of people in page text, for agents. list_mentionable_people calls the route in-process as the
// agent (src/server/routes/mentions.ts), so the rules are those of the HTTP API: content:write in the dataset, write
// access to the type, a readable document. Agents write a mention as @[Name](user:<id>) in Markdown or
// { _type: "mention", user } in Portable Text (create_document, edit_document); get_document shows them (as text with format "text")
// as @[Name](user:<id>).
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, enc, pageOf, pageProps, str } from './_api.ts'

registerToolProvider((tc): Tool[] => [
  apiTool(tc, {
    name: 'list_mentionable_people', toolset: 'collaboration', title: 'List people who can be mentioned', group: 'content.read', perm: 'content:write', ann: 'read',
    description: 'The people you may mention in a document\'s text: project members (and organization administrators) who may read that document: { people: [{ id, name, avatar? }], page, pageSize, total, pages }. ' +
      'Write a mention as @[Name](user:<id>) in a Markdown Portable Text value, or { "_type": "mention", "user": "<id>" } in a block\'s children; the name is never stored (get_document { format: "text" } shows the current one). ' +
      'Saving text that adds a mention notifies that person once (in the Studio and by email, by their settings); you are never notified of your own mentions, and a person who cannot read the document gets nothing (the write warns: mention_no_access). ' +
      'Rich text takes people when get_schema shows [mentions → people] on it (Notion-style page bodies by default). For a document not saved yet, pass type. Needs content:write.',
    props: {
      documentId: str('The document the mention is written in (drafts. prefix optional)'),
      type: str('Its type, for a document that is not saved yet'),
      q: str('Only people whose name has these words'),
      ...pageProps('People', 100, 500),
      dataset: str('Dataset name (default: the project default dataset)'),
    },
    required: ['documentId'],
    call: (a) => ({ method: 'GET', path: `/p/${tc.project.id}/v1/mentions/${enc(String(a.dataset || tc.project.settings.defaultDataset))}/people`, query: { documentId: a.documentId, type: a.type, q: a.q } }),
    // TES-715: page and pageSize over every person the route answers (at most 500).
    out: (r, a) => { const { items, ...pg } = pageOf(Array.isArray(r?.people) ? r.people : [], a, 100, 500); return { people: items, ...pg } },
  }),
])
