// separe/forms: website forms defined in code (0.15, WS-G). Zero dependencies; runs in browsers, Node and edge runtimes.
//
// One implementation shared by three places, so the rules cannot drift apart:
//   - the server (src/forms/spec.ts re-exports the field mapping; create_form and update_form use it),
//   - `defineForm()` in the frontend's schema file (`separe schema deploy` sends its output),
//   - `validateForm()` in the browser or a server action (the same codes and messages as the server's 422 details).
//
// A form is a private document type with `form: { enabled: true, ... }`. Its fields are written in the website's terms
// (a "spec": name, type, required, min, max, pattern, options, consent) and mapped to normal schema fields with
// validation rules, exactly as the Studio and agents' create_form do.

/** Field types a website form can have. */
export const SPEC_TYPES = ['string', 'text', 'email', 'phone', 'url', 'number', 'boolean', 'date', 'select', 'file', 'reference']
const FIELD_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const TYPE_NAME = /^[a-z][a-zA-Z0-9]{0,63}$/
/** A document type a reference field may point to (`to`). */
const REF_TYPE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
/**
 * TES-566: a `reference` field with `multiple: true` holds at most this many documents unless `max` says otherwise, and
 * never more than REFERENCE_MAX_LIMIT (submissions are anonymous; the same ceiling as a form's files).
 */
export const REFERENCE_MAX_DEFAULT = 10
export const REFERENCE_MAX_LIMIT = 20
/** Inputs a browser or server may send that are not fields. */
export const RESERVED_INPUTS = ['_page', '_formTitle', '_site', '_lang', '_captcha', '_screen', '_id', '_type']

/**
 * TES-700: the visitor's screen size as the `_screen` input: "<width>x<height>" in CSS pixels, each 1–16384. Kept by the
 * server's client details (when it records forms); the server refuses any other form with 422 invalid_screen.
 * `true` reads `window.screen` in a browser (undefined elsewhere); a string or { width, height } is checked here.
 */
export function screenSize(value) {
  if (value === undefined || value === null || value === false) return undefined
  if (value === true) {
    const s = typeof window !== 'undefined' ? window.screen : undefined
    return s && s.width > 0 && s.height > 0 ? screenSize({ width: s.width, height: s.height }) : undefined
  }
  const text = isObj(value) ? `${Math.round(Number(value.width))}x${Math.round(Number(value.height))}` : String(value)
  const m = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/.exec(text)
  if (!m || Number(m[1]) > 16384 || Number(m[2]) > 16384) throw new TypeError(`screen must be true, "<width>x<height>" or { width, height } with whole numbers from 1 to 16384, got ${JSON.stringify(value)}`)
  return text
}
/** Captcha widget tokens (never fields). */
export const CAPTCHA_INPUTS = ['cf-turnstile-response', 'h-captcha-response', 'g-recaptcha-response']
export const PHONE_REGEX = '^[+()0-9 ./-]{5,40}$'
/** Honeypot (spam trap) names, first free one wins: it must not be a real field. */
export const HONEYPOTS = ['website', 'homepage', 'url2', 'fax']
/**
 * Settings of a form that people run day to day (who is notified, which websites may post, how long submissions are
 * kept…). They are project settings, not schema: set them in the Studio (Submissions → form settings), with update_form or
 * PATCH /v1/projects/<project>/forms/<type>. defineForm refuses them.
 */
export const FORM_SETTING_KEYS = ['notify', 'origins', 'retentionDays', 'captcha', 'statuses', 'rateLimit', 'successRedirect', 'errorRedirect']

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const SPEC_KEYS = new Set(['name', 'type', 'title', 'required', 'min', 'max', 'pattern', 'options', 'consent', 'description', 'to', 'multiple'])

/**
 * TES-566: the document types of a reference field's `to`: one type name, a list of names, or Sanity's shape
 * ([{ type: 'listing' }]). Null when the value is none of these.
 */
export function referenceTargets(to) {
  const list = typeof to === 'string' ? [to] : Array.isArray(to) ? to : null
  if (!list) return null
  const out = list.map((x) => (typeof x === 'string' ? x : isObj(x) && typeof x.type === 'string' ? x.type : null))
  return out.some((x) => x === null) ? null : [...new Set(out)]
}
/** An array whose items are references only (a reference field with `multiple: true`). */
const isRefArray = (f) => f.type === 'array' && Array.isArray(f.of) && f.of.length > 0 && f.of.every((m) => isObj(m) && m.type === 'reference')

