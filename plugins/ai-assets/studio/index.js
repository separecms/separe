// AI Assets Studio module. Plain browser ES module: React and the Studio API come from the Studio's import map (no
// build step, no JSX). Contributes (0.30, the Studio's media extension points):
// - an asset source: a "Generate" tab in the image picker of image and gallery fields;
// - media actions: "Generate image" next to Upload in Media, "Generate alt text" and "Suggest focal points" for the
//   selected images;
// - an asset panel: an "AI" tab on an image's details (its prompt and model, TES-549 tag suggestions waiting from the
//   upload, to accept or dismiss; TES-547 "Edit with AI": a preview the person accepts, saved as the image's next version);
// - TES-837 asset AI actions: alt text in every language, tags and a focal point in the ✨ menus of an image's details,
//   as proposals the person reviews (dryRun) before saving;
// - a media action "Suggest tags" for the selected images;
// - the "AI assets" tool page: fill missing alt text across the library, review tag suggestions, and the provider.
// TES-517 (C5): usage and cost of every generated image are in Settings › AI › Activity with the rest of the project's AI.
// Every action calls the plugin's routes, which are the same code path as its MCP tools.
import { createElement as h, Fragment, useEffect, useId, useRef, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, AssetScopeChoice, Badge, Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  EmptyState, ErrorState, Input, Label, Link, PageHeader, Progress, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, Tabs,
  TabsContent, TabsList, TabsTrigger, Textarea, defineStudioPlugin, describeError, icons, pluginFetch, toast, useMutation, usePluginApi, useProject,
  useQuery, useQueryClient,
} from '@separecms/studio'

const NAME = 'ai-assets'
const money = (v) => (v === null || v === undefined ? '—' : v === 0 ? '$0' : `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`)
const ratioNum = (r) => { const [w, hh] = String(r).split(':').map(Number); return w && hh ? w / hh : 1 }
const Spinner = (p = {}) => h(icons.Loader2, { className: 'aia-spin', 'aria-hidden': true, ...p })
const toastError = (e) => { const d = describeError(e); toast.error(d.title, { description: d.description }) }
const STOPPERS = ['ai_assets_provider_auth', 'ai_assets_no_vision', 'ai_assets_provider_quota', 'ai_assets_not_configured', 'forbidden', 'llm_not_configured', 'ai_disabled', 'ai_forbidden', 'ai_budget_exceeded', 'ai_private_media']
const PRIVATE_DS = 'This dataset is private, so AI does not send its images to a provider. A project admin allows it in Settings › AI › Access ("AI may send files of private datasets").'
const NO_VISION = 'Alt text and focal points come from the server\'s LLM: an instance admin sets up a model that accepts images in Server admin › AI, and you need AI in this project (ai:use).'

// ------------------------------------------------------------------------------------------------ data

function useAi() {
  const api = usePluginApi(NAME)
  const { pid, ds } = useProject()
  const status = useQuery({ queryKey: ['ai-assets', 'status', pid, ds], queryFn: () => api.get('/status'), staleTime: 30_000, retry: false })
  return { api, status, pid, ds }
}

function SetupState({ status }) {
  const p = useProject()
  return h(EmptyState, {
    variant: 'card', icon: icons.Sparkles, title: status.problem?.message ?? 'AI Assets is not configured',
    action: p.can('admin') ? h(Button, { asChild: true }, h(Link, { to: p.to('settings', 'plugin-settings', 'ai-assets', 'provider'), 'data-plugin-link': '' }, h(icons.Settings), 'Open the settings')) : null,
  }, status.problem?.hint ?? 'An admin chooses an image provider and pastes its API key in Server admin › Modules & plugins › AI Assets › Configure (for every project) or under Settings › Modules & plugins › AI Assets › Configure.')
}

/** Loading, error, setup and read-only states around anything that needs a configured provider and assets:write. */
function Ready({ status, children, needsWrite = true }) {
  if (status.isLoading) return h('div', { className: 'space-y-3', 'aria-busy': 'true' }, h(Skeleton, { className: 'h-24 w-full' }), h(Skeleton, { className: 'h-10 w-40' }))
  if (status.isError) return h(ErrorState, { error: status.error, onRetry: () => status.refetch() })
  const s = status.data
  if (!s.configured) return h(SetupState, { status: s })
  if (needsWrite && !s.canWrite) return h(Alert, null, h(icons.Info), h(AlertTitle, null, 'Read-only'), h(AlertDescription, null, 'You need the assets:write permission to generate images or write alt text.'))
  return children(s)
}

// ------------------------------------------------------------------------------------------------ generate

function RatioIcon({ ratio }) {
  const r = ratioNum(ratio), max = 14
  return h('span', { className: 'aia-ratio', style: { width: `${r >= 1 ? max : Math.round(max * r)}px`, height: `${r >= 1 ? Math.round(max / r) : max}px` }, 'aria-hidden': true })
}

