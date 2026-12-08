// WS-C (0.12): derive form fields from pasted HTML `<form>` markup (or JSX that renders it): input types, required,
// minlength / maxlength, min / max, pattern, select and radio options, consent checkboxes and labels. No dependencies:
// a tag scanner, not an HTML parser, good for the markup forms are written in. Anything it skips is reported.
import type { FormFieldSpec } from './create.ts'
import { asciiLower, isJsSpace, isWord, replaceDelimited } from '../lib/scan.ts'

interface HtmlFormResult {
  fields: FormFieldSpec[]
  /** Inputs that were skipped or renamed, in plain language (e.g. a `first-name` input renamed to `firstName`). */
  notes: string[]
  /** The form's action attribute, when there is one. */
  action: string | null
}

const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'password'])
const CAPTCHA = new Set(['cf-turnstile-response', 'g-recaptcha-response', 'h-captcha-response'])
const TAG_NAMES = ['input', 'select', 'textarea', 'option', 'label', 'form']
const FIELD_TAGS = ['input', 'select', 'textarea']

// 0.94.1 (TES-599): the tags are found by a scanner, not by regexes such as
// /<(\/?)(input|…)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi, which rescan to the end of the input from every unclosed tag
// (seconds of CPU for 200 KB of "<label a=\""). The scanner finds the same tags in one pass.
interface ScannedTag { index: number; end: number; closing: boolean; name: string; attrs: string }

class TagScanner {
  readonly src: string
  readonly lower: string
  /** Where the tag whose attributes continue at an index ends (its `>`), -1 for none, -2 not known yet. */
  #ends: Int32Array

  constructor(src: string) {
    this.src = src
    this.lower = asciiLower(src)
    this.#ends = new Int32Array(src.length + 1).fill(-2)
  }

  /** The `>` that ends a tag whose attributes start at `p` (a quoted value may contain `>`), or -1 when it is not closed. */
  end(p: number): number {
    const src = this.src, ends = this.#ends, n = src.length
    const walked: number[] = []
    let r = -1
    while (p < n) {
      if (ends[p] !== -2) { r = ends[p]; break }
      walked.push(p)
      const c = src.charCodeAt(p)
      if (c === 62) { r = p; break }
      if (c === 34 || c === 39) {
        const q = src.indexOf(src[p], p + 1)
        if (q < 0) break
        p = q + 1
        continue
      }
      p++
    }
    for (const w of walked) ends[w] = r // every later tag that reaches one of these positions ends the same way
    return r
  }

  /** The tags `<name …>` (and `</name …>` with `closing`) of `names`, in order. */
  *tags(names: string[], closing: boolean): Generator<ScannedTag> {
    const lower = this.lower
    let i = 0
    for (;;) {
      const lt = lower.indexOf('<', i)
      if (lt < 0) return
      let k = lt + 1
      const isClosing = closing && lower.charCodeAt(k) === 47
      if (isClosing) k++
      const name = names.find((x) => lower.startsWith(x, k) && !isWord(lower.charCodeAt(k + x.length)))
      const gt = name ? this.end(k + name.length) : -1
      if (name && gt >= 0) {
        yield { index: lt, end: gt + 1, closing: isClosing, name, attrs: this.src.slice(k + name.length, gt) }
        i = gt + 1
      } else i = lt + 1
    }
  }

  /** `<label …>…</label>` elements: their attributes and content. */
  *labels(): Generator<{ attrs: string; inner: string }> {
    const lower = this.lower
    const lastClose = lower.lastIndexOf('</label>')
    let i = 0
    for (;;) {
      let at = lower.indexOf('<label', i)
      while (at >= 0 && isWord(lower.charCodeAt(at + 6))) at = lower.indexOf('<label', at + 1)
      if (at < 0) return
      const gt = this.end(at + 6)
      if (gt >= 0 && gt < lastClose) {
        const c = lower.indexOf('</label>', gt + 1)
        yield { attrs: this.src.slice(at + 6, gt), inner: this.src.slice(gt + 1, c) }
        i = c + 8
      } else i = at + 1
    }
  }
}

/**
 * Attributes as /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|\{["'`]([^"'`]*)["'`]\}|\{([^}]*)\}|([^\s"'>]+)))?/g
 * reads them (HTML and JSX values), in one pass.
 */
