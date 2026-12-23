// The builder of a template: its name, the picture, the colour behind the text and the blocks on the left; the card of a
// real page on the right, drawn again with every change, with two pages that are hard for a template under it. The
// server checks the template while it is edited (a dry run) and says how many live pages a save changes.
import { createElement as h, Fragment, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardHeader, CardTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  EmptyState, Input, Label, SaveBar, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SettingsChoices, SortableTree, api, cn, confirmDialog,
  describeError, icons, toast, usePluginApi, useProject, useQuery, useQueryClient,
} from '@separecms/studio'
import { templateNameFor } from '../lib/templates.js'
import { BLOCKS, ZONES, addRow, missingIn, moveRow, ready, toRows, toZones, whyNot } from './blocks.js'
import { PagePicker } from './preview.js'
import { CardImage, NAME, TemplateSketch, overviewKey, plural, previewSrc, usedByWords, useDebounced } from './shared.js'

const PLACES = [['right', 'On the right'], ['left', 'On the left'], ['behind', 'Behind the text'], ['none', 'No picture']]
const SIZES = [{ value: 's', title: 'S' }, { value: 'm', title: 'M' }, { value: 'l', title: 'L' }]
const clean = (block) => Object.fromEntries(Object.entries(block).filter(([, v]) => v !== '' && v !== undefined && v !== null))
const state = ({ title = '', layout }) => ({ title, place: layout.image?.place ?? 'none', size: layout.image?.size ?? 'half', ground: layout.ground ?? 'background', rows: toRows(layout) })
const layoutFrom = (s, zones = toZones(s.rows)) => ({ image: { place: s.place, ...(s.place === 'left' || s.place === 'right' ? { size: s.size } : {}) }, ground: s.ground, ...Object.fromEntries(Object.entries(zones).map(([z, list]) => [z, list.map(clean)])) })
const said = (s) => JSON.stringify([s.title.trim(), layoutFrom(s)])

/** The settings of one block, under its row. */
function BlockSettings({ id, block, onChange, fields, typeTitle }) {
  const set = (patch) => onChange({ ...block, ...patch })
  const lines = (max, note) => h('div', { className: 'space-y-1.5' }, h(Label, { id: `${id}-lines`, className: 'text-xs' }, 'Lines at most'),
    h(SettingsChoices, { label: 'Lines at most', layout: 'segmented', choices: Array.from({ length: max }, (_, i) => ({ value: i + 1, title: String(i + 1) })), value: block.lines, onChange: (v) => set({ lines: Number(v ?? block.lines) }) }), note ? h('p', { className: 'text-xs text-muted-foreground' }, note) : null)
  const panel = (...children) => h('div', { className: 'mb-1 ml-5 space-y-3 rounded-md border bg-muted/30 p-3', 'data-testid': `og-block-settings-${block.block}` }, ...children)
  switch (block.block) {
    case 'title': return panel(
      h('div', { className: 'space-y-1.5' }, h(Label, { className: 'text-xs' }, 'Size'), h(SettingsChoices, { label: 'Size', layout: 'segmented', choices: SIZES, value: block.size ?? 'm', onChange: (v) => set({ size: v ?? 'm' }) }), h('p', { className: 'text-xs text-muted-foreground' }, 'A long title gets smaller by itself.')),
      lines(5))
    case 'subtitle': return panel(lines(4))
    case 'text': return panel(h('div', { className: 'space-y-1.5' }, h(Label, { htmlFor: `${id}-text`, className: 'text-xs' }, 'Text'), h(Input, { id: `${id}-text`, autoFocus: !block.text, value: block.text ?? '', maxLength: 80, placeholder: 'Free delivery', className: 'h-8', onChange: (e) => set({ text: e.target.value }) })))
    case 'field': {
      const known = !block.field || fields.some((f) => f.name === block.field)
      return panel(
        h('div', { className: 'space-y-1.5' }, h(Label, { htmlFor: `${id}-field`, className: 'text-xs' }, 'Field'),
          h(Select, { value: block.field ?? '', onValueChange: (v) => set({ field: v }) },
            h(SelectTrigger, { id: `${id}-field`, className: cn('h-8 w-full min-w-0', !known && 'border-destructive') }, h(SelectValue, { placeholder: 'Choose a field' })),
            h(SelectContent, null, known ? null : h(SelectItem, { value: block.field }, block.field),
              fields.map((f) => h(SelectItem, { key: f.name, value: f.name }, f.title)))),
          h('p', { className: cn('text-xs', known ? 'text-muted-foreground' : 'text-destructive') }, !known ? `${typeTitle || 'This type'} has no public field “${block.field}”. Its cards leave the block out.` : fields.length ? `Public fields of ${typeTitle}. A page where it is empty leaves the block out.` : `${typeTitle || 'This page'} has no field a card can show.`)),
        h('div', { className: 'grid grid-cols-2 gap-2' }, [['before', 'Before it', 'From'], ['after', 'After it', 'a month']].map(([k, label, example]) => h('div', { key: k, className: 'space-y-1.5' },
          h(Label, { htmlFor: `${id}-${k}`, className: 'text-xs' }, label), h(Input, { id: `${id}-${k}`, value: block[k] ?? '', maxLength: 20, placeholder: example, className: 'h-8', onChange: (e) => set({ [k]: e.target.value }) })))))
    }
    default: return null
  }
}
const HAS_SETTINGS = new Set(['title', 'subtitle', 'text', 'field'])

