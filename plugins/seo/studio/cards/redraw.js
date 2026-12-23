// Redraw: a new address for the pictures of a page, a type, a website or everything. Networks keep a picture by its
// address, so only a new one makes them fetch it again. A wide redraw first says how many pages change.
import { createElement as h, useEffect, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, SettingsChoices, Skeleton,
  describeError, icons, toast, useProject, usePluginApi, useQuery, useQueryClient,
} from '@separecms/studio'
import { NAME, plural } from './shared.js'

/** Ask the server to redraw, say what happened, and load the addresses again. */
export function useRedraw() {
  const { pid } = useProject()
  const cards = usePluginApi(NAME)
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const run = async (body) => {
    setBusy(true)
    try {
      const r = await cards.post('/cards/regenerate', body)
      if (!r.pages) toast.info('Nothing to redraw', { description: 'Only published pages with a card have a picture networks can see.' })
      else toast.success(r.pages === 1 ? 'The picture has a new address' : `${plural(r.pages, 'page')} have a picture with a new address`, { description: 'Networks fetch it when they read the page again.' })
      await qc.invalidateQueries({ queryKey: ['plugin', NAME, pid] })
      return r
    } catch (e) { const x = describeError(e); toast.error(x.title, { description: x.description }); return null } finally { setBusy(false) }
  }
  return [run, busy]
}

/** `target`: the page of the preview ({ id | page, title, type, typeTitle }); `site`: the website the page looks at. */
export function RedrawDialog({ open, onOpenChange, target, sites, site, unsaved = false }) {
  const { pid, ds } = useProject()
  const cards = usePluginApi(NAME)
  const [run, busy] = useRedraw()
  const scopes = [
    ...(target ? [{ value: 'page', title: 'This page', description: target.title, body: target.page ? { page: target.page, ...(site ? { site } : {}) } : { ids: [target.id] } }] : []),
    ...(target?.type && !target.page ? [{ value: 'type', title: `All ${target.typeTitle}`, description: 'Every published page of this type', body: { type: target.type } }] : []),
    ...(sites.length > 1 ? sites.map((s) => ({ value: `site:${s.id}`, title: `The website ${s.name || s.id}`, description: 'Every page this website shows', body: { site: s.id } })) : []),
    { value: 'all', title: 'Everything', description: sites.length > 1 ? 'Every page of all websites' : 'Every page with a card', body: { all: true } },
  ]
  const [picked, setPicked] = useState('')
  useEffect(() => { if (open) setPicked(target ? 'page' : 'all') }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const scope = scopes.find((s) => s.value === picked)
  const dry = useQuery({ queryKey: ['plugin', NAME, pid, ds, 'redraw', scope?.body], queryFn: () => cards.post('/cards/regenerate', { ...scope.body, dryRun: true }), enabled: open && !!scope, retry: false })
  const n = dry.data?.pages ?? 0
  const problem = dry.error ? describeError(dry.error) : null
  return h(Dialog, { open, onOpenChange: (v) => { if (!busy) onOpenChange(v) } },
    h(DialogContent, { className: 'sm:max-w-lg', 'data-testid': 'og-redraw' },
      h(DialogHeader, null, h(DialogTitle, null, 'Redraw pictures'),
        h(DialogDescription, null, 'A changed page gets a new picture by itself. Redraw when a network keeps showing an old one: the picture gets an address the network has never seen.')),
      h(SettingsChoices, { label: 'What to redraw', layout: 'radio', choices: scopes.map(({ value, title, description }) => ({ value, title, description })), value: picked, onChange: (v) => { if (v) setPicked(String(v)) } }),
      problem ? h(Alert, { variant: 'destructive' }, h(icons.AlertTriangle, { className: 'size-4' }), h(AlertTitle, null, problem.title), problem.description ? h(AlertDescription, null, problem.description) : null)
        : dry.isLoading || !scope ? h(Skeleton, { className: 'h-5 w-64' })
          : h('p', { className: 'text-sm', role: 'status', 'data-testid': 'og-redraw-count' }, n === 0 ? `No published page here has a card, so there is nothing to redraw.${unsaved ? ' Save your changes first.' : ''}` : `${plural(n, 'page')} ${n === 1 ? 'gets' : 'get'} a new picture address.${n > 20 ? ' The latest are drawn now, the others when somebody asks for them.' : ''}`),
      h(DialogFooter, null,
        h(Button, { type: 'button', variant: 'ghost', disabled: busy, onClick: () => onOpenChange(false) }, 'Cancel'),
        h(Button, { type: 'button', disabled: busy || !n, onClick: async () => { if (await run(scope.body)) onOpenChange(false) } }, busy ? h(icons.Loader2, { className: 'animate-spin', 'aria-hidden': true }) : null, n > 0 ? `Redraw ${plural(n, 'page')}` : 'Redraw'))))
}
