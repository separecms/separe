// Values a card shows from the document's own fields (the Field block, {{field.<name>}}) and its authors. A card is
// public, so only what anyone may see is read into it, whoever asks for the preview: no private field, no field its
// condition hides on this document, no title of a private document.
import { mappingOf } from './config.js'
import { dateOf, textOf } from './text.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const refOf = (v) => (isObj(v) && typeof v._ref === 'string' ? v._ref : null)
const ONE = new Set(['string', 'text', 'number', 'range', 'date', 'datetime', 'time', 'country', 'reference'])
const IN_LIST = new Set(['string', 'number', 'reference'])
const MAX_LIST = 3

/** Can a card show this field as one line of text? */
const drawable = (f) => ONE.has(f?.type) || (f?.type === 'array' && Array.isArray(f.of) && f.of.length > 0 && f.of.every((m) => IN_LIST.has(m?.type)))

/** A field without a title is called as the editor calls it: "startDate" is "Start Date". */
const humanize = (s) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())

/** The fields of a type a Field block can show: `[{ name, title, type }]`. */
export const cardFields = (ctx, type) => (ctx.schema?.publicFields?.(type) ?? []).filter(drawable).map((f) => ({ name: f.name, title: f.title ?? humanize(f.name), type: f.type }))

/** The names of public documents, by id: the field the type's title comes from, when anyone may see it. */
function namesOf(ctx, ids, { lang, fallback, perspective }) {
  const list = [...new Set(ids)]
  const docs = list.length ? ctx.content.query('*[_id in $ids]', { ids: list }, perspective) ?? [] : []
  const out = new Map()
  for (const d of docs) {
    if (!ctx.schema?.isPublic?.(d)) continue
    const open = new Set((ctx.schema.publicFields(d._type, d) ?? []).map((f) => f.name))
    const own = mappingOf(ctx.schema.type(d._type)).title?.expr
    const name = [own, 'name', 'title'].filter((k) => open.has(k)).map((k) => textOf(d[k], lang, fallback)).find(Boolean)
    if (name) out.set(String(d._id).replace(/^drafts\./, ''), name)
  }
  return out
}

const locale = (fn) => { try { return fn() } catch { return '' } }
const optionTitle = (f, v) => { const o = (Array.isArray(f.options?.list) ? f.options.list : []).find((x) => isObj(x) && x.value === v); return typeof o?.title === 'string' ? o.title : null }

function fieldText(f, v, { lang, fallback, names }) {
  if (v === null || v === undefined || v === '') return ''
  if (Array.isArray(v)) return v.map((x) => fieldText({ ...(f.of?.find((m) => (m.type === 'reference') === !!refOf(x)) ?? f.of?.[0]), options: f.options }, x, { lang, fallback, names })).filter(Boolean).slice(0, MAX_LIST).join(', ')
  if (f.localized && isObj(v) && !refOf(v)) return fieldText({ ...f, localized: false }, v[lang] ?? v[fallback], { lang, fallback, names })
  if (refOf(v)) return names.get(refOf(v)) ?? ''
  if (typeof v === 'number') {
    const n = locale(() => new Intl.NumberFormat(lang || 'en', { maximumFractionDigits: 2 }).format(v)) || String(v)
    const affix = (k) => { const s = f.options?.[k] ?? f[k]; return typeof s === 'string' ? s.trim() : '' }
    return [affix('prepend'), n, affix('append')].filter(Boolean).join(' ')
  }
  if (f.type === 'date' || f.type === 'datetime') return dateOf(v, lang)
  if (f.type === 'country') return locale(() => new Intl.DisplayNames([lang || 'en'], { type: 'region' }).of(String(v).toUpperCase())) || String(v)
  return optionTitle(f, v) ?? textOf(v, lang, fallback)
}

/**
 * The values a template asks for beyond the usual ones: `author` and `field.<name>`, each a line of text or ''. `used`
 * is the set of names its tree binds; only those are read.
 */
export function ownValues(ctx, { id, type, used, lang, fallback, perspective }) {
  const wanted = [...used].filter((n) => n.startsWith('field.')).map((n) => n.slice(6))
  if (!wanted.length && !used.has('author')) return {}
  const doc = ctx.content.query('*[_id == $id][0]', { id }, perspective) ?? {}
  const open = new Map((ctx.schema?.publicFields?.(type, doc) ?? []).filter(drawable).map((f) => [f.name, f]))
  const authorship = used.has('author') ? ctx.schema?.authorship?.(type) : null
  const authors = authorship && ctx.schema.publicFields(type, doc).some((f) => f.name === authorship.field) ? ctx.schema.authorsOf(doc).filter((c) => c.role === 'author').map((c) => c.ref) : []
  const refs = wanted.flatMap((n) => (open.has(n) ? [doc[n]].flat().map(refOf) : [])).filter(Boolean)
  const names = namesOf(ctx, [...refs, ...authors], { lang, fallback, perspective })
  const out = Object.fromEntries(wanted.map((n) => [`field.${n}`, open.has(n) ? fieldText(open.get(n), doc[n], { lang, fallback, names }) : '']))
  if (used.has('author')) out.author = authors.map((a) => names.get(a)).filter(Boolean).slice(0, MAX_LIST).join(', ')
  return out
}
