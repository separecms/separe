// TES-763: passages for agents. get_passages (core) reads the passages of a document or a file with their provenance,
// one passage by key (a citation), with rev to learn whether the source changed since it was cited, or searches the
// text of the dataset's files. Search results carry passages too (search_documents { passages: true }). Every read
// uses the caller's own access.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { pageProps } from './_api.ts'
import { SepareError } from '../../lib/errors.ts'
import { passages, PASSAGE_LIMITS } from '../../knowledge/passages.ts'

const { obj, dataset } = toolHelpers
const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra })

registerToolProvider(({ app }): Tool[] => [
  {
    name: 'get_passages', toolset: 'pages', title: 'Read passages', group: 'content.read', perm: 'content:read', annotations: { title: 'Read passages', ...ANN.read },
    description: 'With id: the passages of a document or an uploaded file (PDF, DOCX, HTML, Markdown, text): its text cut at headings and paragraphs (about 1,200 characters each), each with where it is: ' +
      'key (stable: body#<block key>, summary@0, page:3#0 for a file), path (the field), heading (the heading trail), page (files), start and end (characters in the field\'s text), lang. ' +
      'Cite a passage by { document, revision: rev, passage: key }; key reads one again (a block joined into an earlier passage answers that passage with joinedKey: cite the passage\'s key), rev says whether the source changed since (changed: true), q keeps the passages with those words (with a snippet). ' +
      `A file's text is read in the background after the upload: file.status pending | ok | empty | unsupported | too_large | failed; filePage keeps one page of a file. Paged: page, pageSize (default 20, max ${PASSAGE_LIMITS.hits}), total, pages. ` +
      'Without id, q searches the text of the dataset\'s files (exact words, the last one a prefix): hits { id, title, mimeType, passage { key, page, snippet } }, best first (pageSize of them); pending counts files still being read.',
    inputSchema: obj({
      id: str('The document or file asset id (without it: search the files\' text with q)'), dataset,
      key: str('One passage by its key (a citation)'), rev: str('The revision a citation was made at: changed tells whether the source is different now'),
      filePage: { type: 'integer', minimum: 1, description: 'Only this page of a file' }, q: str('Only passages with these words', { maxLength: 200 }),
      perspective: str('drafts (default: the draft when there is one) or published', { enum: ['drafts', 'published'] }),
      ...pageProps('Passages', 20, PASSAGE_LIMITS.hits),
    }),
    run: (a, ctx) => {
      if (typeof a.id !== 'string' || !a.id) {
        if (typeof a.q !== 'string' || !a.q.trim()) throw new SepareError(400, 'bad_request', 'Pass id (a document or file) or q (words to find in the files)', { hint: 'get_passages { id: "<document id>" } or get_passages { q: "refund policy" }' })
        const { hits, pending } = passages(app).searchFiles(ctx, a.q, { limit: a.pageSize })
        return { query: a.q, hits, found: hits.length > 0, ...(pending ? { pending } : {}), ...(hits.length ? {} : { hint: 'File text matches exact words. Try other or fewer words, or search_documents for the documents' }) }
      }
      return passages(app).read(ctx, String(a.id), { perspective: a.perspective, key: a.key, rev: a.rev, filePage: a.filePage, q: a.q, page: a.page, pageSize: a.pageSize })
    },
  },
])
