'use client'
// Every website form, rendered from its definition in lib/forms.ts (defineForm): the inputs, labels, limits and help
// texts come from the schema fields, so a field added there shows up here and in the Studio's Submissions screen at once.
// Progressive enhancement: a plain <form> posting to a server action (actions.ts). Without JavaScript the browser posts
// it and Next renders the returned state; with JavaScript validateForm() checks it first (the server's rules and codes).
import { useActionState, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { validateForm, screenSize } from 'separe/forms'
import { FORMS, type FormName } from '@/lib/forms'
import { submitForm, type FormState } from './actions'

/** The UI texts the form needs, in the page language (lib/copy.ts). */
export interface FormCopy { send: string; sending: string; sent: string; check: string; tooMany: string; failed: string; optional: string; choose: string; consent: string }

/** A schema field as defineForm() writes it (the subset this renderer reads). */
interface Field {
  name: string; type: string; title?: string; description?: string; readOnly?: boolean; hidden?: boolean; of?: { type: string }[]
  options?: { list?: (string | { value: string; title?: string })[]; inputType?: string; consent?: boolean; consentText?: string }
  validation?: Rule | Rule[]
}
interface Rule { required?: boolean; min?: number; max?: number }
const ruleOf = (f: Field): Rule => (Array.isArray(f.validation) ? f.validation[0] : f.validation) ?? {}
const listOf = (f: Field) => (f.options?.list ?? []).map((o) => (typeof o === 'string' ? { value: o, title: o } : { value: o.value, title: o.title ?? o.value }))

interface Props {
  form: FormName
  /** The heading above the form; stored with each submission as `_formTitle` (the Submissions screen shows it). */
  title: string
  /** The page the form is on (`_page`); default: the current path. */
  page?: string
  site: string
  copy: FormCopy
  /** Labels in the page language by field name; the definition's titles are the fallback. */
  labels?: Record<string, string>
  /**
   * The documents a reference field names, by field name: the page fills them in (the event page sends its own id).
   * They are hidden inputs, one per id; Separe accepts only published documents of the field's types.
   */
  refs?: Record<string, string | string[]>
}

/** A reference field (one document) or a reference field with `multiple` (an array of references). */
const isRef = (f: Field) => f.type === 'reference' || (f.type === 'array' && !!f.of?.length && f.of.every((m) => m.type === 'reference'))

export function Form({ form, title, page, site, copy, labels = {}, refs = {} }: Props) {
  const definition = FORMS[form]
  const [state, action, pending] = useActionState<FormState, FormData>(submitForm.bind(null, form), { status: 'idle' })
  const [local, setLocal] = useState<Record<string, string> | null>(null)
  const idem = useRef('')
  const pathname = usePathname()
  const id = `form-${form}`
  if (state.status === 'sent') return <section className="form-block" aria-labelledby={id}><h2 id={id}>{title}</h2><p role="status" className="form-sent">{copy.sent}</p></section>

  const errors = local ?? (state.status === 'error' ? state.fieldErrors ?? {} : {})
  const error = (f: Field) => errors[f.name] && (f.options?.consent ? copy.consent : errors[f.name])
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    // One idempotency key per form on this page view: a double click or a retry creates one submission.
    idem.current ||= crypto.randomUUID()
    const idemInput = e.currentTarget.elements.namedItem('_idem') as HTMLInputElement
    idemInput.value = idem.current
    // The visitor's screen size (`_screen`), kept by Separe's client details module when it is on (screenSize checks it).
    const screenInput = e.currentTarget.elements.namedItem('_screen') as HTMLInputElement
    screenInput.value = screenSize(true) ?? ''
    const data = new FormData(e.currentTarget)
    for (const [k, v] of [...data.entries()]) if (typeof v !== 'string' && v.size === 0) data.delete(k) // an empty file input
    const r = validateForm(definition, data)
    setLocal(r.valid ? null : r.fieldErrors)
    if (!r.valid) {
      e.preventDefault()
      e.currentTarget.querySelector<HTMLElement>(`[name="${r.errors[0]?.path}"]`)?.focus()
    }
  }
  const all = (definition.fields as readonly Field[]).filter((f) => !f.readOnly && !f.hidden)
  const fields = all.filter((f) => !isRef(f))
  const linked = all.filter(isRef).flatMap((f) => [refs[f.name] ?? []].flat().map((id) => ({ name: f.name, id })))
  const message = local ? copy.check : state.status === 'error' ? copy[state.error ?? 'failed'] : null

  return (
    <section className="form-block" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <form action={action} onSubmit={onSubmit} noValidate className="form">
        {message && <p role="alert" className="form-error">{message}</p>}
        <input type="hidden" name="_page" value={page ?? pathname} />
        <input type="hidden" name="_formTitle" value={title} />
        <input type="hidden" name="_idem" defaultValue="" />
        <input type="hidden" name="_screen" defaultValue="" />
        {/* Site-scoped forms store the site they were on (_sites). */}
        <input type="hidden" name="_site" value={site} />
        {/* The documents this form is about (the event of the page): hidden inputs, one per id. */}
        {linked.map((r) => <input key={`${r.name}-${r.id}`} type="hidden" name={r.name} value={r.id} />)}
        {/* Honeypot: invisible to people, tempting to bots. Separe silently drops submissions that fill it. */}
        <div aria-hidden="true" className="hp"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
        {fields.map((f) => (
          <FieldInput key={f.name} field={f} label={labels[f.name] ?? f.title ?? f.name} error={error(f) || undefined} copy={copy} form={form}
            value={state.values?.[f.name]} accept={definition.form.accept} />
        ))}
        <button type="submit" className="btn btn--primary btn--lg" disabled={pending}>{pending ? copy.sending : copy.send}</button>
      </form>
    </section>
  )
}