/** Prompt, style, aspect ratio, negative prompt and count. Submits with the button or Ctrl/⌘+Enter. */
function GenerateForm({ status, value, onChange, onSubmit, busy, autoFocus }) {
  const ids = { prompt: useId(), style: useId(), neg: useId(), n: useId(), ratio: useId() }
  const caps = status.provider?.capabilities ?? {}
  const set = (k, v) => onChange({ ...value, [k]: v })
  const max = status.limits?.maxCandidates ?? 4
  const remaining = status.usage?.remaining
  const tooMany = remaining !== null && remaining !== undefined && value.n > remaining
  const ok = value.prompt.trim().length >= 3 && !tooMany
  return h('form', { className: 'aia-form', onSubmit: (e) => { e.preventDefault(); if (ok && !busy) onSubmit() } },
    h('div', { className: 'aia-field' },
      h(Label, { htmlFor: ids.prompt }, 'Prompt'),
      h(Textarea, {
        id: ids.prompt, value: value.prompt, rows: 3, maxLength: 4000, disabled: busy, autoFocus,
        placeholder: 'A sunlit reading corner with a green armchair, a stack of books and a cat, soft morning light',
        onChange: (e) => set('prompt', e.target.value),
        onKeyDown: (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && ok && !busy) { e.preventDefault(); onSubmit() } },
      }),
      h('p', { className: 'aia-help' }, 'Describe the subject, setting, mood and composition. ', h('kbd', null, 'Ctrl'), ' + ', h('kbd', null, 'Enter'), ' generates.')),
    h('div', { className: 'aia-field' },
      h('span', { id: ids.ratio, className: 'text-sm font-medium leading-none' }, 'Aspect ratio'),
      h('div', { className: 'aia-chips', role: 'radiogroup', 'aria-labelledby': ids.ratio },
        (status.aspectRatios ?? ['1:1']).map((r) => h('button', {
          key: r, type: 'button', role: 'radio', className: 'aia-chip', 'aria-checked': value.aspectRatio === r ? 'true' : 'false', disabled: busy,
          tabIndex: value.aspectRatio === r ? 0 : -1, onClick: () => set('aspectRatio', r),
          onKeyDown: (e) => {
            const list = status.aspectRatios, i = list.indexOf(value.aspectRatio)
            const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
            if (!d) return
            e.preventDefault()
            const next = list[(i + d + list.length) % list.length]
            set('aspectRatio', next)
            e.currentTarget.parentElement?.querySelectorAll('button')[list.indexOf(next)]?.focus()
          },
        }, h(RatioIcon, { ratio: r }), r)))),
    h('div', { className: 'aia-row' },
      h('div', { className: 'aia-field' },
        h(Label, { htmlFor: ids.style }, 'Style'),
        h(Select, { value: value.style, onValueChange: (v) => set('style', v), disabled: busy },
          h(SelectTrigger, { id: ids.style, className: 'w-full' }, h(SelectValue)),
          h(SelectContent, null, (status.styles ?? []).map((s) => h(SelectItem, { key: s.id, value: s.id }, s.title))))),
      h('div', { className: 'aia-field' },
        h(Label, { htmlFor: ids.n }, 'Images'),
        h(Select, { value: String(value.n), onValueChange: (v) => set('n', Number(v)), disabled: busy },
          h(SelectTrigger, { id: ids.n, className: 'w-full' }, h(SelectValue)),
          h(SelectContent, null, Array.from({ length: max }, (_, i) => h(SelectItem, { key: i, value: String(i + 1) }, `${i + 1} ${i ? 'images' : 'image'}`)))))),
    caps.negativePrompt ? h('div', { className: 'aia-field' },
      h(Label, { htmlFor: ids.neg }, 'Avoid ', h('span', { className: 'font-normal text-muted-foreground' }, '(negative prompt, optional)')),
      h(Input, { id: ids.neg, value: value.negativePrompt, maxLength: 1000, disabled: busy, placeholder: 'text, watermark, blurry', onChange: (e) => set('negativePrompt', e.target.value) })) : null,
    tooMany ? h('p', { className: 'aia-help aia-err', role: 'alert' }, `Only ${remaining} image(s) left today.`) : null,
    h('button', { type: 'submit', hidden: true, tabIndex: -1, 'aria-hidden': true }))
}

const emptyForm = (status) => ({ prompt: '', style: status?.defaultStyle ?? 'none', aspectRatio: status?.aspectRatios?.[0] ?? '1:1', negativePrompt: '', n: Math.min(2, status?.limits?.maxCandidates ?? 1) })

/** The candidate previews; one can be picked (radio semantics, arrow keys move). */
function CandidateGrid({ result, pending, n, aspectRatio, selected, onSelect }) {
  const ratio = ratioNum(aspectRatio)
  const ref = useRef(null)
  useEffect(() => { if (pending || result) ref.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }) }, [pending, result])
  if (pending) {
    return h('div', { ref, className: 'aia-grid', 'data-count': String(n), 'aria-busy': 'true', 'aria-label': 'Generating images' },
      Array.from({ length: n }, (_, i) => h('div', { key: i, className: 'aia-skeleton', style: { '--aia-ratio': ratio } })))
  }
  if (!result?.candidates?.length) return null
  const list = result.candidates
  return h('div', { ref, className: 'aia-grid', 'data-count': String(list.length), role: 'radiogroup', 'aria-label': 'Generated images' },
    list.map((c, i) => h('button', {
      key: c.index, type: 'button', role: 'radio', className: 'aia-tile', style: { '--aia-ratio': c.width / c.height },
      'aria-checked': selected === i ? 'true' : 'false', tabIndex: selected === i || (selected === null && i === 0) ? 0 : -1,
      'aria-label': `Image ${i + 1} of ${list.length}, ${c.width} × ${c.height}`, onClick: () => onSelect(i),
      onKeyDown: (e) => {
        const d = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 0
        if (!d) return
        e.preventDefault()
        const next = ((selected ?? 0) + d + list.length) % list.length
        onSelect(next)
        e.currentTarget.parentElement?.children[next]?.focus()
      },
    }, h('img', { src: c.preview, alt: '' }), h('span', { className: 'aia-tile-check', 'aria-hidden': true }, h(icons.Check)))))
}

function ResultMeta({ result }) {
  if (!result) return null
  return h('div', { className: 'aia-meta' },
    h('span', null, `${result.provider} · ${result.model}`),
    h('span', null, `Cost ${money(result.costUsd)}`),
    result.usage?.limit ? h('span', null, `${result.usage.remaining} of ${result.usage.limit} left today`) : null,
    result.expiresAt ? h('span', null, 'Unsaved images are discarded after 30 minutes') : null)
}

/** Generate → pick → save into the media library. `onSaved(asset)` gets the saved asset. */
function useGeneration(status, onSaved) {
  const { api } = useAi()
  const qc = useQueryClient()
  const [form, setForm] = useState(() => emptyForm(status))
  const [selected, setSelected] = useState(null)
  const gen = useMutation({ mutationFn: (f) => api.post('/generate', { ...f, negativePrompt: f.negativePrompt || undefined }), onSuccess: (r) => { setSelected(r.candidates?.length ? 0 : null); qc.invalidateQueries({ queryKey: ['ai-assets', 'status'] }) } })
  const save = useMutation({
    mutationFn: () => api.post('/save', { generationId: gen.data.generationId, index: selected }),
    onSuccess: (r) => { toast.success('Image saved to the media library'); onSaved(r.asset) },
  })
  return { form, setForm, selected, setSelected, gen, save, busy: gen.isPending || save.isPending, canGenerate: form.prompt.trim().length >= 3 }
}

function GenerateBody({ status, g }) {
  return h(Fragment, null,
    h(GenerateForm, { status, value: g.form, onChange: g.setForm, onSubmit: () => g.gen.mutate(g.form), busy: g.busy, autoFocus: true }),
    g.gen.isError ? h(ErrorState, { error: g.gen.error, onRetry: () => g.gen.mutate(g.form) }) : null,
    g.save.isError ? h(ErrorState, { error: g.save.error }) : null,
    h('div', { 'aria-live': 'polite', className: 'space-y-3' },
      h(CandidateGrid, { result: g.gen.data, pending: g.gen.isPending, n: g.form.n, aspectRatio: g.form.aspectRatio, selected: g.selected, onSelect: g.setSelected }),
      g.gen.isPending ? h('p', { className: 'aia-help' }, 'Generating… this takes 5 to 60 seconds depending on the provider.') : h(ResultMeta, { result: g.gen.data })))
}

