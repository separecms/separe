// L2 (TES-180): field-type catalogue for the Studio. Pure metadata (no inputs): categories, labels, icons, the
// options schema the builder renders and the presets it offers. The server registry (`GET /v1/field-types`, L1)
// is the source of truth when present; this local copy is the fallback and adds Studio-only bits (icons, presets).
// Inputs are registered against the same names in `fields/registry.tsx`.
import {
  AlignLeft, AtSign, Box, Braces, Calendar, CalendarClock, Clock, Code2, File, Hash, Image, Link, Link2,
  ArrowLeftRight, Sigma, SquareFunction, ListChecks, MapPin, MessageSquareText, MousePointerClick, Palette, SlidersHorizontal, ToggleLeft, Type, UserRound, UsersRound, Waypoints, SquarePlay, Images, SquareCode, Table2, Film, Flag, Music, Database, type LucideIcon, Repeat2, Info, SeparatorHorizontal, ListCollapse, ListTree, Columns3, Radical, ChevronsRight } from 'lucide-react'
import type { FieldDef, MemberDef } from './types'

export type FieldCategory = 'basic' | 'choice' | 'content' | 'relational' | 'date' | 'location' | 'layout' | 'advanced'
export const CATEGORIES: { id: FieldCategory; title: string }[] = [
  { id: 'basic', title: 'Basic' }, { id: 'choice', title: 'Choice' }, { id: 'content', title: 'Content' },
  { id: 'relational', title: 'Relational' }, { id: 'date', title: 'Date & time' }, { id: 'location', title: 'Location' },
  { id: 'layout', title: 'Layout' }, { id: 'advanced', title: 'Advanced' },
]

/** A small JSON Schema subset: enough to generate the builder's options form. */
export interface OptionSchema {
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'
  title?: string
  description?: string
  enum?: (string | number)[]
  /** Titles for enum values (same order). */
  enumTitles?: string[]
  default?: unknown
  minimum?: number
  maximum?: number
  items?: OptionSchema | { type?: string; enum?: (string | number)[] }
  properties?: Record<string, OptionSchema>
  /** Studio editor for structured options: choices, layouts, fields, docTypes, objectType, objectTypes, colors, latlng. */
  'x-editor'?: string
  /** Show only when another option has a value, e.g. { multiple: true }. */
  'x-when'?: Record<string, unknown>
  /** Only the server registry describes this key (not in the local catalogue). */
  'x-server'?: boolean
}
export interface OptionsSchema { type: 'object'; properties: Record<string, OptionSchema> }

export interface FieldPreset {
  id: string
  title: string
  description: string
  icon: LucideIcon
  /** The field definition the preset creates (name and title are kept from the field being edited). */
  def: Omit<FieldDef, 'name'>
}

export interface FieldTypeMeta {
  name: string
  title: string
  description: string
  category: FieldCategory
  icon: LucideIcon
  optionsSchema?: OptionsSchema
  /** Default definition when the type is picked in the builder. */
  defaults?: Partial<FieldDef> & Record<string, unknown>
  /** Holds no value (message) or no value of its own (clone). */
  noValue?: boolean
  /** Not offered in the top-level picker (block is a member type only). */
  memberOnly?: boolean
  /** New in 0.3: stored by the server as an existing shape (sugar) or a new value type. */
  added?: boolean
  agentHint?: string
}

const o = (properties: Record<string, OptionSchema>): OptionsSchema => ({ type: 'object', properties })
const prependAppend = { prepend: { type: 'string', title: 'Prepend', description: 'Text before the input, e.g. "$"' }, append: { type: 'string', title: 'Append', description: 'Text after the input, e.g. "kg"' } } satisfies Record<string, OptionSchema>
const placeholder = { placeholder: { type: 'string', title: 'Placeholder' } } satisfies Record<string, OptionSchema>

export const LINK_KINDS = ['internal', 'external', 'email', 'phone', 'file', 'anchor'] as const
export type LinkKind = (typeof LINK_KINDS)[number]
export const WIDTHS = ['1/4', '1/3', '1/2', '2/3', '3/4', 'full'] as const
export type FieldWidth = (typeof WIDTHS)[number]

