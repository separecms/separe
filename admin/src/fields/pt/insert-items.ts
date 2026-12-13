// 0.28 (W2): what the Portable Text "+ Insert" menu (and W1's slash menu) offers: one item per custom member of the
// field, enriched by Studio plugins' `portableTextBlocks`, and the field's Sanity-style `options.insertMenu`.
// 0.30 (TES-351): every item has a heading (Media, Structure, Callouts …), search keywords and a description, also the
// built-in article blocks (gallery, code, table, embed) and schema objects that only have a name.
// Pure and import-free (structural types only), so test/pt-blocks.test.ts runs it under plain Node.
import { sentenceCase } from '../../lib/labels.ts' // TES-472: one copy

type Icon = string | ((props: { className?: string }) => unknown) | object

interface Member {
  type: string
  name?: string
  title?: string
  description?: string
  icon?: string
  of?: Member[]
  fields?: { name: string; type?: string }[]
  preview?: { image?: string; description?: string; category?: string }
}
interface Field { of?: Member[]; options?: Record<string, any> }
interface SchemaLike { types?: { name: string; type: string; title?: string; description?: string; icon?: string; fields?: { name: string; type?: string }[] }[] }
/** A Studio plugin's block registration (`portableTextBlocks[]` of defineStudioPlugin). */
interface PluginBlock { type: string; icon?: Icon; insertMenu?: { group?: string; image?: string } }
interface StudioPluginLike { name: string; def: { portableTextBlocks?: PluginBlock[] } }

export interface PTInsertItem {
  /** The member's type name (its `_type` in the value). */
  type: string
  title: string
  description?: string
  /** A plugin icon (a name from the plugin icon set, or a component) or a schema type icon name. */
  icon?: Icon
  /** The first insert-menu group listing the type (plugin `insertMenu.group` when the field declares no groups). */
  group?: string
  /** Every group listing the type. */
  groups?: string[]
  /** A picture for the grid view: the plugin's `insertMenu.image`, else the member's `preview.image`. */
  image?: string
  /** What the member is: `image`, `file`, `reference`, `object` (named object types too) … */
  kind: string
  /** An inline object (a member of the block's own `of`), inserted into the text rather than between blocks. */
  inline?: boolean
  /** The plugin that registered this block, if any. */
  plugin?: string
  /**
   * TES-351: the heading the item is listed under in the menus (Media, Structure, Callouts, …): the item's group, the
   * member's `preview.category`, else derived from what it is. Group tabs stay for declared groups only.
   */
  category: string
  /** Extra words the filter and the slash menu match ("photos" finds a gallery). */
  keywords: string
  /** A built-in picture for objects without an icon of their own: `callout`, `divider`, `faq`, `button`, `quote`, `video`. */
  iconHint?: string
  /** TES-722: the place under its heading in Notion's order (lower first); items without one follow in schema order. */
  rank?: number
}

export interface PTInsertMenu {
  filter: boolean
  showIcons: boolean
  groups: { name: string; title: string; of: string[] }[]
  views: ('list' | 'grid')[]
}

const memberName = (m: Member) => m.name || m.type
const BUILTIN = new Set(['image', 'file', 'reference', 'object', 'embed', 'link', 'geopoint', 'gallery', 'code', 'table', 'video', 'audio', 'databaseView', 'syncedBlock',
  'divider', 'callout', 'toggle', 'tableOfContents', // TES-722: Notion's basic blocks
  'columns', 'equation', 'button', 'breadcrumb']) // TES-723

/**
 * The order of the menus' headings (TES-722: Notion's slash menu: Basic blocks, Media, Database, Advanced), then the
 * headings of schema objects and plugin blocks; others follow in order of first use.
 */
export const CATEGORY_ORDER = ['Basic blocks', 'Media', 'Database', 'Advanced', 'Structure', 'Callouts', 'Blocks']

/**
 * TES-722: where Notion lists a block: its heading and its place under it. The slash menu puts the text styles and lists
 * (Text, Heading 1 to 4, Bulleted, Numbered and To-do list: ranks 0 to 12), Quote (23) and its actions Page (21) and Link
 * to page (26) between them. Schema objects named `callout` or `divider` (the demo's) take the built-in block's place.
 */
