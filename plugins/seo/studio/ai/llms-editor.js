// AI visibility › llms.txt: edit the site llms.txt with a live preview. Left: mode, header (per site and language),
// blocks or the fully custom text, file options. Right: the generated file, its entries (pin, override, exclude) and
// its checks, and the documents left out with a fix for each. Saving shows what changes first; the history restores
// earlier configurations.
import { createElement as h, useEffect, useRef, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Checkbox, CodeBlock,
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, EmptyState, ErrorState, Label, Link, Select, SelectContent, SelectItem,
  SelectTrigger, SelectValue, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, Skeleton, Tabs, TabsContent, TabsList,
  TabsTrigger, ago, cn, icons, toast, useProject, useQuery,
} from '@separecms/studio'
import { defaultBlocks, entryOf, ownValue, setEntry, setValues, valueOf } from './lib/llmsconfig.js'
import { PLACEHOLDERS } from './lib/llms.js'
import { BlocksEditor } from './llms-blocks.js'
import { Segmented, SwitchField, TextField, icon } from './ui.js'

const MODES = [
  { value: 'generated', label: 'Generated', hint: 'One section per page type' },
  { value: 'blocks', label: 'Generated + custom blocks', hint: 'Your sections, links and text blocks, in your order' },
  { value: 'custom', label: 'Fully custom', hint: 'Your Markdown with placeholders' },
]
const REASONS = { no_url: 'No URL', noindex: 'noindex (SEO)', excluded: 'Excluded' }
const TEMPLATE = '{{header}}\n\n{{sections}}\n'

// ------------------------------------------------------------------------------------------------ shared pieces