function GenerateButtons({ g, saveLabel }) {
  const picked = !!g.gen.data?.candidates?.length
  return h(Fragment, null,
    picked ? h(Button, { type: 'button', variant: 'outline', disabled: g.busy || !g.canGenerate, onClick: () => g.gen.mutate(g.form) }, g.gen.isPending ? h(Spinner) : h(icons.RefreshCw), 'Generate again') : null,
    picked
      ? h(Button, { type: 'button', disabled: g.busy || g.selected === null, onClick: () => g.save.mutate() }, g.save.isPending ? h(Spinner) : h(icons.Check), saveLabel)
      : h(Button, { type: 'button', disabled: g.busy || !g.canGenerate, onClick: () => g.gen.mutate(g.form) }, g.gen.isPending ? h(Spinner) : h(icons.Sparkles), g.gen.isPending ? 'Generating…' : 'Generate'))
}

const description = (s) => `${s.provider?.title ?? 'AI'} · ${s.provider?.model ?? ''}. The image you pick is saved to the media library with its prompt and a credit line.`

/** Asset source: the "Generate" tab of the image picker. The picked image goes into the field. */
function GenerateSource({ onSelect }) {
  const { status } = useAi()
  return h('div', { className: 'aia-source' }, h(Ready, { status }, (s) => h(GenerateSourceBody, { status: s, onSelect })))
}

function GenerateSourceBody({ status, onSelect }) {
  const g = useGeneration(status, onSelect)
  return h(Fragment, null,
    h('p', { className: 'aia-help' }, description(status)),
    h(GenerateBody, { status, g }),
    h('div', { className: 'aia-actions' },
      h('span', { className: 'aia-foot-note' }, status.usage?.limit ? `${status.usage.remaining} of ${status.usage.limit} images left today` : ''),
      h(GenerateButtons, { g, saveLabel: 'Use image' })))
}

/** Media action (toolbar): generate into the library. */
function GenerateImageDialog({ onClose, reload }) {
  const { status } = useAi()
  const [busy, setBusy] = useState(false)
  const guard = (e) => { if (busy) e.preventDefault() }
  return h(Dialog, { open: true, onOpenChange: (o) => { if (!o && !busy) onClose() } },
    h(DialogContent, { className: 'aia-dialog sm:max-w-2xl', onEscapeKeyDown: guard, onInteractOutside: guard },
      h(DialogHeader, null,
        h(DialogTitle, { className: 'flex items-center gap-2' }, h(icons.Sparkles, { className: 'size-4 text-muted-foreground', 'aria-hidden': true }), 'Generate image'),
        h(DialogDescription, null, status.data?.configured ? description(status.data) : 'Generate images with the project\'s image provider.')),
      h(Ready, { status }, (s) => h(GenerateDialogBody, { status: s, onBusy: setBusy, onClose, reload }))))
}

function GenerateDialogBody({ status, onBusy, onClose, reload }) {
  const g = useGeneration(status, async () => { await reload(); onClose() })
  useEffect(() => { onBusy(g.busy) }, [g.busy]) // eslint-disable-line react-hooks/exhaustive-deps
  return h(Fragment, null,
    h('div', { className: 'aia-dialog-body' }, h(GenerateBody, { status, g })),
    h(DialogFooter, { className: 'items-center' },
      h('span', { className: 'aia-foot-note' }, status.usage?.limit ? `${status.usage.remaining} of ${status.usage.limit} images left today` : ''),
      h(Button, { type: 'button', variant: 'outline', onClick: onClose, disabled: g.busy }, 'Cancel'),
      h(GenerateButtons, { g, saveLabel: 'Save to media library' })))
}

// ------------------------------------------------------------------------------------------------ alt text, focal points

const isRaster = (a) => a.kind === 'image' || (String(a.mimeType ?? '').startsWith('image/') && a.mimeType !== 'image/svg+xml')

/** Media action (selection): alt text for the selected images, one request each, with progress and a stop button. */
function AltTextDialog({ assets, onClose, reload }) {
  const { api, status } = useAi()
  const [overwrite, setOverwrite] = useState(false)
  const [run, setRun] = useState(null) // { done, failed, results, running, stopped }
  const stop = useRef(false)
  const images = assets.filter(isRaster)
  const start = async () => {
    stop.current = false
    let state = { done: 0, failed: 0, processed: 0, results: [], running: true }
    setRun(state)
    for (const a of images) {
      if (stop.current) break
      let row
      try {
        const r = await api.post('/describe', { assetId: a._id, overwrite })
        row = { asset: a, ok: true, text: r.skipped ? 'Already has alt text' : r.altText, written: !!r.written }
      } catch (e) { row = { asset: a, ok: false, text: describeError(e).title, code: e?.code } }
      state = { ...state, processed: state.processed + 1, done: state.done + (row.ok && row.written ? 1 : 0), failed: state.failed + (row.ok ? 0 : 1), results: [...state.results, row] }
      setRun(state)
      if (!row.ok && STOPPERS.includes(row.code)) break
    }
    setRun({ ...state, running: false, stopped: stop.current })
    await reload()
  }
  const running = !!run?.running
  const pct = run ? Math.round((run.processed / Math.max(1, images.length)) * 100) : 0
  const guard = (e) => { if (running) e.preventDefault() }
  return h(Dialog, { open: true, onOpenChange: (o) => { if (!o && !running) onClose() } },
    h(DialogContent, { className: 'aia-dialog sm:max-w-lg', onEscapeKeyDown: guard, onInteractOutside: guard },
      h(DialogHeader, null,
        h(DialogTitle, null, 'Generate alt text'),
        h(DialogDescription, null, `${images.length} image${images.length === 1 ? '' : 's'}. Alt text is written on each image in every project locale; image fields without their own alt text use it.`)),
      h(Ready, { status }, (s) => s.media && !s.media.allowed
        ? h(Alert, { 'data-testid': 'ai-private-dataset' }, h(icons.Info), h(AlertTitle, null, 'Not sent from a private dataset'), h(AlertDescription, null, PRIVATE_DS))
        : !s.vision?.available
        ? h(Alert, null, h(icons.Info), h(AlertTitle, null, 'No vision model available'), h(AlertDescription, null, NO_VISION))
        : h('div', { className: 'aia-dialog-body' },
          h('label', { className: 'flex items-center gap-2 text-sm' }, h(Checkbox, { checked: overwrite, disabled: running || !!run, onCheckedChange: (v) => setOverwrite(v === true) }), 'Replace existing alt text'),
          run ? h('div', { className: 'space-y-1.5' },
            h(Progress, { value: pct, 'aria-label': 'Alt text progress' }),
            h('p', { className: 'aia-help', 'aria-live': 'polite' }, running ? `Writing alt text… ${run.processed} of ${images.length}` : `${run.stopped ? 'Stopped' : 'Finished'}: ${run.done} written${run.failed ? `, ${run.failed} failed` : ''}.`)) : null,
          run?.results.length ? h('div', { className: 'aia-list', 'aria-label': 'Results' }, run.results.map((r) => h('div', { key: r.asset._id, className: 'aia-item' },
            r.asset.url ? h('img', { className: 'aia-thumb', alt: '', src: `${r.asset.url}?w=96&h=96&fit=crop` }) : h('div', { className: 'aia-thumb' }),
            h('div', { className: 'min-w-0' },
              h('div', { className: 'aia-item-title' }, r.asset.title || r.asset.originalFilename || r.asset._id),
              h('div', { className: r.ok ? 'aia-item-sub' : 'aia-item-sub aia-err' }, r.text))))) : null)),
      h(DialogFooter, null,
        running ? h(Button, { type: 'button', variant: 'outline', onClick: () => { stop.current = true } }, h(icons.X), 'Stop')
          : h(Button, { type: 'button', variant: 'outline', onClick: onClose }, run ? 'Close' : 'Cancel'),
        !run && status.data?.configured && status.data.canWrite && status.data.vision?.available
          ? h(Button, { type: 'button', onClick: start, disabled: !images.length }, h(icons.Sparkles), 'Generate') : null)))
}

