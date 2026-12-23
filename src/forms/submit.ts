// WS-I (TES-112): public form intake. Order matters: cheap, non-revealing checks first (type, auth, origin, rate
// limit), then spam checks (honeypot, captcha), then input checks (allow-list, files, consent, schema validation).
import { randomUUID, createHash } from 'node:crypto'
import { getFieldType } from '../schema/fields/index.ts' // WS-L
import type { App } from '../server/context.ts'
import type { Dataset, Project } from '../store/types.ts'
import type { Doc } from '../query/index.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import { validateDocument, type ValidationContext } from '../schema/validate.ts'
import { normalizeDocument, applyDefaults } from '../content/normalize.ts'
import { normalizeSystemFields } from '../schema/i18n.ts'
import { siteIds, siteLocales } from '../content/i18n.ts'
import { can, canCreateOnly, type Access } from '../auth/permissions.ts'
import { enqueueEvents } from '../webhooks/worker.ts'
import { SepareError } from '../lib/errors.ts'
import { newTxId, nowIso } from '../lib/ids.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { formFields, formStatuses, isPrivateDoc, privacyOf } from '../content/visibility.ts'
import { hashIp } from './secret.ts'
import { secretKeyFile } from '../setup/secret-key.ts'
import { RateLimiter, networkKey } from '../lib/rate-limit.ts'
import { verifyCaptcha, CAPTCHA_FIELDS, ALL_CAPTCHA_FIELDS } from './captcha.ts'
import { formNotifier } from './notify.ts'
import type { FormOptions, SubmissionMeta } from './types.ts'
import { reserveStorage, type StorageReservation } from '../organizations/usage.ts' // 0.20 (WS-V, R-06)
import { projectUrl } from '../email/notices.ts' // TES-530
import { captureClient, parseScreen, requestCountry, submissionRef } from '../client-details/record.ts' // TES-700

interface SubmitInput {
  /** Parsed body. Reserved keys: `_page`, `_formTitle`, captcha tokens, the honeypot. */
  fields: Obj
  files: { field: string; file: File }[]
  ip: string | null
  userAgent: string | null
  /** TES-700: the visitor's user agent a server-side post forwards (X-Separe-Client-User-Agent, tokens only); only client details reads it. */
  clientUserAgent?: string | null
  origin: string | null
  /** Origin of the CMS itself (same-origin posts skip the origin allow-list). */
  selfOrigin: string
  idempotencyKey?: string
  access: Access
  /**
   * WS-C (0.12): a test submission from the Studio, MCP or the API. The caller has already checked that the principal
   * may write the type; captcha, origin and token requirements are skipped, it is rate limited per principal, and the
   * stored submission is marked `_submission.test: true`.
   */
  test?: boolean
  /**
   * TES-470: the cheap checks (who, origin, rate limit) already passed through admitFormSubmission(), before the body
   * was read. Without it submitForm runs them itself (test submissions, the seed).
   */
  admitted?: Admission
}

/** What admitFormSubmission() decided; pass it on to submitForm() for the same form. */
export interface Admission { readonly projectId: string; readonly datasetId: string; readonly type: string; readonly test: boolean; readonly viaToken: boolean; readonly ipHash: string | null }

interface SubmitResult { id: string; replayed?: boolean; dropped?: boolean; status: number }

/**
 * Reserved, underscore-prefixed inputs (user fields can never start with "_"). `_site` / `_lang`: WS-C site & language.
 * `_screen`: TES-700, the visitor's screen size ("<width>x<height>", the SDK's `screen` option), kept by the client
 * details module; accepted and checked whether the module is on or not, so turning it off never breaks a website.
 */
const RESERVED = new Set(['_page', '_formTitle', '_site', '_lang', '_screen'])
const DEFAULT_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/avif,application/pdf,text/plain'
const UPLOAD_FIELD = (f: FieldDef) => f.type === 'file' || f.type === 'image' || (f.type === 'array' && (f.of ?? []).some((m) => m.type === 'file' || m.type === 'image'))

/** Test submissions: per principal, enough to try a form a few times, too few to spam the notification inbox. */
interface Limits { perMinute: number; perHour: number }
const DEFAULT_LIMITS: Limits = { perMinute: 5, perHour: 50 }
const TEST_LIMITS: Limits = { perMinute: 5, perHour: 30 }
/** Submissions per hashed client address (or token), project, type and form: a minute and an hour window. */
const submissions = new RateLimiter()
const windowsOf = (l: Limits) => [{ limit: l.perMinute, windowMs: 60e3 }, { limit: l.perHour, windowMs: 3600e3 }]