/** A unified diff, coloured: "+" generated after the change, "-" before. */
export function DiffView({ diff, empty = 'No change to the generated file.' }) {
  if (!diff) return h('p', { className: 'text-sm text-muted-foreground' }, empty)
  return h('pre', { className: 'max-h-[50vh] overflow-auto rounded-lg border bg-muted/30 p-2 font-mono text-xs leading-relaxed', 'data-testid': 'llms-diff' },
    diff.split('\n').map((l, i) => h('div', {
      key: i, className: cn('px-1 break-all whitespace-pre-wrap', l.startsWith('+') && 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300', l.startsWith('-') && 'bg-destructive/10 text-destructive', l === '@@' && 'text-muted-foreground'),
    }, l === '@@' ? '⋯' : l)))
}

/** The site and language switchers (only when there is a choice). */
export function Scope({ ed }) {
  const d = ed.data
  if (!d) return null
  const sites = d.sites ?? []
  const site = sites.find((s) => s.id === d.site)
  const langs = site?.languages?.length ? site.languages : d.languages ?? []
  return h('div', { className: 'flex flex-wrap items-center gap-2' },
    sites.length > 1 ? h(Select, { value: d.site, onValueChange: (v) => ed.setSite(v) },
      h(SelectTrigger, { className: 'h-8 w-auto min-w-36', 'aria-label': 'Site', 'data-testid': 'llms-site' }, h(icons.Globe, { className: 'size-3.5' }), h(SelectValue)),
      h(SelectContent, null, sites.map((s) => h(SelectItem, { key: s.id, value: s.id }, s.name)))) : null,
    langs.length > 1 ? h(Select, { value: d.lang, onValueChange: (v) => ed.setLang(v) },
      h(SelectTrigger, { className: 'h-8 w-auto min-w-24', 'aria-label': 'Language', 'data-testid': 'llms-lang' }, h(SelectValue)),
      h(SelectContent, null, langs.map((l) => h(SelectItem, { key: l, value: l }, l.toUpperCase(), l === d.defaultLanguage ? ' (default)' : '')))) : null)
}

/** Unsaved-changes bar with Discard, Review and save, and the history. */
export function SaveBar({ ed }) {
  const [review, setReview] = useState(false)
  const [history, setHistory] = useState(false)
  return h('div', { className: 'flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-2 pl-3', 'data-testid': 'llms-savebar' },
    h('div', { className: 'flex min-w-0 flex-wrap items-center gap-2' },
      h(Scope, { ed }),
      ed.dirty ? h(Badge, { variant: 'outline', className: 'border-amber-500/40 font-normal text-amber-700 dark:text-amber-400', role: 'status' }, 'Unsaved changes') : h('span', { className: 'text-xs text-muted-foreground', role: 'status' }, ed.canEdit ? 'Saved' : 'View only: changing it needs the admin role')),
    h('div', { className: 'flex flex-wrap items-center gap-1.5' },
      h(Button, { type: 'button', size: 'sm', variant: 'ghost', onClick: () => setHistory(true), 'data-testid': 'llms-history-open' }, h(icons.History), 'History'),
      ed.dirty ? h(Button, { type: 'button', size: 'sm', variant: 'outline', onClick: ed.discard }, 'Discard') : null,
      h(Button, { type: 'button', size: 'sm', disabled: !ed.dirty || !ed.canEdit, onClick: () => setReview(true), 'data-testid': 'llms-save' }, h(icons.Check), 'Review and save')),
    review ? h(SaveDialog, { ed, onClose: () => setReview(false) }) : null,
    h(HistorySheet, { ed, open: history, onOpenChange: setHistory }))
}

function SaveDialog({ ed, onClose }) {
  const [state, setState] = useState({ loading: true, result: null, error: null })
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let alive = true
    ed.geo.put('/llms/config', { options: ed.patch, dryRun: true, site: ed.data?.site ?? undefined, lang: ed.data?.lang ?? undefined })
      .then((r) => alive && setState({ loading: false, result: r, error: null }), (e) => alive && setState({ loading: false, result: null, error: e }))
    return () => { alive = false }
  }, [])
  const r = state.result
  const errors = (r?.configIssues ?? []).filter((i) => i.level === 'error')
  const save = async () => {
    setSaving(true)
    try {
      await ed.geo.put('/llms/config', { options: ed.patch, note: note || undefined, site: ed.data?.site ?? undefined, lang: ed.data?.lang ?? undefined })
      toast.success('llms.txt saved. The website picks it up on its next fetch.')
      await ed.reset()
      onClose()
    } catch (e) { toast.error(e?.message ?? String(e)) } finally { setSaving(false) }
  }
  return h(Dialog, { open: true, onOpenChange: (o) => { if (!o) onClose() } },
    h(DialogContent, { className: 'max-h-[90vh] overflow-y-auto sm:max-w-2xl', 'data-testid': 'llms-save-dialog' },
      h(DialogHeader, null, h(DialogTitle, null, 'What changes'), h(DialogDescription, null, 'The generated llms.txt of this site and language before (−) and after (+) your changes.')),
      state.loading ? h(Skeleton, { className: 'h-40 w-full' }) : state.error ? h(ErrorState, { error: state.error }) : h('div', { className: 'space-y-3' },
        h('p', { className: 'text-sm' }, r.changed ? `${r.added} line${r.added === 1 ? '' : 's'} added, ${r.removed} removed.` : 'The file of this site and language stays the same (other sites, languages or llms-full.txt may change).'),
        h(DiffView, { diff: r.diff }),
        r.full ? h('p', { className: 'text-xs text-muted-foreground' }, `llms-full.txt: ${r.full.before ? `${Math.round(r.full.before.bytes / 1024)} KB` : 'off'} → ${r.full.after ? `${Math.round(r.full.after.bytes / 1024)} KB` : 'off'}${r.full.added.length ? `, ${r.full.added.length} page(s) added` : ''}${r.full.removed.length ? `, ${r.full.removed.length} removed` : ''}.`) : null,
        errors.length ? h(Alert, { variant: 'destructive' }, h(icons.AlertTriangle), h(AlertTitle, null, 'Fix these first'), h(AlertDescription, null, h('ul', { className: 'list-disc pl-4' }, errors.map((e, i) => h('li', { key: i }, `${e.path}: ${e.message}`))))) : null,
        h(TextField, { label: 'Note (optional)', value: note, onChange: setNote, placeholder: 'What changed, for the history' })),
      h(DialogFooter, null,
        h(DialogClose, { asChild: true }, h(Button, { type: 'button', variant: 'outline' }, 'Cancel')),
        h(Button, { type: 'button', onClick: save, disabled: saving || state.loading || !!state.error || errors.length > 0, 'data-testid': 'llms-save-confirm' }, saving ? h(icons.Loader2, { className: 'animate-spin' }) : h(icons.Check), 'Save'))))
}

