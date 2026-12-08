// WS-C (0.12): test submissions. Send a realistic sample through the real intake pipeline (validation, consent,
// files, statuses, notification email, `submitted` webhook) without a website, from the Studio, MCP or the API.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import { SepareError } from '../lib/errors.ts'
import { formFields } from '../content/visibility.ts'
import { submitForm, formType } from './submit.ts'
import { submissionType } from './submissions.ts'
import { can } from '../auth/permissions.ts'
import { projectUrl } from '../email/notices.ts' // TES-530
import { formFieldTargets } from './references.ts' // TES-566

// A tiny valid PDF for required file fields (a CV, an attachment): the intake sniffs the bytes like any upload.
const SAMPLE_PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'

const rules = (f: FieldDef) => (f.validation == null ? [] : Array.isArray(f.validation) ? f.validation : [f.validation]) as Record<string, unknown>[]
const isRequired = (f: FieldDef) => rules(f).some((r) => r.required === true)
const num = (f: FieldDef, k: 'min' | 'max') => rules(f).map((r) => r[k]).find((v): v is number => typeof v === 'number')

/** A plausible value for one field, or undefined to leave it out. */
function sampleValue(f: FieldDef): unknown {
  const list = Array.isArray(f.options?.list) ? (f.options!.list as (string | { value: string })[]) : null
  if (list?.length) return typeof list[0] === 'string' ? list[0] : list[0].value
  switch (f.type) {
    case 'email': return 'test@example.com'
    case 'url': return 'https://example.com'
    case 'boolean': return f.options?.consent ? true : undefined
    case 'number': return typeof f.initialValue === 'number' ? f.initialValue : Math.max(num(f, 'min') ?? 1, 1)
    case 'date': return new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10)
    case 'datetime': return new Date(Date.now() + 14 * 864e5).toISOString()
    case 'text': return 'This is a test submission sent from Separe to check the form. You can delete it.'
    case 'string': {
      const n = f.name.toLowerCase()
      const v = n === 'name' || n.endsWith('name') ? 'Test Person' : n.includes('phone') ? '+1 555 0100' : n.includes('company') ? 'Example Ltd'
        : `Test ${(f.title ?? f.name).toLowerCase()}`
      const max = num(f, 'max')
      return max ? v.slice(0, max) : v
    }
    default: return undefined
  }
}

/**
 * Sample input for a form type: required fields, consents and the common contact fields. Files: a tiny PDF.
 * TES-566: a reference field gets the id of a published document of its type that visitors can read (`pick`).
 */
function sampleSubmission(t: TypeDef, pick: (types: string[]) => string | undefined): { fields: Record<string, unknown>; files: { field: string; file: File }[] } {
  const fields: Record<string, unknown> = {}
  const files: { field: string; file: File }[] = []
  for (const f of formFields(t)) {
    if (f.type === 'file') {
      if (isRequired(f)) files.push({ field: f.name, file: new File([SAMPLE_PDF], 'test-submission.pdf', { type: 'application/pdf' }) })
      continue
    }
    const targets = formFieldTargets(f)
    if (targets.length) {
      const id = pick(targets)
      if (id) fields[f.name] = f.type === 'array' ? [id] : id
      continue
    }
    const v = sampleValue(f)
    if (v !== undefined && (isRequired(f) || f.options?.consent || ['string', 'email', 'text', 'number', 'url', 'date'].includes(f.type))) fields[f.name] = v
  }
  return { fields, files }
}

interface TestSubmissionInput {
  /** Field values to send instead of the generated sample (merged over it). */
  fields?: Record<string, unknown>
}

/**
 * Send a test submission into `type` as the caller. Needs `content:write` on the dataset and write access to the type
 * (and the type must be readable, so the caller sees what they sent). Returns the stored id and the values sent.
 */
export async function sendTestSubmission(app: App, ctx: Ctx, type: string, input: TestSubmissionInput = {}) {
  if (!can(ctx.access, 'content:write', ctx.ds.name)) {
    throw new SepareError(403, 'forbidden', 'Sending a test submission needs content:write', { details: { required: 'content:write' }, hint: 'Ask a project admin for an editor role, or use a token with content:write' })
  }
  const t = formType(app, ctx.project.id, type) as TypeDef & { form: NonNullable<TypeDef['form']> }
  submissionType(app, ctx, t.name, true)
  const pub = app.content.publicView(ctx.ds, ctx.project.id)
  const sample = sampleSubmission(t, (types) => types.map((x) => pub.byType(x)[0]?._id).find((x): x is string => typeof x === 'string'))
  if (input.fields !== undefined && (typeof input.fields !== 'object' || input.fields === null || Array.isArray(input.fields))) {
    throw new SepareError(400, 'bad_request', 'fields must be an object of field values')
  }
  const fields: Record<string, unknown> = { ...sample.fields, ...(input.fields ?? {}), _formTitle: 'Test submission' }
  const files = sample.files.filter((f) => !(input.fields && f.field in input.fields))
  const r = await submitForm(app, ctx.project, ctx.ds, t.name, {
    fields, files, access: ctx.access, ip: null, userAgent: 'Separe test submission', origin: null, selfOrigin: app.config.publicUrl, test: true,
  })
  const { _formTitle: _t, ...sent } = fields
  return {
    ok: true, id: r.id, type: t.name, dataset: ctx.ds.name, sent: { ...sent, ...Object.fromEntries(files.map((f) => [f.field, f.file.name])) },
    notified: t.form.notify?.emails?.length ?? 0,
    studioUrl: projectUrl(app, ctx.project.id, ctx.ds.name, `submissions/${encodeURIComponent(t.name)}/${encodeURIComponent(r.id)}`), // TES-530: the dataset of the form
  }
}