const fail = (status: number, code: string, message: string, details?: unknown, hint?: string) => new SepareError(status, code, message, { details, hint })

/** Find a form-enabled type, or a 404 that does not tell a probing client whether the type exists. */
export function formType(app: App, projectId: string, typeName: string): TypeDef & { form: FormOptions } {
  const t = app.schemas.get(projectId).get(typeName)
  if (!t || t.type !== 'document' || !t.form?.enabled || t.visibility !== 'private') throw fail(404, 'form_not_found', `No form "${typeName}"`, undefined, 'Check the form name and dataset in the URL (/p/<project>/v1/forms/<dataset>/<form>); a closed form answers the same')
  return t as TypeDef & { form: FormOptions }
}

export async function submitForm(app: App, project: Project, ds: Dataset, typeName: string, input: SubmitInput): Promise<SubmitResult> {
  // 0.20 (WS-V, R-06): attachments reserve the organization's storage; a submission that fails releases it.
  const held: StorageReservation[] = []
  try { return await submit(app, project, ds, typeName, input, held) } finally { for (const r of held) r.release() }
}

/**
 * Steps 1–3 of the intake, which need no body: the form exists, who submits, the browser origin and the rate limit.
 * TES-470: the public route calls this before it reads the body, so a flood of large posts is refused (429) without
 * reading up to maxFiles × maxFileMb per request.
 */
export function admitFormSubmission(app: App, project: Project, ds: Dataset, typeName: string, input: Omit<SubmitInput, 'fields' | 'files' | 'admitted'>): Admission {
  const t = formType(app, project.id, typeName)
  const form = t.form

  // 1. Who is submitting.
  const a = input.access
  const test = input.test === true
  const viaToken = !test && a.principal.kind === 'token'
  // Test submissions skip these checks: the caller has already checked content:write on the type.
  if (viaToken) {
    // C15: both ways respect the token's type scope (types.write), and the person's an agent acts for.
    const ok = canCreateOnly(a, t.name, ds.name) || (can(a, 'content:write', ds.name, t.name) && can(a, 'content:publish', ds.name, t.name))
    if (!ok) throw fail(403, 'forbidden', `This token cannot submit "${t.name}"`, { required: 'content:create (types: [' + t.name + ']) or content:write + content:publish' }, `Use a write-only form token whose types.write names "${t.name}" (Settings › API › Tokens › Form submission), or submit from the browser without a token`)
  } else if (form.requireToken && !test) {
    throw fail(401, 'token_required', 'This form only accepts server-side submissions with a write token',
      undefined, 'Submit from your server (e.g. a Next.js server action) with a token that has content:create for this type')
  }

  // 2. Browser origin. Requests without Origin (servers, curl) are allowed; captcha and rate limits still apply.
  if (!test && input.origin && input.origin !== input.selfOrigin && !originAllowed(app, project.id, form, input.origin)) {
    throw fail(403, 'origin_not_allowed', `Origin ${input.origin} may not submit this form`, undefined, 'Add it to the form\'s origins setting (update_form, Studio form settings) or to the project CORS origins')
  }

  // 3. Rate limit before any expensive work. Token requests are limited per forwarded client IP, or per token.
  const ipHash = hashIp(input.ip, project.id, secretKeyFile(app.config))
  const limits = { perMinute: form.rateLimit?.perMinute ?? DEFAULT_LIMITS.perMinute, perHour: form.rateLimit?.perHour ?? DEFAULT_LIMITS.perHour }
  // TES-598: the limit counts the network (an IPv6 /64), the stored hash stays the address's.
  const netHash = input.ip ? hashIp(networkKey(input.ip), project.id, secretKeyFile(app.config)) : null
  const bucket = test ? `test:${a.author}` : viaToken && !input.ip ? `tok:${a.author}` : `ip:${netHash ?? 'unknown'}`
  const limited = submissions.take(`${project.id}:${ds.id}:${t.name}:${bucket}`, windowsOf(test ? TEST_LIMITS : viaToken && !input.ip ? { perMinute: limits.perMinute * 20, perHour: limits.perHour * 20 } : limits))
  if (!limited.ok) throw fail(429, 'rate_limited', `Too many submissions; try again in ${limited.retryAfter} s`, { retryAfter: limited.retryAfter }, 'Wait for Retry-After seconds. A server that submits for its visitors sends each visitor\'s address (X-Separe-Client-IP, the SDK\'s clientIp) so the limit applies per visitor; the limit itself is the form\'s rateLimit setting')
  return { projectId: project.id, datasetId: ds.id, type: t.name, test, viaToken, ipHash }
}