function HistorySheet({ ed, open, onOpenChange }) {
  const { pid } = useProject()
  const q = useQuery({ queryKey: ['plugin', 'seo', pid, 'llms-history'], queryFn: () => ed.geo.get('/llms/history'), enabled: open, retry: false })
  const [preview, setPreview] = useState(null) // { id, result }
  const [busy, setBusy] = useState(null)
  const show = async (id) => { setBusy(id); try { setPreview({ id, result: await ed.geo.post(`/llms/history/${encodeURIComponent(id)}/restore`, { dryRun: true, site: ed.data?.site ?? undefined, lang: ed.data?.lang ?? undefined }) }) } catch (e) { toast.error(e?.message ?? String(e)) } finally { setBusy(null) } }
  const restore = async (id) => {
    setBusy(id)
    try { await ed.geo.post(`/llms/history/${encodeURIComponent(id)}/restore`, {}); toast.success('Configuration restored'); setPreview(null); await ed.reset(); onOpenChange(false) } catch (e) { toast.error(e?.message ?? String(e)) } finally { setBusy(null) }
  }
  const list = q.data?.history ?? []
  return h(Sheet, { open, onOpenChange },
    h(SheetContent, { className: 'w-full overflow-y-auto sm:max-w-lg', 'data-testid': 'llms-history' },
      h(SheetHeader, null, h(SheetTitle, null, 'Saved configurations'), h(SheetDescription, null, 'The last 20 saved llms.txt configurations. Preview what a restore changes, then restore.')),
      h('div', { className: 'space-y-2 px-4 pb-4' },
        q.isLoading ? h(Skeleton, { className: 'h-24 w-full' }) : q.error ? h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
          : !list.length ? h(EmptyState, { icon: icons.History, title: 'Nothing saved yet' }, 'Each save from this editor (or seo_llms_txt_update) is kept here.')
          : list.map((e, i) => h('div', { key: e.id, className: 'space-y-2 rounded-lg border p-3', 'data-history': e.id },
            h('div', { className: 'flex items-start justify-between gap-2' },
              h('div', { className: 'min-w-0' },
                h('div', { className: 'text-sm font-medium' }, e.note || (i === 0 ? 'Current configuration' : 'Saved configuration')),
                h('div', { className: 'text-xs text-muted-foreground' }, `${ago(e.at)}${e.actor ? ` · ${e.actor}` : ''} · ${e.summary.mode}, ${e.summary.blocks} block(s)${e.summary.entries ? `, ${e.summary.entries} override(s)` : ''}${e.summary.llmsFull ? ', llms-full.txt on' : ''}`)),
              i === 0 ? h(Badge, { variant: 'secondary' }, 'Latest') : null),
            i > 0 && ed.canEdit ? h('div', { className: 'flex flex-wrap gap-1.5' },
              h(Button, { type: 'button', size: 'sm', variant: 'outline', disabled: !!busy, onClick: () => show(e.id) }, busy === e.id && preview?.id !== e.id ? h(icons.Loader2, { className: 'animate-spin' }) : h(icons.Eye), 'What changes'),
              preview?.id === e.id ? h(Button, { type: 'button', size: 'sm', disabled: !!busy, onClick: () => restore(e.id) }, h(icons.RefreshCw), 'Restore this') : null) : null,
            preview?.id === e.id ? h(DiffView, { diff: preview.result.diff }) : null)))))
}

// ------------------------------------------------------------------------------------------------ editor cards

function ModeCard({ ed }) {
  const d = ed.draft
  const choose = (m) => ed.update((x) => {
    const next = { ...x, llmsMode: m }
    if (m !== 'generated' && !(Array.isArray(x.blocks) && x.blocks.length)) next.blocks = defaultBlocks(ed.data?.routedTypes ?? [])
    if (m === 'custom' && !valueOf(next, 'customMarkdown', ed.where).value) return setValues(next, ed.where, { customMarkdown: TEMPLATE })
    return next
  })
  return h(Card, null,
    h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'How the file is made'),
      h(CardDescription, null, MODES.find((m) => m.value === ed.mode)?.hint)),
    h(CardContent, { className: 'space-y-3' },
      h(Segmented, { label: 'llms.txt mode', value: ed.mode, options: MODES, onChange: choose, disabled: !ed.canEdit, testId: 'llms-mode' }),
      h(SwitchField, { label: 'Serve llms.txt', hint: 'Off: the website\'s /llms.txt answers 404.', checked: d.llmsTxt !== false, disabled: !ed.canEdit, onChange: (v) => ed.update((x) => ({ ...x, llmsTxt: v })) })))
}

