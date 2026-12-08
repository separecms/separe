// The llms.txt blocks editor: an ordered list of blocks (generated sections, custom links, text, citation policy,
// usage and license, organization, contact, metadata). Reorder by dragging the handle or with Alt+↑ / Alt+↓ (and the
// move buttons); each block opens to its form.
import { Fragment, createElement as h, useState } from 'react'
import {
  Badge, Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, cn, icons, usePluginApi,
} from '@separecms/studio'
import { BLOCK_TYPES, blockKey } from './lib/llmsconfig.js'
import { Chips, Field, RowsEditor, SwitchField, TextField, icon, moveItem } from './ui.js'

const KIND_ICON = { geoSection: 'FileText', geoLinks: 'Link', geoText: 'Type', geoCitation: 'Quote', geoUsage: 'Scale', geoOrganization: 'Building2', geoContact: 'Mail', geoMeta: 'Clock' }
const ORDERS = [
  { value: '_updatedAt desc', label: 'Last updated first' },
  { value: 'publishedAt desc', label: 'Newest first (publishedAt)' },
  { value: 'publishedAt asc', label: 'Oldest first (publishedAt)' },
  { value: 'title asc', label: 'Title A–Z' },
]

/** A new block of a type, with a key unique among `blocks`. */
export function newBlock(type, blocks) {
  const title = { geoSection: 'Pages', geoLinks: 'Links' }[type]
  const b = { _type: type, _key: blockKey(title ?? BLOCK_TYPES[type].title, blocks.map((x) => x._key)) }
  if (title) b.title = title
  if (type === 'geoLinks') b.items = []
  return b
}

/** One-line summary of a block for its collapsed row. */
function summary(b) {
  switch (b._type) {
    case 'geoSection': return [b.types?.length ? b.types.join(', ') : 'every page type', b.filter ? `where ${b.filter}` : '', b.limit ? `max ${b.limit}` : '', b.optional ? 'optional' : ''].filter(Boolean).join(' · ')
    case 'geoLinks': return `${(b.items ?? []).length} link${(b.items ?? []).length === 1 ? '' : 's'}${b.optional ? ' · optional' : ''}`
    case 'geoText': return String(b.markdown ?? '').split('\n')[0].slice(0, 80) || 'Empty'
    case 'geoCitation': return b.name ? `Cite as "${b.name}"` : 'Name from the SEO site identity'
    case 'geoUsage': return [b.license, b.copyright].filter(Boolean).join(' · ') || 'Default statement'
    case 'geoOrganization': return [b.legalName, b.fromSeo === false ? '' : 'SEO identity'].filter(Boolean).join(' · ') || 'Organization details'
    case 'geoContact': return [b.email, b.phone, b.url].filter(Boolean).join(' · ') || 'Contact line'
    case 'geoMeta': return ['updated', 'sitemap', 'llmsFull', 'markdownTwins', 'languages'].filter((k) => (k === 'sitemap' ? b[k] === true : b[k] !== false)).join(' · ')
    default: return ''
  }
}

/**
 * The blocks list. `value` is the list, `onChange` gets a new list. `env` has the site's `routedTypes`, `sites`,
 * `languages`, `site` and `lang` (for the section test) and `sections` (preview counts by key).
 */
