// Studio module of the studio-points-example fixture: one entry per 0.30 extension point (and a document panel with a
// count, TES-803), each doing the smallest real thing (the same calls a DAM feature would make: the asset API, the
// media library's reload, the document).
import { createElement as h, useEffect, useState } from 'react'
import {
  Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuTrigger, Label, Progress, api, defineStudioPlugin, describeError, toast, useProject,
} from '@separecms/studio'

/** Toolbar action with a dialog: the Studio's Dialog, a menu and a progress bar from @separecms/studio. */
function InfoDialog({ projectId, dataset, onClose }) {
  const [picked, setPicked] = useState('nothing')
  return h(Dialog, { open: true, onOpenChange: (o) => { if (!o) onClose() } },
    h(DialogContent, null,
      h(DialogHeader, null, h(DialogTitle, null, 'Library info'), h(DialogDescription, null, `Project ${projectId}, dataset ${dataset}.`)),
      h(Progress, { value: 40, 'aria-label': 'Example progress' }),
      h(DropdownMenu, null,
        h(DropdownMenuTrigger, { asChild: true }, h(Button, { variant: 'outline' }, 'Pick one')),
        h(DropdownMenuContent, null, h(DropdownMenuItem, { onSelect: () => setPicked('apples') }, 'Apples'), h(DropdownMenuItem, { onSelect: () => setPicked('pears') }, 'Pears'))),
      h('p', { 'data-testid': 'picked' }, `Picked ${picked}`),
      h(DialogFooter, null, h(Button, { onClick: onClose }, 'Done'))))
}

/** Selection action with run(): tag the selected images through the asset API, then reload the library. */
async function tagChecked({ assets, projectId, dataset, reload }) {
  for (const a of assets) {
    await api(`/p/${projectId}/v1/assets/${dataset}/${encodeURIComponent(a._id)}`, { method: 'PATCH', body: { tags: [...new Set([...(a.tags ?? []), 'checked'])] } })
  }
  await reload()
  toast.success(`Tagged ${assets.length} image${assets.length === 1 ? '' : 's'}`)
}

/** Asset panel: facts from the asset document. */
function FactsPanel({ asset, readOnly }) {
  return h('dl', { className: 'space-y-1 text-sm', 'data-testid': 'facts' },
    h('div', null, h('dt', { className: 'inline font-medium' }, 'Kind: '), h('dd', { className: 'inline' }, asset.kind)),
    h('div', null, h('dt', { className: 'inline font-medium' }, 'Type: '), h('dd', { className: 'inline' }, asset.mimeType)),
    h('div', null, h('dt', { className: 'inline font-medium' }, 'Mode: '), h('dd', { className: 'inline' }, readOnly ? 'read-only' : 'editable')))
}

/** Asset source: draws a swatch, uploads it to the media library and hands it to the field (as a Drive source would). */
function SwatchSource({ onSelect, multiple }) {
  const { pid, ds } = useProject()
  const [busy, setBusy] = useState(false)
  const create = async () => {
    setBusy(true)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = 48; canvas.height = 32
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#2f6fdf'; ctx.fillRect(0, 0, 48, 32)
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      const r = await api(`/p/${pid}/v1/assets/images/${ds}`, { method: 'POST', raw: true, body: blob, headers: { 'content-type': 'image/png' }, query: { filename: `swatch-${Date.now()}.png` } })
      onSelect(r.document)
    } catch (e) { toast.error(describeError(e).title) } finally { setBusy(false) }
  }
  return h('div', { className: 'space-y-3 py-2' },
    h('p', { className: 'text-sm text-muted-foreground' }, multiple ? 'Each swatch joins the selection.' : 'A blue swatch, saved to the media library.'),
    h(Button, { onClick: create, disabled: busy }, busy ? 'Creating…' : 'Create a swatch'))
}