function HeaderCard({ ed }) {
  const w = ed.where
  const d = ed.draft
  const own = (k) => ownValue(d, k, w)
  // The placeholder is what applies when the field is empty: the site's or project's value, else the SEO site name and
  // description (when SEO is on), else the site name.
  const fallback = (k) => { const v = valueOf(setValues(d, w, { [k]: '' }), k, w).value; return v || (k === 'llmsSiteName' ? ed.data?.header?.defaultTitle ?? '' : k === 'summary' ? ed.data?.header?.defaultSummary ?? '' : '') }
  const set = (k) => (v) => ed.update((x) => setValues(x, w, { [k]: v }))
  const other = w && w.lang !== w.defaultLang
  return h(Card, { 'data-testid': 'llms-header' },
    h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'Header'),
      h(CardDescription, null, other ? `${String(w.lang).toUpperCase()} version. Empty fields use the ${String(w.defaultLang).toUpperCase()} values.` : (w?.siteCount ?? 0) > 1 ? 'For this site; other sites have their own.' : 'The H1, the summary blockquote and the notes.')),
    h(CardContent, { className: 'space-y-3' },
      h(TextField, { label: 'Name (H1)', value: own('llmsSiteName'), placeholder: fallback('llmsSiteName'), onChange: set('llmsSiteName'), disabled: !ed.canEdit, testId: 'llms-h1' }),
      h(TextField, { label: 'Summary', value: own('summary'), placeholder: fallback('summary') || 'What the site is and who it is for, in one or two sentences', onChange: set('summary'), multiline: true, rows: 2, disabled: !ed.canEdit, testId: 'llms-summary' }),
      h(TextField, { label: 'Notes', value: own('notes'), placeholder: fallback('notes') || 'More context: paragraphs and lists, no headings', onChange: set('notes'), multiline: true, rows: 3, disabled: !ed.canEdit, testId: 'llms-notes', hint: 'Shown after the summary. For text between or after the sections, add a Text block.' })))
}

function DefaultsCard({ ed }) {
  const counts = Object.fromEntries((ed.preview?.sections ?? []).map((s) => [s.key, s.count]))
  const defaults = defaultBlocks(ed.data?.routedTypes ?? [])
  return h(Card, { 'data-testid': 'llms-defaults' },
    h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'Sections'),
      h(CardDescription, null, 'Generated: one section per page type with a permalink, last updated first. Customize them to change titles, filters and order, or to add links and text.')),
    h(CardContent, { className: 'space-y-3' },
      defaults.length ? h('ul', { className: 'divide-y rounded-lg border' }, defaults.map((b) => h('li', { key: b._key, className: 'flex items-center justify-between gap-2 px-3 py-2 text-sm' },
        h('span', { className: 'min-w-0 truncate' }, b.title, h('span', { className: 'ml-2 font-mono text-xs text-muted-foreground' }, b.types[0])),
        h(Badge, { variant: 'secondary', className: 'tabular-nums' }, counts[b._key] ?? '…'))))
        : h('p', { className: 'text-sm text-muted-foreground' }, 'No page type has a permalink yet (Settings › Languages & URLs).'),
      h(Button, { type: 'button', onClick: () => ed.update((x) => ({ ...x, llmsMode: 'blocks', blocks: Array.isArray(x.blocks) && x.blocks.length ? x.blocks : defaults })), disabled: !ed.canEdit, 'data-testid': 'llms-customize' }, h(icons.Pencil), 'Customize')))
}

function BlocksCard({ ed, forCustom }) {
  const counts = Object.fromEntries((ed.preview?.sections ?? []).map((s) => [s.key, s.count]))
  const d = ed.data
  return h(Card, null,
    h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, forCustom ? 'Blocks for placeholders' : 'Blocks'),
      h(CardDescription, null, forCustom ? 'Use them in the text as {{section:<key>}} or {{block:<key>}}; {{sections}} lists every section.' : 'The file after its header, in this order. Drag the handle or press Alt+↑ / Alt+↓ on it to reorder.')),
    h(CardContent, null, h(BlocksEditor, {
      value: ed.draft.blocks ?? [], disabled: !ed.canEdit, onChange: (blocks) => ed.update((x) => ({ ...x, blocks })),
      env: { routedTypes: d?.routedTypes ?? [], sites: d?.sites ?? [], languages: d?.languages ?? [], site: d?.site, lang: d?.lang, sections: counts },
    })))
}