/** An HTML-style pattern matches the whole value. */
export const anchored = (p) => (p.startsWith('^') && p.endsWith('$') ? p : `^(?:${p})$`)
const humanize = (name) => name.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).trim()

/** Problems of one website field, with paths like `fields[2].pattern`. */
export function checkFieldSpec(f, p) {
  const issues = []
  if (!isObj(f)) return [{ path: p, message: 'Each field must be an object { name, type, … }' }]
  if (typeof f.name !== 'string' || !FIELD_NAME.test(f.name) || RESERVED_INPUTS.includes(f.name)) {
    issues.push({ path: `${p}.name`, message: `Field name ${JSON.stringify(f.name)} must match ^[a-zA-Z][a-zA-Z0-9_]{0,63}$ (the name attribute of the input; no "-" or leading "_")` })
  }
  if (!SPEC_TYPES.includes(f.type)) issues.push({ path: `${p}.type`, message: `type must be one of ${SPEC_TYPES.join(', ')}` })
  if (f.title !== undefined && (typeof f.title !== 'string' || f.title.length > 200)) issues.push({ path: `${p}.title`, message: 'title must be a string (at most 200 characters)' })
  for (const k of ['min', 'max']) {
    if (f[k] === undefined) continue
    if (f.type === 'reference') {
      if (!f.multiple) issues.push({ path: `${p}.${k}`, message: `${k} applies to a reference field with multiple: true (the number of documents)` })
      else if (!Number.isInteger(f[k]) || f[k] < 0 || f[k] > REFERENCE_MAX_LIMIT || (k === 'max' && f[k] < 1)) issues.push({ path: `${p}.${k}`, message: `${k} must be a whole number of documents from ${k === 'max' ? 1 : 0} to ${REFERENCE_MAX_LIMIT}` })
    } else if (typeof f[k] !== 'number' || !Number.isFinite(f[k]) || (f.type !== 'number' && (f[k] < 0 || !Number.isInteger(f[k])))) {
      issues.push({ path: `${p}.${k}`, message: f.type === 'number' ? `${k} must be a number` : `${k} must be a whole number of characters` })
    }
  }
  if (typeof f.min === 'number' && typeof f.max === 'number' && f.min > f.max) issues.push({ path: `${p}.min`, message: 'min must not be greater than max' })
  if (f.pattern !== undefined) {
    if (typeof f.pattern !== 'string' || f.pattern.length > 500) issues.push({ path: `${p}.pattern`, message: 'pattern must be a regular expression string (at most 500 characters)' })
    else { try { new RegExp(anchored(f.pattern)) } catch (e) { issues.push({ path: `${p}.pattern`, message: `Invalid pattern: ${e.message}` }) } }
    if (!['string', 'text', 'phone', 'email', 'url'].includes(f.type)) issues.push({ path: `${p}.pattern`, message: 'pattern only applies to text fields (string, text, phone, email, url)' })
  }
  if (f.type === 'select') {
    if (!Array.isArray(f.options) || !f.options.length || f.options.some((o) => typeof o !== 'string' || !o.trim() || o.length > 200)) {
      issues.push({ path: `${p}.options`, message: 'A select needs options: a non-empty list of strings (the values the form sends)' })
    }
  } else if (f.options !== undefined) issues.push({ path: `${p}.options`, message: 'options only applies to select fields' })
  if (f.type === 'reference') {
    const to = referenceTargets(f.to)
    if (!to || !to.length) issues.push({ path: `${p}.to`, message: 'A reference field needs "to": the document type it points to, or a list of types, e.g. "listing" or ["post", "event"]' })
    else if (to.length > 20 || to.some((t) => !REF_TYPE.test(t))) issues.push({ path: `${p}.to`, message: 'to must name up to 20 document types, e.g. "listing" or ["post", "event"]' })
    if (f.multiple !== undefined && typeof f.multiple !== 'boolean') issues.push({ path: `${p}.multiple`, message: 'multiple must be true or false' })
  } else {
    if (f.to !== undefined) issues.push({ path: `${p}.to`, message: 'to only applies to reference fields' })
    if (f.multiple !== undefined) issues.push({ path: `${p}.multiple`, message: 'multiple only applies to reference fields' })
  }
  if (f.consent !== undefined && typeof f.consent !== 'boolean') issues.push({ path: `${p}.consent`, message: 'consent must be true or false' })
  if (f.consent && f.type !== 'boolean') issues.push({ path: `${p}.consent`, message: 'consent is only valid on boolean (checkbox) fields' })
  if (f.required !== undefined && typeof f.required !== 'boolean') issues.push({ path: `${p}.required`, message: 'required must be true or false' })
  if (f.description !== undefined && typeof f.description !== 'string') issues.push({ path: `${p}.description`, message: 'description must be a string' })
  return issues
}

