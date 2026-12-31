// AI Assets Studio module. Plain browser ES module: React and the Studio API come from the Studio's import map (no
// build step, no JSX). Contributes:
// - an asset source: a "Generate" tab in the image picker of image and gallery fields;
// - a media action: "Generate image" next to Upload in Media;
// - an asset panel: an "AI" tab on an image's details (its prompt and model; TES-547 "Edit with AI": a preview the person
//   accepts, saved as the image's next version).
// Usage and cost of every generated image are in Settings › AI › Activity with the rest of the project's AI.
// Every action calls the plugin's routes, which are the same code path as its MCP tools.
import { createElement as h, Fragment, useEffect, useId, useRef, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, AssetScopeChoice, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  EmptyState, ErrorState, Input, Label, Link, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton,
  Textarea, defineStudioPlugin, describeError, icons, toast, useMutation, usePluginApi, useProject, useQuery, useQueryClient,
} from '@separecms/studio'

const NAME = 'ai-assets'
const money = (v) => (v === null || v === undefined ? '—' : v === 0 ? '$0' : `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`)
const ratioNum = (r) => { const [w, hh] = String(r).split(':').map(Number); return w && hh ? w / hh : 1 }
const Spinner = (p = {}) => h(icons.Loader2, { className: 'aia-spin', 'aria-hidden': true, ...p })
const toastError = (e) => { const d = describeError(e); toast.error(d.title, { description: d.description }) }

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
  if (needsWrite && !s.canWrite) return h(Alert, null, h(icons.Info), h(AlertTitle, null, 'Read-only'), h(AlertDescription, null, 'You need the assets:write permission to generate images.'))
  if (needsWrite && s.generate?.available === false) return h(Alert, { 'data-testid': 'ai-generate-unavailable' }, h(icons.Info), h(AlertTitle, null, s.generate.reason), s.generate.hint ? h(AlertDescription, null, s.generate.hint) : null)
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

const isRaster = (a) => a.kind === 'image' || (String(a.mimeType ?? '').startsWith('image/') && a.mimeType !== 'image/svg+xml')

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
 * Asset panel: the "AI" tab of an image: how it was generated, and "Edit with AI".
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
        : h('p', { className: 'aia-help', 'data-testid': 'ai-edit-unavailable' }, s.edit.reason)) : null)
}

export default defineStudioPlugin({
  name: NAME,
  stylesheets: ['./ai-assets.css'],
  assetSources: [{ name: 'generate', title: 'Generate', icon: 'Sparkles', kinds: ['image'], component: GenerateSource }],
  mediaActions: [
    { name: 'generate', title: 'Generate image', icon: 'Sparkles', placement: 'toolbar', dialog: GenerateImageDialog },
  ],
  assetPanels: [{ name: 'ai', title: 'AI', icon: 'Sparkles', kinds: ['image'], component: AiAssetPanel }],
})
