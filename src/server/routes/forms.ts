// WS-I: forms intake, submissions API and private (signed) asset delivery.
//   POST   /p/:pid/v1/forms/:dataset/:type                  public form intake (JSON, urlencoded, multipart)
//   GET    /p/:pid/v1/forms/:dataset                         form types with counts per status/form   (content:read)
//   GET    /p/:pid/v1/forms/:dataset/:type/submissions       list submissions                          (content:read)
//   GET    /p/:pid/v1/forms/:dataset/submissions             TES-799: one list across every readable form (content:read)
//   GET    /p/:pid/v1/forms/:dataset/:type/export            CSV / JSON export                         (content:read)
//   PATCH  /p/:pid/v1/forms/:dataset/:type/submissions       { ids, status?, assignee?, followUp? } bulk triage (content:publish)
//   POST   /p/:pid/v1/forms/:dataset/:type/submissions/:id/notes        { text } internal note (TES-486)   (content:publish)
//   DELETE /p/:pid/v1/forms/:dataset/:type/submissions/:id/notes/:key   its author or an admin          (content:publish)
//   POST   /p/:pid/v1/forms/:dataset/:type/submissions/delete { ids } erase incl. history + files       (content:publish)
//   GET    /p/:pid/v1/assets/private-url/:dataset/:assetId   short-lived signed URL (form files; TES-022: assets of private datasets) (content:read)
//   GET    /files/private/:pid/:file?exp&sig                  signed private file
// WS-C (0.12): forms defined by the website's fields.
//   POST   /p/:pid/v1/forms/:dataset/:type/test              send a test submission                    (content:write)
//   POST   /v1/projects/:pid/forms/from-html                 fields of a pasted <form>                 (content:read)
//   POST   /v1/projects/:pid/forms                           create a form from fields (dryRun)        (schema:write)
//   GET    /v1/projects/:pid/forms/:type                     a form as a field list, endpoint, snippets (content:read)
//   PATCH  /v1/projects/:pid/forms/:type                     change fields (schema owner) and settings (dryRun) (schema:write)
import { isInstanceAdminPrincipal } from '../../content/project-settings.ts'
import type { Context } from 'hono'
import { isIP } from 'node:net'
import { extname } from 'node:path'
import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import type { App } from '../context.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { resolveAccess, can, type Access } from '../../auth/permissions.ts'
import type { Ctx } from '../../content/service.ts'
import { MIME_BY_EXT, blobLocalPath, parseTransform, transformPrivateImage } from '../../media/media.ts'
import { isAnimated, servesStored } from '../../media/optimize.ts'
import { type Env, type Http, type Helpers } from './shared.ts'
import { readPaging, pageInfo } from '../../lib/paging.ts' // TES-364
import { clientIp as proxyAwareIp, requestOrigin } from '../../identity/request.ts'
import { submitForm, formType, originAllowed, admitFormSubmission } from '../../forms/submit.ts'
import { verifyPrivateUrl, privateBlobKey, PRIVATE_FILE_RE } from '../../forms/signed.ts'
import { signedAssetUrl } from '../../media/private.ts' // TES-022, TES-452
import { eraseSubmissions } from '../../forms/retention.ts'
import { submissionType, typeReadRefusal, formSummaries, listSubmissions, searchSubmissions, readFieldFilters, updateSubmissions, addSubmissionNote, deleteSubmissionNote } from '../../forms/submissions.ts'
import { readPeriod } from '../../lib/period.ts' // TES-799
import { submissionsCsv } from '../../forms/export.ts'
import { submissionsWithClient } from '../../client-details/record.ts' // TES-700
import type { FormOptions } from '../../forms/types.ts'
import { addForms, updateForm, formFieldSpecs, type FormInput } from '../../forms/create.ts'
import { fieldsFromHtml } from '../../forms/html.ts'
import { formSnippets } from '../../forms/snippets.ts'
import { sendTestSubmission } from '../../forms/test-submit.ts'
import { formSettings, FORM_SCHEMA_KEYS } from '../../forms/settings.ts' // 0.17

/** Paths the global CORS / CSRF middleware leaves to this module (public intake only, never Submissions API). */
export const FORM_INTAKE_PATH = /^\/p\/[^/]+\/[^/]+\/forms\/[^/]+\/[^/]+\/?$/