/** The blocks: one list with a heading for each part of the card. Drag, or Alt and the arrow keys, also across the headings. */
function Blocks({ rows, setRows, fields, typeTitle }) {
  const [open, setOpen] = useState(null)
  const summary = (b) => (b.block === 'title' ? `${(b.size ?? 'm').toUpperCase()}, ${plural(b.lines ?? 3, 'line')}` : b.block === 'subtitle' ? plural(b.lines ?? 2, 'line') : b.block === 'field' ? fields.find((f) => f.name === b.field)?.title ?? b.field ?? '' : b.block === 'text' ? b.text ?? '' : '')
  const remove = (id) => { setRows(rows.filter((r) => r.id !== id)); setOpen(null) }
  const add = (kind, zone) => { const r = addRow(rows, kind, zone); setRows(r.rows); setOpen(HAS_SETTINGS.has(kind) ? r.id : null) }
  const onMove = ({ id, index }) => { const r = moveRow(rows, id, index); if (r.why) toast.info(r.why); else if (r.rows !== rows) setRows(r.rows) }
  const zoneEnd = (row) => { const i = rows.indexOf(row), next = rows[i + 1]; if (next && !next.zone) return null; for (let j = i; j >= 0; j--) if (rows[j].zone) return rows[j].zone; return null }
  const addMenu = (zone) => h(DropdownMenu, null,
    h(DropdownMenuTrigger, { asChild: true }, h(Button, { type: 'button', variant: 'ghost', size: 'sm', className: 'mb-3 ml-5 h-7 text-muted-foreground', 'aria-label': `Add a block ${zone === 'middle' ? 'in the middle' : `at the ${zone}`}`, 'data-testid': `og-add-${zone}` }, h(icons.Plus, { 'aria-hidden': true }), 'Add a block')),
    h(DropdownMenuContent, { align: 'start', className: 'max-h-96 w-72' }, Object.entries(BLOCKS).map(([kind, b]) => {
      const why = whyNot(rows, kind, zone)
      return h(DropdownMenuItem, { key: kind, disabled: !!why, onSelect: () => add(kind, zone), className: 'flex-col items-start gap-0' }, h('span', null, b.label), h('span', { className: 'text-xs text-muted-foreground' }, why || b.help))
    })))
  return h(SortableTree, {
    items: rows, getId: (r) => r.id, getChildren: () => null, maxDepth: 1, variant: 'compact', label: 'Blocks of the card', testId: 'og-blocks', className: 'space-y-1',
    getLabel: (r) => (r.zone ? ZONES.find(([z]) => z === r.zone)[1] : BLOCKS[r.block.block]?.label ?? r.block.block), onMove,
    onRowKeyDown: (r, e) => { if (r.zone) return; if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(r.id) } else if (e.key === 'Enter' && HAS_SETTINGS.has(r.block.block)) { e.preventDefault(); setOpen(open === r.id ? null : r.id) } },
    renderRow: (r, st) => {
      if (r.zone) return h('span', { className: 'text-xs font-semibold text-muted-foreground' }, ZONES.find(([z]) => z === r.zone)[1])
      const b = r.block, label = BLOCKS[b.block]?.label ?? b.block, settings = HAS_SETTINGS.has(b.block), missing = missingIn(b)
      return h('div', { className: cn('flex h-8 min-w-0 flex-1 items-center gap-1 rounded-md border bg-card pl-1', open === r.id && 'border-primary'), 'data-testid': `og-block-${b.block}` },
        st.grip,
        settings ? h('button', { type: 'button', tabIndex: -1, 'aria-expanded': open === r.id, onClick: () => setOpen(open === r.id ? null : r.id), className: 'flex h-full min-w-0 flex-1 items-center gap-2 text-left text-sm outline-none' },
          h('span', { className: 'shrink-0' }, label), h('span', { className: cn('min-w-0 flex-1 truncate text-right text-xs', missing ? 'text-destructive' : 'text-muted-foreground') }, missing || summary(b)), h(open === r.id ? icons.ChevronDown : icons.ChevronRight, { className: 'size-3.5 shrink-0 text-muted-foreground', 'aria-hidden': true }))
          : h('span', { className: 'min-w-0 flex-1 truncate text-sm' }, label),
        h(Button, { type: 'button', variant: 'ghost', size: 'icon-xs', 'aria-label': `Remove ${label}`, onClick: () => remove(r.id) }, h(icons.X, { 'aria-hidden': true })))
    },
    renderAfter: (r) => {
      if (!r) return null
      const zone = zoneEnd(r)
      return h(Fragment, null,
        !r.zone && open === r.id ? h(BlockSettings, { id: `og-${r.id}`, block: r.block, fields, typeTitle, onChange: (block) => setRows(rows.map((x) => (x.id === r.id ? { ...x, block } : x))) }) : null,
        zone ? addMenu(zone) : null)
    },
  })
}

