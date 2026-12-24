// TES-561: a document as a readable page (the body of the public preview page, src/preview-links/page.ts): its fields
// with their labels, rich text as HTML, images and files. Read-only by construction: the output has no form, no script
// and no link into the Studio or the API.
//
// Everything outside the document itself comes through `RenderEnv`, which the caller builds from the link's own access
// (src/preview-links/service.ts linkAccess): `lookup` returns a referenced document only when the link reads it, and
// then only its title is shown; `asset` returns a file's URL only for the assets this render asked for. Every string of
// the document is escaped here; rich text goes through the SDK's renderer (escaped text, filtered link schemes).
import type { Doc } from '../query/index.ts'
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { toHTML } from '../../sdk/portable-text.js'
import { htmlSerializers, withOptions } from '../../sdk/portable-text-blocks.js'
import { escapeHtml } from '../lib/text.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { readerDate } from '../lib/time-zone.ts'
import { documentTitle, titleField } from '../schema/title.ts'
import { bylineRoles } from '../schema/byline.ts'

export interface PreviewAsset { url: string; kind: 'image' | 'video' | 'audio' | 'file'; name: string; mimeType: string; size: number | null; width: number | null; height: number | null }

export interface RenderEnv {
  schema: SchemaIndex
  /** The language shown and the project's default (localized fields fall back to it). */
  lang: string
  defaultLang: string
  languages: { id: string; title: string }[]
  timeZone: string
  /** The locale of dates (src/lib/time-zone.ts dateLocaleOf: the reader's browser). */
  dateLocale: string
  /** A referenced document as the link may read it (never its draft unless the link reads drafts), or undefined. */
  lookup(id: string): Doc | undefined
  /** The file behind an asset id, or null when the link does not read it. */
  asset(id: string): PreviewAsset | null
  /** The page of another document of the same link (a release), or null. */
  hrefOf?(id: string): string | null
}

export interface RenderedDocument { title: string; typeTitle: string; html: string; /** The document has localized fields: the page offers the language switch. */ localized: boolean }

type Def = FieldDef | MemberDef
const MAX_DEPTH = 8
const e = escapeHtml
const baseRef = (v: unknown) => (typeof v === 'string' ? v.replace(/^drafts\./, '') : '')
const refOf = (v: unknown): string => (isObj(v) && typeof v._ref === 'string' ? baseRef(v._ref) : '')
const assetRefOf = (v: unknown): string => (isObj(v) && isObj(v.asset) ? refOf(v.asset) : '')
const isBlocks = (v: unknown[]): boolean => v.some((x) => isObj(x) && x._type === 'block' && Array.isArray(x.children))

