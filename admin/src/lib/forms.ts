// WS-I: private types, form submissions and private (signed) asset URLs.
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { api, type ProjectApi } from './api'
import type { Doc, SchemaDef, TypeDef } from './types'
import { useOptionalProject } from './project'
import { assetUrl, imageVariant } from './schema'
import { optimistic } from './optimistic'
import { groupByValue } from './instant-core'

export interface FormStatus { value: string; title?: string | Record<string, string>; color?: string }
/** The `form` block as the server reads it: the schema keys plus (0.17) the settings from the project (merged). */
export interface FormOptions {
  enabled: boolean
  fields?: string[]
  statuses?: FormStatus[]
  captcha?: { provider: 'turnstile' | 'hcaptcha' | 'recaptcha'; secretEnv: string; minScore?: number }
  honeypot?: string
  rateLimit?: { perMinute?: number; perHour?: number }
  origins?: string[]
  maxFileMb?: number
  accept?: string
  maxFiles?: number
  notify?: { emails?: string[]; webhook?: boolean; includeData?: boolean }
  retentionDays?: number
  successRedirect?: string
  errorRedirect?: string
  publishOnSubmit?: boolean
  requireToken?: boolean
  /** TES-826: project admins may add a submission by hand in the Studio. */
  studioCreate?: boolean
}
/** 0.17: a form's operational settings: project settings (PATCH …/forms/:type), never in the schema. */
export const FORM_SETTING_KEYS = ['notify', 'origins', 'retentionDays', 'captcha', 'statuses', 'rateLimit', 'successRedirect', 'errorRedirect'] as const
export type FormSettings = Pick<FormOptions, (typeof FORM_SETTING_KEYS)[number]>
export interface SubmissionMeta {
  status?: string; receivedAt?: string; formTitle?: string | null; page?: string | null
  origin?: string | null; userAgent?: string | null; ip?: string | null; via?: 'anonymous' | 'token' | 'api'
  consents?: { field: string; text: string; acceptedAt: string }[]; files?: string[]
  /** WS-C (0.12): sent with "Send a test submission", not by a visitor. */
  test?: boolean
  /** TES-486: the Submissions work queue: who works on it (a user id), since when and by whom, the follow-up date, internal notes. */
  assignee?: string | null; assignedAt?: string | null; assignedBy?: string | null; followUp?: string | null
  notes?: SubmissionNote[]
}
/** TES-486: an internal note on a submission (never sent to the submitter). */
export interface SubmissionNote {
  _key: string; text: string; by: string; at: string
  /** TES-742: the automation that wrote the note (a submission.update step); `by` is then its run-as credential. */
  automation?: { id: string; title: string }
}
export type Submission = Doc & { _submission?: SubmissionMeta }

/** WS-C (0.12): embed code from the server (src/forms/snippets.ts). */
export interface FormSnippets { html: string; fetch: string; server: string; next: string }

export interface FormSummary {
  type: string
  title: string
  endpoint: string
  /** WS-C (0.12) */
  snippets?: FormSnippets
  enabled?: boolean
  /** When the newest submission arrived. */
  latest?: string | null
  statuses: FormStatus[]
  fields: { name: string; type: string; title: string | null }[]
  total: number
  unread: number
  /** TES-486: open items assigned to the person signed in. */
  assignedToMe?: number
  byStatus: Record<string, number>
  settings: {
    requireToken: boolean; captcha: string | null; honeypot: string | null; rateLimit: { perMinute?: number; perHour?: number }
    retentionDays: number | null; origins: string[] | null; maxFileMb: number; accept: string | null; notify: { emails: number; webhook: boolean; includeData?: boolean }
  }
}

export const DEFAULT_STATUSES: FormStatus[] = [
  { value: 'new', title: 'New', color: 'blue' },
  { value: 'in_progress', title: 'In progress', color: 'amber' },
  { value: 'resolved', title: 'Resolved', color: 'green' },
  { value: 'spam', title: 'Spam', color: 'gray' },
]

