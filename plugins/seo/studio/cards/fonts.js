// Fonts of share cards: the bundled families, Google fonts the server downloads once, and uploaded files.
import { createElement as h, Fragment, useEffect, useMemo, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, api, cn, describeError, icons, toast, usePluginApi, useProject, useQuery, useQueryClient,
} from '@separecms/studio'
import { NAME, overviewKey } from './shared.js'

const CATEGORIES = [['all', 'All'], ['sans', 'Sans'], ['serif', 'Serif'], ['display', 'Display'], ['mono', 'Mono']]
const BUNDLED_CATEGORY = { 'Inter': 'sans', 'Funnel Display': 'display', 'Source Serif 4': 'serif' }

/** Pick a font file, upload it as a file asset of the dataset and hand its document id to `onUploaded`. */
export function uploadFont({ pid, ds, qc, onUploaded }) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.ttf,.otf,.woff,font/ttf,font/otf,font/woff'
  input.onchange = async () => {
    const file = input.files?.[0]
    if (!file) return
    try {
      const r = await api(`/p/${pid}/v1/assets/files/${ds}`, { method: 'POST', raw: true, body: file, headers: { 'content-type': file.type || 'application/octet-stream' }, query: { filename: file.name } })
      await qc.invalidateQueries({ queryKey: ['plugin', NAME, pid, ds, 'assets', 'font'] })
      onUploaded(r.document._id)
      toast.success(`${file.name} uploaded`, { description: 'Save to use it on your cards.' })
    } catch (e) { const d = describeError(e); toast.error(d.title, { description: d.description }) }
  }
  input.click()
}

/** The font files of the dataset, with a readable name: the title, else the file name, else the id's hash. */
export function useFontFiles() {
  const { pid, ds } = useProject()
  const label = (a) => (typeof a.title === 'string' && a.title.trim()) || (typeof a.originalFilename === 'string' && a.originalFilename) || a._id.replace(/^file-([0-9a-f]{8})[0-9a-f]*-?/, '$1…')
  return useQuery({
    queryKey: ['plugin', NAME, pid, ds, 'assets', 'font'],
    queryFn: () => api(`/p/${pid}/v1/data/query/${ds}`, { body: { query: '*[_type == "separe.fileAsset" && mimeType in ["font/ttf", "font/otf", "font/woff"]] | order(_createdAt desc)[0...40]{_id, title, originalFilename}' } }).then((r) => (r.result ?? []).map((a) => ({ ...a, title: label(a) }))),
  })
}

/** What a stored font is called: a family, or the name of an uploaded file. */
export const fontName = (value, files) => (/^file-/.test(value) ? files?.find((f) => f._id === value)?.title ?? 'An uploaded font' : value)

const groupLabel = (text) => h('div', { key: `label-${text}`, role: 'presentation', className: 'px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground' }, text)
const GOOGLE = '+google', UPLOAD = '+upload'