export const NOTION_SLOTS: Record<string, { category: string; rank: number }> = {
  toggle: { category: 'Basic blocks', rank: 20 },
  callout: { category: 'Basic blocks', rank: 22 },
  table: { category: 'Basic blocks', rank: 24 },
  divider: { category: 'Basic blocks', rank: 25 },
  image: { category: 'Media', rank: 0 },
  gallery: { category: 'Media', rank: 1 },
  video: { category: 'Media', rank: 2 },
  audio: { category: 'Media', rank: 3 },
  code: { category: 'Media', rank: 4 },
  file: { category: 'Media', rank: 5 },
  embed: { category: 'Media', rank: 6 },
  databaseView: { category: 'Database', rank: 0 },
  tableOfContents: { category: 'Advanced', rank: 0 },
  syncedBlock: { category: 'Advanced', rank: 1 },
  // TES-723: as in Notion's menu: the button and the equation under Advanced, then the breadcrumb, then the columns.
  button: { category: 'Advanced', rank: 2 },
  equation: { category: 'Advanced', rank: 3 },
  breadcrumb: { category: 'Advanced', rank: 4 },
  columns: { category: 'Advanced', rank: 5 },
}

/** TES-351: what the built-in block types are, for members that do not describe themselves. */
export const BUILTIN_BLOCKS: Record<string, { description: string; category: string; keywords: string; title?: string }> = {
  image: { description: 'Upload or choose from the media library', category: 'Media', keywords: 'picture photo figure illustration library upload' },
  gallery: { description: 'Several images as a grid or a carousel', category: 'Media', keywords: 'images photos pictures album slideshow carousel grid library upload' },
  embed: { description: 'A video, post or page from a link (YouTube, Vimeo, Spotify, X …)', category: 'Media', keywords: 'bookmark web link url youtube vimeo spotify soundcloud twitter x oembed media audio' },
  // TES-391: the video field type as a block (an upload, or a link where the member's options.external allows one).
  video: { description: 'Upload, choose from the library or paste a link', category: 'Media', keywords: 'movie clip film player mp4 webm hls mux youtube vimeo captions subtitles library upload' },
  audio: { description: 'A recording with a player, chapters and a transcript', category: 'Media', keywords: 'sound music podcast recording voice mp3 wav m4a ogg library upload' },
  file: { description: 'An attachment to download: a PDF, a document, any file', category: 'Media', keywords: 'attachment download pdf document upload library' },
  code: { description: 'A snippet with its language and filename', category: 'Media', keywords: 'snippet source program terminal shell pre monospace' },
  table: { description: 'Rows and columns of text; paste from a spreadsheet', category: 'Basic blocks', keywords: 'grid rows columns spreadsheet csv tsv data comparison' },
  reference: { description: 'A link to another document', category: 'Blocks', keywords: 'document link related' },
  // TES-722: Notion's basic blocks
  callout: { title: 'Callout', description: 'A highlighted note: info, note, success or warning', category: 'Basic blocks', keywords: 'note tip info warning alert box highlight admonition aside' },
  divider: { title: 'Divider', description: 'A line between sections', category: 'Basic blocks', keywords: 'separator line rule hr break horizontal section' },
  toggle: { title: 'Toggle', description: 'A title that opens to show more', category: 'Basic blocks', keywords: 'collapse expand details accordion summary fold disclosure faq' },
  tableOfContents: { title: 'Table of contents', description: 'The headings of this text, as links', category: 'Advanced', keywords: 'toc contents outline headings navigation index' },
  // TES-723
  columns: { title: 'Columns', description: 'Two to four columns side by side; they stack on phones', category: 'Advanced', keywords: 'columns layout side by side grid two three four split multi column' },
  equation: { title: 'Block equation', description: 'A TeX equation, rendered', category: 'Advanced', keywords: 'math latex tex katex formula equation mathjax' },
  button: { title: 'Button', description: 'A call to action that links to a page or URL', category: 'Advanced', keywords: 'button cta call to action link sign up get started' },
  breadcrumb: { title: 'Breadcrumb', description: 'Where this page sits in its page tree', category: 'Advanced', keywords: 'breadcrumbs trail path navigation parent pages hierarchy' },
  // TES-522 (0.77): a view of another database (its rows, in the view's layout)
  // TES-482 (N4): the same content in many pages (Notion's synced block)
  syncedBlock: { title: 'Synced block', description: 'Content shared by many pages: edit the original once, every page changes', category: 'Advanced', keywords: 'synced sync shared reusable snippet partial include transclude notion same content everywhere' },
  databaseView: { title: 'Linked view', description: 'A view of another database: its rows in a table, board, list, calendar or chart', category: 'Database', keywords: 'database view linked table board list gallery calendar timeline map chart tasks notion data source' },
}