const AUTOCOMPLETE: Record<string, string> = { name: 'name', email: 'email', phone: 'tel', company: 'organization' }

function FieldInput({ field: f, label, error, copy, form, value, accept }: { field: Field; label: string; error?: string; copy: FormCopy; form: string; value?: string | string[]; accept?: string }) {
  const id = `${form}-${f.name}`
  const rule = ruleOf(f)
  const required = !!rule.required
  const describedBy = [error && `${id}-error`, f.description && `${id}-hint`].filter(Boolean).join(' ') || undefined
  const common = { id, name: f.name, required, 'aria-invalid': !!error || undefined, 'aria-describedby': describedBy }
  const text = typeof value === 'string' ? value : undefined
  const hint = f.description && <small id={`${id}-hint`} className="hint">{f.description}</small>
  const err = error && <small id={`${id}-error`} className="field-error">{error}</small>

  // A consent checkbox: its text is the label, and Separe stores that text with the submission.
  if (f.type === 'boolean') {
    return (
      <div className="field field-check">
        <input type="checkbox" {...common} value="on" defaultChecked={value === 'on'} />
        <label htmlFor={id}>{f.options?.consentText ?? label}</label>
        {err}
      </div>
    )
  }
  // A multi-select (an array of strings with a list): one checkbox per option, all with the field's name.
  if (f.type === 'array') {
    const picked = Array.isArray(value) ? value : value ? [value] : []
    return (
      <fieldset className="field" aria-describedby={describedBy} aria-invalid={!!error || undefined}>
        <legend>{label}{!required && <span className="optional"> ({copy.optional})</span>}</legend>
        <div className="choices">
          {listOf(f).map((o) => (
            <label key={o.value} className="choice"><input type="checkbox" name={f.name} value={o.value} defaultChecked={picked.includes(o.value)} /> {o.title}</label>
          ))}
        </div>
        {hint}{err}
      </fieldset>
    )
  }
  const list = listOf(f)
  let input: React.ReactNode
  if (list.length) {
    input = (
      <select {...common} defaultValue={text ?? ''}>
        <option value="" disabled={required}>{copy.choose}</option>
        {list.map((o) => <option key={o.value} value={o.value}>{o.title}</option>)}
      </select>
    )
  } else if (f.type === 'text') {
    input = <textarea {...common} rows={5} maxLength={rule.max} defaultValue={text} />
  } else if (f.type === 'file') {
    input = <input type="file" {...common} accept={accept} />
  } else {
    const type = f.options?.inputType ?? ({ email: 'email', url: 'url', number: 'number', date: 'date' } as Record<string, string>)[f.type] ?? 'text'
    const limits = f.type === 'number' ? { min: rule.min, max: rule.max } : { maxLength: rule.max }
    input = <input type={type} {...common} {...limits} defaultValue={text} autoComplete={AUTOCOMPLETE[f.name]} />
  }
  return (
    <div className="field">
      <label htmlFor={id}>{label}{!required && <span className="optional"> ({copy.optional})</span>}</label>
      {input}
      {hint}{err}
    </div>
  )
}