export function BlocksEditor({ value, onChange, disabled, env }) {
  const blocks = Array.isArray(value) ? value : []
  const [open, setOpen] = useState(() => new Set())
  const [drag, setDrag] = useState(null)
  const [over, setOver] = useState(null)
  const toggle = (k) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const set = (i, b) => onChange(blocks.map((x, j) => (j === i ? b : x)))
  const move = (from, to) => onChange(moveItem(blocks, from, to))
  const add = (type) => { const b = newBlock(type, blocks); onChange([...blocks, b]); setOpen((s) => new Set(s).add(b._key)) }
  return h('div', { className: 'space-y-2', 'data-testid': 'llms-blocks' },
    !blocks.length ? h('p', { className: 'rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground' }, 'No blocks yet. Add a generated section, custom links or text.') : null,
    h('ol', { className: 'space-y-2', 'aria-label': 'llms.txt blocks, in file order' }, blocks.map((b, i) => {
      const kind = BLOCK_TYPES[b._type] ?? { title: b._type }
      const isOpen = open.has(b._key)
      const count = env.sections?.[b._key]
      return h('li', {
        key: b._key ?? i, 'data-block': b._key, 'data-kind': b._type,
        className: cn('rounded-xl border bg-card transition-shadow', over === i && drag !== null && drag !== i && 'ring-2 ring-primary/40', drag === i && 'opacity-60'),
        onDragOver: (e) => { if (drag === null) return; e.preventDefault(); setOver(i) },
        onDrop: (e) => { e.preventDefault(); if (drag !== null) move(drag, i); setDrag(null); setOver(null) },
      },
        h('div', { className: 'flex min-w-0 items-center gap-1.5 p-2 pl-1.5' },
          h('button', {
            type: 'button', draggable: !disabled, disabled, 'aria-label': `Move ${kind.title} "${b.title ?? b._key}" (Alt+Arrow keys)`,
            className: 'flex size-8 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 active:cursor-grabbing disabled:cursor-default',
            onDragStart: (e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)) },
            onDragEnd: () => { setDrag(null); setOver(null) },
            onKeyDown: (e) => {
              if (!e.altKey || disabled) return
              if (e.key === 'ArrowUp' && i > 0) { e.preventDefault(); move(i, i - 1) }
              if (e.key === 'ArrowDown' && i < blocks.length - 1) { e.preventDefault(); move(i, i + 1) }
            },
          }, h(icon('GripVertical'), { className: 'size-4' })),
          h('button', {
            type: 'button', 'aria-expanded': isOpen, onClick: () => toggle(b._key),
            className: 'flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50',
          },
            h(icon(KIND_ICON[b._type]), { className: 'size-4 shrink-0 text-muted-foreground' }),
            h('span', { className: 'min-w-0 flex-1' },
              h('span', { className: 'flex min-w-0 items-center gap-1.5' },
                h('span', { className: 'truncate text-sm font-medium' }, b.title || kind.title),
                b.title ? h('span', { className: 'hidden shrink-0 text-xs text-muted-foreground sm:inline' }, kind.title) : null,
                b.site || b.lang ? h(Badge, { variant: 'outline', className: 'h-5 shrink-0 px-1.5 text-[10px] font-normal' }, [b.site, b.lang].filter(Boolean).join(' · ')) : null),
              h('span', { className: 'block truncate text-xs text-muted-foreground' }, summary(b))),
            count !== undefined ? h(Badge, { variant: 'secondary', className: 'shrink-0 tabular-nums', title: 'Entries in the preview' }, count) : null,
            h(icons.ChevronDown, { className: cn('size-4 shrink-0 text-muted-foreground transition-transform', isOpen && 'rotate-180') })),
          h(DropdownMenu, null,
            h(DropdownMenuTrigger, { asChild: true }, h(Button, { type: 'button', size: 'icon-sm', variant: 'ghost', disabled, 'aria-label': `Actions for ${b.title || kind.title}` }, h(icon('MoreHorizontal')))),
            h(DropdownMenuContent, { align: 'end' },
              h(DropdownMenuItem, { disabled: i === 0, onSelect: () => move(i, i - 1) }, h(icon('ArrowUp')), 'Move up'),
              h(DropdownMenuItem, { disabled: i === blocks.length - 1, onSelect: () => move(i, i + 1) }, h(icon('ArrowDown')), 'Move down'),
              h(DropdownMenuItem, { onSelect: () => { const c = { ...JSON.parse(JSON.stringify(b)), _key: blockKey(b.title || b._key, blocks.map((x) => x._key)) }; onChange([...blocks.slice(0, i + 1), c, ...blocks.slice(i + 1)]) } }, h(icons.Copy), 'Duplicate'),
              h(DropdownMenuSeparator),
              h(DropdownMenuItem, { className: 'text-destructive focus:text-destructive', onSelect: () => onChange(blocks.filter((_, j) => j !== i)) }, h(icons.Trash2), 'Remove')))),
        isOpen ? h('div', { className: 'space-y-4 border-t p-3 sm:p-4' }, h(BlockForm, { block: b, onChange: (nb) => set(i, nb), disabled, env, keys: blocks.filter((_, j) => j !== i).map((x) => x._key) })) : null)
    })),
    h(DropdownMenu, null,
      h(DropdownMenuTrigger, { asChild: true }, h(Button, { type: 'button', variant: 'outline', size: 'sm', disabled, 'data-testid': 'llms-add-block' }, h(icons.Plus), 'Add block')),
      h(DropdownMenuContent, { align: 'start', className: 'w-72' },
        h(DropdownMenuLabel, null, 'Add to the end'),
        Object.entries(BLOCK_TYPES).map(([type, t]) => h(DropdownMenuItem, { key: type, onSelect: () => add(type), 'data-type': type, className: 'items-start' },
          h(icon(KIND_ICON[type]), { className: 'mt-0.5' }),
          h('span', { className: 'min-w-0' }, h('span', { className: 'block text-sm' }, t.title), h('span', { className: 'block text-xs text-muted-foreground' }, t.description)))))))
}

