// link: one value for every kind of link (internal page, external URL, email, phone, file, anchor).
import { defineFieldType, json, keyNames, setting, type AnyField, type FieldIssue } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkEnum, checkSettings, checkTargets, settingPath } from '../check.ts'
import { ANCHOR_RE, LINK_KINDS, isEmailAddress, isExternalHref, isPhoneNumber, linkFromString, type LinkKind } from '../shared/link.ts'

const linkKinds = (f: AnyField): LinkKind[] => {
  const k = setting<string[]>(f, 'kinds')
  return Array.isArray(k) && k.length ? (k.filter((x) => (LINK_KINDS as readonly string[]).includes(x)) as LinkKind[]) : [...LINK_KINDS]
}
const textMode = (f: AnyField) => (setting<string>(f, 'text') ?? 'optional') as 'optional' | 'required' | 'none'
const KEYS = new Set(['_type', '_key', 'kind', 'reference', 'href', 'text', 'newTab', 'anchor'])

function normalizeLink(v: unknown, f: AnyField): unknown {
  if (typeof v === 'string') {
    if (!v.trim()) return undefined
    const parsed = linkFromString(v)
    // A bare document id on a field that only links internally.
    const kinds = linkKinds(f)
    if (parsed.kind === 'external' && kinds.length === 1 && kinds[0] === 'internal' && /^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(v.trim())) {
      return normalizeLink({ kind: 'internal', reference: { _type: 'reference', _ref: v.trim() } }, f)
    }
    return { _type: 'link', ...parsed }
  }
  if (!isObj(v)) return v
  const o = v
  o._type = 'link'
  if (o.href === undefined && typeof o.url === 'string') { o.href = o.url; delete o.url }
  if (o.text === undefined && typeof o.title === 'string') { o.text = o.title; delete o.title }
  if (o.text === undefined && typeof o.label === 'string') { o.text = o.label; delete o.label }
  if (o.reference === undefined && (typeof o._ref === 'string' || typeof o.internal === 'string' || isObj(o.internal))) {
    const r = o._ref ?? o.internal
    o.reference = typeof r === 'string' ? { _type: 'reference', _ref: r } : r
    delete o._ref; delete o.internal
  }
  if (typeof o.reference === 'string') o.reference = { _type: 'reference', _ref: o.reference }
  if (isObj(o.reference)) {
    o.reference._type = 'reference'
    if (typeof o.reference._ref !== 'string' && typeof o.reference._id === 'string') { o.reference._ref = o.reference._id; delete o.reference._id }
    if (typeof o.reference._ref === 'string') o.reference._ref = o.reference._ref.replace(/^drafts\./, '')
    // TES-727: `weak: true` links never block deleting or unpublishing their target (a menu item that points at a page).
    if (setting(f, 'weak') === true) o.reference._weak = true
  }
  if (o.kind === undefined) {
    if (o.reference !== undefined) o.kind = typeof (o.reference as { _ref?: unknown })._ref === 'string' && /^(?:private-)?file-/.test(String((o.reference as { _ref?: unknown })._ref)) ? 'file' : 'internal'
    else if (typeof o.href === 'string') Object.assign(o, { ...linkFromString(o.href), ...(o.text !== undefined ? { text: o.text } : {}) })
    else if (typeof o.anchor === 'string') o.kind = 'anchor'
  }
  if (typeof o.anchor === 'string') o.anchor = o.anchor.replace(/^#/, '')
  if (o.kind === 'email' && typeof o.href === 'string') o.href = o.href.replace(/^mailto:/i, '').trim()
  if (o.kind === 'phone' && typeof o.href === 'string') o.href = o.href.replace(/^tel:/i, '').trim()
  if (o.newTab === 'true' || o.newTab === 1) o.newTab = true
  return o
}

export const linkType = defineFieldType({
  name: 'link', title: 'Link', category: 'relational',
  description: 'A link { _type: "link", kind, reference?, href?, text?, newTab?, anchor? }. kind: internal (reference to a document), external (URL or /path), email, phone, file (file asset), anchor. Read it with separe::href(link, $lang).',
  checkDef(f, ctx) {
    const out = [...checkSettings(f, ctx.path, { kinds: 'string[]', weak: 'boolean' }), ...checkEnum(f, ctx.path, 'text', ['optional', 'required', 'none'])]
    const kinds = setting<string[]>(f, 'kinds')
    if (Array.isArray(kinds)) kinds.forEach((k, i) => { if (!(LINK_KINDS as readonly string[]).includes(k)) out.push({ path: `${settingPath(f, 'kinds', ctx.path)}[${i}]`, message: `Unknown link kind "${k}" (${LINK_KINDS.join(', ')})` }) })
    if (linkKinds(f).includes('internal')) out.push(...checkTargets(setting(f, 'to'), settingPath(f, 'to', ctx.path), ctx.documentTypes, false))
    return out
  },
  isEmpty: (v) => isObj(v) && v.kind === undefined && v.href === undefined && v.reference === undefined && v.anchor === undefined,
  validate(value, f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"link","kind":"external","href":"https://…"}', value)]
    const kinds = linkKinds(f)
    const kind = value.kind as LinkKind
    if (!(LINK_KINDS as readonly string[]).includes(kind)) return [{ code: 'invalid_link', level: 'error', at: 'kind', received: value.kind, stop: true, message: `kind must be one of: ${kinds.join(', ')}` }]
    if (!kinds.includes(kind)) return [{ code: 'link_kind_not_allowed', level: 'error', at: 'kind', received: kind, stop: true, message: `This field does not allow ${kind} links`, hint: `Allowed kinds: ${kinds.join(', ')}` }]
    const out: FieldIssue[] = []
    const href = typeof value.href === 'string' ? value.href.trim() : undefined
    const bad = (at: string, message: string, received?: unknown) => out.push({ code: 'invalid_link', level: 'error', at, message, received })
    switch (kind) {
      case 'internal': {
        const to = setting<{ type: string }[]>(f, 'to')
        if (value.reference === undefined) bad('reference', 'Internal links need "reference": {"_type":"reference","_ref":"<document id>"}')
        else ctx.reference({ type: 'reference', to: to ?? [] }, value.reference, 'reference')
        break
      }
      case 'external':
        if (!href || !isExternalHref(href)) bad('href', 'External links need "href": an http(s) URL or a path starting with "/"', value.href)
        break
      case 'email':
        if (!href || !isEmailAddress(href)) bad('href', 'Email links need "href": an email address', value.href)
        break
      case 'phone':
        if (!href || !isPhoneNumber(href)) bad('href', 'Phone links need "href": a phone number such as "+421 900 123 456"', value.href)
        break
      case 'file': {
        const ref = isObj(value.reference) ? value.reference._ref : undefined
        if (typeof ref !== 'string') bad('reference', 'File links need "reference": {"_type":"reference","_ref":"file-…"} (upload the file first)')
        else ctx.asset('file', ref, undefined, 'reference')
        break
      }
      case 'anchor':
        if (typeof value.anchor !== 'string' || !ANCHOR_RE.test(value.anchor)) bad('anchor', 'Anchor links need "anchor": an element id such as "contact"', value.anchor)
        break
    }
    if (value.anchor !== undefined && kind !== 'anchor' && (typeof value.anchor !== 'string' || !ANCHOR_RE.test(value.anchor))) bad('anchor', 'anchor must be an element id such as "contact"', value.anchor)
    const mode = textMode(f)
    if (value.text !== undefined && typeof value.text !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: 'text', message: 'text must be a string' })
    else if (mode === 'required' && !(typeof value.text === 'string' && value.text.trim())) out.push({ code: 'required', level: 'error', at: 'text', message: 'Link text is required' })
    else if (mode === 'none' && value.text) out.push({ code: 'unknown_field', level: 'warning', at: 'text', message: 'This link has no text; it is ignored' })
    if (value.newTab !== undefined && typeof value.newTab !== 'boolean') out.push({ code: 'type_mismatch', level: 'error', at: 'newTab', message: 'newTab must be true or false' })
    for (const k of Object.keys(value)) if (!KEYS.has(k)) out.push({ code: 'unknown_field', level: 'warning', at: k, expected: keyNames(KEYS) })
    return out
  },
  normalize: (v, f) => normalizeLink(v, f),
  fromForm: (s, f) => (s === '' ? undefined : normalizeLink(s, f)),
  tsType: () => 'SepareLink',
  agentHint(f) {
    const kinds = linkKinds(f)
    const ex = kinds.includes('external') ? '"https://example.com" or {"kind":"external","href":"https://example.com","text":"Example"}'
      : kinds.includes('internal') ? '{"kind":"internal","reference":"<document id>","text":"Read more"}' : json({ kind: kinds[0] })
    return `a link object {kind: ${kinds.join('|')}, reference?, href?, text?, newTab?, anchor?}; plain strings work ("https://…", "/about", "mailto:…", "tel:…", "#id"). e.g. ${ex}`
  },
  describe: (f) => `link(${linkKinds(f).join('|')})`,
  translatable: (f) => textMode(f) !== 'none',
  groq: 'Resolve the URL with separe::href(link, $lang): internal links become the target page URL (from the routing settings), files their asset URL, emails mailto:, phones tel:.',
  optionsSchema: {
    type: 'object',
    properties: {
      kinds: { type: 'array', items: { type: 'string', enum: [...LINK_KINDS] }, title: 'Allowed kinds', default: [...LINK_KINDS] },
      text: { type: 'string', enum: ['optional', 'required', 'none'], default: 'optional', title: 'Link text' },
    },
  },
  fieldKeys: {
    to: { type: 'array', items: { type: 'object', properties: { type: { type: 'string' } }, required: ['type'] }, description: 'Document types internal links may point to (default: all)' },
    weak: { type: 'boolean', description: 'Internal and file links store a weak reference: the target can be unpublished or deleted, and the link reports reference_missing as a warning' },
  },
})