const T: FieldTypeMeta[] = [
  // basic
  { name: 'string', title: 'Text', description: 'Short single-line text', category: 'basic', icon: Type, optionsSchema: o({ ...placeholder, ...prependAppend }) },
  { name: 'text', title: 'Text area', description: 'Multi-line plain text', category: 'basic', icon: AlignLeft, optionsSchema: o({ ...placeholder, rows: { type: 'integer', title: 'Rows', minimum: 1, maximum: 40 } }) },
  { name: 'number', title: 'Number', description: 'Integer or decimal', category: 'basic', icon: Hash, optionsSchema: o({ ...prependAppend, step: { type: 'number', title: 'Step' } }) },
  {
    name: 'range', title: 'Range', description: 'Slider with a number box', category: 'basic', icon: SlidersHorizontal, added: true,
    defaults: { min: 0, max: 100, step: 1 },
    optionsSchema: o({ min: { type: 'number', title: 'Minimum', default: 0 }, max: { type: 'number', title: 'Maximum', default: 100 }, step: { type: 'number', title: 'Step', default: 1 }, ...prependAppend }),
    agentHint: 'number between min and max',
  },
  { name: 'email', title: 'Email', description: 'Email address', category: 'basic', icon: AtSign, optionsSchema: o({ ...placeholder }) },
  { name: 'url', title: 'URL', description: 'Absolute or relative link', category: 'basic', icon: Link, optionsSchema: o({ ...placeholder }) },
  { name: 'slug', title: 'Slug', description: 'URL-safe id from a source field', category: 'basic', icon: Link2 },
  {
    name: 'color', title: 'Color', description: 'Hex colour, optional palette', category: 'basic', icon: Palette,
    optionsSchema: o({ alpha: { type: 'boolean', title: 'Alpha channel', description: 'Allow #rrggbbaa' }, palette: { type: 'array', title: 'Palette', description: 'Swatches offered to editors', items: { type: 'string' }, 'x-editor': 'colors' }, paletteOnly: { type: 'boolean', title: 'Palette only', description: 'Editors can only pick a swatch' } }),
  },
  // choice
  { name: 'boolean', title: 'True / false', description: 'On / off switch or checkbox', category: 'choice', icon: ToggleLeft, optionsSchema: o({ layout: { type: 'string', title: 'Layout', enum: ['switch', 'checkbox'], enumTitles: ['Switch', 'Checkbox'], default: 'switch' }, onLabel: { type: 'string', title: 'On label' }, offLabel: { type: 'string', title: 'Off label' } }) },
  // content
  { name: 'image', title: 'Image', description: 'Image asset with hotspot', category: 'content', icon: Image },
  { name: 'file', title: 'File', description: 'Any uploaded file', category: 'content', icon: File },
  {
    name: 'embed', title: 'Embed', description: 'A pasted video, audio or social post URL (YouTube, Instagram, X, …)', category: 'content', icon: SquarePlay, added: true,
    optionsSchema: o({ providers: { type: 'array', title: 'Allowed providers', description: 'Empty = any. Provider ids (youtube, instagram, x, mastodon, …), host names, or "social" for every social network', items: { type: 'string' } } }),
  },
  // TES-386
  {
    name: 'video', title: 'Video', description: 'Uploaded video or a YouTube, Vimeo, HLS or Mux link, with poster and captions', category: 'content', icon: Film, added: true,
    optionsSchema: o({
      external: { type: 'array', title: 'External sources', description: 'Empty = uploads only (in code, true allows all)', items: { type: 'string', enum: ['youtube', 'vimeo', 'mux', 'hls', 'url'] }, enumTitles: ['YouTube', 'Vimeo', 'Mux', 'HLS', 'Video file URL'] } as OptionSchema,
      accept: { type: 'string', title: 'Accepted file types', default: 'video/*' },
      maxSize: { type: 'integer', title: 'Maximum file size (bytes)', minimum: 1 },
    }),
  },
  // audio-field
  {
    name: 'audio', title: 'Audio', description: 'An uploaded audio file with a player, cover image and chapters', category: 'content', icon: Music, added: true,
    optionsSchema: o({
      accept: { type: 'string', title: 'Accepted file types', default: 'audio/*' },
      maxSize: { type: 'integer', title: 'Maximum file size (bytes)', minimum: 1 },
      maxDuration: { type: 'number', title: 'Maximum duration (seconds)', minimum: 1 },
      cover: { type: 'boolean', title: 'Cover image', description: 'Off hides the cover image', default: true },
    }),
  },
  // TES-351: article blocks (fields and Portable Text blocks)
  {
    name: 'gallery', title: 'Gallery', description: 'Several images as a grid or a carousel', category: 'content', icon: Images, added: true,
    optionsSchema: o({ hotspot: { type: 'boolean', title: 'Focal point and crop', description: 'Editors set a focal point and crop for each image' }, accept: { type: 'string', title: 'Accepted file types', default: 'image/*' }, maxSize: { type: 'integer', title: 'Maximum file size per image (bytes)', minimum: 1 } }),
  },
  {
    name: 'code', title: 'Code', description: 'A code snippet with its language', category: 'content', icon: SquareCode, added: true,
    optionsSchema: o({ languages: { type: 'array', title: 'Languages to choose from', description: 'Empty = common languages', items: { type: 'string' } }, language: { type: 'string', title: 'Default language' }, withFilename: { type: 'boolean', title: 'Show a filename field' } }),
  },
  { name: 'table', title: 'Table', description: 'Rows and columns of text', category: 'content', icon: Table2, added: true },
  // relational
  { name: 'reference', title: 'Reference', description: 'Link to another document', category: 'relational', icon: Waypoints },
  {
    name: 'link', title: 'Link', description: 'Internal page, URL, email, phone, file or anchor', category: 'relational', icon: MousePointerClick, added: true,
    optionsSchema: o({
      kinds: { type: 'array', title: 'Link kinds', items: { type: 'string', enum: [...LINK_KINDS] }, enumTitles: ['Internal', 'External', 'Email', 'Phone', 'File', 'Anchor'] } as OptionSchema,
      to: { type: 'array', title: 'Internal targets', description: 'Document types for internal links (empty = all)', 'x-editor': 'docTypes' },
      text: { type: 'string', title: 'Link text', enum: ['optional', 'required', 'none'], enumTitles: ['Optional', 'Required', 'None'], default: 'optional' },
    }),
  },
  // TES-569
  {
    name: 'byline', title: 'Byline', description: 'Several people with roles: authors, photos, editing', category: 'relational', icon: UsersRound, added: true,
    optionsSchema: o({ roles: { type: 'array', title: 'More roles', description: 'Built in: author, photos, editing, contributor', items: { type: 'string' } } }),
  },
  { name: 'user', title: 'User', description: 'Project member(s)', category: 'relational', icon: UserRound, added: true, optionsSchema: o({ multiple: { type: 'boolean', title: 'Multiple' }, roles: { type: 'array', title: 'Roles', description: 'Only members with these roles', items: { type: 'string', enum: ['owner', 'admin', 'editor', 'viewer'] } } }) },
  // date
  { name: 'date', title: 'Date', description: 'YYYY-MM-DD', category: 'date', icon: Calendar, optionsSchema: o({ min: { type: 'string', title: 'Earliest', description: 'YYYY-MM-DD' }, max: { type: 'string', title: 'Latest', description: 'YYYY-MM-DD' } }) },
  { name: 'datetime', title: 'Date & time', description: 'ISO 8601, stored in UTC', category: 'date', icon: CalendarClock, optionsSchema: o({ timeStep: { type: 'integer', title: 'Minute step', minimum: 1, maximum: 60 } }) },
  { name: 'time', title: 'Time', description: 'HH:mm, optionally with seconds', category: 'date', icon: Clock, added: true, optionsSchema: o({ seconds: { type: 'boolean', title: 'Seconds' }, step: { type: 'integer', title: 'Minute step', minimum: 1, maximum: 60 } }) },
  // location
  {
    name: 'geopoint', title: 'Map', description: 'A point, points, a line or an area on a map, address search', category: 'location', icon: MapPin,
    optionsSchema: o({
      geometry: { type: 'string', title: 'Geometry', enum: ['point', 'points', 'line', 'polygon', 'any'], enumTitles: ['Point', 'Points', 'Line', 'Area', 'Any shape'], default: 'point', description: 'Point stores { lat, lng }; the others store GeoJSON' }, // TES-385
      search: { type: 'boolean', title: 'Address search', default: true }, defaultCenter: { type: 'object', title: 'Default center', 'x-editor': 'latlng' }, defaultZoom: { type: 'integer', title: 'Default zoom', minimum: 1, maximum: 19 },
      bounds: { type: 'object', title: 'Map area', description: '{ west, south, east, north }: limits the map and the values' }, // TES-385
    }),
  },
  // TES-445
  {
    name: 'country', title: 'Country', description: 'A country (ISO code), names in every language', category: 'location', icon: Flag, added: true,
    optionsSchema: o({
      countries: { type: 'array', title: 'Allowed countries', description: 'ISO 3166-1 alpha-2 codes; empty = every country', items: { type: 'string' } },
      exclude: { type: 'array', title: 'Excluded countries', items: { type: 'string' } },
      priority: { type: 'array', title: 'Shown first', description: 'Codes at the top of the list, e.g. SK, CZ', items: { type: 'string' } },
    }),
    agentHint: 'ISO 3166-1 alpha-2 code in upper case, e.g. "SK"',
  },
  // TES-482: member-only and computed types (never offered as a new field: the palette is src/schema/type-editor.ts)
  { name: 'mention', title: 'Mention', description: 'An inline mention of another document inside rich text', category: 'relational', icon: AtSign, memberOnly: true },
  // TES-522 (0.77): a linked view of another database, a block of rich text (src/schema/fields/types/database-view.ts)
  { name: 'databaseView', title: 'Linked view', description: 'A view of another database inside the text: its rows in any layout', category: 'content', icon: Database, memberOnly: true },
  // TES-482 (N4): a synced block, a block of rich text that shows another document's body (src/schema/fields/types/synced-block.ts)
  { name: 'syncedBlock', title: 'Synced block', description: 'The same content in many pages: edit the original once, every page changes', category: 'relational', icon: Repeat2, memberOnly: true },
  // TES-722: Notion's basic blocks, blocks of rich text only (src/schema/fields/types/notion-blocks.ts)
  { name: 'callout', title: 'Callout', description: 'A highlighted note in the text: info, note, success or warning', category: 'content', icon: Info, memberOnly: true, agentHint: '{ "tone": "info" | "note" | "success" | "warning", "text": "plain text" }' },
  { name: 'divider', title: 'Divider', description: 'A line between sections of the text', category: 'content', icon: SeparatorHorizontal, memberOnly: true, agentHint: '{ "style"?: "line" | "dots" | "space" }' },
  { name: 'toggle', title: 'Toggle', description: 'A title in the text that opens to show more', category: 'content', icon: ListCollapse, memberOnly: true, agentHint: '{ "title": "…", "body": Portable Text or Markdown }' },
  { name: 'tableOfContents', title: 'Table of contents', description: 'The headings of the text, as links (stores nothing)', category: 'content', icon: ListTree, memberOnly: true, agentHint: '{} (the headings are read from the text)' },
  // TES-723: layout blocks of rich text (src/schema/fields/types/notion-layout.ts)
  { name: 'columns', title: 'Columns', description: 'Two to four columns of rich text side by side; they stack on phones', category: 'content', icon: Columns3, memberOnly: true, agentHint: '{ "columns": [{ "body": Portable Text or Markdown }, …] } (2 to 4)' },
  { name: 'equation', title: 'Block equation', description: 'A TeX equation in the text, rendered', category: 'content', icon: Radical, memberOnly: true, agentHint: '{ "latex": "E = mc^2" }' },
  { name: 'button', title: 'Button', description: 'A call to action in the text: a label, a link and a style', category: 'content', icon: MousePointerClick, memberOnly: true, agentHint: '{ "label": "…", "link": a link value, "style"?: "primary" | "secondary" | "outline" }' },
  { name: 'breadcrumb', title: 'Breadcrumb', description: 'The page\'s place in its page tree (stores nothing)', category: 'content', icon: ChevronsRight, memberOnly: true, agentHint: '{} (the trail is read from the page tree)' },
  { name: 'inverse', title: 'Inverse relation', description: 'The other side of a reference field, computed (no value)', category: 'relational', icon: ArrowLeftRight, noValue: true, memberOnly: true },
  // TES-482 (N2): computed properties. Never array members; the builder sets them up with its own controls (FieldSettings).
  { name: 'rollup', title: 'Rollup', description: 'A count, sum, date or percentage over the documents of a relation (computed, no value)', category: 'relational', icon: Sigma, noValue: true,
    agentHint: 'no value: computed from the related documents (options.relation, calc, property?, where?)' },
  { name: 'formula', title: 'Formula', description: 'A value computed from the other fields with a GROQ-lite expression (no value)', category: 'advanced', icon: SquareFunction, noValue: true,
    agentHint: 'no value: computed from options.expression, returns string | number | boolean | date' },
  // layout
  { name: 'object', title: 'Group', description: 'Group of nested fields', category: 'layout', icon: Box, optionsSchema: o({ collapsible: { type: 'boolean', title: 'Collapsible' }, collapsed: { type: 'boolean', title: 'Start collapsed' } }) },
  { name: 'message', title: 'Message', description: 'Help text for editors (no value)', category: 'layout', icon: MessageSquareText, added: true, noValue: true, optionsSchema: o({ tone: { type: 'string', title: 'Tone', enum: ['info', 'warning', 'success'], enumTitles: ['Info', 'Warning', 'Success'], default: 'info' } }) },
  // advanced
  { name: 'array', title: 'Array', description: 'A list: of strings (checkboxes with a list, tags), objects (rows, sections), references, images (a grid) or blocks (rich text)', category: 'advanced', icon: ListChecks },
  { name: 'json', title: 'JSON', description: 'Arbitrary JSON value', category: 'advanced', icon: Braces },
  { name: 'block', title: 'Block', description: 'Portable Text paragraph', category: 'advanced', icon: Code2, memberOnly: true },
]