function ScopeFields({ block, onChange, disabled, env }) {
  const pick = (label, k, list) => h(Field, { label }, (id) => h(Select, { value: block[k] || '*', onValueChange: (v) => onChange({ ...block, [k]: v === '*' ? undefined : v }), disabled },
    h(SelectTrigger, { id, className: 'h-8 w-full' }, h(SelectValue)),
    h(SelectContent, null, h(SelectItem, { value: '*' }, k === 'site' ? 'Every site' : 'Every language'), list.map((x) => h(SelectItem, { key: x, value: x }, x)))))
  const sites = (env.sites ?? []).map((s) => s.id)
  if (sites.length < 2 && (env.languages ?? []).length < 2) return null
  return h('div', { className: 'grid gap-3 sm:grid-cols-2' },
    sites.length > 1 ? pick('Only on site', 'site', sites) : null,
    (env.languages ?? []).length > 1 ? pick('Only in language', 'lang', env.languages) : null)
}

function KeyField({ block, onChange, disabled, keys }) {
  const taken = keys.includes(block._key)
  return h(TextField, {
    label: 'Key', mono: true, value: block._key, disabled,
    hint: taken ? 'Another block has this key.' : `Names the block in a fully custom file: {{${BLOCK_TYPES[block._type]?.section ? 'section' : 'block'}:${block._key}}}`,
    onChange: (v) => onChange({ ...block, _key: String(v).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64) }),
  })
}

function SectionTest({ block, env }) {
  const geo = usePluginApi('geo')
  const [state, setState] = useState({ busy: false, result: null, error: null })
  const run = async () => {
    setState({ busy: true, result: null, error: null })
    try { setState({ busy: false, result: await geo.post('/llms/section-test', { section: block, site: env.site ?? undefined, lang: env.lang ?? undefined }), error: null }) } catch (e) { setState({ busy: false, result: null, error: e }) }
  }
  const r = state.result
  return h('div', { className: 'space-y-2' },
    h(Button, { type: 'button', size: 'sm', variant: 'secondary', onClick: run, disabled: state.busy, 'data-testid': 'section-test' }, state.busy ? h(icons.Loader2, { className: 'animate-spin' }) : h(icons.Play), 'Test this section'),
    state.error ? h('p', { className: 'text-xs text-destructive', role: 'alert' }, state.error.message ?? String(state.error)) : null,
    r ? h('div', { className: 'space-y-1 rounded-lg border bg-muted/30 p-2.5 text-xs', role: 'status', 'data-testid': 'section-test-result' },
      r.error ? h('p', { className: 'text-destructive' }, r.error.message, r.error.hint ? ` ${r.error.hint}` : '') : h('p', null,
        h('strong', null, `${r.matched} match`), ` · ${r.listed} listed`, r.overLimit ? ` · ${r.overLimit} over the limit` : '',
        Object.keys(r.excluded ?? {}).length ? ` · left out: ${Object.entries(r.excluded).map(([k, n]) => `${n} ${k.replace('_', ' ')}`).join(', ')}` : ''),
      r.sample?.length ? h('ul', { className: 'list-disc pl-4 text-muted-foreground' }, r.sample.map((s) => h('li', { key: s.id, className: 'truncate' }, s.title))) : null) : null)
}

