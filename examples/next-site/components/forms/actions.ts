'use server'
// One server action for every website form: it checks the values with the form's own rules (validateForm, the same as
// the server's) and submits them to Separe with a WRITE-ONLY token. SEPARE_FORMS_TOKEN (content:create, allowedTypes:
// the seven form types) lives in a server env var and never reaches the browser; it can create submissions and nothing
// else, it cannot read a single document, not even its own. Submissions land in the Studio's Submissions screen.
import { headers } from 'next/headers'
import { SepareClientError } from 'separe'
import { screenSize, validateForm } from 'separe/forms'
import { client } from '@/lib/separe'
import { FORMS, type FormName } from '@/lib/forms'

export interface FormState {
  status: 'idle' | 'sent' | 'error'
  /** A message for the whole form: `check` (see the fields), `tooMany` (rate limit) or `failed`; the form shows it in its language. */
  error?: 'check' | 'tooMany' | 'failed'
  /** Field name → message, from validateForm() or Separe's 422 details. */
  fieldErrors?: Record<string, string>
  /** What the visitor typed, so a round trip without JavaScript keeps their input (files excepted). */
  values?: Record<string, string | string[]>
}

const forms = client.withConfig({ token: process.env.SEPARE_FORMS_TOKEN, useCdn: false })

/** Inputs the page adds that are not fields: sent as options (`_page`, `_formTitle`) or used here (`_idem`). */
const META = ['_idem', '_page', '_formTitle', '_screen']

/** The page's `_screen` input when it is a valid size (a hand-made value is dropped rather than failing the form). */
const screenOf = (v: FormDataEntryValue | null): string | undefined => {
  try { return typeof v === 'string' && v ? screenSize(v) : undefined } catch { return undefined }
}

export async function submitForm(name: FormName, _prev: FormState, formData: FormData): Promise<FormState> {
  const definition = FORMS[name]
  // An empty file input still posts an empty file; drop it, so an optional upload stays optional.
  const data = new FormData()
  for (const [k, v] of formData.entries()) {
    if (k.startsWith('$ACTION') || META.includes(k) || (typeof v !== 'string' && v.size === 0)) continue
    data.append(k, v)
  }
  const values: FormState['values'] = {}
  for (const k of new Set(data.keys())) {
    const all = data.getAll(k).filter((v): v is string => typeof v === 'string')
    if (all.length) values[k] = all.length > 1 ? all : all[0]
  }
  // The same rules as the server and the browser: answer at once, without a request, when something is missing.
  const check = validateForm(definition, data)
  if (!check.valid) return { status: 'error', error: 'check', fieldErrors: check.fieldErrors, values }

  const h = await headers()
  // Per-visitor rate limits: forward the visitor's IP (Separe only trusts this from a token).
  const clientIp = h.get('x-forwarded-for')?.split(',')[0]?.trim() || h.get('x-real-ip') || undefined
  try {
    await forms.forms.submit(name, data, {
      page: String(formData.get('_page') ?? ''), formTitle: String(formData.get('_formTitle') ?? ''), clientIp,
      // The visitor's browser and screen size, for Separe's client details module (ignored while it is off).
      clientUserAgent: h.get('user-agent') ?? undefined, screen: screenOf(formData.get('_screen')),
      // A double submit (or a retry without JavaScript) re-posts the same key: Separe returns the first result.
      idempotencyKey: String(formData.get('_idem') ?? '') || undefined,
      tag: `forms.${name}`, // request tag: website.forms.<name> in Analytics
    })
    return { status: 'sent' }
  } catch (e) {
    if (e instanceof SepareClientError) {
      if (e.status === 429) return { status: 'error', error: 'tooMany', values }
      // 422 details have the shape of validateForm() errors: [{ path, code, message, field }].
      const details = Array.isArray(e.details) ? (e.details as { path?: string; message?: string }[]) : []
      const fieldErrors = Object.fromEntries(details.filter((d) => d.path).map((d) => [d.path!.split(/[.[]/)[0], d.message ?? 'Invalid value']))
      if (e.code === 'consent_required') fieldErrors.consent = 'consent'
      if (Object.keys(fieldErrors).length) return { status: 'error', error: 'check', fieldErrors, values }
    }
    console.error(`[forms] ${name}: the submission failed`, e)
    return { status: 'error', error: 'failed', values }
  }
}