const BY_NAME = new Map(T.map((t) => [t.name, t]))
/** Types a plugin or the server registry added at runtime (see mergeServerFieldTypes). */
const EXTRA = new Map<string, FieldTypeMeta>()

export const fieldTypeMeta = (name: string): FieldTypeMeta | undefined => BY_NAME.get(name) ?? EXTRA.get(name)
export const allFieldTypeMeta = (): FieldTypeMeta[] => [...T, ...EXTRA.values()]
/** Types the Studio renders itself (the dispatcher's kinds). */
export const isStudioType = (name: string) => BY_NAME.has(name) || EXTRA.has(name)

/** Server registry entry (L1 `GET /v1/field-types`). Unknown fields are ignored. */
export interface ServerFieldType { name: string; title?: string; description?: string; category?: string; optionsSchema?: OptionsSchema; fieldKeys?: Record<string, OptionSchema>; agentHint?: string }

/** Overlay the server registry on the local catalogue: server text and options schema win; plugin types are added. */
export function mergeServerFieldTypes(list: ServerFieldType[]): FieldTypeMeta[] {
  const cats = new Set(CATEGORIES.map((c) => c.id))
  for (const s of list) {
    if (!s?.name) continue
    const local = BY_NAME.get(s.name)
    const category = (cats.has(s.category as FieldCategory) ? s.category : local?.category ?? 'advanced') as FieldCategory
    const merged: FieldTypeMeta = {
      ...(local ?? { name: s.name, icon: Box, category, title: s.title ?? s.name, description: s.description ?? '' }),
      title: s.title || local?.title || s.name,
      description: s.description || local?.description || '',
      category,
      optionsSchema: mergeOptions(local?.optionsSchema, { type: 'object', properties: { ...(s.fieldKeys ?? {}), ...(s.optionsSchema?.properties ?? {}) } }),
      agentHint: s.agentHint ?? local?.agentHint,
    }
    if (local) Object.assign(local, merged)
    else EXTRA.set(s.name, merged)
  }
  return allFieldTypeMeta()
}
/**
 * Union of the local and the server's option keys (`optionsSchema` plus field-level `fieldKeys`): the local order
 * and Studio hints (`x-editor`, `x-when`, enum titles) stay; server titles, descriptions and enums win; keys only
 * the server knows (plugin or newer options) are appended.
 */