/** Problems of a field list (empty when usable): at least one field, at most 60, unique names, each field valid. */
export function checkFieldSpecs(fields, path = 'fields') {
  if (!Array.isArray(fields) || fields.length === 0) return [{ path, message: 'Give at least one field, e.g. [{ "name": "email", "type": "email", "required": true }]' }]
  const issues = []
  if (fields.length > 60) issues.push({ path, message: 'At most 60 fields' })
  const seen = new Set()
  fields.forEach((f, i) => {
    const p = `${path}[${i}]`
    const own = checkFieldSpec(f, p)
    issues.push(...own)
    if (isObj(f) && typeof f.name === 'string' && !own.some((x) => x.path === `${p}.name`)) {
      if (seen.has(f.name)) issues.push({ path: `${p}.name`, message: `Duplicate field "${f.name}"` })
      seen.add(f.name)
    }
  })
  return issues
}

/** The schema field for one website field. Validation mirrors the spec; messages name the field for readable errors. */
export function fieldFromSpec(s) {
  const title = s.title?.trim() || humanize(s.name)
  const rule = {}
  if (s.required || s.consent) rule.required = true
  if (s.min !== undefined) rule.min = s.min
  if (s.max !== undefined) rule.max = s.max
  if (s.pattern) { rule.regex = anchored(s.pattern); rule.regexName = `the format of ${title}` }
  const f = { name: s.name, type: 'string', title }
  if (s.description) f.description = s.description
  switch (s.type) {
    case 'string': case 'text': case 'email': case 'url': case 'number': case 'boolean': case 'date': case 'file': f.type = s.type; break
    case 'phone':
      f.type = 'string'
      f.options = { ...f.options, inputType: 'tel' }
      if (!s.pattern) { rule.regex = PHONE_REGEX; rule.regexName = 'a phone number (digits, spaces, + ( ) . / -)' }
      if (s.max === undefined) rule.max = 40
      break
    case 'select':
      f.type = 'string'
      f.options = { list: (s.options ?? []).map((o) => o.trim()) }
      break
    case 'reference': {
      // TES-566: a weak reference, so a submission never blocks deleting or unpublishing the document it names.
      const to = (referenceTargets(s.to) ?? []).map((type) => ({ type }))
      if (s.multiple) {
        f.type = 'array'
        f.of = [{ type: 'reference', to, weak: true }]
        rule.max = s.max ?? REFERENCE_MAX_DEFAULT
      } else {
        f.type = 'reference'
        f.to = to
        f.weak = true
        delete rule.min
        delete rule.max
      }
      break
    }
  }
  if (s.type === 'string' && s.max === undefined) rule.max = 500
  if (s.type === 'text' && s.max === undefined) rule.max = 10000
  if (s.consent) f.options = { consent: true, consentText: s.title?.trim() || 'I agree that my details are stored to answer my request.' }
  if (Object.keys(rule).length) f.validation = rule
  return f
}

const rulesOf = (f) => (f.validation == null ? [] : Array.isArray(f.validation) ? f.validation : [f.validation])
const plainRules = (f) => rulesOf(f).filter((r) => isObj(r) && !('expr' in r) && !('plugin' in r))
const listOf = (f) => (Array.isArray(f.options?.list) ? f.options.list.map((o) => (isObj(o) ? o.value : o)) : null)

