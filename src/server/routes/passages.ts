// TES-763 (M1): passages of documents and the text of files (src/knowledge/passages.ts). Core: no module switch.
//   GET /p/:pid/:ver/passages/:dataset/:id   ?key=&rev=&filePage=&q=&perspective=drafts|published&page=&pageSize=
//        the passages of a document or a file asset, with where each one is (key, field path, heading trail, page,
//        offsets) and the source's revision; key= reads one passage (a citation), rev= says whether the source changed
//   GET /p/:pid/:ver/file-text/:dataset      ?q=&limit=
//        the passages of the dataset's files that hold every word of q (exact words, the last one a prefix); files not
//        read yet are queued, and `pending` counts them
// Both need content:read in the dataset and answer only what the caller may read (private types, private assets,
// type scopes): an id it may not read is 404 not_found, like a missing one.
import type { App } from '../context.ts'
import type { Http, Helpers } from './shared.ts'
import { badRequest } from '../../lib/errors.ts'
import { passages, PASSAGE_LIMITS } from '../../knowledge/passages.ts'

const int = (v: string | undefined, name: string, min: number, max: number): number | undefined => {
  if (v === undefined || v === '') return undefined
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${name} must be a whole number from ${min} to ${max}`, { [name]: v })
  return n
}

export function registerPassages(http: Http, app: App, h: Helpers) {
  const svc = passages(app)

  http.get('/p/:pid/:ver/passages/:dataset/:id', (c) => {
    const ctx = h.pctx(c)
    h.need(ctx.access, 'content:read', ctx.ds.name)
    const q = c.req.query()
    const perspective = q.perspective === undefined || q.perspective === '' ? 'drafts' : q.perspective
    if (perspective !== 'drafts' && perspective !== 'published') throw badRequest('perspective must be drafts or published', { perspective }, 'drafts (default) reads the draft when there is one')
    return c.json(svc.read(ctx, c.req.param('id'), {
      perspective, key: q.key || undefined, rev: q.rev || undefined, q: q.q || undefined, filePage: int(q.filePage, 'filePage', 1, 100_000),
      page: int(q.page, 'page', 1, 100_000), pageSize: int(q.pageSize, 'pageSize', 1, PASSAGE_LIMITS.hits),
    }))
  })

  http.get('/p/:pid/:ver/file-text/:dataset', (c) => {
    const ctx = h.pctx(c)
    h.need(ctx.access, 'content:read', ctx.ds.name)
    const q = c.req.query('q') ?? ''
    if (!q.trim()) throw badRequest('q is required: the words to find in the files', { q }, 'Example: GET /p/<project>/v1/file-text/production?q=refund+policy')
    if (q.length > 200) throw badRequest('q is longer than 200 characters', { length: q.length, max: 200 }, 'Search for a few words')
    return c.json({ query: q, ...svc.searchFiles(ctx, q, { limit: int(c.req.query('limit'), 'limit', 1, 50) }) })
  })
}