function attrs(src: string): Record<string, string> {
  const out: Record<string, string> = {}
  const n = src.length
  const code = (i: number) => src.charCodeAt(i)
  const isName = (c: number) => !Number.isNaN(c) && !isJsSpace(c) && c !== 61 && c !== 47 && c !== 62
  const last: Record<string, number> = { '"': src.lastIndexOf('"'), "'": src.lastIndexOf("'"), '}': src.lastIndexOf('}') }
  let i = 0
  while (i < n) {
    if (!isName(code(i))) { i++; continue }
    let j = i
    while (isName(code(j))) j++
    const key = src.slice(i, j).toLowerCase()
    let value: string | undefined, end = j
    let k = j
    while (isJsSpace(code(k))) k++
    if (code(k) === 61) {
      k++
      while (isJsSpace(code(k))) k++
      const c = src[k]
      if ((c === '"' || c === "'") && last[c] > k) { const e = src.indexOf(c, k + 1); value = src.slice(k + 1, e); end = e + 1 }
      else if (c === '{') {
        if (src[k + 1] === '"' || src[k + 1] === "'" || src[k + 1] === '`') {
          let r = k + 2
          while (r < n && src[r] !== '"' && src[r] !== "'" && src[r] !== '`') r++
          if (r < n && src[r + 1] === '}') { value = src.slice(k + 2, r); end = r + 2 }
        }
        if (value === undefined && last['}'] > k) { const e = src.indexOf('}', k + 1); value = src.slice(k + 1, e); end = e + 1 }
      }
      if (value === undefined && k < n && c !== '"' && c !== "'" && c !== '>' && !isJsSpace(code(k))) {
        let r = k
        while (r < n && src[r] !== '"' && src[r] !== "'" && src[r] !== '>' && !isJsSpace(code(r))) r++
        value = src.slice(k, r); end = r
      }
    }
    out[key === 'classname' ? 'class' : key === 'htmlfor' ? 'for' : key] = value ?? ''
    i = end
  }
  return out
}
const text = (html: string) => replaceDelimited(replaceDelimited(html, ' '), ' ', '{', '}').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
const truthy = (a: Record<string, string>, k: string) => k in a && a[k] !== 'false' && a[k] !== '{false}'
const int = (v: string | undefined) => (v !== undefined && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : undefined)
const camel = (n: string) => n.replace(/[^a-zA-Z0-9_]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : '')).replace(/^[^a-zA-Z]+/, '')