/** Every document of the type is private (TES-455: types with per-document visibility are not: their documents choose). */
export const isPrivateType = (t?: TypeDef | null) => t?.visibility === 'private' && t.perDocumentVisibility !== true
/** TES-455: documents of the type are public or private on their own (`_visibility`; the type's visibility is the default). */
export const hasDocumentVisibility = (t?: TypeDef | null) => !!t && t.type === 'document' && t.perDocumentVisibility === true
type VisibilityFields = { _visibility?: unknown; _inheritedVisibility?: unknown }
const visibilityValue = (v: unknown): 'public' | 'private' | undefined => (v === 'public' || v === 'private' ? v : undefined)
/** TES-477: pages of the type inherit visibility from their parent pages (a page tree with per-document visibility). */
export const inheritsVisibility = (t?: TypeDef | null) => hasDocumentVisibility(t) && !!t!.tree
/**
 * TES-455: the effective visibility of a document: its own `_visibility`, else (TES-477) what a page inherits from the
 * nearest parent page that has its own (`_inheritedVisibility`, kept by the server), else its type's.
 */
export function documentVisibility(t: TypeDef | null | undefined, doc: VisibilityFields | null | undefined): 'public' | 'private' {
  if (hasDocumentVisibility(t)) {
    const v = visibilityValue(doc?._visibility) ?? (inheritsVisibility(t) ? visibilityValue(doc?._inheritedVisibility) : undefined)
    if (v) return v
  }
  return t?.visibility === 'private' ? 'private' : 'public'
}
/** TES-455: the document never reaches the website (a private type, or a private document of a per-document type). */
export const isPrivateDocument = (t: TypeDef | null | undefined, doc: VisibilityFields | null | undefined) => documentVisibility(t, doc) === 'private'
export const isFormType = (t?: TypeDef | null) => !!(t && t.visibility === 'private' && t.form?.enabled)
/**
 * TES-826: may this person add a document of the type in the Studio? Any type but a form; a form only when it allows it
 * (`form.studioCreate`) and the person is a project admin (the server's rule: src/content/write.ts).
 */
export const canAddInStudio = (t: TypeDef | null | undefined, can: (perm: string) => boolean) => !isFormType(t) || (t!.form?.studioCreate === true && can('admin'))
export const formTypes = (schema: SchemaDef) => schema.types.filter((t) => t.type === 'document' && isFormType(t))
export const statusesOf = (t?: TypeDef | null): FormStatus[] => (t?.form?.statuses?.length ? t.form.statuses : DEFAULT_STATUSES)

/** Localized title → string for the Studio locale (falls back to the first value, then the key). */
export function label(t: string | Record<string, string> | undefined, locale: string, fallback = ''): string {
  if (!t) return fallback
  if (typeof t === 'string') return t
  return t[locale] ?? t.en ?? Object.values(t)[0] ?? fallback
}