/** Media action (selection): focal points for the selected images, saved as each image's default. */
async function suggestFocalPoints({ assets, projectId, dataset, reload }) {
  let ok = 0
  const failed = []
  for (const a of assets.filter(isRaster)) {
    try {
      await studioPost(projectId, dataset, '/hotspot', { assetId: a._id })
      ok++
    } catch (e) {
      failed.push(describeError(e).title)
      if (STOPPERS.includes(e?.code)) break
    }
  }
  await reload()
  if (ok) toast.success(`Focal point set on ${ok} image${ok === 1 ? '' : 's'}`, { description: 'Image fields without their own focal point use it.' })
  if (failed.length) toast.error(`${failed.length} image${failed.length === 1 ? '' : 's'} failed`, { description: failed[0] })
}

/** TES-549 media action (selection): tag suggestions for the selected images (review them in the AI tab or the tool page). */
async function suggestTagsFor({ assets, projectId, dataset, reload }) {
  let ok = 0, tags = 0
  const failed = []
  for (const a of assets.filter(isRaster)) {
    try {
      const r = await studioPost(projectId, dataset, '/tags', { assetId: a._id })
      ok++; tags += r.suggested.length
    } catch (e) {
      failed.push(describeError(e).title)
      if (STOPPERS.includes(e?.code)) break
    }
  }
  await reload()
  if (ok) toast.success(`${tags} tag${tags === 1 ? '' : 's'} suggested for ${ok} image${ok === 1 ? '' : 's'}`, { description: 'Accept them on each image\'s AI tab, or all at once under AI assets › Tags.' })
  if (failed.length) toast.error(`${failed.length} image${failed.length === 1 ? '' : 's'} failed`, { description: failed[0] })
}

// Media action `run` functions are not components, so they cannot use usePluginApi; this is the same request.
const studioPost = (pid, ds, path, body) => pluginFetch(NAME, `/${encodeURIComponent(pid)}${path}`, { method: 'POST', body, query: { dataset: ds } })

// ------------------------------------------------------------------------------------------------ AI edit (TES-547)

const EDIT_LABELS = { variation: 'Variation', 'remove-background': 'Remove background', extend: 'Extend the canvas' }
const EDIT_HELP = {
  variation: 'A similar image with the same subject and style. A prompt steers it.',
  'remove-background': 'The subject on a transparent background (PNG).',
  extend: 'The canvas grows to the aspect ratio, and the provider paints the new area.',
}
const EXTEND_RATIOS = ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16']

/**
 * "Edit with AI": the provider makes the result, the person sees it as a preview, and accepting saves it as the image's
 * next version through the media library's replace (POST /save with replace: true), after a dry run that lists the
 * documents and lets the person pick the scope. Nothing is saved until they accept.
 */