/**
 * A side section: a short note beside the file's details, and a "Reviewed" box (the tag `reviewed`) saved with the
 * page's one Save (TES-837: setPending). Unticked and ticked again is clean; Reset unticks it.
 */
function ReviewPanel({ asset, readOnly, setPending, saving }) {
  const { pid, ds } = useProject()
  const stored = (asset.tags ?? []).includes('reviewed')
  const [base, setBase] = useState(stored)
  const [reviewed, setReviewed] = useState(stored)
  useEffect(() => {
    if (!setPending) return
    setPending(reviewed === base ? null : {
      save: async () => {
        // The latest tags (the core form may have saved its own a moment ago), with `reviewed` added or removed.
        const path = `/p/${pid}/v1/assets/${ds}/${encodeURIComponent(asset._id)}`
        const fresh = (await api(path)).asset
        const tags = (fresh.tags ?? []).filter((t) => t !== 'reviewed')
        await api(path, { method: 'PATCH', body: { tags: reviewed ? [...tags, 'reviewed'] : tags } })
        setBase(reviewed)
      },
      reset: () => setReviewed(base),
    })
  }, [reviewed, base, setPending, pid, ds, asset._id])
  return h('div', { className: 'space-y-2' },
    h('p', { className: 'text-sm text-muted-foreground', 'data-testid': 'review-note' }, `Checked by the example plugin (${asset.kind}).`),
    h('div', { className: 'flex items-center gap-2' },
      h(Checkbox, { id: 'review-done', checked: reviewed, disabled: readOnly || saving || !setPending, onCheckedChange: (v) => setReviewed(v === true), 'data-testid': 'review-done' }),
      h(Label, { htmlFor: 'review-done' }, 'Reviewed')))
}

const words = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean).length

export default defineStudioPlugin({
  name: 'studio-points-example',
  mediaActions: [
    { name: 'info', title: 'Library info', icon: 'Info', placement: 'toolbar', dialog: InfoDialog },
    { name: 'tag', title: 'Tag as checked', icon: 'Tag', placement: 'selection', kinds: ['image'], run: tagChecked },
  ],
  // TES-837: a tab (the default) and a section of the side column, after the core alt text section (order 10).
  assetPanels: [
    { name: 'facts', title: 'Facts', icon: 'Info', component: FactsPanel },
    { name: 'review', title: 'Review note', icon: 'StickyNote', placement: 'side', order: 15, kinds: ['image'], component: ReviewPanel },
  ],
  assetSources: [{ name: 'swatch', title: 'Swatch', icon: 'Palette', kinds: ['image'], component: SwatchSource }],
  documentBadges: [
    { name: 'words', types: ['article'], useBadge: ({ document }) => ({ label: `${words(document.title)} words`, title: 'Words in the title', tone: words(document.title) ? 'success' : 'warning' }) },
    { name: 'broken', types: ['article'], useBadge: () => { throw new Error('a crashing badge renders nothing') } },
  ],
  // TES-803: a side panel with its own count, shown beside its item in the Calm Document panels menu.
  documentPanels: [{ name: 'words', title: 'Title words', icon: 'Type', types: ['article'], useBadge: ({ document }) => ({ label: String(words(document.title)), title: 'Words in the title' }),
    component: ({ document }) => h('p', { className: 'text-sm', 'data-testid': 'words-panel' }, `${words(document.title)} words in the title.`) }],
  // A view next to the form (the Studio has a built-in JSON tab since 0.44, so this one shows a short outline).
  documentViews: [{ name: 'outline', title: 'Outline', icon: 'ListTree', types: ['article'], component: ({ document }) => h('dl', { className: 'space-y-1 rounded-lg border p-4 text-sm', 'data-testid': 'outline-view' },
    h('dt', { className: 'font-medium' }, 'Title'), h('dd', null, String(document.title ?? '')),
    h('dt', { className: 'font-medium' }, 'Words in the title'), h('dd', null, String(words(document.title)))) }],
})