/** Fields of the first `<form>` in `html` (or of all inputs when there is no form tag). */
export function fieldsFromHtml(html: string): HtmlFormResult {
  const src = String(html ?? '').slice(0, 200_000)
  const notes: string[] = []
  // Labels: <label for="x">Text</label>, and labels wrapping their input.
  const labelFor = new Map<string, string>()
  const labelOfName = new Map<string, string>()
  const scanner = new TagScanner(src)
  for (const label of scanner.labels()) {
    const a = attrs(label.attrs)
    const t = text(label.inner)
    if (!t) continue
    if (a.for) labelFor.set(a.for, t)
    for (const inner of new TagScanner(label.inner).tags(FIELD_TAGS, false)) {
      const ia = attrs(inner.attrs)
      if (ia.name) labelOfName.set(ia.name, t)
    }
  }
  const fields: FormFieldSpec[] = []
  const byName = new Map<string, FormFieldSpec>()
  let action: string | null = null
  let formDepth = 0
  let sawForm = false
  let select: { spec: FormFieldSpec; open: boolean } | null = null
  const add = (rawName: string, spec: Omit<FormFieldSpec, 'name'>, a: Record<string, string>, ownLabel = true) => {
    if (!rawName || rawName.startsWith('_') || rawName.startsWith('$') || CAPTCHA.has(rawName)) return null
    if (a.tabindex === '-1' || a['aria-hidden'] === 'true' || /left:\s*-\d{3,}/.test(a.style ?? '')) {
      notes.push(`Skipped "${rawName}": it looks like a spam trap (hidden from people); Separe adds its own.`)
      return null
    }
    let name = rawName.replace(/\[\]$/, '')
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name)) {
      const fixed = camel(name).slice(0, 64)
      if (!fixed) { notes.push(`Skipped "${rawName}": not a usable field name.`); return null }
      notes.push(`Renamed "${rawName}" to "${fixed}": change the input's name attribute to "${fixed}" so submissions match.`)
      name = fixed
    }
    if (byName.has(name)) return byName.get(name)!
    // A radio's label names one choice, not the field.
    const title = ownLabel ? labelFor.get(a.id ?? '') ?? labelOfName.get(rawName) ?? a['aria-label'] ?? a.placeholder ?? undefined : undefined
    const s: FormFieldSpec = { name, ...spec, ...(title ? { title: title.slice(0, 200) } : {}) }
    byName.set(name, s)
    fields.push(s)
    return s
  }
  for (const m of scanner.tags(TAG_NAMES, true)) {
    const closing = m.closing
    const tag = m.name
    const a = attrs(m.attrs)
    if (tag === 'form') {
      if (closing) { formDepth--; if (sawForm && formDepth <= 0) break; continue }
      if (sawForm) continue
      sawForm = true; formDepth++
      action = a.action ?? null
      continue
    }
    if (select?.open && tag === 'option' && !closing) {
      const end = src.indexOf('<', m.end)
      const label = text(src.slice(m.end, end < 0 ? undefined : end))
      const value = a.value ?? label
      if (value && !('disabled' in a && !a.value)) (select.spec.options ??= []).push(value)
      continue
    }
    if (tag === 'select') {
      if (closing) { if (select) select.open = false; continue }
      const s = add(a.name ?? '', { type: 'select', ...(truthy(a, 'required') ? { required: true } : {}) }, a)
      select = s ? { spec: s, open: true } : null
      if (s) s.options = []
      continue
    }
    if (closing) continue
    if (tag === 'textarea') {
      add(a.name ?? '', { type: 'text', ...rulesOf(a) }, a)
      continue
    }
    if (tag !== 'input') continue
    const type = (a.type ?? 'text').toLowerCase()
    if (SKIP_TYPES.has(type)) {
      if (type === 'password' && a.name) notes.push(`Skipped "${a.name}": never collect passwords through a form.`)
      // TES-566: a hidden input often carries the id of the document the page shows (the listing of a viewing request).
      if (type === 'hidden' && a.name && !a.name.startsWith('_') && !a.name.startsWith('$') && !CAPTCHA.has(a.name)) notes.push(`Skipped the hidden input "${a.name}": if it holds the id of a document the page shows (a listing, an event), add it as a reference field: { "name": "${a.name}", "type": "reference", "to": "<document type>" }.`)
      continue
    }
    if (type === 'checkbox') {
      const req = truthy(a, 'required')
      add(a.name ?? '', { type: 'boolean', ...(req ? { required: true, consent: true } : {}) }, a)
      continue
    }
    if (type === 'radio') {
      const s = add(a.name ?? '', { type: 'select', options: [], ...(truthy(a, 'required') ? { required: true } : {}) }, a, false)
      if (s && a.value && !s.options!.includes(a.value)) s.options!.push(a.value)
      if (s && truthy(a, 'required')) s.required = true
      continue
    }
    const map: Record<string, FormFieldSpec['type']> = { email: 'email', tel: 'phone', url: 'url', number: 'number', range: 'number', date: 'date', file: 'file' }
    const t: FormFieldSpec['type'] = map[type] ?? 'string'
    if (!map[type] && !['text', 'search'].includes(type)) notes.push(`"${a.name ?? '?'}" is an input of type "${type}"; it is stored as text.`)
    add(a.name ?? '', { type: t, ...rulesOf(a, t === 'number') }, a)
  }
  // Selects without options are not usable; keep them as text.
  for (const f of fields) {
    if (f.type === 'select') {
      f.options = [...new Set((f.options ?? []).filter((o) => o.trim()))]
      if (!f.options.length) { f.type = 'string'; delete f.options; notes.push(`"${f.name}" has no options; stored as text.`) }
    }
    if (f.type === 'boolean' && f.consent && !f.title) f.title = 'I agree that my details are stored to answer my request.'
  }
  if (!fields.length) notes.push('No form fields found: paste the <form> markup (inputs need a name attribute).')
  return { fields, notes, action }
}

function rulesOf(a: Record<string, string>, numeric = false): Partial<FormFieldSpec> {
  const r: Partial<FormFieldSpec> = {}
  if (truthy(a, 'required')) r.required = true
  const min = numeric ? int(a.min) : int(a.minlength)
  const max = numeric ? int(a.max) : int(a.maxlength)
  if (min !== undefined) r.min = min
  if (max !== undefined) r.max = max
  if (a.pattern && !numeric) r.pattern = a.pattern
  return r
}