function CustomCard({ ed }) {
  const w = ed.where
  const ref = useRef(null)
  const value = ownValue(ed.draft, 'customMarkdown', w)
  const fallback = valueOf(setValues(ed.draft, w, { customMarkdown: '' }), 'customMarkdown', w).value
  const set = (v) => ed.update((x) => setValues(x, w, { customMarkdown: v }))
  const insert = (token) => {
    const el = ref.current
    const cur = value || ''
    const at = el ? el.selectionStart ?? cur.length : cur.length
    const next = `${cur.slice(0, at)}${token}${cur.slice(el?.selectionEnd ?? at)}`
    set(next)
    requestAnimationFrame(() => { if (el) { el.focus(); el.selectionStart = el.selectionEnd = at + token.length } })
  }
  const keys = (ed.draft.blocks ?? []).map((b) => b._key)
  const chips = ['{{header}}', '{{title}}', '{{summary}}', '{{notes}}', '{{sections}}', ...keys.map((k) => `{{block:${k}}}`), '{{updated}}', '{{url}}', '{{lang}}']
  return h(Card, { 'data-testid': 'llms-custom' },
    h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'Your llms.txt'),
      h(CardDescription, null, 'The whole file as Markdown. Placeholders expand to generated parts, so new pages still appear.')),
    h(CardContent, { className: 'space-y-3' },
      h('div', { className: 'flex flex-wrap gap-1.5', role: 'group', 'aria-label': 'Insert a placeholder' }, chips.map((c) => h('button', {
        key: c, type: 'button', disabled: !ed.canEdit, onClick: () => insert(c),
        className: 'rounded-md border bg-background px-2 py-0.5 font-mono text-[11px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50',
      }, c))),
      h(TextField, { label: 'Markdown', value, placeholder: fallback || TEMPLATE, onChange: set, multiline: true, rows: 14, mono: true, disabled: !ed.canEdit, testId: 'llms-custom-markdown', inputRef: ref,
        hint: `Placeholders: ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(' ')}. Unknown ones are reported under Checks.` }),
      h('div', { className: 'flex flex-wrap gap-2' },
        h(Button, { type: 'button', size: 'sm', variant: 'outline', disabled: !ed.canEdit, onClick: () => set(TEMPLATE) }, 'Reset to the template'),
        h(Button, { type: 'button', size: 'sm', variant: 'outline', disabled: !ed.canEdit || !ed.preview?.text, onClick: () => set(ed.preview.text) }, 'Paste the current file as text'))))
}

function FileOptionsCard({ ed }) {
  const d = ed.data
  const many = (d?.languages ?? []).length > 1 || (d?.sites ?? []).length > 1
  if (!many) return null
  const combine = ed.draft.combine ?? 'none'
  return h(Card, null,
    h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'Languages and sites'),
      h(CardDescription, null, 'One llms.txt per language (the website passes ?lang=), or every language in one file, each entry at its own URL.')),
    h(CardContent, { className: 'space-y-3' },
      h(Segmented, {
        label: 'Languages in one file', value: combine, disabled: !ed.canEdit, testId: 'llms-combine',
        options: [{ value: 'none', label: 'One language per file' }, ...((d?.languages ?? []).length > 1 || combine === 'languages' ? [{ value: 'languages', label: 'Every language' }] : []), ...((d?.sites ?? []).length > 1 || combine === 'sites' ? [{ value: 'sites', label: 'Every site and language' }] : [])],
        onChange: (v) => ed.update((x) => ({ ...x, combine: v === 'none' ? undefined : v })),
      }),
      combine !== 'none' ? h(Segmented, {
        label: 'Language labels', value: ed.draft.languageLabels ?? 'suffix', disabled: !ed.canEdit,
        options: [{ value: 'suffix', label: 'Label each entry (EN)' }, { value: 'sections', label: 'A section per language' }],
        onChange: (v) => ed.update((x) => ({ ...x, languageLabels: v === 'suffix' ? undefined : v })),
      }) : null))
}

