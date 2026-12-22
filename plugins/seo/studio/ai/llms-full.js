// AI visibility › llms-full.txt: the file that holds every listed page as Markdown. The same sections, modes and
// overrides as llms.txt decide what goes in; here: on or off, the size cap, what it starts with, optional sections,
// which sections are in, the Markdown fields per type, and a preview with its size and every page's status.
import { createElement as h } from 'react'
import {
  Badge, Card, CardContent, Checkbox, CardDescription, CardHeader, CardTitle, CodeBlock, ErrorState, Link, Progress, Skeleton, Table, TableBody,
  TableCell, TableHead, TableHeader, TableRow, Input, cn, icons, useProject,
} from '@separecms/studio'
import { defaultBlocks } from './lib/llmsconfig.js'
import { SaveBar } from './llms-editor.js'
import { Field, Segmented, SwitchField, TextField } from './ui.js'

const STATUS = {
  included: { label: 'Included', className: 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400' },
  omitted: { label: 'Over the size cap', className: 'border-amber-500/40 text-amber-700 dark:text-amber-400' },
  failed: { label: 'No Markdown', className: 'border-destructive/40 text-destructive' },
}
const SECTION_REASON = { optional: 'Optional section', section_off: 'Turned off' }
const kb = (n) => `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`
const MAX_SHOWN = 200 * 1024

function SettingsCard({ ed }) {
  const d = ed.draft
  const set = (k, v) => ed.update((x) => ({ ...x, [k]: v }))
  return h(Card, null,
    h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'llms-full.txt'),
      h(CardDescription, null, 'Every page the sections list, as Markdown, in one file. Most agents do better with llms.txt and the Markdown pages, so it is off by default.')),
    h(CardContent, { className: 'space-y-4' },
      h(SwitchField, { label: 'Serve llms-full.txt', hint: 'Off: the website\'s /llms-full.txt answers 404.', checked: d.llmsFull === true, disabled: !ed.canEdit, onChange: (v) => set('llmsFull', v), testId: 'full-on' }),
      h(TextField, { label: 'Size cap (KB)', type: 'number', value: d.fullMaxKb ?? '', placeholder: '1024', disabled: !ed.canEdit, hint: '16–8192. Pages that do not fit are left out (listed below).', onChange: (v) => set('fullMaxKb', v === undefined || Number.isNaN(v) ? undefined : Math.round(v)), testId: 'full-cap' }),
      h(Field, { label: 'Starts with' }, () => h(Segmented, {
        label: 'llms-full.txt starts with', value: d.fullPreamble ?? 'header', disabled: !ed.canEdit,
        options: [{ value: 'header', label: 'Header and text blocks' }, { value: 'index', label: 'The whole llms.txt' }],
        onChange: (v) => set('fullPreamble', v === 'header' ? undefined : v),
      })),
      h(SwitchField, { label: 'Optional sections too', hint: 'Include the pages of sections marked optional.', checked: d.fullOptional === true, disabled: !ed.canEdit, onChange: (v) => set('fullOptional', v || undefined) })))
}

function SectionsCard({ ed }) {
  const generated = ed.usingDefaults
  const blocks = (generated ? defaultBlocks(ed.data?.routedTypes ?? []) : ed.draft.blocks ?? []).filter((b) => b._type === 'geoSection')
  const report = Object.fromEntries((ed.preview?.full?.sections ?? []).map((s) => [s.key, s]))
  const toggle = (key, on) => ed.update((x) => ({ ...x, blocks: (x.blocks ?? []).map((b) => (b._key === key ? { ...b, full: on ? undefined : false } : b)) }))
  return h(Card, null,
    h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'Sections in the file'),
      h(CardDescription, null, generated ? 'Generated mode includes every section. Customize the sections on the llms.txt tab to choose.' : 'The generated sections of llms.txt, in its order; pins and overrides apply here too.')),
    h(CardContent, null, blocks.length ? h('ul', { className: 'divide-y rounded-lg border' }, blocks.map((b) => {
      const r = report[b._key]
      return h('li', { key: b._key, className: 'flex items-center justify-between gap-3 px-3 py-2' },
        h('div', { className: 'min-w-0' },
          h('div', { className: 'truncate text-sm' }, b.title),
          h('div', { className: 'text-xs text-muted-foreground' }, r ? (r.included ? `${r.count} page(s)` : SECTION_REASON[r.reason] ?? r.reason) : '…')),
        generated ? h(Badge, { variant: 'secondary' }, 'In') : h('label', { className: 'flex items-center gap-2 text-xs' },
          h(Checkbox, { checked: b.full !== false, disabled: !ed.canEdit, onCheckedChange: (v) => toggle(b._key, v === true), 'aria-label': `Include ${b.title} in llms-full.txt`, 'data-section': b._key }),
          'Include'))
    })) : h('p', { className: 'text-sm text-muted-foreground' }, 'No generated sections.')))
}