/** One font: a select in groups whose last entries add a Google font or a file of one's own. */
export function FontSelect({ id, name, value, fallback, disabled, overview: o, onChange, describedBy }) {
  const { pid, ds } = useProject()
  const qc = useQueryClient()
  const files = useFontFiles()
  const [dialog, setDialog] = useState(false)
  const bundled = o.fonts ?? ['Inter'], google = o.googleFonts?.installed ?? []
  const ofGoogle = new Set(google.flatMap((g) => g.assets ?? []))
  const uploads = (files.data ?? []).filter((f) => !ofGoogle.has(f._id))
  const current = value || fallback
  const known = bundled.includes(current) || google.some((g) => g.family === current) || uploads.some((u) => u._id === current)
  const onPicked = async (family, result) => {
    setDialog(false)
    if (result) await qc.invalidateQueries({ queryKey: overviewKey(pid) })
    onChange(family)
    if (result) toast.success(`${family} downloaded`, { description: [result.note, 'Save to use it on your cards.'].filter(Boolean).join('. ') })
  }
  const pick = (v) => (v === GOOGLE ? setDialog(true) : v === UPLOAD ? uploadFont({ pid, ds, qc, onUploaded: onChange }) : onChange(v))
  return h(Fragment, null,
    h(Select, { value: current, disabled, onValueChange: pick },
      h(SelectTrigger, { id, className: 'h-9 w-full min-w-0', 'aria-label': name, 'aria-describedby': describedBy }, h(SelectValue, { className: 'min-w-0' })),
      h(SelectContent, { className: 'max-w-[min(24rem,calc(100vw-2rem))]' },
        groupLabel('Included with Separe'),
        bundled.map((f) => h(SelectItem, { key: f, value: f }, f)),
        google.length ? groupLabel('Google Fonts') : null,
        google.map((g) => h(SelectItem, { key: `g-${g.family}`, value: g.family, disabled: !g.inDataset }, g.inDataset ? g.family : `${g.family} (in another dataset)`)),
        uploads.length ? groupLabel('Uploaded files') : null,
        uploads.map((f) => h(SelectItem, { key: f._id, value: f._id, title: f.title }, h('span', { className: 'block min-w-0 truncate' }, f.title))),
        known ? null : h(SelectItem, { key: 'current', value: current }, /^file-/.test(current) ? 'An uploaded font' : `${current} (not installed, cards use Inter)`),
        h('div', { key: 'line', role: 'presentation', className: 'my-1 border-t' }),
        h(SelectItem, { key: GOOGLE, value: GOOGLE }, 'Add a Google font…'),
        h(SelectItem, { key: UPLOAD, value: UPLOAD }, 'Upload a font file…'))),
    h(GoogleFontDialog, { open: dialog, onOpenChange: setDialog, target: name, suggested: o.googleFonts?.suggested ?? [], installed: google, bundled, onPicked }))
}