// ------------------------------------------------------------------------------------------------ preview

function EntryDialog({ ed, item, onClose }) {
  const langs = ed.data?.languages ?? []
  const [scoped, setScoped] = useState(() => !!(ed.draft.entries ?? []).find((e) => e.id === item.id && e.lang === item.lang))
  const cur = entryOf(ed.draft, item.id, scoped ? item.lang : undefined) ?? {}
  const [title, setTitle] = useState(cur.title ?? '')
  const [description, setDescription] = useState(cur.description ?? '')
  const apply = () => { ed.update((x) => setEntry(x, item.id, { title, description }, scoped ? item.lang : undefined)); onClose() }
  return h(Dialog, { open: true, onOpenChange: (o) => { if (!o) onClose() } },
    h(DialogContent, { className: 'sm:max-w-lg', 'data-testid': 'llms-entry-dialog' },
      h(DialogHeader, null, h(DialogTitle, null, 'Title and description in llms.txt'), h(DialogDescription, null, 'Only llms.txt changes; the page keeps its own title and summary. Empty fields use the page\'s.')),
      h('div', { className: 'space-y-3' },
        h(TextField, { label: 'Title', value: title, onChange: setTitle, placeholder: item.title }),
        h(TextField, { label: 'Description', value: description, onChange: setDescription, multiline: true, rows: 2, placeholder: item.description || 'The page summary' }),
        langs.length > 1 ? h('div', { className: 'flex items-center gap-2' }, h(Checkbox, { id: 'entry-scope', checked: scoped, onCheckedChange: (v) => setScoped(v === true) }), h(Label, { htmlFor: 'entry-scope', className: 'text-sm font-normal' }, `Only in ${String(item.lang).toUpperCase()}`)) : null),
      h(DialogFooter, null, h(DialogClose, { asChild: true }, h(Button, { type: 'button', variant: 'outline' }, 'Cancel')), h(Button, { type: 'button', onClick: apply }, 'Apply'))))
}

/** Exclude or include a document (content API; published at once or left in the draft). */
export async function setExcluded(ed, id, exclude) {
  try {
    const r = await ed.geo.post('/llms/exclude', { id, exclude })
    toast.success(r.message, r.hint ? { description: r.hint } : undefined)
    await ed.refresh()
  } catch (e) { toast.error(e?.message ?? String(e)) }
}

function EntryRow({ ed, item, section }) {
  const { to } = useProject()
  const [edit, setEdit] = useState(false)
  return h('li', { className: 'flex min-w-0 items-start gap-2 py-2', 'data-entry': item.id },
    h('div', { className: 'min-w-0 flex-1' },
      h('div', { className: 'flex min-w-0 items-center gap-1.5' },
        item.pinned ? h(icon('Pin'), { className: 'size-3.5 shrink-0 text-primary', 'aria-label': 'Pinned' }) : null,
        h('span', { className: 'truncate text-sm font-medium' }, item.title),
        item.overridden ? h(Badge, { variant: 'outline', className: 'h-5 shrink-0 px-1.5 text-[10px] font-normal' }, 'edited') : null),
      item.description ? h('p', { className: 'line-clamp-2 text-xs text-muted-foreground' }, item.description) : null,
      h('p', { className: 'truncate font-mono text-[11px] text-muted-foreground' }, item.url)),
    item.id ? h(DropdownMenu, null,
      h(DropdownMenuTrigger, { asChild: true }, h(Button, { type: 'button', size: 'icon-sm', variant: 'ghost', 'aria-label': `Actions for ${item.title}` }, h(icon('MoreHorizontal')))),
      h(DropdownMenuContent, { align: 'end' },
        h(DropdownMenuItem, { disabled: !ed.canEdit, onSelect: () => ed.update((x) => setEntry(x, item.id, { pin: !item.pinned })) }, h(icon(item.pinned ? 'PinOff' : 'Pin')), item.pinned ? 'Unpin' : 'Pin to the top'),
        h(DropdownMenuItem, { disabled: !ed.canEdit, onSelect: () => setEdit(true) }, h(icons.Pencil), 'Title and description…'),
        h(DropdownMenuItem, { disabled: !ed.canWrite, onSelect: () => setExcluded(ed, item.id, true), 'data-action': 'exclude' }, h(icon('EyeOff')), 'Leave out of llms.txt'),
        h(DropdownMenuSeparator),
        h(DropdownMenuItem, { asChild: true }, h(Link, { to: to('content', item.type, item.id) }, h(icons.ExternalLink), 'Open the document')))) : null,
    edit ? h(EntryDialog, { ed, item, section, onClose: () => setEdit(false) }) : null)
}