/** Name-based hints for schema objects without a description or icon: their picture, heading and search words. */
const OBJECT_HINTS: { re: RegExp; icon: string; category: string; keywords: string }[] = [
  { re: /callout|admonition|alert|notice|tip|warning|note|aside/i, icon: 'callout', category: 'Callouts', keywords: 'note tip info warning alert box highlight' },
  { re: /divider|separator|^hr$|rule|spacer|break/i, icon: 'divider', category: 'Structure', keywords: 'separator line rule hr break section' },
  { re: /faq|question|accordion/i, icon: 'faq', category: 'Structure', keywords: 'questions answers accordion frequently asked' },
  { re: /button|cta|calltoaction/i, icon: 'button', category: 'Callouts', keywords: 'button call to action link cta' },
  { re: /quote|testimonial/i, icon: 'quote', category: 'Callouts', keywords: 'quote citation testimonial pull quote' },
  { re: /video|audio|podcast|youtube|vimeo/i, icon: 'video', category: 'Media', keywords: 'video audio media player' },
]
/** More items than this and `filter: "auto"` shows the search box. */
export const AUTO_FILTER_THRESHOLD = 5

/** The field's `options.insertMenu`, normalised (Sanity's defaults: list view, icons on, filter "auto"). */
export function insertMenuOptions(field: Field, itemCount: number): PTInsertMenu {
  const m = field?.options?.insertMenu
  const menu = m && typeof m === 'object' && !Array.isArray(m) ? m : {}
  const filter = menu.filter === true || menu.filter === false ? menu.filter : itemCount > AUTO_FILTER_THRESHOLD
  const groups = (Array.isArray(menu.groups) ? menu.groups : [])
    .filter((g: any) => g && typeof g.name === 'string' && g.name)
    .map((g: any) => ({ name: g.name as string, title: typeof g.title === 'string' && g.title ? g.title : sentenceCase(g.name), of: Array.isArray(g.of) ? g.of.filter((x: unknown) => typeof x === 'string') : [] }))
  const views = (Array.isArray(menu.views) ? menu.views : [])
    .map((v: any) => v?.name).filter((n: unknown): n is 'list' | 'grid' => n === 'list' || n === 'grid')
  return { filter, showIcons: menu.showIcons !== false, groups, views: views.length ? [...new Set(views)] as ('list' | 'grid')[] : ['list'] }
}

function pluginBlocks(plugins: StudioPluginLike[] | undefined): Map<string, PluginBlock & { plugin: string }> {
  const out = new Map<string, PluginBlock & { plugin: string }>()
  for (const p of plugins ?? []) {
    for (const b of Array.isArray(p?.def?.portableTextBlocks) ? p.def.portableTextBlocks : []) {
      if (b && typeof b.type === 'string' && !out.has(b.type)) out.set(b.type, { ...b, plugin: p.name }) // first plugin wins
    }
  }
  return out
}

function item(m: Member, schema: SchemaLike | undefined, blocks: Map<string, PluginBlock & { plugin: string }>, inline: boolean): PTInsertItem {
  const type = memberName(m)
  const named = schema?.types?.find((t) => t.name === m.type)
  const plug = blocks.get(type)
  // As on the server, a schema object type wins over a built-in type of the same name.
  const kind = named?.type === 'object' ? 'object' : BUILTIN.has(m.type) ? m.type : named ? named.type : m.type
  const builtin = BUILTIN_BLOCKS[kind]
  const fields = m.fields ?? named?.fields ?? []
  const hint = kind === 'object' ? OBJECT_HINTS.find((h) => h.re.test(type) || h.re.test(m.type)) ?? (fields.some((f) => f.name === 'tone') ? OBJECT_HINTS[0] : undefined) : undefined
  const out: PTInsertItem = {
    type,
    title: m.title || (m.name ? sentenceCase(m.name) : named?.title || (named ? undefined : builtin?.title) || sentenceCase(m.type)),
    kind,
    category: m.preview?.category || builtin?.category || hint?.category || 'Blocks',
    keywords: `${builtin?.keywords ?? ''} ${hint?.keywords ?? ''}`.trim(),
  }
  // TES-722: Notion's place for built-in blocks, and for schema objects named like one (the demo's callout and divider).
  const slot = kind === 'object' ? (type === 'callout' || type === 'divider' ? NOTION_SLOTS[type] : undefined) : NOTION_SLOTS[kind]
  if (slot && !m.preview?.category) { out.category = slot.category; out.rank = slot.rank }
  if (hint) out.iconHint = hint.icon
  const description = m.description || m.preview?.description || named?.description || builtin?.description
    || (kind === 'object' && fields.length ? fields.slice(0, 4).map((f) => sentenceCase(f.name)).join(', ') : undefined)
  if (description) out.description = description
  const icon = plug?.icon ?? m.icon ?? named?.icon
  if (icon) out.icon = icon
  const image = plug?.insertMenu?.image || m.preview?.image
  if (image) out.image = image
  if (plug) out.plugin = plug.plugin
  if (inline) out.inline = true
  return out
}