/** Tailwind classes for a status colour (dot + soft badge). */
export function statusTone(color?: string): { dot: string; badge: string } {
  switch (color) {
    case 'blue': return { dot: 'bg-blue-500', badge: 'bg-blue-500/10 text-blue-700 dark:text-blue-300' }
    case 'amber': case 'yellow': case 'orange': return { dot: 'bg-amber-500', badge: 'bg-amber-500/10 text-amber-700 dark:text-amber-300' }
    case 'green': return { dot: 'bg-emerald-500', badge: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' }
    case 'red': return { dot: 'bg-red-500', badge: 'bg-red-500/10 text-red-700 dark:text-red-300' }
    case 'violet': case 'purple': return { dot: 'bg-violet-500', badge: 'bg-violet-500/10 text-violet-700 dark:text-violet-300' }
    default: return { dot: 'bg-muted-foreground/60', badge: 'bg-muted text-muted-foreground' }
  }
}

export const formsKey = (pid: string, ds: string) => ['forms', pid, ds] as const
export const submissionsKey = (pid: string, ds: string, type: string) => ['submissions', pid, ds, type] as const

export function useFormSummaries(papi: ProjectApi, pid: string, ds: string, enabled = true) {
  const on = useOptionalProject()?.moduleOn('forms') ?? true // 0.54: no Submissions screen (and no request) while the forms module is off
  const q = useQuery({
    queryKey: formsKey(pid, ds), enabled: enabled && on, refetchInterval: 60_000,
    queryFn: () => api<{ forms: FormSummary[] }>(`${papi.base}/forms/${ds}`).then((r) => r.forms),
  })
  return on ? q : { ...q, data: undefined }
}

/** TES-364: what the Submissions list asks the server for (status and search filter on the server; one page at a time). */
export interface SubmissionQuery { status?: string; q?: string; page: number; pageSize: number; sort?: string; order: 'asc' | 'desc'
  /** TES-486: me, none, any or a user id; `due`: a follow-up date today or earlier. */
  assignee?: string; due?: boolean
  /** TES-799: received in this period (ISO 8601); the form's own text and select fields (`field.<name>=a,b`); facets: their value counts. */
  from?: string; to?: string; fields?: Record<string, string[]>; facets?: boolean }
export interface SubmissionPage { total: number; submissions: Submission[]; counts?: Record<string, number>
  /** TES-799: per filter field, its values with counts (under the other filters), with facets=1. */
  facets?: Record<string, { value: string; count: number }[]> }

/** The API parameters of a submissions query (`field.<name>` per field filter). */
export function submissionParams(query: Partial<SubmissionQuery>): Record<string, string | number | undefined> {
  const { fields, facets, due, ...rest } = query
  return {
    ...rest, status: query.status || undefined, q: query.q || undefined, assignee: query.assignee || undefined, due: due ? 'true' : undefined, facets: facets ? 1 : undefined,
    ...Object.fromEntries(Object.entries(fields ?? {}).filter(([, v]) => v.length).map(([k, v]) => [`field.${k}`, v.join(',')])),
  }
}

/** One page of submissions of a type (newest first by default), with the total and the counts per status (after the search). */
export function useSubmissions(papi: ProjectApi, pid: string, ds: string, type: string | undefined, query: SubmissionQuery) {
  return useQuery({
    queryKey: [...submissionsKey(pid, ds, type ?? ''), 'page', query], enabled: !!type, refetchInterval: 60_000, placeholderData: (prev) => prev,
    queryFn: () => api<SubmissionPage>(`${papi.base}/forms/${ds}/${type}/submissions`, { query: submissionParams(query) }),
  })
}

/** TES-799: one search across every form (GET …/forms/:dataset/submissions): each submission keeps its _type; forms counts the matches per form. */
export function useAllSubmissions(papi: ProjectApi, pid: string, ds: string, query: Omit<SubmissionQuery, 'fields' | 'facets' | 'status'>, enabled = true) {
  return useQuery({
    queryKey: ['submissions', pid, ds, '*all', query], enabled, refetchInterval: 60_000, placeholderData: (prev) => prev,
    queryFn: () => api<{ total: number; submissions: Submission[]; forms: Record<string, number> }>(`${papi.base}/forms/${ds}/submissions`, { query: submissionParams(query) }),
  })
}

/** One submission (the detail pane of Submissions), from the same endpoint narrowed by `id`. */
export function useSubmission(papi: ProjectApi, pid: string, ds: string, type: string, id: string) {
  return useQuery({
    queryKey: [...submissionsKey(pid, ds, type), 'one', id], refetchInterval: 60_000,
    queryFn: () => api<SubmissionPage>(`${papi.base}/forms/${ds}/${type}/submissions`, { query: { id, pageSize: 1 } }).then((r) => r.submissions[0] ?? null),
  })
}

/** The work-queue values one PATCH changes (TES-486). */
export interface SubmissionPatch { status?: string; assignee?: string | null; followUp?: string | null }

/** A cached list page or detail of a type with `patch` applied to the submissions `ids`. */
function patchSubmissionsData(old: unknown, ids: string[], patch: SubmissionPatch): unknown {
  if (!old || typeof old !== 'object') return old
  const apply = (d: Submission): Submission => ({ ...d, _submission: { ...d._submission, ...patch } })
  if ('submissions' in old) return { ...old, submissions: (old as SubmissionPage).submissions.map((d) => (ids.includes(d._id) ? apply(d) : d)) }
  if ('_id' in old && ids.includes((old as Submission)._id)) return apply(old as Submission)
  return old
}

/**
 * TES-787: change the status, assignee or follow-up date of submissions. Every cached list page and detail shows it at
 * once; a refusal puts them back and says why. With `done`, the toast offers Undo: each submission gets its own value
 * back (`unset`: the status a submission without one shows).
 */
export async function updateSubmissions(qc: QueryClient, papi: ProjectApi, pid: string, ds: string, type: string, ids: string[], patch: SubmissionPatch, o: { failed: string; done?: string; unsetStatus?: string } = { failed: 'Could not update the submission' }) {
  if (!ids.length) return
  const key = submissionsKey(pid, ds, type)
  const fields = Object.keys(patch) as (keyof SubmissionPatch)[]
  // What each submission had, from the cache, for Undo.
  const before = new Map<string, SubmissionPatch>()
  for (const [, data] of qc.getQueriesData({ queryKey: key })) {
    const list = data && typeof data === 'object' ? ('submissions' in data ? (data as SubmissionPage).submissions : '_id' in data ? [data as Submission] : []) : []
    for (const d of list) {
      if (!ids.includes(d._id) || before.has(d._id)) continue
      const m = d._submission ?? {}
      before.set(d._id, Object.fromEntries(fields.map((f) => [f, f === 'status' ? m.status ?? o.unsetStatus : m[f] ?? null])))
    }
  }
  const plan = (ids: string[], patch: SubmissionPatch) => ({
    patches: [{ key, update: (old: unknown) => patchSubmissionsData(old, ids, patch) }],
    settle: [formsKey(pid, ds)],
    write: () => api(`${papi.base}/forms/${ds}/${type}/submissions`, { method: 'PATCH', body: { ids, ...patch } }),
  })
  const undo = o.done && before.size === ids.length ? async () => {
    for (const g of groupByValue(ids, (id) => before.get(id)!)) await optimistic(qc, { ...plan(g.ids, g.value), failed: o.failed, rethrow: true })
  } : undefined
  await optimistic(qc, { ...plan(ids, patch), failed: o.failed, done: o.done, undo })
}

const privateUrlQuery = (base: string, ds: string, id: string | undefined, enabled: boolean) => ({
  queryKey: ['private-url', base, ds, id], enabled: enabled && !!id, staleTime: 240_000, refetchInterval: 240_000, retry: false,
  queryFn: () => api<{ url: string; expiresAt: string }>(`${base}/assets/private-url/${ds}/${encodeURIComponent(id!)}`),
})

/** Signed, short-lived URL for a private asset (re-requested before it expires). Public assets resolve to their CDN path. */
export function useAssetHref(papi: ProjectApi, ds: string, asset: { _id: string; private?: boolean; url?: string | null } | null | undefined) {
  const q = useQuery(privateUrlQuery(papi.base, ds, asset?._id, !!asset?.private))
  if (!asset) return undefined
  return asset.private ? q.data?.url : asset.url ?? undefined
}

/**
 * TES-452: an image or file reference as a URL the Studio can load. Public refs (`image-…`, `file-…`) are their CDN
 * path; private refs (`private-image-…`, `private-file-…`: uploads into private documents, form files) become a
 * short-lived signed URL, requested for the signed-in reader ('' until it arrives, or when the reader may not see it).
 * `params` (e.g. `w=320&h=320&fit=crop&auto=format`) are added to images either way.
 */
export function useRefUrl(pid: string, ds: string, ref: string | undefined | null, params?: string): string {
  const priv = isPrivateRef(ref ?? undefined)
  const q = useQuery(privateUrlQuery(`/p/${pid}/v1`, ds, ref ?? undefined, priv))
  const url = !ref ? '' : priv ? q.data?.url ?? '' : assetUrl(ref, pid, ds)
  return params ? sized(url, params) : url
}

/** Append image transform params (signed URLs take them too, after their signature; SVGs are never resized). */
export const sized = imageVariant // TES-543: on the CMS origin (lib/schema.ts)

export const isPrivateRef = (ref?: string) => !!ref && ref.startsWith('private-')

// ------------------------------------------------------------------------------------------------ WS-C (0.12)
// Forms defined by the website's fields: the field list a form is created and edited with (src/forms/create.ts).

export type FieldSpecType = 'string' | 'text' | 'email' | 'phone' | 'url' | 'number' | 'boolean' | 'date' | 'select' | 'file' | 'reference'
export interface FormFieldSpec {
  name: string
  title?: string
  type: FieldSpecType
  required?: boolean
  min?: number
  max?: number
  pattern?: string
  options?: string[]
  consent?: boolean
  description?: string
  /** TES-566, reference: the public document type(s) it points to. */
  to?: string | string[]
  /** TES-566, reference: a list of documents (max: default 10, at most 20). */
  multiple?: boolean
}
export interface FormEndpoint { type: string; dataset: string; url: string; snippets: FormSnippets }
export interface AddFormsResult {
  types: TypeDef[]; endpoints: FormEndpoint[]; dryRun: boolean; saved: boolean; version: number
  warnings: { code: string; message: string }[]; notes?: string[]
}
export interface FormDetail {
  type: string; title: string; enabled: boolean; fields: FormFieldSpec[]; form: FormOptions; endpoint: FormEndpoint
  /** 0.17: the operational settings (always editable) and the schema owner (the fields are editable only when "live"). */
  settings: FormSettings; owner: 'code' | 'live'
}
export interface FormUpdateResult {
  saved: boolean; dryRun: boolean; breaking: boolean; forceRequired: boolean; fields: FormFieldSpec[]
  impact: Record<string, { documents: number; wouldFail: number; sample: string[] }>
  warnings: { code: string; message: string }[]; endpoint: FormEndpoint
}
export interface TestSubmissionResult { ok: true; id: string; type: string; dataset: string; sent: Record<string, unknown>; notified: number }

export const FIELD_TYPES: { value: FieldSpecType; label: string; hint: string }[] = [
  { value: 'string', label: 'Short text', hint: 'One line: a name, a company' },
  { value: 'text', label: 'Long text', hint: 'A message (textarea)' },
  { value: 'email', label: 'Email', hint: 'Checked to be an email address' },
  { value: 'phone', label: 'Phone', hint: 'Digits, spaces and + ( ) . / -' },
  { value: 'url', label: 'Link', hint: 'A web address' },
  { value: 'number', label: 'Number', hint: 'Min and max are values' },
  { value: 'date', label: 'Date', hint: 'A calendar date' },
  { value: 'select', label: 'Choice', hint: 'One of a list (select or radio buttons)' },
  { value: 'boolean', label: 'Checkbox', hint: 'Yes or no; or a consent that must be ticked' },
  { value: 'file', label: 'File upload', hint: 'PDF or image, stored privately' },
  { value: 'reference', label: 'Linked document', hint: 'The page sends the id of a published document (a listing, an event)' },
]

/** TES-566: a reference field with `multiple` holds at most this many documents unless `max` says otherwise (sdk/forms.js). */
export const REFERENCE_MAX_DEFAULT = 10
export const REFERENCE_MAX_LIMIT = 20
/** The `to` of a reference field as a list of type names. */
export const refTypes = (to: FormFieldSpec['to']): string[] => (typeof to === 'string' ? [to] : Array.isArray(to) ? to : [])
/** Document types a form may point to: public document types (or with public documents), never a form. */
export const linkableTypes = (schema: SchemaDef): TypeDef[] => schema.types.filter((t) => t.type === 'document' && !t.form && !t.name.startsWith('separe.') && (t.visibility !== 'private' || t.perDocumentVisibility === true))

/** Submissions in their form's first status ("new"), over all forms: the Submissions badge in the navigation and on the dashboard. */
export function useNewLeadCount(papi: ProjectApi, pid: string, ds: string, enabled = true): number {
  const q = useFormSummaries(papi, pid, ds, enabled)
  return (q.data ?? []).reduce((n, f) => n + (f.unread ?? 0), 0)
}