/** The document of a type with the longest title: what a template has to survive. */
function useLongest(type) {
  const { pid, ds } = useProject()
  return useQuery({
    queryKey: ['plugin', NAME, pid, ds, 'longest', type?.type], enabled: !!type?.mapping?.title?.expr,
    queryFn: () => api(`/p/${pid}/v1/data/query/${ds}`, { body: { query: `*[_type == $type]{_id, "t": coalesce(${type.mapping.title.expr}, "")} | order(length(t) desc)[0]{_id, t}`, params: { type: type.type }, perspective: 'drafts' } }).then((r) => (typeof r.result?.t === 'string' && r.result.t.length > 40 ? String(r.result._id).replace(/^drafts\./, '') : null)),
  })
}

/** A new template is used by nothing: choose what gets it, here. */
function UseItFor({ template, overview: o, onUse, busy }) {
  const types = o.types.filter((t) => t.covered && t.template?.source !== 'type')
  const choose = async (what, title, pages) => {
    if (await confirmDialog({ title: `Use ${template.title} for ${title}?`, description: `${pages ? `${plural(pages, 'published page')} ${pages === 1 ? 'gets' : 'get'} this card` : 'Its pages get this card'} at once. Networks show it when they read a page again.`, confirmLabel: 'Use it' })) onUse(what)
  }
  return h(Alert, { 'data-testid': 'og-not-used' }, h(icons.Info, { className: 'size-4' }), h(AlertTitle, null, 'No page uses this template yet'),
    h(AlertDescription, { className: 'space-y-2' }, h('p', null, 'Choose which pages get it. You can change that under Where cards are made.'),
      h(DropdownMenu, null,
        h(DropdownMenuTrigger, { asChild: true }, h(Button, { type: 'button', size: 'sm', disabled: busy }, busy ? h(icons.Loader2, { className: 'animate-spin', 'aria-hidden': true }) : null, 'Use it for…')),
        h(DropdownMenuContent, { align: 'start', className: 'max-h-80' },
          types.map((t) => h(DropdownMenuItem, { key: t.type, onSelect: () => choose({ type: t.type }, t.title, t.pages) }, t.title, h('span', { className: 'ml-auto pl-4 text-xs text-muted-foreground' }, plural(t.pages ?? 0, 'page')))),
          h(DropdownMenuItem, { onSelect: () => choose('default', 'every page without another template', 0) }, 'Every page without another template')))))
}

