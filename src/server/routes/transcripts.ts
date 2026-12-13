// TES-457: transcripts of audio and video (src/media/transcribe.ts).
//   POST /p/:pid/v1/assets/:dataset/:assetId/transcribe   { lang?, prompt?, dryRun? } → { transcript, model, costUsd, … }
//        content:write and AI in the project (ai:use, the budget). Returns the transcript; the Studio puts it into the
//        field (the MCP tool transcribe_asset can write it into a draft).
//   GET  /p/:pid/v1/transcripts/:dataset/:documentId.vtt?field=<path>[&perspective=drafts]
//        the transcript of an audio or video field as WebVTT, for <track src>. Reads like GET /data/doc: anonymous
//        callers get published documents of public datasets (public types only); drafts need content:read.
import { Hono } from 'hono'
import type { App } from '../context.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { can } from '../../auth/permissions.ts'
import { isObj } from '../../lib/json.ts'
import { readRefusal } from '../../content/views.ts'
import { parsePath, getPath } from '../../content/paths.ts'
import { applyCacheHeaders, surrogateKeys } from '../../cache/http.ts'
import { typeTag, docTag } from '../../cache/tags.ts'
import { etagOf } from '../../cache/query-cache.ts'
import { transcribeAsset, transcriptVtt } from '../../media/transcribe.ts'
import { type Env, type Http, type Helpers } from './shared.ts'

export function registerTranscripts(http: Http, app: App, h: Helpers) {
  const { pctx, body, bool } = h
  const t = new Hono<Env>()

  t.post('/assets/:dataset/:assetId/transcribe', async (c) => {
    const ctx = pctx(c)
    const b = await body<{ lang?: string; prompt?: string; dryRun?: boolean }>(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(await transcribeAsset(app, ctx, { assetId: c.req.param('assetId'), lang: b.lang, prompt: b.prompt, dryRun: b.dryRun === true || bool(c.req.query('dryRun')) }))
  })

  t.get('/transcripts/:dataset/:file', (c) => {
    const file = c.req.param('file')
    if (!file.endsWith('.vtt')) throw new SepareError(404, 'not_found', 'Transcripts are served as <document id>.vtt', { hint: 'GET /p/<project>/v1/transcripts/<dataset>/<document id>.vtt?field=<field path>' })
    const id = decodeURIComponent(file.slice(0, -4))
    const field = c.req.query('field')
    if (!field) throw badRequest('field is required: the path of the audio or video field, e.g. ?field=episode', { example: '?field=episode' })
    let segs
    try { segs = parsePath(field) } catch { throw badRequest(`field "${field}" is not a field path such as episode, media.audio or body[_key=="a1"].audio`) }
    const ctx = pctx(c)
    const anonymous = ctx.access.principal.kind === 'anonymous'
    const readAll = !anonymous && can(ctx.access, 'content:read', ctx.ds.name)
    if (!readAll && ctx.ds.visibility !== 'public') throw readRefusal.privateDataset(ctx.ds.name, ctx.access)
    const drafts = c.req.query('perspective') === 'drafts'
    if (drafts && !readAll) throw new SepareError(401, 'unauthorized', 'Drafts need a token with content:read', { hint: 'Leave perspective out for the published document' })
    const base = id.replace(/^drafts\./, '')
    const docs = app.content.documentsFor(ctx, drafts ? [`drafts.${base}`, base] : [base]).filter((d) => d && (readAll || !d._id.startsWith('drafts.')))
    const doc = docs[0]
    if (!doc) throw new SepareError(404, 'not_found', `Document ${base} not found${drafts ? '' : ' (published)'}`, { hint: drafts ? 'Check the id' : 'Publish the document, or pass perspective=drafts with a token' })
    const value = getPath(doc, segs)
    if (!isObj(value) || !isObj(value.transcript)) throw new SepareError(404, 'transcript_not_found', `${field} of ${base} has no transcript`, { hint: 'Transcribe the audio in the Studio (Transcribe on the field) or with the MCP tool transcribe_asset' })
    const vtt = transcriptVtt(value.transcript, typeof value.duration === 'number' ? value.duration : undefined)
    const shared = anonymous && ctx.ds.visibility === 'public' && !drafts
    const notModified = applyCacheHeaders(c, { shared, settings: ctx.project.settings, etag: etagOf(`${base}\0${field}\0${drafts}`, vtt, ''),
      tags: shared ? surrogateKeys(ctx.project.id, ctx.ds.name, [typeTag(ctx.project.id, doc._type), docTag(ctx.project.id, doc._id)]) : undefined })
    if (notModified) return notModified
    // A <track> on another origin sends Origin (crossorigin="anonymous"): the project's CORS origins apply, as for every read.
    return c.body(vtt, 200, { 'content-type': 'text/vtt; charset=utf-8' })
  })

  http.route('/p/:pid/:ver', t)
}