async function submit(app: App, project: Project, ds: Dataset, typeName: string, input: SubmitInput, held: StorageReservation[]): Promise<SubmitResult> {
  const t = formType(app, project.id, typeName)
  const pre = input.admitted
  if (pre && (pre.projectId !== project.id || pre.datasetId !== ds.id || pre.type !== t.name)) throw new Error('admitFormSubmission() was for another form')
  const { test, viaToken, ipHash } = pre ?? admitFormSubmission(app, project, ds, typeName, input)

  // 4. Idempotency: a retried POST returns the first result.
  const keyHash = input.idempotencyKey ? createHash('sha256').update(`${t.name}\n${input.idempotencyKey}`).digest('hex') : null
  if (input.idempotencyKey && (input.idempotencyKey.length > 200 || !/^[\x21-\x7e]+$/.test(input.idempotencyKey))) throw fail(400, 'bad_request', 'Idempotency-Key must be 1-200 printable ASCII characters')
  // TES-619: the key is claimed in one row before the slow steps (captcha, files), so a concurrent retry with the same
  // key answers 409 instead of storing a second submission. A claim that does not end in a stored submission is
  // released; one left behind by a crash expires after IDEMPOTENCY_CLAIM_MS.
  if (keyHash) {
    const claim = claimIdempotency(app, ds.id, keyHash)
    if (claim.prior) return { id: claim.prior, replayed: true, status: 200 }
    if (!claim.claimed) throw fail(409, 'idempotency_in_progress', 'A submission with this Idempotency-Key is still being processed', undefined, 'Wait for the first request to finish, then retry with the same key: it returns that submission')
  }
  let stored: string | null = null
  try {
    const r = await store(app, project, ds, t, input, held, { test, viaToken, ipHash })
    if (keyHash && r.status === 201 && !r.dropped) { completeIdempotency(app, ds.id, keyHash, r.id); stored = r.id }
    return r
  } finally {
    if (keyHash && !stored) releaseIdempotency(app, ds.id, keyHash)
  }
}