function AiEditDialog({ asset, status, open, onOpenChange, onSaved }) {
  const { api } = useAi()
  const p = useProject()
  const ops = status.edit?.operations ?? []
  const [operation, setOperation] = useState(ops[0] ?? 'variation')
  const [prompt, setPrompt] = useState('')
  const [ratio, setRatio] = useState('16:9')
  const [result, setResult] = useState(null) // the edit: { generationId, candidates, costUsd, model }
  const [plan, setPlan] = useState(null) // the dry run of the save: { documents, aspectRatioChanged }
  const [scope, setScope] = useState('all')
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => { if (!open) { setResult(null); setPlan(null); setError(null); setBusy(null); setPrompt('') } }, [open])
  const run = async () => {
    setBusy('edit'); setError(null); setResult(null); setPlan(null)
    try {
      const r = await api.post('/edit', { assetId: asset._id, operation, ...(operation === 'variation' && prompt.trim() ? { prompt: prompt.trim() } : {}), ...(operation === 'extend' ? { aspectRatio: ratio } : {}) })
      setResult(r)
      const dry = await api.post('/save', { generationId: r.generationId, index: 0, replace: true, dryRun: true })
      setPlan(dry)
      setScope(p.can('content:publish') || !dry.documents.some((d) => !d.draft) ? 'all' : 'drafts')
    } catch (e) { setError(e) } finally { setBusy(null) }
  }
  const accept = async () => {
    setBusy('save')
    try {
      const r = await api.post('/save', { generationId: result.generationId, index: 0, replace: true, scope })
      toast.success('Saved as a new version', { description: r.documents.length ? `Updated in ${r.documents.length} document version(s). The earlier file is kept in Versions.` : 'The earlier file is kept in Versions.' })
      onOpenChange(false)
      onSaved(r.newId)
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const candidate = result?.candidates?.[0]
  const drafts = plan?.documents.filter((d) => d.draft).length ?? 0, published = plan?.documents.filter((d) => !d.draft).length ?? 0
  return h(Dialog, { open, onOpenChange },
    h(DialogContent, { className: 'max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-2xl', 'data-testid': 'ai-edit-dialog' },
      h(DialogHeader, null,
        h(DialogTitle, null, 'Edit with AI'),
        h(DialogDescription, null, `${status.provider?.title ?? 'The image provider'} makes a new file from this image. You see it first; it is saved only when you accept, as the image's next version.`)),
      h('div', { className: 'grid min-w-0 gap-4 sm:grid-cols-2' },
        h('div', { className: 'min-w-0 space-y-3' },
          h('div', { className: 'space-y-1.5' },
            h(Label, { htmlFor: 'aia-edit-op' }, 'Operation'),
            h(Select, { value: operation, onValueChange: (v) => { setOperation(v); setResult(null); setPlan(null) } },
              h(SelectTrigger, { id: 'aia-edit-op', className: 'w-full', 'data-testid': 'ai-edit-operation' }, h(SelectValue)),
              h(SelectContent, null, ops.map((o) => h(SelectItem, { key: o, value: o }, EDIT_LABELS[o] ?? o)))),
            h('p', { className: 'aia-help' }, EDIT_HELP[operation] ?? '')),
          operation === 'variation' ? h('div', { className: 'space-y-1.5' },
            h(Label, { htmlFor: 'aia-edit-prompt' }, 'Prompt (optional)'),
            h(Textarea, { id: 'aia-edit-prompt', rows: 3, maxLength: 4000, value: prompt, onChange: (e) => setPrompt(e.target.value), placeholder: 'e.g. at sunset, in warmer light' })) : null,
          operation === 'extend' ? h('div', { className: 'space-y-1.5' },
            h(Label, { htmlFor: 'aia-edit-ratio' }, 'Aspect ratio'),
            h(Select, { value: ratio, onValueChange: setRatio },
              h(SelectTrigger, { id: 'aia-edit-ratio', className: 'w-full' }, h(SelectValue)),
              h(SelectContent, null, EXTEND_RATIOS.map((r) => h(SelectItem, { key: r, value: r }, r))))) : null,
          h(Button, { type: 'button', variant: result ? 'outline' : 'default', disabled: !!busy, onClick: run, 'data-testid': 'ai-edit-run' },
            busy === 'edit' ? h(Spinner) : h(icons.Sparkles), result ? 'Try again' : 'Make a preview'),
          h('p', { className: 'aia-help' }, 'Each try counts toward the daily image limit', status.usage?.remaining != null ? ` (${status.usage.remaining} left today)` : '', '.')),
        h('div', { className: 'min-w-0 space-y-3' },
          h('div', { className: 'flex aspect-square items-center justify-center overflow-hidden rounded-lg border bg-muted/40', 'aria-busy': busy === 'edit' ? 'true' : undefined },
            busy === 'edit' ? h(Skeleton, { className: 'size-full' })
              : candidate ? h('img', { src: candidate.preview, alt: 'Preview of the edited image', className: 'max-h-full max-w-full object-contain', 'data-testid': 'ai-edit-preview' })
              : h('img', { src: `${asset.url}?w=480&auto=format`, alt: '', className: 'max-h-full max-w-full object-contain opacity-60' })),
          candidate ? h('p', { className: 'aia-help' }, `${candidate.width} × ${candidate.height} px${result.model ? ` · ${result.model}` : ''}${result.costUsd != null ? ` · ${money(result.costUsd)}` : ''}`) : null)),
      error ? h(ErrorState, { error }) : null,
      plan ? h('div', { className: 'space-y-3 border-t pt-4' },
        plan.aspectRatioChanged ? h(Alert, null, h(icons.AlertTriangle), h(AlertTitle, null, 'The shape changes'), h(AlertDescription, null, 'Crops and focal points set in documents are kept as fractions; check how they look.')) : null,
        plan.documents.length ? h(AssetScopeChoice, { drafts, published, value: scope, onChange: setScope }) : h('p', { className: 'aia-help' }, 'No document uses this image, so only its versions change.')) : null,
      h(DialogFooter, null,
        h(Button, { type: 'button', variant: 'outline', onClick: () => onOpenChange(false), disabled: busy === 'save' }, 'Cancel'),
        h(Button, { type: 'button', disabled: !plan || !!busy, onClick: accept, 'data-testid': 'ai-edit-accept' }, busy === 'save' ? h(Spinner) : h(icons.Check), 'Save as new version'))))
}

/**
 * Asset panel: the "AI" tab of an image: how it was generated, "Edit with AI" and the tag suggestions waiting from the
 * upload. TES-837: alt text, tags and the focal point on demand are AI actions of the file's details (assetAiActions
 * below): the ✨ menus there propose them for review.
 */
function AiAssetPanel({ asset, readOnly, reload, replaced }) {
  const { status } = useAi()
  const ai = asset.source?.name === 'ai'
  const s = status.data
  const can = !readOnly && s?.configured && s.canWrite
  const [editOpen, setEditOpen] = useState(false)
  // TES-547: "Edit with AI" for the file in use, when the provider edits and the person may use AI.
  const editable = can && isRaster(asset) && !asset.replacedBy && s.edit?.canUseAi && s.edit.operations?.length
  return h('div', { className: 'space-y-5', 'data-testid': 'ai-asset-panel' },
    h('section', { className: 'space-y-1.5' },
      h('h3', { className: 'text-sm font-medium' }, 'Origin'),
      ai ? h(Fragment, null,
        h('p', { className: 'text-xs text-muted-foreground' }, `Generated with ${asset.source.model ?? 'an image model'}.`),
        asset.source.prompt ? h('blockquote', { className: 'aia-prompt' }, asset.source.prompt) : null)
        : h('p', { className: 'text-xs text-muted-foreground' }, 'Not generated with AI Assets.')),
    status.isLoading ? h(Skeleton, { className: 'h-9 w-full' })
      : status.isError ? h(ErrorState, { error: status.error, onRetry: () => status.refetch() })
      : !s.configured ? h('p', { className: 'text-xs text-muted-foreground' }, s.problem?.message ?? 'AI Assets is not configured.')
      : null,
    editable ? h('section', { className: 'space-y-2 border-t pt-4', 'data-testid': 'ai-edit-section' },
      h('h3', { className: 'text-sm font-medium' }, 'Edit with AI'),
      s.edit.available
        ? h(Fragment, null,
          h('p', { className: 'aia-help' }, `${s.edit.operations.map((o) => EDIT_LABELS[o] ?? o).join(', ')}. You see the result before it is saved as a new version; the current file stays in Versions.`),
          h(Button, { type: 'button', size: 'sm', variant: 'outline', onClick: () => setEditOpen(true), 'data-testid': 'ai-edit-open' }, h(icons.Wand), 'Edit with AI…'),
          h(AiEditDialog, { asset, status: s, open: editOpen, onOpenChange: setEditOpen, onSaved: (id) => (replaced ? replaced(id) : reload()) }))
        : h('p', { className: 'aia-help', 'data-testid': 'ai-edit-unavailable' }, s.edit.reason)) : null,
    s?.configured && asset.mimeType !== 'image/svg+xml' ? h(TagSuggestions, { asset, readOnly: readOnly || !s.canWrite, status: s, reload }) : null,
    h('p', { className: 'aia-help' }, 'Alt text, tags and a focal point on demand: the ✨ AI menu of the details. Agents use ai_assets_describe_image, ai_assets_suggest_tags and ai_assets_suggest_hotspot.'))
}

// ------------------------------------------------------------------------------------------------ AI actions (TES-837)

// The file's details run these as proposals (dryRun: nothing is written); the person accepts fields into the form and
// saves. Same routes as the media actions and the MCP tools.
const propose = (t, path, body) => studioPost(t.projectId, t.dataset, path, { assetId: t.asset._id, ...body, dryRun: true })
async function proposeAltText(t) {
  const r = await propose(t, '/describe', { locales: t.altTextLocales, overwrite: true })
  return { values: { altText: r.suggestions ?? {} }, model: r.model ?? null }
}
async function proposeTags(t) {
  const r = await propose(t, '/tags', {})
  return { values: { tags: r.suggested ?? [] }, model: r.model ?? null, note: 'People are never identified' }
}
async function proposeFocalPoint(t) {
  const r = await propose(t, '/hotspot', {})
  return { values: { hotspot: r.hotspot }, model: r.model ?? null, note: r.method === 'ai' ? (r.subject ? `Subject: ${r.subject}` : undefined) : 'Found by local saliency' }
}

/** TES-549: the image's tag suggestion: suggest, then accept tags one by one or all, or dismiss them. */
function TagSuggestions({ asset, readOnly, status, reload }) {
  const { api, pid, ds } = useAi()
  const qc = useQueryClient()
  const key = ['ai-assets', 'tags', pid, ds, asset._id]
  const q = useQuery({ queryKey: key, queryFn: () => api.get('/tags', { query: { assetId: asset._id } }), retry: false })
  const done = async () => { await qc.invalidateQueries({ queryKey: ['ai-assets', 'tags'] }); await reload() }
  const suggest = useMutation({ mutationFn: () => api.post('/tags', { assetId: asset._id }), onSuccess: done, onError: toastError })
  const accept = useMutation({ mutationFn: (tags) => api.post('/tags/accept', { assetId: asset._id, ...(tags ? { tags } : {}) }), onSuccess: done, onError: toastError })
  const dismiss = useMutation({ mutationFn: () => api.post('/tags/dismiss', { assetId: asset._id }), onSuccess: done, onError: toastError })
  const pending = q.data?.suggestion?.tags ?? []
  const busy = suggest.isPending || accept.isPending || dismiss.isPending
  const blocked = status.tags && !status.tags.allowed
  return h('section', { className: 'space-y-3 border-t pt-4', 'data-testid': 'ai-tags' },
    h('div', { className: 'flex flex-wrap items-center justify-between gap-2' },
      h('h3', { className: 'text-sm font-medium' }, 'Suggested tags'),
      !readOnly && status.vision?.available && !blocked ? h(Button, { type: 'button', size: 'sm', variant: 'outline', disabled: busy, onClick: () => suggest.mutate(), 'data-testid': 'ai-tags-suggest' },
        suggest.isPending ? h(Spinner) : h(icons.Tag), pending.length ? 'Suggest again' : 'Suggest tags') : null),
    q.isLoading ? h(Skeleton, { className: 'h-8 w-full' })
      : q.isError ? h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
      : blocked ? h('p', { className: 'aia-help' }, PRIVATE_DS)
      : !status.vision?.available ? h('p', { className: 'aia-help' }, NO_VISION)
      : pending.length ? h(Fragment, null,
        h('div', { className: 'aia-chips', role: 'group', 'aria-label': 'Suggested tags' }, pending.map((t) => h('button', {
          key: t, type: 'button', className: 'aia-chip', disabled: readOnly || busy, onClick: () => accept.mutate([t]), 'aria-label': `Add tag ${t}`, 'data-testid': 'ai-tag-chip',
        }, h(icons.Plus, { className: 'size-3.5', 'aria-hidden': true }), t))),
        !readOnly ? h('div', { className: 'flex flex-wrap gap-2' },
          h(Button, { type: 'button', size: 'sm', disabled: busy, onClick: () => accept.mutate(undefined), 'data-testid': 'ai-tags-accept-all' }, accept.isPending ? h(Spinner) : h(icons.Check), 'Add all'),
          h(Button, { type: 'button', size: 'sm', variant: 'ghost', disabled: busy, onClick: () => dismiss.mutate(), 'data-testid': 'ai-tags-dismiss' }, h(icons.X), 'Dismiss')) : null,
        h('p', { className: 'aia-help' }, `From ${q.data.suggestion.model ?? 'the server\'s LLM'}${q.data.suggestion.source === 'upload' ? ' when the image was uploaded' : ''}. People are never identified.`))
      : h('p', { className: 'aia-help' }, status.tags?.mode && status.tags.mode !== 'off'
        ? `No suggestions waiting. New uploads get them on their own (${status.tags.mode === 'apply' ? 'applied at once' : 'to accept here'}).`
        : 'No suggestions. Suggest tags names what the image shows, in the project\'s language; nothing is added until you accept it.'))
}

// ------------------------------------------------------------------------------------------------ tool page

function AltTextPanel({ status }) {
  const { api, pid, ds } = useAi()
  const qc = useQueryClient()
  const missing = useQuery({ queryKey: ['ai-assets', 'missing-alt', pid, ds], queryFn: () => api.get('/missing-alt', { query: { limit: 50 } }), retry: false })
  const [run, setRun] = useState(null) // { total, done, failed, results, stopped }
  const stop = useRef(false)
  const start = async () => {
    stop.current = false
    const total = missing.data?.total ?? 0
    const thumbs = Object.fromEntries((missing.data?.assets ?? []).map((a) => [a._id, a.url]))
    let state = { total, done: 0, failed: 0, processed: 0, thumbs, results: [], running: true }
    setRun(state)
    const skip = []
    for (;;) {
      if (stop.current) break
      let r
      try { r = await api.post('/describe/missing', { limit: 5, skip }) } catch (e) { state = { ...state, error: e }; break }
      for (const x of r.results) if (!x.ok) skip.push(x.assetId)
      state = { ...state, done: state.done + r.filled, failed: state.failed + r.failed, processed: state.processed + r.processed, total: Math.max(state.total, state.processed + r.processed + r.remaining), results: [...r.results, ...state.results].slice(0, 100) }
      setRun(state)
      if (!r.processed || !r.remaining) break
      if (r.results.some((x) => !x.ok && STOPPERS.includes(x.error?.code))) break
    }
    setRun({ ...state, running: false, stopped: stop.current })
    qc.invalidateQueries({ queryKey: ['ai-assets'] })
    qc.invalidateQueries({ queryKey: ['assets'] })
  }
  if (!status.vision?.available) {
    return h(Alert, null, h(icons.Info), h(AlertTitle, null, 'No vision model available'),
      h(AlertDescription, null, NO_VISION))
  }
  if (missing.isLoading) return h('div', { className: 'space-y-3' }, h(Skeleton, { className: 'h-20 w-full' }), h(Skeleton, { className: 'h-40 w-full' }))
  if (missing.isError) return h(ErrorState, { error: missing.error, onRetry: () => missing.refetch() })
  const m = missing.data
  const pct = run ? (run.running ? (run.total ? Math.min(100, Math.round((run.processed / run.total) * 100)) : 0) : 100) : 0
  return h('div', { className: 'space-y-4' },
    h('section', { className: 'aia-panel space-y-3' },
      h('div', { className: 'flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between' },
        h('div', { className: 'min-w-0' },
          h('h3', { className: 'text-sm font-medium' }, m.total ? `${m.total} image${m.total === 1 ? '' : 's'} without alt text` : 'Every image has alt text'),
          h('p', { className: 'aia-help mt-1' }, `Written in ${m.locales.map((l) => l.toUpperCase()).join(', ')} by the server's LLM (${status.vision.model}). Existing alt text is kept.`)),
        run?.running
          ? h(Button, { type: 'button', variant: 'outline', onClick: () => { stop.current = true } }, h(icons.X), 'Stop')
          : h(Button, { type: 'button', disabled: !m.total, onClick: start }, h(icons.Sparkles), 'Fill missing alt text')),
      run ? h('div', { className: 'space-y-1.5' },
        h(Progress, { value: pct, 'aria-label': 'Alt text progress' }),
        h('p', { className: 'aia-help', 'aria-live': 'polite' }, run.running ? `Writing alt text… ${run.done} done${run.failed ? `, ${run.failed} failed` : ''}` : `${run.stopped ? 'Stopped' : 'Finished'}: ${run.done} written${run.failed ? `, ${run.failed} failed` : ''}.`)) : null,
      run?.error ? h(ErrorState, { error: run.error }) : null),
    run?.results?.length
      ? h('div', { className: 'aia-list', 'aria-label': 'Results' }, run.results.map((r) => h('div', { key: r.assetId, className: 'aia-item' },
        run.thumbs[r.assetId] ? h('img', { className: 'aia-thumb', alt: '', src: `${run.thumbs[r.assetId]}?w=96&h=96&fit=crop` }) : h('div', { className: 'aia-thumb' }),
        h('div', { className: 'min-w-0' },
          h('div', { className: 'aia-item-title' }, r.ok ? r.altText : r.assetId),
          h('div', { className: r.ok ? 'aia-item-sub' : 'aia-item-sub aia-err' }, r.ok ? Object.entries(r.altTextI18n ?? {}).map(([l, t]) => `${l.toUpperCase()}: ${t}`).join(' · ') || 'Saved' : r.error?.message)))))
      : m.assets.length ? h('div', { className: 'aia-list', 'aria-label': 'Images without alt text' }, m.assets.slice(0, 12).map((a) => h('div', { key: a._id, className: 'aia-item' },
        a.url ? h('img', { className: 'aia-thumb', alt: '', src: `${a.url}?w=96&h=96&fit=crop` }) : h('div', { className: 'aia-thumb' }),
        h('div', { className: 'min-w-0' }, h('div', { className: 'aia-item-title' }, a.title), h('div', { className: 'aia-item-sub' }, `Missing: ${a.missing.map((l) => l.toUpperCase()).join(', ')}`))))) : null)
}

/** TES-549: images with tag suggestions waiting, newest first: accept or dismiss each. */
function TagsPanel({ status }) {
  const { api, pid, ds } = useAi()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['ai-assets', 'tags', pid, ds, 'list'], queryFn: () => api.get('/tags', { query: { limit: 100 } }), retry: false })
  const act = useMutation({
    mutationFn: ({ assetId, dismiss }) => api.post(dismiss ? '/tags/dismiss' : '/tags/accept', { assetId }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['ai-assets', 'tags'] }); qc.invalidateQueries({ queryKey: ['assets'] }) }, onError: toastError,
  })
  const p = useProject()
  const mode = status.tags?.mode ?? 'off'
  if (list.isLoading) return h('div', { className: 'space-y-3' }, h(Skeleton, { className: 'h-16 w-full' }), h(Skeleton, { className: 'h-40 w-full' }))
  if (list.isError) return h(ErrorState, { error: list.error, onRetry: () => list.refetch() })
  const rows = list.data.assets
  return h('div', { className: 'space-y-4', 'data-testid': 'ai-tags-review' },
    h('section', { className: 'aia-panel space-y-1.5' },
      h('h3', { className: 'text-sm font-medium' }, rows.length ? `${list.data.total} image${list.data.total === 1 ? '' : 's'} with suggested tags` : 'No tag suggestions waiting'),
      h('p', { className: 'aia-help' }, mode === 'off'
        ? h(Fragment, null, 'New uploads are not tagged. Suggest tags for selected images in Media, or turn on tags for new images in ', p.can('admin') ? h(Link, { to: p.to('settings', 'plugin-settings', 'ai-assets', 'tags'), className: 'underline underline-offset-2' }, 'the Tags settings') : 'the plugin\'s Tags settings', '.')
        : `New uploads get tags ${mode === 'apply' ? 'at once' : 'as suggestions to review here'}, from ${status.vision?.model ?? 'the server\'s LLM'}. People are never identified.`)),
    rows.length ? h('div', { className: 'aia-list', 'aria-label': 'Suggested tags' }, rows.map((r) => h('div', { key: r.assetId, className: 'aia-item', style: { gridTemplateColumns: '3rem minmax(0, 1fr) auto' } },
      r.asset.url ? h('img', { className: 'aia-thumb', alt: '', src: `${r.asset.url}?w=96&h=96&fit=crop` }) : h('div', { className: 'aia-thumb' }),
      h('div', { className: 'min-w-0' },
        h(Link, { to: p.to('media', r.assetId), className: 'aia-item-title block hover:underline' }, r.asset.title),
        h('div', { className: 'aia-item-sub' }, r.tags.join(', '))),
      h('div', { className: 'flex flex-wrap justify-end gap-1' },
        h(Button, { type: 'button', size: 'sm', variant: 'outline', disabled: act.isPending, onClick: () => act.mutate({ assetId: r.assetId }), 'aria-label': `Add the tags of ${r.asset.title}` }, h(icons.Check), h('span', { className: 'hidden sm:inline' }, 'Add')),
        h(Button, { type: 'button', size: 'icon-sm', variant: 'ghost', disabled: act.isPending, onClick: () => act.mutate({ assetId: r.assetId, dismiss: true }), 'aria-label': `Dismiss the tags of ${r.asset.title}` }, h(icons.X)))))) : null)
}