function EntriesView({ ed }) {
  const sections = ed.preview?.sections ?? []
  if (!sections.length) return h(EmptyState, { icon: icons.FileText, title: 'No sections' }, 'Add a generated section or custom links.')
  return h('div', { className: 'space-y-4', 'data-testid': 'llms-entries' }, sections.map((s) => h('section', { key: s.key, 'aria-label': s.title, 'data-section': s.key },
    h('div', { className: 'flex items-center justify-between gap-2 border-b pb-1' },
      h('h3', { className: 'truncate text-sm font-semibold' }, s.title, s.optional ? h(Badge, { variant: 'outline', className: 'ml-1.5 font-normal' }, 'optional') : null),
      h('span', { className: 'shrink-0 text-xs text-muted-foreground tabular-nums' }, s.kind === 'generated' ? `${s.count} of ${s.matched}${s.overLimit ? ` (${s.overLimit} over the limit)` : ''}` : `${s.count} link(s)`)),
    s.error ? h('p', { className: 'py-2 text-xs text-destructive' }, s.error.message, s.error.hint ? ` ${s.error.hint}` : '') : null,
    s.items.length ? h('ul', { className: 'divide-y' }, s.items.map((i) => h(EntryRow, { key: `${i.id ?? i.url}-${i.lang ?? ''}`, ed, item: i, section: s })))
      : !s.error ? h('p', { className: 'py-2 text-xs text-muted-foreground' }, 'Nothing listed: the section is left out of the file.') : null)))
}