function FieldsCard({ ed }) {
  const types = ed.data?.routedTypes ?? []
  const list = Array.isArray(ed.draft.markdownFields) ? ed.draft.markdownFields : []
  const of = (t) => (list.find((x) => x.type === t)?.fields ?? []).join(', ')
  const set = (t, text) => ed.update((x) => {
    const fields = String(text).split(',').map((s) => s.trim()).filter(Boolean)
    const rest = (Array.isArray(x.markdownFields) ? x.markdownFields : []).filter((e) => e.type !== t)
    const next = fields.length ? [...rest, { _key: t, type: t, fields }] : rest
    return { ...x, markdownFields: next.length ? next : undefined }
  })
  return h(Card, null,
    h(CardHeader, { className: 'pb-3' }, h(CardTitle, { className: 'text-base' }, 'Markdown fields per type'),
      h(CardDescription, null, 'Which fields make up each page, in order. Empty: the title, the summary and every rich text, FAQ, how-to and section field in document order. Also used for the <page>.md versions.')),
    h(CardContent, { className: 'space-y-3' }, types.length ? types.map((t) => h(Field, { key: t, label: t }, (id) => h(Input, {
      id, value: of(t), placeholder: 'summary, body, faq', disabled: !ed.canEdit, className: 'font-mono text-xs', 'data-type': t,
      onChange: (e) => set(t, e.target.value),
    }))) : h('p', { className: 'text-sm text-muted-foreground' }, 'No page type has a permalink yet.')))
}

function PreviewCard({ ed }) {
  const { to } = useProject()
  const f = ed.preview?.full
  if (!f) return h(Card, null, h(CardContent, { className: 'pt-6' }, ed.previewQ.error ? h(ErrorState, { error: ed.previewQ.error, onRetry: () => ed.previewQ.refetch() }) : h(Skeleton, { className: 'h-64 w-full' })))
  const pct = Math.min(100, Math.round((f.bytes / f.maxBytes) * 100))
  const failed = f.pages.filter((p) => p.status === 'failed').length
  const tile = (label, value, tone) => h('div', { className: 'space-y-0.5 rounded-lg border p-3' }, h('div', { className: 'text-xs text-muted-foreground' }, label), h('div', { className: cn('text-lg font-semibold tabular-nums', tone) }, value))
  return h(Card, { className: 'min-w-0', 'data-testid': 'full-preview' },
    h(CardHeader, { className: 'pb-3' },
      h('div', { className: 'flex items-center justify-between gap-2' }, h(CardTitle, { className: 'text-base' }, 'Preview'),
        ed.pending ? h(icons.Loader2, { className: 'size-3.5 animate-spin text-muted-foreground', 'aria-label': 'Updating' }) : null),
      h(CardDescription, null, f.enabled ? 'What the website serves at /llms-full.txt, with your unsaved changes.' : 'Off: the website answers 404. This is what it would serve.')),
    h(CardContent, { className: 'space-y-4' },
      h('div', { className: 'grid grid-cols-2 gap-2 sm:grid-cols-4' },
        tile('Size', kb(f.bytes)), tile('Pages in', f.included), tile('Over the cap', f.omitted, f.omitted ? 'text-amber-600 dark:text-amber-400' : ''), tile('No Markdown', failed, failed ? 'text-destructive' : '')),
      h('div', { className: 'space-y-1' },
        h(Progress, { value: pct, 'aria-label': `llms-full.txt uses ${pct}% of its size cap` }),
        h('p', { className: 'text-xs text-muted-foreground', 'data-testid': 'full-size' }, `${kb(f.bytes)} of ${kb(f.maxBytes)} (${pct}%)`)),
      f.pages.length ? h('div', { className: 'overflow-x-auto rounded-lg border' }, h(Table, null,
        h(TableHeader, null, h(TableRow, null, h(TableHead, null, 'Page'), h(TableHead, { className: 'hidden xl:table-cell' }, 'Section'), h(TableHead, { className: 'text-right' }, 'Size'), h(TableHead, null, 'Status'))),
        h(TableBody, null, f.pages.map((p) => h(TableRow, { key: `${p.id}-${p.section}`, 'data-page': p.id, 'data-status': p.status },
          h(TableCell, { className: 'max-w-0 sm:max-w-none' }, h(Link, { className: 'block truncate hover:underline', to: to('content', p.type, p.id) }, p.title ?? p.id), h('div', { className: 'truncate font-mono text-[11px] text-muted-foreground' }, p.url)),
          h(TableCell, { className: 'hidden text-xs text-muted-foreground xl:table-cell' }, p.section),
          h(TableCell, { className: 'text-right text-xs tabular-nums' }, p.bytes ? kb(p.bytes) : '–'),
          h(TableCell, null, h(Badge, { variant: 'outline', className: cn('font-normal', STATUS[p.status]?.className), title: p.reason }, STATUS[p.status]?.label ?? p.status))))))) : h('p', { className: 'text-sm text-muted-foreground' }, 'No pages: the sections list nothing, or none is in the file.'),
      h(CodeBlock, { code: f.text.length > MAX_SHOWN ? `${f.text.slice(0, MAX_SHOWN)}\n\n… (${kb(f.bytes - MAX_SHOWN)} more)` : f.text, tall: true, label: '/llms-full.txt' })))
}

export function FullTab({ ed }) {
  if (ed.configQ.isLoading || !ed.draft) return ed.configQ.error ? h(ErrorState, { error: ed.configQ.error, onRetry: () => ed.configQ.refetch() }) : h(Skeleton, { className: 'h-64 w-full rounded-xl' })
  return h('div', { className: 'space-y-4', 'data-testid': 'full-tab' },
    h(SaveBar, { ed }),
    h('div', { className: 'grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' },
      h('div', { className: 'min-w-0 space-y-4' }, h(SettingsCard, { ed }), h(SectionsCard, { ed }), h(FieldsCard, { ed })),
      h('div', { className: 'min-w-0 lg:sticky lg:top-4' }, h(PreviewCard, { ed }))),
    ed.usingDefaults && ed.canEdit ? h('p', { className: 'text-xs text-muted-foreground' }, 'Tip: pins and title overrides from the llms.txt tab apply to this file too.') : null)
}