const MAX_JSON_BYTES = 1024 * 1024

export function registerForms(http: Http, app: App, h: Helpers) {
  const { need, body, access, bool } = h

  const ctxOf = (c: Context<Env>, access?: Access): Ctx => { const ctx = h.pctx(c); return access ? { ...ctx, access } : ctx }

  // ------------------------------------------------------------------ intake
  const corsHeaders = (c: Context<Env>, pid: string, form: FormOptions) => {
    const origin = c.req.header('origin')
    if (!origin || h.isSelfOrigin(c, origin)) return true
    if (!originAllowed(app, pid, form, origin)) return false
    c.header('Access-Control-Allow-Origin', origin) // never "*": the response may carry an id
    c.header('Vary', 'Origin')
    return true
  }

  http.options('/p/:pid/:ver/forms/:dataset/:type', { fromAnywhere: true }, (c) => {
    const project = app.project(c.req.param('pid'))
    let form: FormOptions
    try { form = formType(app, project.id, c.req.param('type')).form } catch { return c.body(null, 404) }
    if (!corsHeaders(c, project.id, form)) return c.body(null, 403)
    c.header('Access-Control-Allow-Methods', 'POST, OPTIONS')
    c.header('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key, Authorization, X-Separe-Tag, X-Separe-Client') // TES-361
    c.header('Access-Control-Max-Age', '600')
    return c.body(null, 204)
  })

  http.post('/p/:pid/:ver/forms/:dataset/:type', { fromAnywhere: true }, async (c) => {
    const ct = (c.req.header('content-type') ?? '').toLowerCase()
    const isHtmlForm = ct.startsWith('application/x-www-form-urlencoded') || ct.startsWith('multipart/form-data')
    const accept = c.req.header('accept') ?? ''
    const html = isHtmlForm && accept.includes('text/html') && !accept.includes('application/json')
    let form: FormOptions | undefined
    try {
      // Cookie sessions grant nothing here: a form is either anonymous or authenticated by an API token.
      const principal = c.get('principal')
      const ctx = ctxOf(c)
      const access = principal.kind === 'token' ? ctx.access : resolveAccess({ kind: 'anonymous' }, ctx.project.id, () => undefined)
      const t = formType(app, ctx.project.id, c.req.param('type'))
      form = t.form
      if (!corsHeaders(c, ctx.project.id, t.form)) {
        // TES-720: the form's own origins replace the project's CORS origins; the hint names the list that applies.
        const own = t.form.origins?.length ? t.form.origins : null
        const hint = own ? `This form accepts only its own origins (${own.slice(0, 5).join(', ')}${own.length > 5 ? ', …' : ''}): add the site's origin to them (Submissions › the form › Form settings, or update_form { origins })`
          : 'The form has no origins of its own, so the project\'s CORS origins apply: add the site\'s origin there (Settings › API › CORS origins), or give the form its own origins (Submissions › the form › Form settings, or update_form { origins })'
        throw new SepareError(403, 'origin_not_allowed', `Origin ${c.req.header('origin')} may not submit this form`, { details: { origin: c.req.header('origin') ?? null, allowedBy: own ? 'form.origins' : 'cors' }, hint })
      }
      c.header('Cache-Control', 'private, no-store')
      const maxFiles = t.form.maxFiles ?? 5
      const cap = (ct.startsWith('multipart/form-data') ? maxFiles * (t.form.maxFileMb ?? 10) * 1024 * 1024 : 0) + MAX_JSON_BYTES
      const meta = {
        access, ip: clientIp(c, principal.kind === 'token'), userAgent: c.req.header('user-agent') ?? null, origin: c.req.header('origin') ?? null,
        // TES-700: a server-side post names the visitor's browser for client details (tokens only, like the IP).
        clientUserAgent: principal.kind === 'token' ? c.req.header('x-separe-client-user-agent')?.slice(0, 512) || null : null,
        selfOrigin: requestOrigin(c) /* TES-464: as the client sent it, behind a trusted proxy too */, idempotencyKey: c.req.header('idempotency-key') ?? undefined,
      }
      // TES-470: who, origin and the rate limit before the body is read (a refused post costs no upload).
      const admitted = admitFormSubmission(app, ctx.project, ctx.ds, t.name, meta)
      const { fields, files } = await parseBody(c, ct, cap)
      const r = await submitForm(app, ctx.project, ctx.ds, t.name, { ...meta, fields, files, admitted })
      if (html) {
        if (t.form.successRedirect) return c.redirect(t.form.successRedirect, 303)
        return c.html(page('Thank you', 'Your message was sent.', c.req.header('referer')), 201)
      }
      return c.json({ ok: true, id: r.id, ...(r.replayed ? { replayed: true } : {}) }, r.status as 200 | 201)
    } catch (e) {
      if (!(e instanceof SepareError)) throw e
      if (e.status === 429) c.header('Retry-After', String((e.details as { retryAfter?: number })?.retryAfter ?? 60))
      if (!html) throw e
      if (form?.errorRedirect) {
        const sep = form.errorRedirect.includes('?') ? '&' : '?'
        return c.redirect(`${form.errorRedirect}${sep}error=${encodeURIComponent(e.code)}`, 303)
      }
      const list = Array.isArray(e.details) ? (e.details as { path?: string; message?: string }[]).map((d) => `${d.path ? `${d.path}: ` : ''}${d.message ?? ''}`) : []
      return c.html(page('Something went wrong', e.message, c.req.header('referer'), list), e.status as 400)
    }
  })

  // ------------------------------------------------------------------ submissions API (Studio, MCP, integrations)
  http.get('/p/:pid/:ver/forms/:dataset', (c) => {
    const ctx = ctxOf(c); need(ctx.access, 'content:read', ctx.ds.name)
    const forms = formSummaries(app, ctx)
    // `unread`: submissions in each form's first status ("new"), summed: the Studio's navigation and dashboard badge.
    return c.json({ forms, unread: forms.reduce((n, f) => n + f.unread, 0) })
  })

  // TES-799: one list across every form the caller may read (Submissions › All forms): q, assignee, due, from, to,
  // status, page / pageSize / sort (received, status, followUp) / order. Each submission keeps its _type.
  http.get('/p/:pid/:ver/forms/:dataset/submissions', (c) => {
    const ctx = ctxOf(c); need(ctx.access, 'content:read', ctx.ds.name)
    const q = c.req.query()
    const p = readPaging(q, { sorts: ['received', 'status', 'followUp'] as const, defaultSort: 'received', maxPageSize: 200 })
    const r = searchSubmissions(app, ctx, { status: q.status || undefined, limit: p.pageSize, offset: p.offset, search: q.q?.slice(0, 200) || undefined, sort: p.sort, order: p.order,
      assignee: q.assignee || undefined, due: bool(q.due), ...readPeriod(q) })
    c.header('Cache-Control', 'private, no-store')
    return c.json({ ...r, submissions: submissionsWithClient(app, ctx.ds.id, r.submissions, { withIp: !c.get('internal') }), ...pageInfo(p, r.total) })
  })

  // WS-C (0.12): a test submission through the real pipeline (validation, consent, notification, webhook).
  http.post('/p/:pid/:ver/forms/:dataset/:type/test', async (c) => {
    const ctx = ctxOf(c)
    const b = await body(c).catch(() => ({}))
    return c.json(await sendTestSubmission(app, ctx, c.req.param('type'), { fields: b?.fields }), 201)
  })

  // ------------------------------------------------------------------ forms defined by the website (WS-C, 0.12)
  http.post('/v1/projects/:pid/forms/from-html', { reads: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const b = await body(c)
    if (typeof b.html !== 'string' || !b.html.trim()) throw badRequest('Send { html: "<form>…</form>" } (the markup or JSX of the website form)')
    return c.json(fieldsFromHtml(b.html))
  })

  http.post('/v1/projects/:pid/forms', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'schema:write')
    const b = await body(c)
    const dataset = c.req.query('dataset') ?? b.dataset
    if (dataset) need(a, 'content:read', dataset)
    const dryRun = bool(c.req.query('dryRun')) || b.dryRun === true
    let notes: string[] | undefined
    const one = (f: FormInput & { html?: string }): FormInput => {
      if (typeof f?.html !== 'string' || f.fields) { const { html: _h, ...rest } = f ?? {}; return rest as FormInput }
      const parsed = fieldsFromHtml(f.html)
      notes = [...(notes ?? []), ...parsed.notes]
      const { html: _h, ...rest } = f
      return { ...rest, fields: parsed.fields }
    }
    const forms = Array.isArray(b.forms) ? b.forms.map(one) : [one(b)]
    const r = await addForms(app, a.projectId, forms, { userId: a.author, dataset, dryRun, envRefs: isInstanceAdminPrincipal(a.principal as never) })
    if (r.saved) app.activity.record({ action: 'form.created', projectId: a.projectId, actor: a, target: { type: 'form', id: r.types[0]?.name ?? null, label: r.types[0]?.title ?? null }, details: { forms: r.types.length, types: r.types.map((t) => t.name) } })
    return c.json({ ...r, ...(notes ? { notes } : {}) }, r.saved ? 201 : 200)
  })

  http.get('/v1/projects/:pid/forms/:type', (c) => {
    const a = access(c, c.req.param('pid'))
    // TES-697: the form is schema plus its settings. Who changes it (schema:write: PATCH returns the settings) reads it;
    // everyone else needs content:read and the grant of the private type, as Submissions (TES-450).
    const editor = can(a, 'schema:write')
    if (!editor) need(a, 'content:read')
    const t = app.schemas.get(a.projectId).get(c.req.param('type'))
    const project = app.project(a.projectId)
    const ds = app.dataset(project, c.req.query('dataset'))
    if (!editor) need(a, 'content:read', ds.name)
    if (!t || t.type !== 'document' || t.visibility !== 'private' || !t.form) {
      throw new SepareError(404, 'form_not_found', `No form "${c.req.param('type')}"`, { hint: 'List the forms you may read with GET /p/<project>/v1/forms/<dataset> (MCP: list_submissions)' })
    }
    // A schema reader knows the type exists (GET /schema), so the refusal names the missing grant (TES-697).
    if (!editor && !app.content.canReadType({ project, ds, access: a }, t.name, 'private')) throw typeReadRefusal(app, a, project.id, ds.name, t.name)
    const url = `${app.config.publicUrl}/p/${a.projectId}/v1/forms/${ds.name}/${t.name}`
    // 0.17: `settings` are the operational settings (editable here at any time); the fields follow the schema owner.
    // `form` is the schema's part (enabled, honeypot, uploads, requireToken…), so nothing is listed twice.
    const schemaForm = Object.fromEntries(Object.entries(t.form).filter(([k]) => (FORM_SCHEMA_KEYS as readonly string[]).includes(k)))
    return c.json({ type: t.name, title: t.title ?? t.name, enabled: t.form.enabled, fields: formFieldSpecs(t), form: schemaForm,
      settings: formSettings(app, a.projectId, t.name), owner: app.schemas.owner(a.projectId),
      endpoint: { type: t.name, dataset: ds.name, url, snippets: formSnippets({ endpoint: url, type: t }) } })
  })

  http.patch('/v1/projects/:pid/forms/:type', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'schema:write')
    const b = await body(c)
    const { dryRun: d, force: f, dataset, ...update } = b ?? {}
    const r = updateForm(app, a.projectId, c.req.param('type'), update, {
      userId: a.author, dataset: c.req.query('dataset') ?? dataset, dryRun: bool(c.req.query('dryRun')) || d === true, force: bool(c.req.query('force')) || f === true,
      envRefs: isInstanceAdminPrincipal(a.principal as never), // TES-1027
    })
    // Field names of the change only: settings such as notification addresses stay out of the log.
    if (r.saved) app.activity.record({ action: 'form.updated', projectId: a.projectId, actor: a, target: { type: 'form', id: c.req.param('type'), label: r.type.title ?? null }, details: { fields: Object.keys(update) } })
    return c.json(r)
  })

  http.get('/p/:pid/:ver/forms/:dataset/:type/submissions', (c) => {
    const ctx = ctxOf(c); need(ctx.access, 'content:read', ctx.ds.name)
    const t = submissionType(app, ctx, c.req.param('type'))
    const q = c.req.query()
    // TES-364: page / pageSize / sort (received, status, followUp) / order.
    const p = readPaging(q, { sorts: ['received', 'status', 'followUp'] as const, defaultSort: 'received' })
    // `id` narrows the list to one submission (the Studio's detail pane). TES-486: assignee (me, none, any, a user id) and due.
    const work = { assignee: q.assignee || undefined, due: bool(q.due) }
    // TES-799: from / to (received), field.<name>=a,b (the form's text and select fields); facets=1 counts their values.
    const r = listSubmissions(app, ctx, t.name, { status: q.status, limit: p.pageSize, offset: p.offset, search: q.q, sort: p.sort, order: p.order, id: q.id || undefined, ...work,
      ...readPeriod(q), fields: readFieldFilters(t, q), facets: bool(q.facets) })
    // TES-700: client details' record of each submission as `_client` (the address left out for agents).
    return c.json({ ...r, submissions: submissionsWithClient(app, ctx.ds.id, r.submissions, { withIp: !c.get('internal') }), ...pageInfo(p, r.total) })
  })

  http.get('/p/:pid/:ver/forms/:dataset/:type/export', (c) => {
    const ctx = ctxOf(c); need(ctx.access, 'content:read', ctx.ds.name)
    const t = submissionType(app, ctx, c.req.param('type'))
    const q = c.req.query()
    // 0.54: `ids` (comma-separated, max 1000) exports only those submissions, e.g. the one open in Submissions.
    const ids = q.ids ? new Set(q.ids.split(',').map((s) => s.trim()).filter(Boolean)) : null
    if (ids && (ids.size === 0 || ids.size > 1000)) throw badRequest('ids must list 1 to 1000 submission ids, separated by commas', { hint: 'Leave ids out to export every submission of the form' })
    // TES-799: the list's filters (search, period, form fields) export what the list shows.
    let { submissions } = listSubmissions(app, ctx, t.name, { status: q.status, limit: 100_000, offset: 0, assignee: q.assignee || undefined, due: bool(q.due), search: q.q || undefined, ...readPeriod(q), fields: readFieldFilters(t, q) })
    if (ids) submissions = submissions.filter((d) => ids.has(String(d._id)))
    submissions = submissionsWithClient(app, ctx.ds.id, submissions, { withIp: !c.get('internal') }) // TES-700: `_client` (CSV: the client columns)
    const stamp = new Date().toISOString().slice(0, 10)
    const base = ids?.size === 1 ? `${t.name}-${[...ids][0]}` : `${t.name}-${stamp}`
    // An export hands personal data out of the server.
    app.activity.record({ action: 'submissions.exported', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'documentType', id: t.name },
      details: { format: q.format === 'json' ? 'json' : 'csv', submissions: submissions.length, ...(ids ? { ids: ids.size } : {}), ...(q.status ? { status: q.status } : {}) } })
    c.header('Cache-Control', 'private, no-store')
    if (q.format === 'json') {
      c.header('Content-Disposition', `attachment; filename="${base}.json"`)
      return c.json(submissions)
    }
    c.header('Content-Disposition', `attachment; filename="${base}.csv"`)
    return c.body(submissionsCsv(t, submissions), 200, { 'content-type': 'text/csv; charset=utf-8' })
  })

  http.patch('/p/:pid/:ver/forms/:dataset/:type/submissions', { dryRun: true }, async (c) => {
    const ctx = ctxOf(c); need(ctx.access, 'content:publish', ctx.ds.name)
    const t = submissionType(app, ctx, c.req.param('type'))
    const b = await body(c)
    // TES-486: status, assignee (user id, "me" or null) and followUp (YYYY-MM-DD or null), each optional.
    return c.json(updateSubmissions(app, ctx, t.name, b.ids, { status: b.status, assignee: b.assignee, followUp: b.followUp }, { dryRun: b.dryRun === true || bool(c.req.query('dryRun')) }))
  })

  http.post('/p/:pid/:ver/forms/:dataset/:type/submissions/:id/notes', async (c) => {
    const ctx = ctxOf(c); need(ctx.access, 'content:publish', ctx.ds.name)
    const t = submissionType(app, ctx, c.req.param('type'), true)
    const b = await body(c)
    return c.json(addSubmissionNote(app, ctx, t.name, c.req.param('id'), b.text), 201)
  })

  http.delete('/p/:pid/:ver/forms/:dataset/:type/submissions/:id/notes/:key', (c) => {
    const ctx = ctxOf(c); need(ctx.access, 'content:publish', ctx.ds.name)
    const t = submissionType(app, ctx, c.req.param('type'), true)
    return c.json(deleteSubmissionNote(app, ctx, t.name, c.req.param('id'), c.req.param('key')))
  })

  http.post('/p/:pid/:ver/forms/:dataset/:type/submissions/delete', async (c) => {
    const ctx = ctxOf(c); need(ctx.access, 'content:publish', ctx.ds.name)
    const t = submissionType(app, ctx, c.req.param('type'), true)
    const b = await body(c)
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 1000) throw badRequest('ids must be a non-empty array (max 1000)')
    return c.json({ deleted: eraseSubmissions(app, ctx, t.name, b.ids.map(String), 'api') })
  })

  // ------------------------------------------------------------------ private assets
  http.get('/p/:pid/:ver/assets/private-url/:dataset/:assetId', { module: 'core' }, (c) => {
    const ctx = ctxOf(c); need(ctx.access, 'content:read', ctx.ds.name)
    c.header('Cache-Control', 'private, no-store')
    // Through the principal's view: a private asset is only signable when its documents are readable (WS-B scopes).
    const ttl = c.req.query('ttl')
    return c.json(signedAssetUrl(app, ctx, c.req.param('assetId'), ttl !== undefined ? Number(ttl) : undefined))
  })

  http.get('/files/private/:pid/:file', { module: 'core', fromAnywhere: true }, async (c) => {
    const pid = c.req.param('pid'), file = c.req.param('file')
    // Same answer for "no such file" and "bad signature": a probe learns nothing about which files exist.
    if (!PRIVATE_FILE_RE.test(file) || !/^[a-z0-9]{1,64}$/.test(pid)) throw fileNotFound(pid)
    const check = verifyPrivateUrl(app.config, pid, file, c.req.query('exp'), c.req.query('sig'))
    if (check !== 'ok') throw new SepareError(check === 'expired' ? 410 : 403, check === 'expired' ? 'url_expired' : 'invalid_signature',
      check === 'expired' ? 'This link has expired; request a new one' : 'Missing or invalid signature',
      { hint: `Request a fresh signed URL with GET /p/${pid}/v1/assets/private-url/<dataset>/<assetId> (content:read) or the MCP tool get_asset` })
    const path = await blobLocalPath(app.privateBlobs, privateBlobKey(pid, file))
    if (!path) throw fileNotFound(pid)
    const ext = extname(file).slice(1)
    const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream'
    const raster = /^image\/(jpeg|png|webp|gif|avif)$/.test(mime)
    const inline = raster || mime === 'application/pdf'
    const dl = c.req.query('dl')
    const headers = (type: string, name: string, vary: boolean): Record<string, string> => ({
      'content-type': type,
      // Uploaded by anonymous visitors: never cache, never sniff, never run as a page on the CMS origin.
      'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'content-disposition': `${inline && !dl ? 'inline' : 'attachment'}; filename="${name}"`,
      ...(vary ? { vary: 'Accept' } : {}),
    })
    // TES-452: raster images take the transform parameters of /images (w, h, fit, auto=format…; the signature covers the
    // file, not the parameters), so the Studio's thumbnails of private images are small. Variants are made in memory
    // and never written to the shared image cache: erasing the file leaves no copy behind.
    // TES-707: under load, identical requests share a transform, AVIF may be answered with WebP, and a variant that is
    // not ready in time is answered with the stored file (X-Image-Fallback), never 503.
    let fallback: string | undefined
    if (raster && dl === undefined) {
      const url = new URL(c.req.url)
      const params = parseTransform(url.searchParams, c.req.header('accept') ?? '')
      // Animated images are served as uploaded (a transform keeps one frame), except fm=jpg/pjpg/png: a still.
      if (params && !(await isAnimated(path, ext) && servesStored(url.searchParams))) {
        const autoFormat = url.searchParams.get('auto') === 'format' && !url.searchParams.has('fm')
        const out = await transformPrivateImage(path, ext, params, { autoFormat })
        if (out) {
          const name = file.replace(/\.[a-z0-9]+$/, `.${out.contentType === 'image/jpeg' ? 'jpg' : out.contentType.slice(6)}`)
          return c.body(new Uint8Array(out.body), 200, { ...headers(out.contentType, name, url.searchParams.get('auto') === 'format'), 'content-length': String(out.body.length), ...(out.fallback ? { 'x-image-fallback': out.fallback } : {}) })
        }
        fallback = 'original'
      }
    }
    const st = statSync(path)
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers: { ...headers(mime, file, false), 'content-length': String(st.size), ...(fallback ? { 'x-image-fallback': fallback } : {}) } })
  })
}