/** The website field of a schema field (inverse of fieldFromSpec; best effort for hand-written types, null when not expressible). */
export function specFromField(f) {
  const r = plainRules(f)[0] ?? {}
  const list = listOf(f)
  let type
  const refs = isRefArray(f) && !list
  if (f.type === 'array' && !refs) return null // a multi-select (an array with a list) has no website shorthand
  if (refs || f.type === 'reference') type = 'reference'
  else if (list) type = 'select'
  else if (f.type === 'string' && (f.options?.inputType === 'tel' || r.regex === PHONE_REGEX)) type = 'phone'
  else if (f.type === 'image') type = 'file'
  else if (['string', 'text', 'email', 'url', 'number', 'boolean', 'date', 'file'].includes(f.type)) type = f.type
  else return null
  const s = { name: f.name, type, title: f.title ?? humanize(f.name) }
  if (type === 'reference') {
    const to = [...new Set((refs ? f.of : [f]).flatMap((m) => (Array.isArray(m.to) ? m.to : []).map((t) => t?.type)).filter((t) => typeof t === 'string'))]
    s.to = to.length === 1 ? to[0] : to
    if (refs) s.multiple = true
  }
  if (r.required || f.options?.consent) s.required = true
  if (typeof r.min === 'number' && (type !== 'reference' || refs)) s.min = r.min
  if (typeof r.max === 'number' && (type !== 'reference' || refs) && !(type === 'string' && r.max === 500) && !(type === 'text' && r.max === 10000) && !(type === 'phone' && r.max === 40)
    && !(refs && r.max === REFERENCE_MAX_DEFAULT)) s.max = r.max
  if (r.regex && r.regex !== PHONE_REGEX) s.pattern = r.regex.replace(/^\^\(\?:([\s\S]*)\)\$$/, '$1')
  if (list) s.options = list.map(String)
  if (f.options?.consent) { s.consent = true; s.title = String(f.options.consentText ?? s.title) }
  if (f.description) s.description = f.description
  return s
}

/** A preview that shows who sent a submission: a name-like title, an email-like subtitle. */
export function formPreview(fields) {
  const str = fields.filter((x) => ['string', 'email', 'text'].includes(x.type) && !x.options?.list && x.readOnly !== true && x.hidden !== true)
  const title = str.find((x) => /name/i.test(x.name)) ?? str.find((x) => x.type === 'email') ?? str[0]
  const subtitle = str.find((x) => x !== title && x.type === 'email') ?? str.find((x) => x !== title && x.type !== 'text') ?? str.find((x) => x !== title)
  return title ? { select: { title: title.name, ...(subtitle ? { subtitle: subtitle.name } : {}) } } : undefined
}

/** The fields a form accepts from the website: the `form.fields` allow-list, else every field that is not readOnly or hidden. */
export function formInputFields(type) {
  const allow = type.form?.fields
  return (type.fields ?? []).filter((f) => (allow ? allow.includes(f.name) : f.readOnly !== true && f.hidden !== true))
}

// ------------------------------------------------------------------------------------------------ defineForm

const FORM_TYPE_KEYS = new Set(['name', 'title', 'description', 'icon', 'fields', 'preview', 'siteScoped', 'i18n', 'groups', 'fieldsets', 'orderings', 'validation'])
const FORM_SCHEMA_KEYS = new Set(['enabled', 'honeypot', 'maxFileMb', 'accept', 'maxFiles', 'publishOnSubmit', 'requireToken', 'studioCreate'])

function fail(message) {
  throw new TypeError(`[separe/forms] ${message}`)
}

/**
 * A field of defineForm: website shorthand (`{ name, type: 'email', required: true }`, mapped with fieldFromSpec) or a
 * full schema field (anything with `validation`, or a type a website form does not have, e.g. an internal note).
 */