/** The provider and limits in effect in this project. Usage and costs: Settings › AI › Activity (one view for all AI). */
function SetupPanel({ status }) {
  const p = useProject()
  const stat = (label, value) => h('div', { className: 'aia-stat' }, h('div', { className: 'aia-stat-label' }, label), h('div', { className: 'aia-stat-value' }, value))
  const canSeeUsage = p.can('admin') || p.can('analytics:read')
  return h('div', { className: 'space-y-4' },
    h('div', { className: 'aia-stats' },
      stat('Images today', status.usage.limit ? `${status.usage.images} / ${status.usage.limit}` : String(status.usage.images)),
      stat('Cost today', money(status.usage.costUsd))),
    h('p', { className: 'aia-help' }, 'Every generated image is in the project\'s AI log with its model and cost, next to the rest of the project\'s AI use. ',
      canSeeUsage ? h(Link, { to: p.to('settings', 'ai', 'usage'), className: 'underline underline-offset-2', 'data-testid': 'ai-usage-link' }, 'Open AI usage') : null),
    h('section', { className: 'aia-panel' },
      h('dl', { className: 'aia-kv' },
        h('dt', null, 'Provider'), h('dd', null, status.provider ? `${status.provider.title} · ${status.provider.model}` : '—'),
        h('dt', null, 'Edits'), h('dd', null, status.provider?.capabilities.edit.join(', ') || 'none'),
        h('dt', null, 'Negative prompt'), h('dd', null, status.provider?.capabilities.negativePrompt ? 'supported' : 'not supported'),
        h('dt', null, 'Alt text'), h('dd', null, status.vision.available ? `Server LLM · ${status.vision.model}` : 'not available'),
        h('dt', null, 'Locales'), h('dd', null, status.locales.map((l) => l.toUpperCase()).join(', ')),
        h('dt', null, 'Daily limit'), h('dd', null, status.limits.maxImagesPerDay ? `${status.limits.maxImagesPerDay} images` : 'none'),
        h('dt', null, 'Tags for new images'), h('dd', null, { off: 'off', suggest: 'suggested', apply: 'applied at once' }[status.tags?.mode ?? 'off']))))
}