/**
 * The insert items of a Portable Text field, in the order of its `of` (block objects), then the inline objects of its
 * `block` member. Studio plugins enabled for the project add icons, descriptions, grid images and a default group to
 * the types they register; the types themselves always come from the schema (a plugin cannot add a member).
 */
export function ptInsertItems(field: Field, studioPlugins?: StudioPluginLike[], schema?: SchemaLike): PTInsertItem[] {
  const of = Array.isArray(field?.of) ? field.of : []
  const blocks = pluginBlocks(studioPlugins)
  const blockMember = of.find((m) => m?.type === 'block')
  const items = [
    ...of.filter((m) => m && m.type !== 'block').map((m) => item(m, schema, blocks, false)),
    // TES-482: a mention is typed ("@", "[["), not picked from the insert menu.
    ...(Array.isArray(blockMember?.of) ? blockMember.of : []).filter((m) => m && !(m.type === 'mention' && !m.name)).map((m) => item(m, schema, blocks, true)),
  ]
  const { groups } = insertMenuOptions(field, items.length)
  for (const it of items) {
    const listed = groups.filter((g) => g.of.includes(it.type)).map((g) => g.name)
    if (listed.length) { it.groups = listed; it.group = listed[0] }
    else if (!groups.length) {
      const g = blocks.get(it.type)?.insertMenu?.group
      if (g) { it.group = g; it.groups = [g] }
    }
    // A declared or plugin group is also the heading the item is listed under.
    if (it.group) it.category = groups.find((g) => g.name === it.group)?.title ?? sentenceCase(it.group)
  }
  return items
}

/** Items under their headings: CATEGORY_ORDER first, then others in order of first use; schema order inside a heading. */
export function byCategory<T extends { category?: string }>(items: T[]): { category: string; items: T[] }[] {
  const groups = new Map<string, T[]>()
  for (const it of items) { const c = it.category || 'Blocks'; groups.set(c, [...(groups.get(c) ?? []), it]) }
  const rank = (c: string) => { const i = CATEGORY_ORDER.indexOf(c); return i < 0 ? CATEGORY_ORDER.length : i }
  // TES-722: inside a heading, Notion's order first (items with a rank), then the others in schema order.
  const inOrder = (list: T[]) => list.map((it, i) => ({ it, i, r: (it as { rank?: number }).rank ?? 1000 })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.it)
  return [...groups.entries()].map(([category, list], i) => ({ category, items: list, i }))
    .sort((a, b) => rank(a.category) - rank(b.category) || a.i - b.i)
    .map(({ category, items: list }) => ({ category, items: inOrder(list) }))
}

/** The block member of a given kind (`gallery`, `image`, `embed`) a field allows, for drops and pastes. */
export function blockTypeFor(items: Pick<PTInsertItem, 'type' | 'kind' | 'inline'>[], kind: string): string | undefined {
  return items.find((it) => !it.inline && it.kind === kind)?.type
}

/** Items shown under a group tab (`null` = all) and a filter text. */
export function filterInsertItems(items: PTInsertItem[], group: string | null, query = ''): PTInsertItem[] {
  const q = query.trim().toLowerCase()
  return items.filter((it) => (group === null || (it.groups ?? []).includes(group))
    && (!q || it.title.toLowerCase().includes(q) || it.type.toLowerCase().includes(q) || (it.description ?? '').toLowerCase().includes(q) || (it.keywords ?? '').includes(q)))
}

/**
 * The group tabs to show: the field's `insertMenu.groups`, or (without them) the plugins' `insertMenu.group` names in
 * order of first use. Empty when nothing is grouped.
 */
export function insertGroups(field: Field, items: PTInsertItem[]): { name: string; title: string }[] {
  const declared = insertMenuOptions(field, items.length).groups
  if (declared.length) return declared.map(({ name, title }) => ({ name, title }))
  const seen: string[] = []
  for (const it of items) if (it.group && !seen.includes(it.group)) seen.push(it.group)
  return seen.map((name) => ({ name, title: sentenceCase(name) }))
}
