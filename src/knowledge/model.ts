// TES-763 (M2): compiled knowledge, the `knowledge` module (docs/guides/knowledge.md). No embeddings, no vectors: one
// clean entry per topic, an outline agents read first, exact answers by keyword search and GROQ.
//
//   knowledge base   a record in the project settings (settings.knowledge.bases): a name, a purpose that steers what
//                    the entries cover, the sources (GROQ filters over datasets, read with the reader's own access)
//                    and the target dataset where its entries live. One base per target dataset.
//   entry            a document of the built-in type `knowledgeEntry` (this file) in the target dataset: a page tree,
//                    edited in the normal editor, written through ContentService (history, review, permissions). Its
//                    outline path is the slugs of its ancestors and its own. Private: websites never read entries.
//   outline          every entry's path, title, tag and summary (./service.ts); the assistant reads it first.
//
// The entry type is part of the project's expanded schema while the module is on (SchemaService.moduleTypes), never
// of the stored schema; a project type of the same name wins.
import type { TypeDef, FieldDef } from '../schema/types.ts'

export const ENTRY_TYPE = 'knowledgeEntry'
export const ENTRY_TAGS = ['core', 'peripheral'] as const
export type EntryTag = (typeof ENTRY_TAGS)[number]

export const KNOWLEDGE_LIMITS = {
  /** Knowledge bases of a project. */
  bases: 10,
  /** Sources of one base. */
  sources: 20,
  /** Characters of a base's name, purpose and a source's filter. */
  name: 80, purpose: 1000, filter: 1000,
  /** Characters of an entry's summary. */
  summary: 300,
  /** Levels of the entry tree. */
  depth: 6,
  /** Entries the outline lists (a larger base lists its first ones by path and says so). */
  outlineEntries: 500,
  /** Characters of the outline in the assistant's prompt (a longer outline is cut at a line, and says how to read the rest). */
  promptChars: 6000,
  /** Citations of one entry checked for freshness. */
  citations: 100,
} as const

const sourceFields: FieldDef[] = [
  { name: 'document', type: 'string', title: 'Document id', validation: { required: true } },
  { name: 'dataset', type: 'string', title: 'Dataset', description: 'Left empty: the entry\'s own dataset.' },
  { name: 'revision', type: 'string', title: 'Revision', description: 'The document revision the text was taken from (its _rev). Left empty: the entry was written after the source\'s last change.' },
]

/** The built-in entry type (the knowledge module adds it to the schema of a project where the module is on). */
export function entryTypeDef(): TypeDef {
  return {
    name: ENTRY_TYPE, type: 'document', title: 'Knowledge entry', icon: 'book-marked', module: 'knowledge', visibility: 'private',
    description: 'One topic of a knowledge base (the knowledge module): agents read the outline of every entry first, then open the entries they need. Cite the sources an entry is built from.',
    tree: { maxDepth: KNOWLEDGE_LIMITS.depth },
    editor: { mode: 'document', title: 'title', body: 'body', properties: ['slug', 'tag', 'summary', 'critical', 'citations', 'builtFrom', 'builtAt'] },
    preview: { select: { title: 'title', subtitle: 'summary' } },
    fields: [
      { name: 'title', type: 'string', title: 'Title', validation: { required: true, max: 200 } },
      { name: 'slug', type: 'slug', title: 'Path segment', description: 'The entry\'s part of its outline path (support/returns): unique among its siblings.', options: { source: 'title', maxLength: 96 }, validation: { required: true } },
      { name: 'summary', type: 'text', title: 'Summary', description: 'One or two sentences: what the entry answers. The outline shows it to agents.', options: { rows: 2 }, validation: { max: KNOWLEDGE_LIMITS.summary } },
      { name: 'tag', type: 'string', title: 'Tag', description: 'Core: a topic the base\'s purpose names. Peripheral: side material.', options: { list: [{ value: 'core', title: 'Core' }, { value: 'peripheral', title: 'Peripheral' }], layout: 'radio' } },
      { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] },
      { name: 'critical', type: 'array', title: 'Critical facts', description: 'Facts an agent is likely to state: exact numbers, deadlines, prices, names.', of: [{ type: 'string' }], validation: { max: 50 } },
      { name: 'citations', type: 'array', title: 'Citations', description: 'The sources this entry states, each with the passage it quotes (get_passages lists a document\'s passages).',
        of: [{ type: 'object', name: 'knowledgeCitation', title: 'Citation', fields: [...sourceFields, { name: 'passage', type: 'string', title: 'Passage key', description: 'The key of the cited passage (body#a1b2, page:3#0).' }, { name: 'note', type: 'string', title: 'Note' }] }],
        validation: { max: KNOWLEDGE_LIMITS.citations } },
      { name: 'builtFrom', type: 'array', title: 'Built from', description: 'The source revisions the entry was written from (a knowledge build fills it in).', of: [{ type: 'object', name: 'knowledgeSource', title: 'Source', fields: sourceFields }], validation: { max: KNOWLEDGE_LIMITS.citations } },
      { name: 'builtAt', type: 'datetime', title: 'Built at', description: 'When the entry was last written from its sources.' },
    ],
  }
}