/** The same answer for a missing file and a bad name, so a probe learns nothing. */
const fileNotFound = (pid: string) => new SepareError(404, 'not_found', 'File not found', { hint: `Request a fresh signed URL with GET /p/${pid}/v1/assets/private-url/<dataset>/<assetId> (content:read) or the MCP tool get_asset` })

/** Client IP: the socket address; X-Forwarded-For only from SEPARE_TRUSTED_PROXIES; X-Separe-Client-IP only from tokens. */
function clientIp(c: Context<Env>, viaToken: boolean): string | null {
  if (viaToken) {
    const fwd = c.req.header('x-separe-client-ip')?.trim()
    return fwd && isIP(fwd) ? fwd : null
  }
  const ip = proxyAwareIp(c) // TES-218: rightmost trusted hop
  return ip && ip !== 'local' && isIP(ip) ? ip : null
}

/** Read the body with a hard byte cap (independent of Content-Length), then parse by content type. */
async function parseBody(c: Context<Env>, ct: string, cap: number): Promise<{ fields: Record<string, unknown>; files: { field: string; file: File }[] }> {
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > cap) throw new SepareError(413, 'too_large', 'Submission too large', { hint: 'Send less: text fields are limited to 1 MB in all, files to the form\'s maxFiles × maxFileMb' })
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = c.req.raw.body?.getReader()
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > cap) { await reader.cancel().catch(() => {}); throw new SepareError(413, 'too_large', 'Submission too large', { hint: 'Send less: text fields are limited to 1 MB in all, files to the form\'s maxFiles × maxFileMb' }) }
      chunks.push(value)
    }
  }
  const bytes = Buffer.concat(chunks)
  const fields: Record<string, unknown> = {}
  const files: { field: string; file: File }[] = []
  const add = (k: string, v: unknown) => { fields[k] = k in fields ? ([] as unknown[]).concat(fields[k], v) : v }
  if (ct.startsWith('application/json') || ct === '') {
    if (!bytes.length) return { fields, files }
    let parsed: unknown
    try { parsed = JSON.parse(bytes.toString('utf8')) } catch (e) { throw badRequest(`Invalid JSON: ${(e as Error).message}`) }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw badRequest('Body must be a JSON object of field values')
    return { fields: parsed as Record<string, unknown>, files }
  }
  if (ct.startsWith('application/x-www-form-urlencoded')) {
    for (const [k, v] of new URLSearchParams(bytes.toString('utf8'))) add(k, v)
    return { fields, files }
  }
  if (ct.startsWith('multipart/form-data')) {
    let fd: FormData
    try { fd = await new Request('http://local/', { method: 'POST', headers: { 'content-type': c.req.header('content-type')! }, body: bytes }).formData() } catch { throw badRequest('Malformed multipart body') }
    for (const [k, v] of fd) {
      if (typeof v === 'string') add(k, v)
      else files.push({ field: k, file: v })
    }
    return { fields, files }
  }
  throw new SepareError(415, 'unsupported_media_type', 'Send application/json, application/x-www-form-urlencoded or multipart/form-data', { hint: 'Set the Content-Type header to one of these (the SDK\'s forms.submit does)' })
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

/** Minimal no-JS result page for plain HTML form posts without successRedirect / errorRedirect. */
function page(title: string, message: string, back?: string, list: string[] = []) {
  const safeBack = back && /^https?:\/\//.test(back) ? back : null
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#111}h1{font-size:1.25rem}li{color:#a11}a{color:#2563eb}</style></head>
<body><h1>${esc(title)}</h1><p>${esc(message)}</p>${list.length ? `<ul>${list.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}${safeBack ? `<p><a href="${esc(safeBack)}">← Back</a></p>` : ''}</body></html>`
}