/** Steps 5-12: spam checks, fields, files, validation and the commit. */
async function store(app: App, project: Project, ds: Dataset, t: ReturnType<typeof formType>, input: SubmitInput, held: StorageReservation[], admitted: { test: boolean; viaToken: boolean; ipHash: string | null }): Promise<SubmitResult> {
  const form = t.form
  const a = input.access
  const { test, viaToken, ipHash } = admitted
  // 5. Spam: honeypot (silently accepted, never stored) and captcha (anonymous submissions only).
  if (form.honeypot) {
    const hp = input.fields[form.honeypot]
    if (hp !== undefined && hp !== null && String(hp).trim() !== '') return { id: randomUUID(), dropped: true, status: 201 }
  }
  if (form.captcha && !viaToken && !test) {
    const field = CAPTCHA_FIELDS[form.captcha.provider]
    const token = str(input.fields[field]) ?? str(input.fields._captcha) ?? undefined
    const r = await verifyCaptcha(form.captcha, token, input.ip)
    if (!r.ok) {
      if (r.reason === 'not_configured') {
        console.error(`[separe] form ${t.name}: captcha secret env ${form.captcha.secretEnv} is not set; refusing submissions`)
        throw fail(503, 'captcha_unavailable', 'This form is temporarily unavailable', undefined, 'The server lacks the captcha secret (the form\'s captcha.secretEnv): a server administrator sets that environment variable')
      }
      if (r.reason === 'unavailable') throw fail(503, 'captcha_unavailable', 'Captcha verification is unavailable; try again', undefined, 'The captcha provider did not answer; send the form again in a moment')
      throw fail(400, 'captcha_failed', r.reason === 'missing_token' ? 'Captcha token missing' : 'Captcha verification failed', undefined, `Send the widget token as "${field}"`)
    }
  }

  // 6. Allow-list: reject unknown fields instead of silently storing them.
  const allowed = new Map(formFields(t).map((f) => [f.name, f]))
  const ignore = new Set([...RESERVED, ...ALL_CAPTCHA_FIELDS, ...(form.honeypot ? [form.honeypot] : [])])
  const unknown = Object.keys(input.fields).filter((k) => !ignore.has(k) && !allowed.has(k))
  const fileFields = [...new Set(input.files.map((f) => f.field))]
  unknown.push(...fileFields.filter((k) => !allowed.has(k)))
  if (unknown.length) throw fail(422, 'unknown_field', `Unknown or disallowed field(s): ${unknown.slice(0, 10).join(', ')}`, { fields: unknown.slice(0, 50), allowed: [...allowed.keys()] }, 'Send only the fields in details.allowed (input names must match the form\'s fields; get_form lists them)')

  const screen = parseScreen(input.fields._screen)
  if (screen === 'invalid') throw fail(422, 'invalid_screen', '_screen must be "<width>x<height>" in pixels, e.g. "1440x900"', { field: '_screen' }, 'Send the screen size as two whole numbers from 1 to 16384 joined by "x" (the SDK\'s forms.submit({ screen: true }) does it), or leave _screen out')

  const values: Obj = {}
  for (const [name, def] of allowed) {
    if (!(name in input.fields)) continue
    if (UPLOAD_FIELD(def) && (input.fields[name] === '' || input.fields[name] == null)) continue // empty <input type=file>
    if (UPLOAD_FIELD(def)) throw fail(422, 'file_upload_required', `"${name}" only accepts uploaded files (multipart/form-data)`, undefined, 'Post the form as multipart/form-data (an HTML form with enctype="multipart/form-data", or a FormData body)')
    const v = coerce(def, input.fields[name])
    if (v !== undefined) values[name] = v
  }

  // 7. Files: allow-listed file/image fields only, size/type/count limits, stored as private assets.
  const maxFiles = form.maxFiles ?? 5
  if (input.files.length > maxFiles) throw fail(413, 'too_many_files', `At most ${maxFiles} file(s) per submission`, undefined, 'Send fewer files; the form\'s maxFiles sets the limit')
  const maxBytes = Math.round((form.maxFileMb ?? 10) * 1024 * 1024)
  const ctx = { project, ds, access: a }
  // 0.20 (WS-V, R-06): attachments count toward the organization's storageBytes quota. They are reserved before any
  // blob is written; anonymous visitors learn only that files cannot be accepted (no usage figures).
  const fileBytes = input.files.reduce((n, f) => n + Math.max(0, f.file.size), 0)
  try { held.push(reserveStorage(app, project.organizationId, fileBytes)) } catch (e) {
    if (viaToken || test || !(e instanceof SepareError) || e.code !== 'quota_exceeded') throw e
    throw fail(409, 'quota_exceeded', 'This form cannot accept files right now', { quota: 'storageBytes' }, 'Send the form without files, or try again later')
  }
  const assets: Doc[] = []
  const ownRefs = new Map<string, Doc>() // every asset this request uploaded, including deduplicated existing ones
  for (const { field, file } of input.files) {
    const def = allowed.get(field)!
    if (!UPLOAD_FIELD(def)) throw fail(422, 'unexpected_file', `"${field}" does not accept files`, undefined, 'Send files only in the form\'s file fields (get_form lists them)')
    if (file.size === 0) continue // empty <input type=file> in a browser form post
    if (file.size > maxBytes) throw fail(413, 'too_large', `"${file.name}" exceeds ${form.maxFileMb ?? 10} MB`, undefined, 'Send a smaller file; the form\'s maxFileMb sets the limit')
    const bytes = new Uint8Array(await file.arrayBuffer())
    const { sniff } = await import('../media/media.ts')
    const mime = sniff(bytes, file.name)
    const accept = form.accept ?? (def.options?.accept as string | undefined) ?? DEFAULT_ACCEPT
    if (mime === 'image/svg+xml' || !mimeMatches(mime, accept)) throw fail(415, 'unsupported_media_type', `"${file.name}" has a type that is not accepted (${mime})`, { accept }, 'Send a file of a type in details.accept')
    const isImageField = def.type === 'image' || (def.type === 'array' && (def.of ?? []).some((m) => m.type === 'image') && mime.startsWith('image/'))
    const kind = isImageField && mime.startsWith('image/') ? 'image' : 'file'
    const { doc, existing } = await app.preparePrivateAsset(ctx, bytes, { kind, filename: safeName(file.name), maxBytes })
    if (!existing && !assets.some((x) => x._id === doc._id)) assets.push(doc as Doc)
    ownRefs.set(doc._id as string, (existing ?? doc) as Doc)
    const value = { _type: kind, asset: { _type: 'reference', _ref: doc._id } }
    if (def.type === 'array') ((values[field] ??= []) as unknown[]).push(value)
    else values[field] = value
  }

  // 8. Consent fields must be accepted; the consent text is stored with the submission.
  const receivedAt = nowIso()
  const consents: NonNullable<SubmissionMeta['consents']> = []
  for (const [name, def] of allowed) {
    if (def.type !== 'boolean' || !def.options?.consent) continue
    if (values[name] !== true) throw fail(422, 'consent_required', `"${def.title ?? name}" must be accepted`, [{ path: name, code: 'consent_required', message: 'Consent is required' }], `Send ${name}: true once the visitor ticked the box (an HTML checkbox sends "on")`)
    consents.push({ field: name, text: String(def.options.consentText ?? def.description ?? def.title ?? name), acceptedAt: receivedAt })
  }

  // 9. Build, normalize and validate exactly like a publish (strict).
  const statuses = formStatuses(t)
  const meta: SubmissionMeta = {
    status: statuses[0].value, receivedAt,
    formTitle: clip(str(input.fields._formTitle), 300),
    page: clip(str(input.fields._page), 2000), origin: clip(input.origin, 300), userAgent: clip(input.userAgent, 512), ip: ipHash, via: test ? 'api' : viaToken ? 'token' : 'anonymous', ...(test ? { test: true } : {}),
    ...(consents.length ? { consents } : {}), ...(ownRefs.size ? { files: [...ownRefs.keys()] } : {}),
  }
  const id = randomUUID()
  const publish = form.publishOnSubmit !== false
  const docId = publish ? id : `drafts.${id}`
  const nctx = app.content.normalizeCtx(project)
  const doc: Obj = { ...values, _id: docId, _type: t.name }
  // WS-C: site-scoped form types record the site the form was on (`_site`); without one, all sites (WS-C default).
  const site = str(input.fields._site)
  const sites = siteIds(project.settings)
  if (site) {
    if (!t.siteScoped) throw fail(422, 'unknown_field', 'This form type is not site scoped; do not send _site', { fields: ['_site'] }, 'Leave _site out')
    if (!sites.includes(site)) throw fail(422, 'unknown_site', `Unknown site "${site}"`, { sites }, 'Send one of details.sites as _site')
    doc._sites = [site]
  }
  const lang = str(input.fields._lang)
  if (lang) {
    if (t.i18n !== 'document') throw fail(422, 'unknown_field', 'This form type has no document language; do not send _lang', { fields: ['_lang'] }, 'Leave _lang out')
    if (!project.settings.i18n.languages.some((l) => l.id === lang)) throw fail(422, 'unknown_locale', `Unknown locale "${lang}"`, { locales: project.settings.i18n.languages.map((l) => l.id) }, 'Send one of details.locales as _lang')
    doc._lang = lang
  }
  applyDefaults(doc, nctx, { initialValues: true })
  normalizeDocument(doc, nctx)
  normalizeSystemFields(doc, t, { defaultLocale: project.settings.i18n.defaultLanguage, sites })
  doc._submission = meta
  const schema = app.schemas.get(project.id)
  const pub = app.content.publicView(ds, project.id)
  // TES-566: what a reference field may name: the published documents anonymous visitors can read (the public API's
  // rules: no drafts, no private types or documents, this dataset only). An anonymous post to a private dataset reads
  // nothing there. "Missing", "a draft" and "private" are the same answer (reference_missing): nothing is confirmed.
  const readable = (ref: string): Doc | undefined => (viaToken || test || ds.visibility === 'public' ? pub.byId(ref) : undefined)
  const vctx: ValidationContext = {
    locales: project.settings.i18n.languages.map((l) => l.id), defaultLocale: project.settings.i18n.defaultLanguage, forPublish: true,
    sites, siteLocales: siteLocales(project.settings), strictReferences: true,
    // References resolve against public content + this submission's own uploads, never against private documents.
    lookup: (ref) => {
      const d = ownRefs.get(ref) ?? readable(ref)
      return d ? { _type: d._type, mimeType: d.mimeType as string | undefined } : undefined
    },
    isUnique: () => true, // uniqueness would let submitters probe other submissions
  }
  const result = validateDocument(doc, schema, vctx)
  if (!result.valid) {
    // TES-148: the shared validation_failed envelope (docs/reference/validation-codes.md); no documentId (nothing was
    // stored) and, unlike document writes, never `received` or per-issue hints: submitted input is not reflected back.
    throw fail(422, 'validation_failed', `Submission has ${result.errors.length} error(s)`,
      // WS-C (0.12): `field` is the field's title, so a website can show "Email: Must be a valid email" as is.
      result.errors.map((e) => ({ path: e.path, keyedPath: e.keyedPath, code: e.code, level: e.level, message: e.message, field: fieldTitle(t, e.path) })),
      'Fix the listed fields and submit again.')
  }

  // 11. Commit the submission and its new private assets in one transaction. Private-only writes keep the public ETag.
  const txId = newTxId()
  const now = nowIso()
  const final = { ...doc, _rev: txId, _createdAt: now, _updatedAt: now } as unknown as Doc
  const upserts = [...assets.map((x) => ({ ...x, _rev: txId, _createdAt: now, _updatedAt: now }) as Doc), final]
  // 12. Webhook (`submitted`): TES-147 enqueued in the commit transaction (outbox), so a stored submission always has its delivery.
  const priv = privacyOf(schema)
  // TES-470 (hard rule 3): through ContentService, so the activity log, live events (readers of the private type only)
  // and plugins (with includePrivate only) see it like any write. The documents are new and private: there are no
  // published-document events and the public content version stays, so public caches and the public ETag do too.
  app.content.commit(ctx, {
    transactionId: txId, author: viaToken || test ? a.author : `form:${t.name}`, upserts, deletes: [], validation: new Map([[docId, result]]),
    mutations: [{ submit: { type: t.name } }], kinds: new Map(upserts.map((d) => [d._id, d._id === docId ? 'submit' : 'upload'])), schemaVersion: schema.version,
    previous: new Map(upserts.map((d) => [d._id, null] as const)),
  }, { writeScope: 'visitor', inTransaction: form.notify?.webhook === false ? undefined : () => enqueueEvents(app.admin, ds.id, [{ op: 'submitted', doc: final, transactionId: txId }],
    (x) => app.store.load(ds).get(x), { isPrivate: (d) => isPrivateDoc(d, priv), publicLookup: (x) => pub.byId(x) }) })
  for (const r of held) r.commit() // the attachments are stored documents now
  // TES-700: browser, system, device, country, the IP by the chosen mode and the screen size, while the client details
  // module and its forms area are on for the project. Test submissions come from the team, not a visitor: none.
  // A server-side post forwards the visitor's address; a proxy's country header would be the website server's.
  if (!test) captureClient(app, { kind: 'submission', ref: submissionRef(ds.id, id), area: 'forms', projectId: project.id, screen: screen ?? null,
    client: { ip: input.ip, userAgent: (viaToken && input.clientUserAgent) || input.userAgent, country: viaToken ? null : requestCountry() } })

  // Email notification. Failures never fail the submission.
  const emails = form.notify?.emails ?? []
  if (emails.length) {
    const fields = form.notify?.includeData === false ? [] : [...allowed.values()].filter((f) => values[f.name] !== undefined)
      .map((f) => ({ label: f.title ?? f.name, value: display(final[f.name], (ref) => pub.byId(ref)) }))
    formNotifier().notify({
      projectId: project.id, projectName: project.name, dataset: ds.name, type: t.name, typeTitle: t.title ?? t.name, formTitle: meta.formTitle,
      documentId: id, receivedAt, to: emails, fields, studioUrl: projectUrl(app, project.id, ds.name, `submissions/${encodeURIComponent(t.name)}/${encodeURIComponent(id)}`), // TES-530: the dataset of the form
    }, app).catch((e) => console.error('[separe] form notification failed:', (e as Error).message))
  }
  return { id, status: 201 }
}