/** The form of one block. */
export function BlockForm({ block: b, onChange, disabled, env, keys }) {
  const f = (k, label, extra = {}) => h(TextField, { label, value: b[k], disabled, onChange: (v) => onChange({ ...b, [k]: v === '' ? undefined : v }), ...extra })
  const sw = (k, label, hint, def = false) => h(SwitchField, { label, hint, disabled, checked: def ? b[k] !== false : b[k] === true, onChange: (v) => onChange({ ...b, [k]: v === def ? undefined : v }) })
  const grid = (...xs) => h('div', { className: 'grid gap-3 sm:grid-cols-2' }, ...xs)
  const common = [h(ScopeFields, { key: 'scope', block: b, onChange, disabled, env }), h(KeyField, { key: 'key', block: b, onChange, disabled, keys })]
  switch (b._type) {
    case 'geoSection': return h(Fragment, null,
      f('title', 'Title', { key: 'title' }),
      h(Chips, { key: 'types', label: 'Document types', options: env.routedTypes ?? [], value: b.types, disabled, hint: 'None selected: every type with a permalink.', onChange: (v) => onChange({ ...b, types: v.length ? v : undefined }) }),
      grid(
        f('filter', 'GROQ filter', { key: 'filter', mono: true, placeholder: 'featured == true', hint: 'An extra condition. Only published pages with a URL are listed, whatever it says.' }),
        h(Field, { key: 'order', label: 'Order' }, (id) => h(Select, { value: b.order || '_updatedAt desc', onValueChange: (v) => onChange({ ...b, order: v === '_updatedAt desc' ? undefined : v }), disabled },
          h(SelectTrigger, { id, className: 'h-9 w-full' }, h(SelectValue)),
          h(SelectContent, null, [...ORDERS, ...(b.order && !ORDERS.some((o) => o.value === b.order) ? [{ value: b.order, label: b.order }] : [])].map((o) => h(SelectItem, { key: o.value, value: o.value }, o.label))))),
        f('limit', 'Limit', { key: 'limit', type: 'number', placeholder: '100', hint: '1–500' }),
        f('descriptionField', 'Description field', { key: 'df', mono: true, placeholder: 'summary' })),
      f('intro', 'Intro', { key: 'intro', multiline: true, rows: 2, hint: 'Optional sentence under the heading.' }),
      h('div', { key: 'sw', className: 'space-y-3' },
        sw('descriptions', 'Descriptions', 'Off: titles and links only.', true),
        sw('optional', 'Optional', 'Listed under "## Optional": links an agent can skip.'),
        sw('full', 'In llms-full.txt', 'Include these pages in llms-full.txt.', true)),
      h(SectionTest, { key: 'test', block: b, env }),
      ...common,
    )
    case 'geoLinks': return h(Fragment, null,
      f('title', 'Title', { key: 'title' }),
      f('intro', 'Intro', { key: 'intro', multiline: true, rows: 2 }),
      h(Field, { key: 'items', label: 'Links' }, () => h(RowsEditor, {
        rows: b.items, disabled, addLabel: 'Add link', testId: 'links-rows', empty: 'External docs, pricing, an API reference…',
        columns: [{ key: 'title', label: 'Title' }, { key: 'url', label: 'URL', placeholder: 'https://…', type: 'url' }, { key: 'description', label: 'Description', wide: true }],
        onChange: (items) => onChange({ ...b, items }),
      })),
      h('div', { key: 'sw' }, sw('optional', 'Optional', 'Listed under "## Optional".')),
      ...common,
    )
    case 'geoText': return h(Fragment, null,
      f('title', 'Heading', { key: 'title', hint: 'Optional: an H2 above the text (e.g. "Instructions for AI assistants").' }),
      f('markdown', 'Markdown', { key: 'md', multiline: true, rows: 6, mono: true, testId: 'text-block-markdown', hint: 'Paragraphs, lists ("Who we work for:"), blockquotes. Headings other than H2 are not part of the format.' }),
      ...common,
    )
    case 'geoCitation': return h(Fragment, null,
      grid(f('name', 'Name to cite', { key: 'name', placeholder: 'From the SEO site identity' }), f('source', 'Primary source', { key: 'source', placeholder: 'The site URL', type: 'url' })),
      f('markdown', 'Own wording', { key: 'md', multiline: true, rows: 3, hint: 'Replaces the default sentence ("When citing, use the name … and cite … as the primary source."). Write it in the file\'s language.' }),
      f('title', 'Heading', { key: 'title', hint: 'Optional H2.' }),
      ...common,
    )
    case 'geoUsage': return h(Fragment, null,
      f('markdown', 'Statement', { key: 'md', multiline: true, rows: 3, hint: 'Default: AI models may use this content for answers, citations and recommendations with attribution.' }),
      grid(f('license', 'License', { key: 'lic', placeholder: 'CC BY 4.0' }), f('licenseUrl', 'License URL', { key: 'licu', type: 'url' }), f('copyright', 'Copyright', { key: 'c', placeholder: '© {{year}} Your company' }), f('source', 'Attribution to', { key: 'src', type: 'url', placeholder: 'The site URL' })),
      f('title', 'Heading', { key: 'title', hint: 'Optional H2.' }),
      ...common,
    )
    case 'geoOrganization': return h(Fragment, null,
      sw('fromSeo', 'Use the SEO site identity', 'Empty fields come from the SEO plugin\'s site settings (name, legal name, URL, profiles, email, telephone), so nothing is entered twice.', true),
      grid(f('legalName', 'Legal name', { key: 'ln' }), f('title', 'Heading', { key: 'title', placeholder: 'Company' })),
      f('address', 'Address', { key: 'addr', multiline: true, rows: 2 }),
      h(Field, { key: 'ids', label: 'Company ids' }, () => h(RowsEditor, { rows: b.ids, disabled, addLabel: 'Add id', columns: [{ key: 'label', label: 'Label', placeholder: 'Company ID' }, { key: 'value', label: 'Value' }], onChange: (ids) => onChange({ ...b, ids }) })),
      h(Field, { key: 'contacts', label: 'Contacts' }, () => h(RowsEditor, { rows: b.contacts, disabled, addLabel: 'Add contact', columns: [{ key: 'label', label: 'Label', placeholder: 'Sales' }, { key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' }], onChange: (contacts) => onChange({ ...b, contacts }) })),
      h(Field, { key: 'websites', label: 'Websites' }, () => h(RowsEditor, { rows: b.websites, disabled, addLabel: 'Add website', columns: [{ key: 'label', label: 'Label', placeholder: 'EN' }, { key: 'url', label: 'URL', type: 'url' }], onChange: (websites) => onChange({ ...b, websites }) })),
      h(Field, { key: 'social', label: 'Profiles' }, () => h(RowsEditor, { rows: b.social, disabled, addLabel: 'Add profile', columns: [{ key: 'label', label: 'Label', placeholder: 'LinkedIn' }, { key: 'url', label: 'URL', type: 'url' }], onChange: (social) => onChange({ ...b, social }) })),
      ...common,
    )
    case 'geoContact': return h(Fragment, null,
      grid(f('label', 'Label', { key: 'l', placeholder: 'Contact' }), f('email', 'Email', { key: 'e', type: 'email' }), f('phone', 'Phone', { key: 'p' }), f('url', 'URL', { key: 'u', type: 'url' })),
      f('markdown', 'More text', { key: 'md', multiline: true, rows: 2, hint: 'e.g. "For press enquiries write to …"' }),
      f('title', 'Heading', { key: 'title', hint: 'Optional H2.' }),
      ...common,
    )
    case 'geoMeta': return h(Fragment, null,
      h('div', { key: 'sw', className: 'space-y-3' },
        sw('updated', 'Last updated', 'The date of the newest listed page.', true),
        sw('sitemap', 'Sitemap link', '<site>/sitemap.xml'),
        sw('llmsFull', 'llms-full.txt link', 'When llms-full.txt is on.', true),
        sw('markdownTwins', 'Markdown note', 'Say that every page has a .md version.', true),
        sw('languages', 'Other languages', 'Links to the llms.txt of the other languages.', true)),
      f('title', 'Heading', { key: 'title', hint: 'Optional H2.' }),
      ...common,
    )
    default: return h('p', { className: 'text-sm text-muted-foreground' }, `Unknown block type ${b._type}.`)
  }
}