/**
 * `template`: the stored one, or null for a new one that starts from `start` (a layout); `useFor`: the type (or 'default')
 * a new one was asked for, which gets it with the first save.
 */
export function Builder({ overview: o, template, start, useFor, target: first, openTemplate, saveUse }) {
  const { pid, ds } = useProject()
  const cards = usePluginApi(NAME)
  const qc = useQueryClient()
  const [base, setBase] = useState(() => ({ revision: template?.revision ?? null, ...state(template ?? { layout: start }) }))
  const [s, setS] = useState(base)
  const nameField = useRef(null)
  const [error, setError] = useState(null)
  // An edit answers what the last save refused; a missing name stays marked until there is one.
  const set = (patch) => { setS((x) => ({ ...x, ...patch })); setError((e) => (e?.field === 'title' && !('title' in patch) ? e : null)) }
  const [conflict, setConflict] = useState(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => { if (!template) nameField.current?.focus() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const name = template?.name ?? templateNameFor(s.title, o.templates.map((t) => t.name))
  const dirty = !template || said(s) !== said(base)
  const layout = useMemo(() => layoutFrom(s, ready(toZones(s.rows))), [s])
  const drawn = useDebounced(layout, 350)
  const empty = !toZones(s.rows).top.length && !toZones(s.rows).middle.length && !toZones(s.rows).bottom.length

  // The page to look at: one that uses the template, the one the person looked at before, or any.
  const used = o.templates.find((t) => t.name === template?.name)?.usedBy?.types ?? []
  const types = o.types.filter((t) => t.covered).map((t) => t.type)
  const [target, setTarget] = useState(first && !first.empty ? first : null)
  const type = o.types.find((t) => t.type === target?.type) ?? null
  const typeTitle = (x) => o.types.find((t) => t.type === x)?.title ?? x
  const longest = useLongest(type)
  const src = (t, more) => previewSrc({ pid, ds, target: t, layout: drawn, ...more })

  // What the server says about it, without saving: how many live pages change, fields a type does not have.
  const check = useQuery({
    queryKey: ['plugin', NAME, pid, 'try-template', name, base.revision, JSON.stringify(drawn)], enabled: !!template && dirty && !empty, retry: false,
    queryFn: () => cards.put(`/cards/templates/${encodeURIComponent(name)}`, { title: s.title.trim() || template.title, layout: drawn, revision: base.revision, dryRun: true }),
  })
  const pages = template && dirty ? check.data?.pages ?? 0 : 0
  const warnings = check.data?.warnings ?? []

  const save = async (revision = base.revision) => {
    const title = s.title.trim()
    const missing = Object.values(toZones(s.rows)).flat().map((b) => (missingIn(b) ? `${BLOCKS[b.block].label}: ${missingIn(b).toLowerCase()}, or remove the block.` : '')).find(Boolean)
    if (!title) { setError({ field: 'title', message: 'Give the template a name.' }); nameField.current?.focus(); return }
    if (missing || empty) { setError({ message: missing || 'Add at least one block.' }); return }
    setError(null); setSaving(true)
    try {
      const r = await cards.put(`/cards/templates/${encodeURIComponent(name)}`, { title, layout: layoutFrom(s), revision })
      if (!template && useFor) await saveUse(useFor, name)
      setBase({ ...s, revision: r.template.revision }); setConflict(null)
      await qc.invalidateQueries({ queryKey: overviewKey(pid) })
      qc.invalidateQueries({ queryKey: ['plugin', NAME] })
      toast.success(`${title} saved`, { description: r.pages ? `${plural(r.pages, 'published page')} ${r.pages === 1 ? 'has' : 'have'} the new card now.` : !template && useFor ? `${useFor === 'default' ? 'Every page without another template' : typeTitle(useFor)} uses it now.` : undefined })
      if (!template) openTemplate(name)
    } catch (e) {
      if (e?.code === 'seo_template_changed') { setConflict(e.details?.template ?? { gone: true }); qc.invalidateQueries({ queryKey: overviewKey(pid) }) }
      else { const x = describeError(e); setError({ message: [x.title, x.description].filter(Boolean).join(' ') }) }
    } finally { setSaving(false) }
  }
  const loadTheirs = () => { const next = { revision: conflict.revision, ...state(conflict) }; setBase(next); setS(next); setConflict(null) }
  const [using, setUsing] = useState(false)
  const use = async (what) => { setUsing(true); await saveUse(what, name); setUsing(false) }
  const isUsed = !!template && !!usedByWords(o.templates.find((t) => t.name === template.name) ?? {})

  return h('div', { className: 'space-y-6', 'data-testid': 'og-builder' },
    conflict ? h(Alert, { variant: 'destructive', 'data-testid': 'og-template-conflict' }, h(icons.AlertTriangle, { className: 'size-4' }), h(AlertTitle, null, conflict.gone ? 'Somebody else deleted this template' : 'Somebody else changed this template while you worked on it'),
      h(AlertDescription, { className: 'space-y-2' }, h('p', null, conflict.gone ? 'Save it again as a new one, or leave it deleted.' : 'Take their version and lose your changes, or save yours over it.'),
        h('div', { className: 'flex flex-wrap gap-2' }, conflict.gone ? null : h(Button, { type: 'button', size: 'sm', variant: 'outline', onClick: loadTheirs }, 'Take their version'), h(Button, { type: 'button', size: 'sm', variant: 'outline', disabled: saving, onClick: () => save(conflict.gone ? null : conflict.revision) }, 'Save mine')))) : null,
    template && !dirty && !isUsed ? h(UseItFor, { template: { title: s.title }, overview: o, onUse: use, busy: using }) : null,
    h('div', { className: 'grid items-start gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]' },
      h('div', { className: 'min-w-0 space-y-6' },
        h(Card, null, h(CardContent, { className: 'gap-5' },
          h('div', { className: 'space-y-1.5' }, h(Label, { htmlFor: 'og-template-title' }, 'Name'),
            h(Input, { ref: nameField, id: 'og-template-title', value: s.title, maxLength: 80, placeholder: 'Such as Listing or Article', 'aria-invalid': error?.field === 'title' || undefined, onChange: (e) => set({ title: e.target.value }) }),
            error?.field === 'title' ? h('p', { className: 'text-xs text-destructive', role: 'alert' }, error.message) : null),
          h('div', { className: 'space-y-1.5' }, h(Label, { htmlFor: 'og-place' }, 'Picture'),
            h(Select, { value: s.place, onValueChange: (v) => set({ place: v }) }, h(SelectTrigger, { id: 'og-place', className: 'h-9 w-full' }, h(SelectValue)), h(SelectContent, null, PLACES.map(([v, l]) => h(SelectItem, { key: v, value: v }, l))))),
          s.place === 'left' || s.place === 'right' ? h('div', { className: 'space-y-1.5' }, h(Label, null, 'Picture width'), h(SettingsChoices, { label: 'Picture width', layout: 'segmented', choices: [{ value: 'third', title: 'Third' }, { value: 'half', title: 'Half' }], value: s.size, onChange: (v) => set({ size: v ?? 'half' }) })) : null,
          s.place !== 'behind' ? h('div', { className: 'space-y-1.5' }, h(Label, null, 'Behind the text'), h(SettingsChoices, { label: 'Behind the text', layout: 'segmented', choices: [{ value: 'background', title: 'Background' }, { value: 'accent', title: 'Accent' }], value: s.ground, onChange: (v) => set({ ground: v ?? 'background' }) })) : null)),
        h(Card, null, h(CardHeader, null, h(CardTitle, { className: 'text-base' }, 'Blocks')),
          h(CardContent, null, h(Blocks, { rows: s.rows, setRows: (rows) => set({ rows }), fields: type?.fields ?? [], typeTitle: type?.title ?? '' })))),
      h('div', { className: 'min-w-0 space-y-6 lg:sticky lg:top-4' },
        h(Card, { role: 'region', 'aria-label': 'Preview', 'data-testid': 'og-preview' }, h(CardContent, { className: 'gap-3' },
          target && !empty ? h(CardImage, { src: src(target), alt: `The card of ${target.title}` }) : h(TemplateSketch, { template: { layout }, className: 'h-auto w-full rounded-lg' }),
          types.length ? h(PagePicker, { value: target, onChange: setTarget, types, pages: o.pages.filter((p) => p.covered), typeTitle }) : h('p', { className: 'text-sm text-muted-foreground' }, 'There is no page to draw it with yet.'),
          used.length && type && !used.some((t) => t.type === type.type) ? h('p', { className: 'text-xs text-muted-foreground' }, `This template is used by ${usedByWords({ usedBy: { types: used } })}. Choose one of their pages to see a real card.`) : null)),
        warnings.length ? h(Alert, { 'data-testid': 'og-template-warnings' }, h(icons.Info, { className: 'size-4' }), h(AlertTitle, null, 'Some cards leave a block out'), h(AlertDescription, { className: 'space-y-1' }, warnings.map((w) => h('p', { key: w.message }, `${w.message}.`)))) : null,
        target && !target.page && !empty && (longest.data || s.place !== 'none') ? h('section', { 'aria-label': 'Check it with', className: 'space-y-3' }, h('h2', { className: 'text-sm font-medium' }, 'Check it with'),
          h('div', { className: 'grid gap-4 sm:grid-cols-2' },
            longest.data ? h('div', { className: 'space-y-1.5' }, h('h3', { className: 'text-xs text-muted-foreground' }, 'Your longest title'), h(CardImage, { src: src({ id: longest.data }), alt: 'The card with your longest title', testId: 'og-check-title' })) : null,
            s.place !== 'none' ? h('div', { className: 'space-y-1.5' }, h('h3', { className: 'text-xs text-muted-foreground' }, 'A page without a picture'), h(CardImage, { src: src(target, { noPicture: true }), alt: 'The card of a page without a picture', testId: 'og-check-picture' })) : null)) : null)),
    error && error.field !== 'title' ? h(Alert, { variant: 'destructive' }, h(icons.AlertTriangle, { className: 'size-4' }), h(AlertTitle, null, 'The template is not saved'), h(AlertDescription, null, error.message)) : null,
    h(SaveBar, {
      dirty, saving, onSave: () => save(), onReset: template ? () => { setS(base); setError(null) } : undefined, label: !template && useFor && useFor !== 'default' ? `Save and use for ${typeTitle(useFor)}` : 'Save template', testId: 'og-save-bar',
      status: pages ? `Saving changes the card of ${plural(pages, 'published page')}` : template ? 'Unsaved changes' : 'Not saved yet',
    }))
}