function mergeOptions(local?: OptionsSchema, server?: OptionsSchema): OptionsSchema | undefined {
  const sp = server?.properties ?? {}
  if (!Object.keys(sp).length) return local
  const props: Record<string, OptionSchema> = {}
  for (const [k, v] of Object.entries(local?.properties ?? {})) props[k] = sp[k] ? { ...v, ...pick(sp[k]) } : v
  for (const [k, v] of Object.entries(sp)) if (!props[k]) props[k] = { ...v, 'x-server': true }
  return { type: 'object', properties: props }
}
const pick = (s: OptionSchema): Partial<OptionSchema> => {
  const o: Partial<OptionSchema> = {}
  for (const k of ['title', 'description', 'default', 'minimum', 'maximum'] as const) if (s[k] !== undefined) (o as any)[k] = s[k]
  if (s.enum && !s.enumTitles) o.enum = s.enum
  return o
}

// ---------------------------------------------------------------- presets (builder)

export const PRESETS: FieldPreset[] = [
  { id: 'truefalse', title: 'True / False', description: 'A checkbox with a label', icon: ToggleLeft, def: { type: 'boolean', options: { layout: 'checkbox' } } },
]

// ---------------------------------------------------------------- reading options

/** New-type options live on the field (like `terms`); older ones in `options`. Read both. */
export function opt<T = any>(field: FieldDef | MemberDef | Record<string, any> | undefined, key: string): T | undefined {
  if (!field) return undefined
  const f = field as Record<string, any>
  return (f[key] ?? f.options?.[key]) as T | undefined
}