export function originAllowed(app: App, projectId: string, form: FormOptions, origin: string): boolean {
  const o = origin.replace(/\/$/, '')
  if (form.origins?.length) return form.origins.some((x) => x.replace(/\/$/, '') === o)
  return app.admin.cors(projectId).some((r) => r.origin === o || r.origin === '*')
}

/** TES-619: a claim without a stored submission (document_id '') older than this was left by a crash. */
const IDEMPOTENCY_CLAIM_MS = 5 * 60_000
const formDb = (app: App) => (app.admin as unknown as { db: import('node:sqlite').DatabaseSync }).db
/** Claim the key (one row per dataset and key): the earlier submission's id, a fresh claim, or neither (in progress). */
function claimIdempotency(app: App, datasetId: string, keyHash: string): { prior?: string; claimed: boolean } {
  const db = formDb(app)
  const now = Date.now()
  db.prepare('DELETE FROM form_idempotency WHERE created_at < ?').run(new Date(now - 864e5).toISOString())
  db.prepare("DELETE FROM form_idempotency WHERE document_id = '' AND created_at < ?").run(new Date(now - IDEMPOTENCY_CLAIM_MS).toISOString())
  if (db.prepare("INSERT OR IGNORE INTO form_idempotency (dataset_id,key_hash,document_id,created_at) VALUES (?,?,'',?)").run(datasetId, keyHash, new Date(now).toISOString()).changes) return { claimed: true }
  const row = db.prepare('SELECT document_id FROM form_idempotency WHERE dataset_id = ? AND key_hash = ?').get(datasetId, keyHash) as { document_id: string } | undefined
  return row?.document_id ? { prior: row.document_id, claimed: false } : { claimed: false }
}
function completeIdempotency(app: App, datasetId: string, keyHash: string, id: string) {
  formDb(app).prepare('UPDATE form_idempotency SET document_id = ? WHERE dataset_id = ? AND key_hash = ?').run(id, datasetId, keyHash)
}
function releaseIdempotency(app: App, datasetId: string, keyHash: string) {
  formDb(app).prepare("DELETE FROM form_idempotency WHERE dataset_id = ? AND key_hash = ? AND document_id = ''").run(datasetId, keyHash)
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : null)
const clip = (v: string | null | undefined, n: number) => (v ? v.slice(0, n) : null)
const safeName = (n: string) => n.replace(/[\\/\0\r\n"]/g, '_').slice(0, 200) || 'upload'

function mimeMatches(mime: string, accept: string): boolean {
  return accept.split(',').map((s) => s.trim()).filter(Boolean).some((a) => a === mime || (a.endsWith('/*') && mime.startsWith(a.slice(0, -1))) || a === '*/*')
}

/** HTML forms and multipart send strings; turn them into the field's JSON type. JSON bodies pass through unchanged. */
function coerce(def: FieldDef, v: unknown): unknown {
  const multi = def.type === 'array' || (def.type === 'user' && !!(def.multiple ?? def.options?.multiple))
  if (Array.isArray(v) && !multi) v = v[v.length - 1]
  if (Array.isArray(v) && def.type === 'array') return v.filter((x) => x !== '')
  if (typeof v !== 'string') return v
  // WS-L: each field type turns a form string into its JSON value (registry `fromForm`).
  const t = getFieldType(def.type)
  if (t?.fromForm) return t.fromForm(v, def)
  return v === '' ? undefined : v
}

/** Title of the top-level field a validation path points at ("email", "items[0].x" → the title of "items"). */
function fieldTitle(t: TypeDef, path: string): string | null {
  const name = String(path ?? '').split(/[.[]/)[0]
  const f = t.fields.find((x) => x.name === name)
  return f ? f.title ?? f.name : null
}

/** A stored value as one line of the notification email. TES-566: a reference shows the document's title and id. */
function display(v: unknown, doc: (id: string) => Doc | undefined): string {
  if (v == null) return ''
  if (typeof v === 'string') return v.slice(0, 2000)
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (Array.isArray(v)) return v.map((x) => display(x, doc)).join(', ')
  if (isObj(v) && isObj(v.asset)) return '(file attached)'
  if (isObj(v) && v._type === 'reference' && typeof v._ref === 'string') {
    const d = doc(v._ref)
    const title = d && [d.title, d.name].find((x) => typeof x === 'string' && x.trim())
    return title ? `${String(title).slice(0, 200)} (${v._ref})` : v._ref
  }
  return JSON.stringify(v).slice(0, 2000)
}