function IssuesView({ issues }) {
  if (!issues.length) return h('p', { className: 'flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400', 'data-testid': 'llms-issues' }, h(icons.CheckCircle2, { className: 'size-4' }), 'The file follows the llms.txt format.')
  return h('ul', { className: 'space-y-1.5', 'data-testid': 'llms-issues' }, issues.map((i, n) => h('li', { key: n, className: 'flex gap-2 text-sm', 'data-code': i.code ?? i.path },
    h(i.level === 'error' ? icons.XCircle : i.level === 'warning' ? icons.AlertTriangle : icons.Info, { className: cn('mt-0.5 size-4 shrink-0', i.level === 'error' ? 'text-destructive' : i.level === 'warning' ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground') }),
    h('span', { className: 'min-w-0 break-words' }, i.line ? h('span', { className: 'mr-1 font-mono text-xs text-muted-foreground' }, `L${i.line}`) : null, i.path && !i.line ? h('span', { className: 'mr-1 font-mono text-xs text-muted-foreground' }, i.path) : null, i.message))))
}

function PreviewCard({ ed }) {
  const p = ed.preview
  const issues = p?.issues ?? []
  const count = issues.filter((i) => i.level !== 'info').length
  return h(Card, { className: 'min-w-0', 'data-testid': 'llms-preview' },
    h(CardHeader, { className: 'pb-2' },
      h('div', { className: 'flex items-center justify-between gap-2' },
        h(CardTitle, { className: 'text-base' }, 'Preview'),
        h('span', { className: 'flex items-center gap-1.5 text-xs text-muted-foreground', role: 'status' }, ed.pending ? h(icons.Loader2, { className: 'size-3.5 animate-spin', 'aria-label': 'Updating' }) : null, p ? `${(p.bytes / 1024).toFixed(1)} KB` : '')),
      h(CardDescription, null, p?.enabled === false ? 'llms.txt is off: the website answers 404. This is what it would serve.' : 'What the website serves at /llms.txt for this site and language, with your unsaved changes.')),
    h(CardContent, null,
      !p ? (ed.previewQ.error ? h(ErrorState, { error: ed.previewQ.error, onRetry: () => ed.previewQ.refetch() }) : h(Skeleton, { className: 'h-64 w-full' })) : h(Tabs, { defaultValue: 'text' },
        h(TabsList, { className: 'mb-3' }, h(TabsTrigger, { value: 'text' }, 'Text'), h(TabsTrigger, { value: 'entries' }, 'Entries'),
          h(TabsTrigger, { value: 'issues', 'data-testid': 'llms-issues-tab' }, 'Checks', count ? h(Badge, { variant: 'outline', className: 'ml-1 h-5 px-1.5 text-[10px]' }, count) : null)),
        h(TabsContent, { value: 'text' }, h(CodeBlock, { code: p.text, tall: true, label: '/llms.txt' })),
        h(TabsContent, { value: 'entries' }, h(EntriesView, { ed })),
        h(TabsContent, { value: 'issues' }, h(IssuesView, { issues })))))
}

function LeftOutCard({ ed }) {
  const { to } = useProject()
  const list = ed.preview?.excluded ?? []
  if (!list.length) return null
  return h(Card, { 'data-testid': 'llms-left-out' },
    h(CardHeader, { className: 'pb-2' }, h(CardTitle, { className: 'text-base' }, `Left out (${list.length})`),
      h(CardDescription, null, 'Published documents the sections match but llms.txt does not list, and why.')),
    h(CardContent, null, h('ul', { className: 'divide-y' }, list.slice(0, 50).map((x) => h('li', { key: `${x.id}-${x.lang}`, className: 'flex flex-wrap items-center gap-2 py-2', 'data-left-out': x.id },
      h('div', { className: 'min-w-0 flex-1' }, h('div', { className: 'truncate text-sm' }, x.title ?? x.id), h('div', { className: 'truncate font-mono text-[11px] text-muted-foreground' }, x.id, x.lang ? ` · ${x.lang}` : '')),
      h(Badge, { variant: 'outline', className: 'font-normal' }, REASONS[x.reason] ?? x.reason),
      x.reason === 'no_url' ? h(Button, { size: 'xs', variant: 'ghost', asChild: true }, h(Link, { to: to('settings', 'languages') }, 'URL settings'))
        : x.reason === 'excluded' && ed.canWrite ? h(Button, { type: 'button', size: 'xs', variant: 'outline', onClick: () => setExcluded(ed, x.id, false), 'data-action': 'include' }, 'Include')
          : null,
      h(Button, { size: 'xs', variant: 'ghost', asChild: true }, h(Link, { to: to('content', x.type, x.id) }, 'Open'))))),
    list.length > 50 ? h('p', { className: 'pt-2 text-xs text-muted-foreground' }, `And ${list.length - 50} more.`) : null))
}

// ------------------------------------------------------------------------------------------------ the tab

export function LlmsTab({ ed }) {
  if (ed.configQ.isLoading || !ed.draft) return ed.configQ.error ? h(ErrorState, { error: ed.configQ.error, onRetry: () => ed.configQ.refetch() }) : h('div', { className: 'space-y-3' }, h(Skeleton, { className: 'h-10 w-full' }), h(Skeleton, { className: 'h-64 w-full rounded-xl' }))
  const listed = (ed.preview?.sections ?? []).reduce((n, s) => n + (s.kind === 'generated' ? s.count : 0), 0)
  return h('div', { className: 'space-y-4' },
    h(SaveBar, { ed }),
    ed.preview && !listed && !(ed.data?.routedTypes ?? []).length ? h(Alert, null, h(icons.Info), h(AlertTitle, null, 'No pages listed yet'),
      h(AlertDescription, null, 'llms.txt lists published documents that have a URL. Give your page types a permalink under Settings › Languages & URLs, then publish.')) : null,
    h('div', { className: 'grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' },
      h('div', { className: 'min-w-0 space-y-4', 'data-testid': 'llms-editor' },
        h(ModeCard, { ed }),
        ed.mode === 'custom' ? h(CustomCard, { ed }) : h(HeaderCard, { ed }),
        ed.mode === 'generated' ? h(DefaultsCard, { ed }) : h(BlocksCard, { ed, forCustom: ed.mode === 'custom' }),
        ed.mode === 'custom' ? h(HeaderCard, { ed }) : null,
        h(FileOptionsCard, { ed })),
      h('div', { className: 'min-w-0 space-y-4 lg:sticky lg:top-4' },
        h(PreviewCard, { ed }),
        h(LeftOutCard, { ed }))))
}