/** "heroImage" → "Hero image", "seo_title" → "Seo title". */
export function humanize(name: string): string {
  const s = name.replace(/^_+/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase()
  return s ? s[0].toUpperCase() + s.slice(1) : name
}
const labelOf = (d: { name?: string; title?: string }) => (typeof d.title === 'string' && d.title.trim() ? d.title.trim() : humanize(d.name ?? ''))

export function fileSize(n: number | null): string {
  if (!n || !Number.isFinite(n) || n <= 0) return ''
  return n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`
}

class Renderer {
  env: RenderEnv
  localized = false
  constructor(env: RenderEnv) { this.env = env }

  // ------------------------------------------------------------------------------------------------ small values
  date(v: string, time: boolean): string {
    const t = Date.parse(time ? v : `${v.slice(0, 10)}T12:00:00Z`)
    if (!Number.isFinite(t)) return e(v)
    const text = readerDate(v, { locale: this.env.dateLocale, timeZone: this.env.timeZone, time })
    return `<time datetime="${e(v)}">${e(text)}</time>`
  }

  text(v: string): string {
    return e(v).replace(/\r?\n/g, '<br>')
  }

  link(v: string): string {
    const s = v.trim()
    const probe = s.replace(/[\u0000- \u007f]/g, '')
    return /^https?:/i.test(probe) ? `<a href="${e(s)}" rel="noopener noreferrer nofollow">${e(s)}</a>` : e(s)
  }

  /**
   * A reference: the target's title and type, when the link reads the target; a neutral note otherwise. Never more of
   * it. `note` replaces the type after the title (a byline's role).
   */
  reference(id: string, note?: string): string {
    const d = id ? this.env.lookup(id) : undefined
    if (!d) return `<span class="ref ref-none">A linked document that is not part of this preview${note ? ` (${e(note)})` : ''}</span>`
    const def = this.env.schema.get(d._type)
    const title = documentTitle(def, d, this.env.lang, { max: 200 }) || documentTitle(def, d, this.env.defaultLang, { max: 200 }) || 'Untitled'
    const href = this.env.hrefOf?.(id) ?? null
    const name = href ? `<a href="${e(href)}">${e(title)}</a>` : e(title)
    return `<span class="ref">${name}<span class="ref-type">${e(note ?? (def ? labelOf(def) : humanize(d._type)))}</span></span>`
  }

  /** TES-561: a byline: each person with the title of their role (the field's roles), never the stored value ("author"). */
  byline(def: Def, v: unknown[]): string {
    const roles = bylineRoles(def as FieldDef)
    const items = v.map((x) => {
      if (!isObj(x)) return ''
      const person = refOf(x.person) || (typeof x.person === 'string' ? baseRef(x.person) : '')
      const role = typeof x.role === 'string' && x.role ? roles.find((r) => r.value === x.role)?.title ?? humanize(x.role) : undefined
      return `<li>${this.reference(person, role)}</li>`
    }).filter(Boolean)
    return items.length ? `<ul class="items">${items.join('')}</ul>` : ''
  }

  /** A value from a field's list of options (`options.list`: values or { title, value }): its title. */
  listed(def: Def | undefined, v: string | number): string | null {
    const list = def?.options?.list
    if (!Array.isArray(list)) return null
    const hit = list.find((o) => (isObj(o) ? o.value === v : o === v))
    return isObj(hit) && typeof hit.title === 'string' && hit.title.trim() ? hit.title.trim() : null
  }

  /** An image, a video, an audio file or a download link, from an asset id. */
  media(assetId: string, o: { alt?: unknown; caption?: unknown; title?: unknown } = {}): string {
    const a = assetId ? this.env.asset(assetId) : null
    if (!a) return '<span class="ref ref-none">A file that is not part of this preview</span>'
    const caption = typeof o.caption === 'string' && o.caption.trim() ? `<figcaption>${this.text(o.caption.trim())}</figcaption>` : ''
    if (a.kind === 'image') {
      const size = a.width && a.height ? ` width="${a.width}" height="${a.height}"` : ''
      return `<figure class="media"><img src="${e(a.url)}" alt="${e(typeof o.alt === 'string' ? o.alt : '')}"${size} loading="lazy" decoding="async">${caption}</figure>`
    }
    if (a.kind === 'video') return `<figure class="media"><video controls preload="metadata" src="${e(a.url)}"></video>${caption}</figure>`
    if (a.kind === 'audio') return `<figure class="media"><audio controls preload="none" src="${e(a.url)}"></audio>${caption}</figure>`
    const name = typeof o.title === 'string' && o.title.trim() ? o.title.trim() : a.name
    const meta = [a.mimeType ? (a.mimeType.split('/')[1] ?? a.mimeType).split(/[.+;-]/).pop()!.toUpperCase() : '', fileSize(a.size)].filter(Boolean).join(' · ')
    return `<p class="file"><a href="${e(a.url)}" download>${e(name)}</a>${meta ? ` <span class="file-meta">${e(meta)}</span>` : ''}</p>`
  }

  // ------------------------------------------------------------------------------------------------ rich text
  /** Blocks ready for the SDK renderer: links to documents lose their target, mentions keep a title, files get their URL. */
  prepare(blocks: unknown[], depth: number): unknown[] {
    if (depth > MAX_DEPTH) return []
    return blocks.map((b) => {
      if (!isObj(b)) return b
      if (b._type === 'block' && Array.isArray(b.children)) {
        const markDefs = (Array.isArray(b.markDefs) ? b.markDefs : []).map((d: unknown) => {
          if (!isObj(d) || d._type !== 'link') return d
          const ref = refOf(d.reference) || refOf(d) || refOf(d.internal)
          // A link to another document has no address here: its text stays, as plain text.
          return ref || d.kind === 'internal' ? { ...d, kind: 'internal', href: undefined } : d
        })
        const children = (b.children as unknown[]).map((c) => {
          if (!isObj(c) || c._type !== 'mention') return c
          if ('user' in c && c._ref === undefined) return { _type: 'mention', user: null } // a person: "@Member", never a name or an id
          const d = this.env.lookup(baseRef(c._ref))
          return { _type: 'mention', title: d ? documentTitle(this.env.schema.get(d._type), d, this.env.lang, { max: 200 }) || documentTitle(this.env.schema.get(d._type), d, this.env.defaultLang, { max: 200 }) : '' }
        })
        return { ...b, markDefs, children }
      }
      if (b._type === 'toggle' && Array.isArray(b.body)) return { ...b, body: this.prepare(b.body, depth + 1) }
      if (b._type === 'columns' && Array.isArray(b.columns)) return { ...b, columns: b.columns.map((c: unknown) => (isObj(c) && Array.isArray(c.body) ? { ...c, body: this.prepare(c.body, depth + 1) } : c)) }
      if (b._type === 'syncedBlock') {
        const d = this.env.lookup(refOf(b))
        return { ...b, content: d && Array.isArray(d.body) ? this.prepare(d.body, depth + 1) : null }
      }
      if (b._type === 'button' && isObj(b.link) && (refOf(b.link) || refOf(b.link.reference))) return { ...b, href: undefined, link: { ...b.link, href: undefined } }
      return b
    })
  }

  richText(blocks: unknown[], depth = 0): string {
    const imageUrl = (img: unknown) => { const a = this.env.asset(assetRefOf(img)); return a?.kind === 'image' ? a.url : '' }
    const known = withOptions(htmlSerializers, { imageUrl }) as Record<string, (v: unknown) => string>
    const own: Record<string, (v: unknown) => string> = {
      ...known,
      table: (v) => { const t = known.table(v); return t ? `<div class="scroll">${t}</div>` : '' },
      // The provider's thumbnail is a third-party request: the card shows the title and the provider only.
      embed: (v) => known.embed(isObj(v) ? { ...v, thumbnailUrl: undefined } : v),
      video: (v) => {
        if (!isObj(v)) return ''
        const id = assetRefOf(v)
        if (id) return this.media(id, { caption: v.description })
        return typeof v.url === 'string' && v.url.trim() ? `<p class="file">${this.link(v.url)}</p>` : ''
      },
      file: (v) => (isObj(v) && assetRefOf(v) ? this.media(assetRefOf(v), { title: v.title }) : ''),
    }
    const types = new Proxy(own, {
      get: (target, key: string) => target[key] ?? (key === 'mention' ? undefined : BUILT_IN_BLOCKS.has(key) ? undefined : (v: unknown) => {
        if (!isObj(v)) return ''
        // Any other object with an asset (image, inlineImage, audio …) shows its file; the rest says what is left out.
        if (assetRefOf(v)) return this.media(assetRefOf(v), { alt: v.alt, caption: v.caption, title: v.title })
        const def = this.env.schema.get(String(v._type))
        return `<span class="pt-unknown">${e(def ? labelOf(def) : humanize(String(v._type ?? 'Block')))}: not shown in this preview</span>`
      }),
    })
    return `<div class="prose">${toHTML(this.prepare(blocks, depth) as never, { components: { types } })}</div>`
  }

  // ------------------------------------------------------------------------------------------------ any value
  /** The fields of an object value: from its definition, else from the schema's type of that name, else none (generic). */
  fieldsOf(def: Def | undefined, v: Obj): FieldDef[] | null {
    if (def?.fields?.length) return def.fields
    const named = this.env.schema.get(typeof v._type === 'string' ? v._type : def?.type ?? '') ?? (def ? this.env.schema.get(def.type) : undefined)
    return named?.fields?.length ? named.fields : null
  }

  object(def: Def | undefined, v: Obj, depth: number): string {
    const fields = this.fieldsOf(def, v)
    const rows: string[] = []
    if (fields) {
      for (const f of fields) {
        if (f.hidden === true) continue
        const html = this.value(f, v[f.name], depth + 1)
        if (html) rows.push(`<div class="row"><dt>${e(labelOf(f))}</dt><dd>${html}</dd></div>`)
      }
    } else {
      for (const [k, x] of Object.entries(v)) {
        if (k.startsWith('_')) continue
        const html = this.value(undefined, x, depth + 1)
        if (html) rows.push(`<div class="row"><dt>${e(humanize(k))}</dt><dd>${html}</dd></div>`)
      }
    }
    return rows.length ? `<dl class="object">${rows.join('')}</dl>` : ''
  }

  array(def: Def | undefined, v: unknown[], depth: number): string {
    if (!v.length) return ''
    if (isBlocks(v) || def?.of?.some((m) => m.type === 'block')) return this.richText(v)
    const member = (x: unknown): Def | undefined => {
      const of = def?.of ?? []
      if (isObj(x) && typeof x._type === 'string') return of.find((m) => (m.name ?? m.type) === x._type) ?? of.find((m) => m.type === x._type) ?? (of.length === 1 ? of[0] : undefined)
      return of.length === 1 ? of[0] : undefined
    }
    const items = v.map((x) => {
      const m = member(x)
      // A list of strings with options (tags from a fixed list): the option's title.
      const listed = typeof x === 'string' || typeof x === 'number' ? this.listed(def, x) : null
      const html = listed ? e(listed) : this.value(m, x, depth + 1)
      if (!html) return ''
      const kind = isObj(x) && !refOf(x) && !assetRefOf(x) && (def?.of?.length ?? 0) > 1 && m ? `<p class="item-kind">${e(labelOf({ name: m.name ?? m.type, title: m.title ?? this.env.schema.get(m.type)?.title }))}</p>` : ''
      return `<li>${kind}${html}</li>`
    }).filter(Boolean)
    if (!items.length) return ''
    const plain = v.every((x) => typeof x === 'string' || typeof x === 'number')
    return `<ul class="${plain ? 'tags' : 'items'}">${items.join('')}</ul>`
  }

  /** One value as HTML, '' when there is nothing to show. `def` is its field or member definition, when the schema has one. */
  value(def: Def | undefined, raw: unknown, depth = 0): string {
    if (raw === undefined || raw === null || raw === '' || depth > MAX_DEPTH) return ''
    let v: unknown = raw
    if (def?.localized && isObj(v) && typeof v._type !== 'string') {
      this.localized = true
      const own = v[this.env.lang]
      const has = own !== undefined && own !== null && own !== '' && !(Array.isArray(own) && !own.length)
      v = has ? own : v[this.env.defaultLang]
      if (v === undefined || v === null || v === '') return ''
      const html = this.value({ ...def, localized: false }, v, depth)
      if (!html || has || this.env.lang === this.env.defaultLang) return html
      const fallback = this.env.languages.find((l) => l.id === this.env.defaultLang)?.title ?? this.env.defaultLang
      return `${html}<p class="note">Not translated yet: shown in ${e(fallback)}.</p>`
    }
    const type = def?.type
    if (typeof v === 'boolean') return v ? 'Yes' : 'No'
    if (typeof v === 'number') return e(this.listed(def, v) ?? String(v))
    if (typeof v === 'string') {
      const title = this.listed(def, v)
      if (title) return e(title)
      if (type === 'date') return this.date(v, false)
      if (type === 'datetime') return this.date(v, true)
      if (type === 'url') return this.link(v)
      if (type === 'email') return e(v)
      if (type === 'reference') return this.reference(baseRef(v))
      return this.text(v)
    }
    if (Array.isArray(v)) return type === 'byline' ? this.byline(def!, v) : this.array(def, v, depth)
    if (!isObj(v)) return ''
    if (type === 'json') return `<pre class="json">${e(JSON.stringify(v, null, 2).slice(0, 20_000))}</pre>`
    if (assetRefOf(v)) return this.media(assetRefOf(v), { alt: v.alt, caption: v.caption, title: v.title })
    if (refOf(v)) return this.reference(refOf(v))
    if ((type === 'slug' || v._type === 'slug') && typeof v.current === 'string') return v.current ? `<code>${e(v.current)}</code>` : ''
    if (type === 'geopoint' || v._type === 'geopoint') return typeof v.lat === 'number' && typeof v.lng === 'number' ? e(`${v.lat.toFixed(5)}, ${v.lng.toFixed(5)}`) : ''
    if (type === 'color' && typeof v.hex === 'string') return `<code>${e(v.hex)}</code>`
    if ((type === 'image' || type === 'file') && !assetRefOf(v)) return ''
    return this.object(def, v, depth)
  }
}

/** Block types the SDK renderer draws itself (callout, toggle, columns …): the fallback must not shadow them. */
const BUILT_IN_BLOCKS = new Set(['syncedBlock', 'divider', 'callout', 'toggle', 'tableOfContents', 'file', 'columns', 'equation', 'button', 'breadcrumb', 'toggleHeading'])

/** A document as the body of the preview page: its title, the title of its type and its fields. */
export function renderDocument(doc: Doc, type: TypeDef | undefined, env: RenderEnv): RenderedDocument {
  const r = new Renderer(env)
  const titleName = titleField(type)
  const titleDef = type?.fields.find((f) => f.name === titleName)
  if (titleDef?.localized) r.localized = true
  const title = documentTitle(type, doc, env.lang, { max: 300 }) || documentTitle(type, doc, env.defaultLang, { max: 300 }) || 'Untitled'
  const sections: string[] = []
  const fields: FieldDef[] = type?.fields ?? Object.keys(doc).filter((k) => !k.startsWith('_')).map((name) => ({ name, type: '' }))
  for (const f of fields) {
    if (f.hidden === true || f.name === titleName) continue
    const html = r.value(type ? f : undefined, (doc as Obj)[f.name])
    if (html) sections.push(`<section class="field"><h2 class="label">${e(labelOf(f))}</h2><div class="value">${html}</div></section>`)
  }
  return { title, typeTitle: type ? labelOf(type) : humanize(doc._type), html: sections.join('\n'), localized: r.localized }
}