/** Pick a Google Fonts family: suggestions by category, search, or any family name; the server downloads it once. */
export function GoogleFontDialog({ open, onOpenChange, target, suggested, installed, bundled, onPicked }) {
  const og = usePluginApi(NAME)
  const [query, setQuery] = useState('')
  const [cat, setCat] = useState('all')
  const [picked, setPicked] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => { if (open) { setQuery(''); setCat('all'); setPicked(''); setError(null) } }, [open])
  const all = useMemo(() => [...bundled.map((family) => ({ family, category: BUNDLED_CATEGORY[family] ?? 'sans', bundled: true })), ...suggested.filter((f) => !bundled.includes(f.family))], [bundled, suggested])
  const typed = query.trim().replace(/\s+/g, ' ')
  // Google's family names are capitalised ("Playfair Display"); an all-lowercase entry gets capitals.
  const q = typed === typed.toLowerCase() ? typed.replace(/(^|\s)([a-z])/g, (_, s, c) => s + c.toUpperCase()) : typed
  const list = all.filter((f) => (cat === 'all' || f.category === cat) && (!q || f.family.toLowerCase().includes(q.toLowerCase())))
  const exact = all.some((f) => f.family.toLowerCase() === q.toLowerCase())
  const free = q && !exact && /^[A-Za-z0-9][A-Za-z0-9 -]{0,47}$/.test(q) ? q : ''
  const isInstalled = (f) => installed.some((x) => x.family === f && x.inDataset)
  const install = async (family) => {
    if (!family) return
    setError(null)
    if (bundled.includes(family) || isInstalled(family)) { onPicked(family, null); return }
    setBusy(true)
    try { const r = await og.post('/cards/fonts/google', { family }); onPicked(r.family ?? family, r) }
    catch (e) { setError(describeError(e)) } finally { setBusy(false) }
  }
  const option = (f) => h('button', {
    key: f.family, type: 'button', role: 'radio', 'aria-checked': picked === f.family, onClick: () => setPicked(f.family), onDoubleClick: () => install(f.family),
    className: cn('flex w-full min-w-0 items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50', picked === f.family && 'bg-accent text-accent-foreground'),
  },
  h('span', { className: 'min-w-0 truncate' }, f.family),
  h('span', { className: 'flex shrink-0 items-center gap-2 text-xs text-muted-foreground' },
    f.bundled ? h(Badge, { variant: 'secondary' }, 'Included') : isInstalled(f.family) ? h(Badge, { variant: 'secondary' }, 'Installed') : null,
    h('span', { className: 'capitalize' }, f.category),
    picked === f.family ? h(icons.Check, { className: 'size-4 text-foreground', 'aria-hidden': true }) : null))
  return h(Dialog, { open, onOpenChange: (o) => { if (!busy) onOpenChange(o) } },
    h(DialogContent, { className: 'flex max-h-[min(40rem,calc(100dvh-2rem))] flex-col gap-4 sm:max-w-lg', 'data-testid': 'og-google-fonts' },
      h(DialogHeader, null,
        h(DialogTitle, null, `Google font for the ${/body/i.test(target) ? 'body' : 'heading'}`),
        h(DialogDescription, null, 'Pick a family or type any name from Google Fonts. The server downloads its regular and bold files once into the media library, so cards never contact Google again. Google Fonts are free to use (SIL Open Font License or Apache 2.0).')),
      h('div', { className: 'space-y-3' },
        h('div', { className: 'relative' },
          h(icons.Search, { className: 'pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground', 'aria-hidden': true }),
          h(Input, { value: query, autoFocus: true, placeholder: 'Search or type a family name', 'aria-label': 'Font family', className: 'h-9 pl-8', onChange: (e) => setQuery(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); const f = picked || free || list[0]?.family; if (f) { setPicked(f); install(f) } } } })),
        h('div', { className: 'flex flex-wrap gap-1', role: 'group', 'aria-label': 'Category' },
          CATEGORIES.map(([v, l]) => h(Button, { key: v, type: 'button', size: 'xs', variant: cat === v ? 'secondary' : 'ghost', 'aria-pressed': cat === v, onClick: () => setCat(v) }, l)))),
      h('div', { className: 'min-h-0 flex-1 overflow-y-auto rounded-lg border p-1', role: 'radiogroup', 'aria-label': 'Font families' },
        free ? h('button', {
          type: 'button', role: 'radio', 'aria-checked': picked === free, onClick: () => setPicked(free),
          className: cn('flex w-full min-w-0 items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50', picked === free && 'bg-accent'),
        }, h('span', { className: 'min-w-0 truncate' }, `Use "${free}" from Google Fonts`), picked === free ? h(icons.Check, { className: 'size-4', 'aria-hidden': true }) : null) : null,
        list.map(option),
        !list.length && !free ? h('p', { className: 'px-3 py-6 text-center text-sm text-muted-foreground' }, 'No suggestion matches. Family names are letters, digits, spaces and hyphens.') : null),
      error ? h(Alert, { variant: 'destructive' }, h(icons.AlertTriangle, { className: 'size-4' }), h(AlertTitle, null, error.title), error.description ? h(AlertDescription, null, error.description) : null) : null,
      h(DialogFooter, { className: 'flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between' },
        h('a', { href: 'https://fonts.google.com', target: '_blank', rel: 'noopener noreferrer', className: 'inline-flex items-center gap-1 text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground' }, 'Browse fonts.google.com', h(icons.ExternalLink, { className: 'size-3.5', 'aria-hidden': true })),
        h('div', { className: 'flex gap-2 sm:justify-end' },
          h(Button, { type: 'button', variant: 'ghost', disabled: busy, onClick: () => onOpenChange(false) }, 'Cancel'),
          h(Button, { type: 'button', disabled: !picked || busy, onClick: () => install(picked) }, busy ? h(icons.Loader2, { className: 'size-4 animate-spin' }) : null,
            busy ? 'Downloading…' : picked && (bundled.includes(picked) || isInstalled(picked)) ? 'Use this font' : 'Download and use')))))
}