function formField(f, i, name) {
  if (!isObj(f)) fail(`defineForm(${name}): fields[${i}] must be an object`)
  const shorthand = SPEC_TYPES.includes(f.type) && f.validation === undefined && !(f.type === 'select' && isObj(f.options))
  if (!shorthand) {
    if (typeof f.name !== 'string' || typeof f.type !== 'string') fail(`defineForm(${name}): fields[${i}] needs a name and a type`)
    return f
  }
  const spec = {}
  const rest = {}
  for (const [k, v] of Object.entries(f)) (SPEC_KEYS.has(k) && !(k === 'options' && isObj(v)) ? spec : rest)[k] = v
  const issues = checkFieldSpec(spec, `fields[${i}]`)
  if (issues.length) fail(`defineForm(${name}): ${issues.map((x) => `${x.path}: ${x.message}`).join('; ')}`)
  const out = fieldFromSpec(spec)
  if (isObj(rest.options)) out.options = { ...rest.options, ...(out.options ?? {}) }
  delete rest.options
  return { ...rest, ...out }
}

/**
 * A website form as a private document type: sugar over defineType. Put it in `defineSchema({ types: [...] })` next to
 * the other types; `separe schema deploy` creates or updates it. Submissions POST to /p/<project>/v1/forms/<dataset>/<name>.
 */
export function defineForm(def) {
  if (!isObj(def)) fail('defineForm expects an object { name, fields, ... }')
  const name = def.name
  if (typeof name !== 'string' || !TYPE_NAME.test(name)) fail(`defineForm: name ${JSON.stringify(name)} must match ${TYPE_NAME} (camelCase, it becomes the type name and the endpoint)`)
  if (!Array.isArray(def.fields) || def.fields.length === 0) fail(`defineForm(${name}): fields must be a non-empty array`)
  if (def.fields.length > 60) fail(`defineForm(${name}): at most 60 fields`)
  for (const k of Object.keys(def)) {
    if (FORM_SETTING_KEYS.includes(k)) fail(`defineForm(${name}): "${k}" is a form setting, not code: set it in the Studio (Submissions → form settings) or with update_form / PATCH /v1/projects/<project>/forms/${name}`)
    if (!FORM_TYPE_KEYS.has(k) && !FORM_SCHEMA_KEYS.has(k)) fail(`defineForm(${name}): unknown key "${k}"`)
  }
  const fields = def.fields.map((f, i) => formField(f, i, name))
  const seen = new Set()
  for (const f of fields) {
    if (seen.has(f.name)) fail(`defineForm(${name}): duplicate field "${f.name}"`)
    seen.add(f.name)
  }
  const form = { enabled: def.enabled ?? true }
  for (const k of FORM_SCHEMA_KEYS) if (k !== 'enabled' && def[k] !== undefined) form[k] = def[k]
  if (form.honeypot === undefined) form.honeypot = HONEYPOTS.find((h) => !seen.has(h))
  const type = { name, type: 'document', title: def.title ?? humanize(name), icon: def.icon ?? 'inbox' }
  if (def.description !== undefined) type.description = def.description
  type.visibility = 'private'
  for (const k of ['siteScoped', 'i18n', 'groups', 'fieldsets', 'orderings', 'validation']) if (def[k] !== undefined) type[k] = def[k]
  const preview = def.preview ?? formPreview(fields)
  if (preview) type.preview = preview
  type.fields = fields
  type.form = form
  return type
}

// ------------------------------------------------------------------------------------------------ validateForm

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
/** "YYYY-MM-DD" names a day the calendar has (as the server checks: "2026-02-30" is invalid, not March 2). */
const realDay = (v) => {
  const [y, m, d] = v.split('-').map(Number)
  const days = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
  return days !== undefined && d >= 1 && d <= days
}
const NUMERIC = /^\s*-?\d+(?:\.\d+)?(?:e[-+]?\d+)?\s*$/i
const TRUE = ['on', 'true', '1', 'yes']
const FALSE = ['off', 'false', '0', 'no', '']
const MESSAGES = { required: 'Required', not_in_list: 'Value is not one of the allowed options', invalid_email: 'Invalid email address', invalid_url: 'Invalid URL', invalid_date: 'Invalid date', consent_required: 'Consent is required', integer: 'Must be an integer', unknown_field: 'This field is not part of the form', duplicate_reference: 'The same document is listed twice' }
const isFile = (f) => f.type === 'file' || f.type === 'image'
const isBlob = (v) => typeof Blob !== 'undefined' && v instanceof Blob