function AiAssetsTool() {
  const { status } = useAi()
  const p = useProject()
  const [tab, setTab] = useState('alt')
  const s = status.data
  const header = h(PageHeader, {
    title: 'AI assets', icon: icons.Sparkles,
    description: h(Fragment, null, 'Alt text in every locale, tag suggestions and the image provider of this project. Generate images from ', h(Link, { to: p.to('media'), className: 'underline' }, 'Media'), ' (Generate image) or from the picker of any image field.'),
    badge: s?.configured ? h(Badge, { variant: 'secondary', className: 'font-normal' }, s.provider.title) : null,
    actions: p.can('admin') ? h(Button, { variant: 'outline', size: 'sm', asChild: true }, h(Link, { to: p.to('settings', 'plugin-settings', 'ai-assets'), 'data-testid': 'tool-settings' }, h(icons.Settings, { className: 'size-4', 'aria-hidden': true }), 'Settings')) : null,
  })
  let body
  if (status.isLoading) body = h('div', { className: 'space-y-3' }, h(Skeleton, { className: 'h-10 w-72' }), h(Skeleton, { className: 'h-64 w-full' }))
  else if (status.isError) body = h(ErrorState, { error: status.error, onRetry: () => status.refetch() })
  else if (!s.configured) body = h(SetupState, { status: s })
  else if (!s.canWrite) body = h(Alert, null, h(icons.Info), h(AlertTitle, null, 'Read-only'), h(AlertDescription, null, 'You need the assets:write permission to generate images or write alt text.'), h('div', { className: 'mt-4' }, h(SetupPanel, { status: s })))
  else {
    body = h(Tabs, { value: tab, onValueChange: setTab, className: 'space-y-4' },
      h('div', { className: 'overflow-x-auto' }, h(TabsList, null,
        h(TabsTrigger, { value: 'alt' }, 'Alt text'),
        h(TabsTrigger, { value: 'tags' }, 'Tags'),
        h(TabsTrigger, { value: 'setup' }, 'Provider'))),
      h(TabsContent, { value: 'alt' }, h(AltTextPanel, { status: s })),
      h(TabsContent, { value: 'tags' }, h(TagsPanel, { status: s })),
      h(TabsContent, { value: 'setup' }, h(SetupPanel, { status: s })))
  }
  return h('div', { className: 'aia-page' }, header, body)
}