// ---------------------------------------------------------------- choices

export interface Choice { value: string | number; title: string; description?: string; icon?: string; color?: string }
/** `choices` (new) or `options.list` (legacy): strings, numbers or { value, title, … }. */
export function normalizeChoices(field: Record<string, any> | undefined): Choice[] {
  const raw = field?.choices ?? field?.options?.choices ?? field?.options?.list
  if (!Array.isArray(raw)) return []
  return raw.filter((c) => c !== null && c !== undefined && c !== '').map((c: any) => (typeof c === 'object'
    ? { value: c.value, title: c.title ?? String(c.value), description: c.description, icon: c.icon, color: c.color }
    : { value: c, title: String(c) }))
}

// ---------------------------------------------------------------- width

/** Grid span classes (12 columns; full width below 40rem container width). Literal strings for Tailwind. */
export const WIDTH_CLASS: Record<FieldWidth, string> = {
  '1/4': 'col-span-12 @min-[40rem]:col-span-3',
  '1/3': 'col-span-12 @min-[40rem]:col-span-4',
  '1/2': 'col-span-12 @min-[40rem]:col-span-6',
  '2/3': 'col-span-12 @min-[40rem]:col-span-8',
  '3/4': 'col-span-12 @min-[40rem]:col-span-9',
  full: 'col-span-12',
}
/** Same spans from 24rem (repeater rows, which are narrow by design). */
export const WIDTH_CLASS_COMPACT: Record<FieldWidth, string> = {
  '1/4': 'col-span-12 @min-[24rem]:col-span-3',
  '1/3': 'col-span-12 @min-[24rem]:col-span-4',
  '1/2': 'col-span-12 @min-[24rem]:col-span-6',
  '2/3': 'col-span-12 @min-[24rem]:col-span-8',
  '3/4': 'col-span-12 @min-[24rem]:col-span-9',
  full: 'col-span-12',
}
export const widthOf = (f: { width?: unknown }, fallback: FieldWidth = 'full'): FieldWidth => ((WIDTHS as readonly string[]).includes(String(f.width)) ? f.width as FieldWidth : fallback)