/** HTML forms send strings: the server turns them into the field's JSON type (the field type's `fromForm`). */
function coerce(f, v) {
  // Arrays (a multi-select, several references): repeated inputs send several values; one value is a list of one.
  if (f.type === 'array') return Array.isArray(v) ? v.filter((x) => x !== '' && x != null) : v === '' || v == null ? undefined : [v]
  if (Array.isArray(v)) v = v[v.length - 1]
  if (typeof v !== 'string') return v
  if (f.type === 'number') return v.trim() === '' ? undefined : Number.isFinite(Number(v)) ? Number(v) : v
  if (f.type === 'boolean') { const s = v.toLowerCase(); return TRUE.includes(s) ? true : FALSE.includes(s) ? false : v }
  return v === '' ? undefined : v
}

/** The server's normalizers for the form field types (trimmed emails and URLs, dates from datetimes). */
function normalize(f, v) {
  if (typeof v !== 'string') return v
  if (f.type === 'email') return v.trim().replace(/^mailto:/i, '')
  if (f.type === 'url') return v.trim()
  if (f.type === 'date' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return v.slice(0, 10)
  if (f.type === 'number' && NUMERIC.test(v)) return Number(v)
  return v
}

const mismatch = (expected, v) => ({ code: 'type_mismatch', message: `Expected ${expected}, got ${Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v}` })

/** Shape check of one value; returns an issue (and skips the constraints) or null. */
function shape(f, v) {
  switch (f.type) {
    case 'string': case 'text': {
      if (typeof v !== 'string') return mismatch('string', v)
      const list = listOf(f)
      return list && !list.includes(v) ? { code: 'not_in_list' } : null
    }
    case 'email': return typeof v === 'string' && EMAIL.test(v) ? null : { code: 'invalid_email' }
    case 'url': {
      if (typeof v !== 'string') return mismatch('string', v)
      if (f.options?.allowRelative && v.startsWith('/')) return null
      const schemes = f.options?.scheme ?? ['http', 'https', 'mailto', 'tel']
      try { if (schemes.includes(new URL(v).protocol.replace(/:$/, ''))) return null } catch { /* invalid below */ }
      return { code: 'invalid_url' }
    }
    case 'number': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return mismatch('number', v)
      const list = listOf(f)
      return list && !list.includes(v) ? { code: 'not_in_list' } : null
    }
    case 'boolean': return typeof v === 'boolean' ? null : mismatch('boolean', v)
    case 'date': {
      if (typeof v !== 'string' || !DATE_RE.test(v) || !realDay(v)) return { code: 'invalid_date' }
      if (typeof f.options?.min === 'string' && v < f.options.min) return { code: 'min', message: `Must be on or after ${f.options.min}`, soft: true }
      if (typeof f.options?.max === 'string' && v > f.options.max) return { code: 'max', message: `Must be on or before ${f.options.max}`, soft: true }
      return null
    }
    case 'reference': return refId(v) ? null : mismatch('a document id', v)
    case 'array': {
      if (!isRefArray(f)) return null
      if (!Array.isArray(v)) return mismatch('a list of document ids', v)
      const ids = v.map(refId)
      if (ids.some((x) => !x)) return mismatch('a list of document ids', v)
      return new Set(ids).size === ids.length ? null : { code: 'duplicate_reference', soft: true }
    }
    default: return null // files and other types: checked by the server
  }
}

/** TES-566: the id a reference input sends: the id itself, or { _ref } (whether the document exists is the server's check). */
const refId = (v) => (typeof v === 'string' && v.trim() ? v.trim() : isObj(v) && typeof v._ref === 'string' && v._ref ? v._ref : null)