export default defineStudioPlugin({
  name: NAME,
  stylesheets: ['./ai-assets.css'],
  assetSources: [{ name: 'generate', title: 'Generate', icon: 'Sparkles', kinds: ['image'], component: GenerateSource }],
  mediaActions: [
    { name: 'generate', title: 'Generate image', icon: 'Sparkles', placement: 'toolbar', dialog: GenerateImageDialog },
    { name: 'alt-text', title: 'Generate alt text', icon: 'FileText', placement: 'selection', kinds: ['image'], dialog: AltTextDialog },
    { name: 'focal-points', title: 'Suggest focal points', icon: 'Search', placement: 'selection', kinds: ['image'], run: suggestFocalPoints },
    { name: 'tags', title: 'Suggest tags', icon: 'Tag', placement: 'selection', kinds: ['image'], run: suggestTagsFor },
  ],
  assetPanels: [{ name: 'ai', title: 'AI', icon: 'Sparkles', kinds: ['image'], component: AiAssetPanel }],
  assetAiActions: [
    { name: 'alt-text', title: 'Write alt text in every language', icon: 'FileText', kinds: ['image'], fills: ['altText'], run: proposeAltText },
    { name: 'tags', title: 'Suggest tags', icon: 'Tag', kinds: ['image'], fills: ['tags'], run: proposeTags },
    { name: 'focal-point', title: 'Suggest focal point', icon: 'Search', kinds: ['image'], fills: ['hotspot'], run: proposeFocalPoint },
  ],
  tools: [{ name: 'studio', title: 'AI assets', icon: 'Sparkles', section: 'content', component: AiAssetsTool }],
})