/** min / max / regex / integer rules (the server's constraint pass), for a value whose shape is right. */
function constraints(f, v, add) {
  for (const r of plainRules(f)) {
    const msg = (m) => r.message ?? m
    const size = typeof v === 'string' ? v.length : Array.isArray(v) ? v.length : typeof v === 'number' ? v : null
    const unit = typeof v === 'string' ? ' characters' : Array.isArray(v) ? ' items' : ''
    const isDate = f.type === 'date' || f.type === 'datetime' || f.type === 'time'
    if (r.min !== undefined) {
      if (isDate && typeof v === 'string' && v < String(r.min)) add('min', msg(`Must be on or after ${r.min}`), r.level)
      else if (!isDate && size !== null && size < Number(r.min)) add('min', msg(`Must be at least ${r.min}${unit}`), r.level)
    }
    if (r.max !== undefined) {
      if (isDate && typeof v === 'string' && v > String(r.max)) add('max', msg(`Must be on or before ${r.max}`), r.level)
      else if (!isDate && size !== null && size > Number(r.max)) add('max', msg(`Must be at most ${r.max}${unit}`), r.level)
    }
    if (r.length !== undefined && size !== null && typeof v !== 'number' && size !== r.length) add('length', msg(`Must be exactly ${r.length}${unit}`), r.level)
    if (r.integer && typeof v === 'number' && !Number.isInteger(v)) add('integer', msg('Must be an integer'), r.level)
    if (r.regex && typeof v === 'string') {
      let ok = false
      try { ok = new RegExp(r.regex).test(v) } catch { ok = true }
      if (r.invert ? ok : !ok) add('regex', msg(r.regexName ? `Must match ${r.regexName}` : `Must match /${r.regex}/`), r.level)
    }
  }
}

/** Values from a plain object or a FormData (repeated names become arrays, like the server's parser). */
function entriesOf(values) {
  if (typeof FormData !== 'undefined' && values instanceof FormData) {
    const out = {}
    for (const [k, v] of values.entries()) {
      if (k.startsWith('$ACTION')) continue // Next.js server action internals
      out[k] = k in out ? [].concat(out[k], v) : v
    }
    return out
  }
  return isObj(values) ? values : {}
}

/**
 * Check a submission in the browser (or a server action) with the same rules as the server: required, consent,
 * email / URL / date shapes, select choices, min / max (length or value), pattern. `def` is a defineForm() result or
 * the type from the schema API. Errors carry the server's codes and messages (`path`, `code`, `message`, `field`);
 * the server stays the authority (it also checks files, captcha, rate limits and origins).
 */
export function validateForm(def, values = {}) {
  if (!isObj(def) || !Array.isArray(def.fields)) fail('validateForm(def, values): def must be a defineForm() result or a form type from the schema')
  const input = entriesOf(values)
  const fields = formInputFields(def)
  const errors = []
  const add = (f, code, message, level = 'error') => { if (level === 'error') errors.push({ path: f.name, code, message: message ?? MESSAGES[code] ?? code, field: f.title ?? f.name }) }
  const ignore = new Set([...RESERVED_INPUTS, ...CAPTCHA_INPUTS, ...(def.form?.honeypot ? [def.form.honeypot] : [])])
  const known = new Set(fields.map((f) => f.name))
  // Inputs starting with "_" are never fields (page metadata, idempotency keys a server action strips); not reported.
  for (const k of Object.keys(input)) {
    if (!ignore.has(k) && !known.has(k) && !k.startsWith('_')) errors.push({ path: k, code: 'unknown_field', message: MESSAGES.unknown_field, field: null })
  }
  const out = {}
  for (const f of fields) {
    let v = input[f.name]
    if (isFile(f)) {
      const present = isBlob(v) ? v.size > 0 : Array.isArray(v) ? v.some((x) => isBlob(x) && x.size > 0) : v != null && v !== ''
      if (present) out[f.name] = v
      else if (plainRules(f).some((r) => r.required === true && (r.level ?? 'error') === 'error')) add(f, 'required', plainRules(f).find((r) => r.required === true)?.message)
      continue
    }
    v = normalize(f, coerce(f, v))
    if (v !== undefined) out[f.name] = v
    if (f.type === 'boolean' && f.options?.consent) {
      if (v !== true) add(f, 'consent_required')
      continue
    }
    if (v == null || v === '' || (Array.isArray(v) && v.length === 0)) {
      for (const r of plainRules(f)) if (r.required === true) add(f, 'required', r.message, r.level)
      continue
    }
    const bad = shape(f, v)
    if (bad) { add(f, bad.code, bad.message); if (!bad.soft) continue }
    constraints(f, v, (code, message, level) => add(f, code, message, level))
  }
  const fieldErrors = {}
  for (const e of errors) if (!(e.path in fieldErrors)) fieldErrors[e.path] = e.message
  return { valid: errors.length === 0, errors, fieldErrors, values: out }
}
