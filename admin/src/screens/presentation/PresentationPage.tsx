// TES-009: the Presentation tool (visual editing). The website in an iframe next to the document editor:
//  - the frame opens the site's draft-mode route with a short-lived token (POST, never in a URL), in the chosen
//    perspective (drafts, published or a release);
//  - the site's overlay (`separe/visual-editing`) reports its page and documents and asks to focus a field on
//    click; messages are accepted only from the project's preview origins and from the frame's own window;
//  - navigation syncs both ways through the route index (page → document, document → page);
//  - edits (from here, other tabs, people and agents) refresh the frame through the live stream;
//  - viewport toggles change the frame width inside the page, never the browser window.
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ExternalLink, Globe, Laptop, Loader2, MonitorPlay, MousePointerClick, RotateCw, Smartphone, Tablet } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { api, ApiError } from '@/lib/api'
import { onLiveEvent } from '@/lib/live'
import { usePerspective, useReleases } from '@/lib/releases'
import { isSafePath, postDraftMode, fillTemplate, previewApi, previewKeys, sendToSite, trustedSiteMessage, VIEWPORTS, type PageDoc, type PreviewConfig, type Viewport } from '@/lib/presentation'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Toggle } from '@/components/ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ActionError, EmptyState, ErrorState, ScreenTitle } from '@/components/app/common'
import { PreviewProblem, previewDocsPath, usePreviewCheck } from '@/components/preview/PreviewCheck' // 0.12.1
import { docSlug } from '@/lib/docs'

const DocumentPanel = lazy(() => import('./DocumentPanel').then((m) => ({ default: m.DocumentPanel })))

/** Refresh the frame at most this often while edits stream in. */
const REFRESH_DEBOUNCE_MS = 250

export function PresentationPage() {
  const p = useProject()
  const [sp, setSp] = useSearchParams()
  const papi = useMemo(() => previewApi(p.pid, p.ds), [p.pid, p.ds])
  const cfgQ = useQuery({ queryKey: previewKeys.config(p.pid, p.ds), queryFn: papi.config, staleTime: 30_000 })
  const cfg = cfgQ.data

  if (!p.can('content:read')) return <EmptyState className="h-full" icon={MonitorPlay} title="Presentation needs read access">Your role cannot read content in this dataset.</EmptyState>
  if (cfgQ.error) return <div className="mx-auto max-w-lg p-6"><ErrorState error={cfgQ.error} onRetry={() => cfgQ.refetch()} /></div>
  if (!cfg) return <PresentationSkeleton />
  if (!cfg.targets.length) {
    return (
      <EmptyState className="h-full" icon={MonitorPlay} title="Connect your website to preview it here"
        action={<div className="flex flex-wrap justify-center gap-2">
          {p.can('admin') && <Button asChild><Link to={p.to('settings')}>Set a preview URL</Link></Button>}
          <Button variant="outline" asChild><Link to={p.to('help', 'guides', 'visual-editing')}>How visual editing works</Link></Button>
        </div>}>
        Presentation shows your site next to the editor. It needs the site's draft-mode URL in Settings › Websites (one for the project, or one per site).
      </EmptyState>
    )
  }
  return <Presentation key={`${p.pid}:${p.ds}`} cfg={cfg} sp={sp} setSp={setSp} />
}

function Presentation({ cfg, sp, setSp }: { cfg: PreviewConfig; sp: URLSearchParams; setSp: ReturnType<typeof useSearchParams>[1] }) {
  const p = useProject()
  const papi = useMemo(() => previewApi(p.pid, p.ds), [p.pid, p.ds])
  const frameName = 'separe-presentation-' + useId().replace(/[^a-zA-Z0-9]/g, '')
  const frameRef = useRef<HTMLIFrameElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  // ---------------------------------------------------------------- state (mostly in the URL, so links and reloads work)
  const siteParam = sp.get('site')
  const target = cfg.targets.find((t) => t.site === siteParam) ?? cfg.targets.find((t) => t.site === p.site) ?? cfg.targets[0]
  const openId = sp.get('id')
  const openType = sp.get('type')
  const fieldPath = sp.get('path')
  const [editorRelease, setEditorRelease] = usePerspective(p.pid, p.ds)
  const releasesQ = useReleases(p.pid, p.ds)
  const releases = (releasesQ.data ?? []).filter((r) => r.state === 'active' || r.state === 'scheduled')
  const perspective = sp.get('perspective') ?? (editorRelease ? releases.find((r) => r.id === editorRelease)?.perspective : undefined) ?? 'drafts'
  const [viewport, setViewport] = useState<Viewport>(() => (sp.get('viewport') as Viewport) in VIEWPORTS ? sp.get('viewport') as Viewport : 'desktop')
  const [overlays, setOverlays] = useState(true)
  const [focusN, setFocusN] = useState(() => (fieldPath ? 1 : 0))

  const update = useCallback((patch: Record<string, string | null>, replace = true) => {
    setSp((cur) => {
      const next = new URLSearchParams(cur)
      for (const [k, v] of Object.entries(patch)) if (v === null || v === '') next.delete(k); else next.set(k, v)
      return next
    }, { replace })
  }, [setSp])

  // ---------------------------------------------------------------- draft-mode token (refreshed before it expires)
  const tokenQ = useQuery({
    queryKey: ['preview', p.pid, p.ds, 'token'], queryFn: papi.token, enabled: cfg.token.available,
    staleTime: Math.max(30, cfg.token.ttl - 60) * 1000, refetchInterval: Math.max(30, cfg.token.ttl - 60) * 1000, retry: false,
  })
  const draftMode = cfg.token.available && !!target.url
  // A failed token request falls back to the published page (with a notice) instead of waiting forever.
  const tokenReady = !draftMode || !!tokenQ.data || !!tokenQ.error
  useEffect(() => { if (tokenQ.error) toast.error('Could not turn on draft mode', { description: tokenQ.error instanceof ApiError ? tokenQ.error.message : undefined }) }, [tokenQ.error])

  // ---------------------------------------------------------------- where the frame starts
  const [start, setStart] = useState<{ path: string; reason?: string } | null>(() => {
    const preview = sp.get('preview')
    return isSafePath(preview) ? { path: preview } : null
  })
  useEffect(() => {
    if (start) return
    if (!openId) { setStart({ path: '/' }); return }
    let alive = true
    papi.doc(openId, { site: target.site || undefined }).then((d) => {
      if (!alive) return
      const t = d.targets.find((x) => x.site === target.site) ?? d.targets[0]
      setStart(t?.path ? { path: t.path } : { path: '/', reason: t?.reason ?? 'This document has no page on the site' })
    }).catch((e) => alive && setStart({ path: '/', reason: e instanceof ApiError ? e.message : 'Could not find the document\'s page' }))
    return () => { alive = false }
  }, [start, openId, papi, target.site])
  useEffect(() => { if (start?.reason) toast.info(start.reason) }, [start?.reason])

  // ---------------------------------------------------------------- the frame
  const [connected, setConnected] = useState<string | null>(null) // origin of a live overlay
  const [framePath, setFramePath] = useState<string>(sp.get('preview') ?? '/')
  const [address, setAddress] = useState(framePath)
  const [pageDocs, setPageDocs] = useState<PageDoc[]>([])
  const [loading, setLoading] = useState(true)
  const lastLoaded = useRef<string>('')
  const connectedRef = useRef(connected)
  connectedRef.current = connected

  /** Open `path` in the frame: through the draft-mode route (token POST) when possible, else the page itself. */
  const load = useCallback((path: string) => {
    const frame = frameRef.current
    if (!frame || !isSafePath(path)) return
    setConnected(null)
    setLoading(true)
    setFramePath(path)
    setAddress(path)
    if (draftMode && tokenQ.data) {
      postDraftMode(fillTemplate(target.url!, { path, site: target.site }), frameName, { secret: tokenQ.data.token, perspective })
    } else {
      frame.src = target.origin + path
    }
  }, [draftMode, tokenQ.data, target, frameName, perspective])

  // (Re)load when the starting page is known, and when the site, perspective or token availability changes.
  const loadKey = `${target.site}|${perspective}|${draftMode}|${start?.path}`
  useEffect(() => {
    if (!start || !tokenReady || lastLoaded.current === loadKey) return
    const first = !lastLoaded.current
    lastLoaded.current = loadKey
    // First load: the starting page; a site or perspective switch keeps the page the frame is on.
    load(first ? start.path : framePath)
  }, [loadKey, start, tokenReady]) // eslint-disable-line react-hooks/exhaustive-deps

  const reload = useCallback(() => {
    const frame = frameRef.current
    if (connected) sendToSite(frame?.contentWindow, connected, 'refresh', { reason: 'manual' })
    else if (frame) { setLoading(true); frame.src = target.origin + framePath }
  }, [connected, target.origin, framePath])

  // ---------------------------------------------------------------- messages from the site
  const routed = !!p.project.settings.i18n?.permalinks && Object.keys(p.project.settings.i18n.permalinks).length > 0
  const resolvePage = useCallback(async (path: string) => {
    if (!routed) return null
    try {
      const r = await api<{ status: number; id?: string | null; type?: string | null }>(`/p/${encodeURIComponent(p.pid)}/v1/routes/${encodeURIComponent(p.ds)}/resolve`,
        { query: { path, site: target.site || undefined, perspective: 'drafts' } })
      return r.status === 200 && r.id && r.type ? { id: r.id, type: r.type } : null
    } catch { return null }
  }, [routed, p.pid, p.ds, target.site])

  const stateRef = useRef({ openId, framePath, overlays })
  /** The latest page the frame reported: a slower answer for an earlier page must not open its document. */
  const navSeq = useRef(0)
  stateRef.current = { openId, framePath, overlays }
  useEffect(() => {
    const onMessage = async (e: MessageEvent) => {
      const m = trustedSiteMessage(e, cfg.origins, frameRef.current?.contentWindow)
      if (!m) return
      if (m.type === 'ready' || m.type === 'navigate') {
        setConnected(e.origin)
        setLoading(false)
        if (m.type === 'ready') sendToSite(frameRef.current?.contentWindow, e.origin, 'overlays', { enabled: stateRef.current.overlays })
        if (Array.isArray(m.documents)) setPageDocs(m.documents.filter(validDoc))
        if (!isSafePath(m.path)) return
        const moved = m.path !== stateRef.current.framePath
        setFramePath(m.path)
        setAddress(m.path)
        update({ preview: m.path })
        // Page → document: the page's own document opens in the panel when the user navigated inside the frame.
        if (moved || !stateRef.current.openId) {
          const seq = ++navSeq.current
          const doc = await resolvePage(m.path)
          if (seq !== navSeq.current) return
          if (doc && doc.id !== stateRef.current.openId) update({ id: doc.id, type: doc.type, path: null })
        }
      } else if (m.type === 'documents') {
        if (Array.isArray(m.documents)) setPageDocs(m.documents.filter(validDoc))
      } else if (m.type === 'focus') {
        if (typeof m.id !== 'string' || typeof m.path !== 'string') return
        if (m.projectId && m.projectId !== p.pid) { toast.warning('That element comes from another project'); return }
        if (m.dataset && m.dataset !== p.ds) { toast.warning(`That element comes from the dataset "${m.dataset}"`); return }
        update({ id: m.id, type: typeof m.docType === 'string' ? m.docType : null, path: m.path }, false)
        setFocusN((n) => n + 1)
        // Narrow screens: the panel sits under the frame.
        if (window.matchMedia('(max-width: 1023px)').matches) panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [cfg.origins, p.pid, p.ds, update, resolvePage])

  // Overlays on/off.
  useEffect(() => { sendToSite(frameRef.current?.contentWindow, connected, 'overlays', { enabled: overlays }) }, [overlays, connected])

  // ---------------------------------------------------------------- edits refresh the frame (live stream)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = onLiveEvent((e) => {
      if (e.type === 'change' && perspective === 'published' && e.perspective !== 'published') return
      clearTimeout(timer)
      timer = setTimeout(() => {
        const frame = frameRef.current
        const origin = connectedRef.current
        if (origin) sendToSite(frame?.contentWindow, origin, 'refresh', { reason: 'edit' })
        else if (frame && lastLoaded.current) frame.src = target.origin + stateRef.current.framePath
      }, REFRESH_DEBOUNCE_MS)
    })
    return () => { off(); clearTimeout(timer) }
  }, [perspective, target.origin])

  // ---------------------------------------------------------------- 0.12.1: why the preview does not load
  // The frame is another origin, so a site that answers "Invalid secret" (or 404, 405…) cannot be read from here. When
  // draft mode was requested and no overlay reports within a moment, the server calls the draft-mode route the same way
  // (POST …/preview/:dataset/check) and the answer, with its fix, goes above the frame. Once per site and perspective.
  const check = usePreviewCheck(p.pid, p.ds)
  const [problemHidden, setProblemHidden] = useState(false)
  const checkedKey = useRef('')
  const autoCheck = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(autoCheck.current), [])
  useEffect(() => { check.reset(); setProblemHidden(false) }, [target.site]) // eslint-disable-line react-hooks/exhaustive-deps
  const runCheck = useCallback(async (manual: boolean) => {
    setProblemHidden(false)
    const r = await check.run({ site: target.site || undefined })
    if (manual && r?.ok) toast.success('The website accepted the preview', { description: 'Draft mode works. If the page still looks wrong, reload the frame or check the overlay.' })
  }, [check, target.site])

  // Without an overlay there is no "ready": the frame's load event ends the spinner.
  const onFrameLoad = () => {
    if (!lastLoaded.current) return
    setLoading(false)
    if (!draftMode || checkedKey.current === loadKey) return
    const key = loadKey
    clearTimeout(autoCheck.current)
    autoCheck.current = setTimeout(() => {
      if (connectedRef.current || checkedKey.current === key) return
      checkedKey.current = key
      runCheck(false)
    }, 2500)
  }

  // ---------------------------------------------------------------- toolbar actions
  const go = (e: FormEvent) => {
    e.preventDefault()
    const path = address.trim().startsWith('/') ? address.trim() : '/' + address.trim()
    if (!isSafePath(path)) { toast.error('Enter a path on the site, e.g. /blog'); return }
    if (connected) { sendToSite(frameRef.current?.contentWindow, connected, 'navigate', { path }); setFramePath(path) }
    else load(path)
  }
  const openInTab = () => {
    if (draftMode && tokenQ.data) postDraftMode(fillTemplate(target.url!, { path: framePath, site: target.site }), '_blank', { secret: tokenQ.data.token, perspective })
    else window.open(target.origin + framePath, '_blank', 'noopener,noreferrer')
  }
  const setPerspective = (v: string) => {
    update({ perspective: v === 'drafts' ? null : v })
    // The panel edits what the frame shows: a release's version, or the draft.
    const rel = releases.find((r) => r.perspective === v)
    setEditorRelease(rel ? rel.id : null)
  }
  const setSite = (site: string) => { update({ site: site || null }) }

  const width = VIEWPORTS[viewport].width
  const problemShown = !problemHidden && !!check.result?.checks.some((c) => c.status !== 'ok')
  const openTypeDef = openId ? p.schema.types.find((t) => t.name === openType) : undefined

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
      <ScreenTitle>Presentation</ScreenTitle>
      <section aria-label="Website preview" className="flex h-[78svh] min-w-0 shrink-0 flex-col lg:h-auto lg:min-h-0 lg:flex-1 lg:shrink">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2 border-b bg-background px-3 py-2">
          {/* The way back: the editor of the document Presentation was opened for (from the editor's Preview menu). */}
          {openId && openType && (
            <Button variant="outline" size="sm" asChild>
              <Link to={p.to('content', openType, openId)} data-testid="presentation-back"><ArrowLeft />Back to editor</Link>
            </Button>
          )}
          {cfg.targets.length > 1 && (
            <Select value={target.site} onValueChange={setSite}>
              <SelectTrigger size="sm" className="w-auto min-w-28" aria-label="Site"><Globe className="size-3.5" /><SelectValue /></SelectTrigger>
              <SelectContent>{cfg.targets.map((t) => <SelectItem key={t.site} value={t.site}>{t.label}</SelectItem>)}</SelectContent>
            </Select>
          )}
          <Select value={perspective} onValueChange={setPerspective} disabled={!draftMode}>
            <SelectTrigger size="sm" className="w-auto min-w-28" aria-label="Perspective" title={draftMode ? 'What the preview shows: drafts, the published site or a release' : 'Draft mode needs a preview secret (Settings › Websites › Draft preview)'}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="drafts">Drafts</SelectItem>
              <SelectItem value="published">Published</SelectItem>
              {releases.length > 0 && <><SelectSeparator /><SelectGroup><SelectLabel>Releases</SelectLabel>
                {releases.map((r) => <SelectItem key={r.id} value={r.perspective}>{r.title}</SelectItem>)}</SelectGroup></>}
              {/* A release perspective from a link that is not open any more still shows its value. */}
              {perspective !== 'drafts' && perspective !== 'published' && !releases.some((r) => r.perspective === perspective) && <SelectItem value={perspective}>{perspective}</SelectItem>}
            </SelectContent>
          </Select>
          <form onSubmit={go} className="order-last flex min-w-0 flex-1 basis-32 items-center gap-1 sm:order-none sm:basis-48">
            <Input value={address} onChange={(e) => setAddress(e.target.value)} aria-label="Page path" spellCheck={false} className="h-8 min-w-0 font-mono text-xs" />
          </form>
          <div className="ml-auto flex items-center gap-1 max-sm:order-last">{/* phones: beside the path, below the selects */}
            {/* Phones: the frame is already phone-sized, so no viewport switch. */}
            <ToggleGroup type="single" size="sm" variant="outline" value={viewport} onValueChange={(v) => v && setViewport(v as Viewport)} aria-label="Viewport" className="max-sm:hidden">
              {(Object.keys(VIEWPORTS) as Viewport[]).map((k) => {
                const Icon = k === 'desktop' ? Laptop : k === 'tablet' ? Tablet : Smartphone
                return <ToggleGroupItem key={k} value={k} aria-label={`${VIEWPORTS[k].label}${VIEWPORTS[k].width ? ` (${VIEWPORTS[k].width} px)` : ''}`} title={VIEWPORTS[k].label}><Icon /></ToggleGroupItem>
              })}
            </ToggleGroup>
            <Tooltip>
              <TooltipTrigger asChild>
                <Toggle size="sm" variant="outline" pressed={overlays} onPressedChange={setOverlays} disabled={!connected} aria-label="Edit overlays"><MousePointerClick /></Toggle>
              </TooltipTrigger>
              <TooltipContent>{connected ? 'Outlines and click to edit (hold Alt to use the page)' : 'The page has no visual-editing overlay'}</TooltipContent>
            </Tooltip>
            <Button variant="ghost" size="icon-sm" onClick={reload} aria-label="Reload preview" title="Reload"><RotateCw /></Button>
            <Button variant="ghost" size="icon-sm" onClick={openInTab} aria-label="Open in a new tab" title="Open in a new tab"><ExternalLink /></Button>
          </div>
        </div>
        {!draftMode && (
          <p role="status" className="border-b bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300">
            {target.url ? 'No preview secret is set, so the site shows published content.' : `${target.label} has no draft-mode URL, so it shows published content.`}{' '}
            {p.can('admin') ? <Link className="underline underline-offset-2" to={p.to('settings')}>Set it up</Link> : 'Ask an admin to set it up.'}
          </p>
        )}
        {check.result && !problemHidden && (
          <PreviewProblem result={check.result} pid={p.pid} ds={p.ds} running={check.running} onRetry={() => runCheck(true)} onDismiss={() => setProblemHidden(true)}
            settingsHref={p.can('admin') ? (target.site ? p.to('settings', 'websites') : p.to('settings', 'websites')) : undefined} docsHref={previewDocsPath(p.to)} demoHref={`${p.to('help')}/${docSlug('getting-started/demo.md')}#the-website`} />
        )}
        {check.error && !problemHidden && <ActionError title="Could not check the preview" error={check.error} framed={false} className="border-b px-3 py-1.5 text-xs" />}
        {/* Frame */}
        <div className="relative min-h-0 flex-1 overflow-auto bg-muted/40">
          <div className={cn('mx-auto h-full bg-background transition-[width] duration-200 motion-reduce:transition-none', width && 'box-content sm:border-x sm:shadow-sm')} style={{ width: width ? `${width}px` : '100%', maxWidth: width ? undefined : '100%' }}>
            <iframe ref={frameRef} name={frameName} title="Website preview" onLoad={onFrameLoad} src="about:blank"
              // The site may run scripts, keep its cookies and submit forms; it may not navigate the Studio.
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
              referrerPolicy="no-referrer" className="block size-full border-0" />
          </div>
          {loading && (
            <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center p-3" aria-live="polite">
              <span className="inline-flex items-center gap-2 rounded-full border bg-background/95 px-3 py-1 text-xs text-muted-foreground shadow-sm"><Loader2 className="size-3.5 animate-spin" />Loading preview…</span>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t bg-background px-3 py-1.5 text-xs text-muted-foreground">
          <span className={cn('size-2 rounded-full', connected ? 'bg-emerald-500' : 'bg-muted-foreground/40')} aria-hidden />
          {connected
            ? <span>Visual editing connected · click an outlined element to edit it</span>
            // The problem banner is open: the page did not load, so "no overlay" and "check the connection" would repeat it.
            : problemShown ? <span className="min-w-0 flex-1">The preview is not loading. See the message above.</span>
            : <span className="min-w-0 flex-1">No visual-editing overlay on this page. <Link className="underline underline-offset-2" to={p.to('help', 'guides', 'visual-editing')}>Add &lt;VisualEditing/&gt; to your site</Link></span>}
          {!connected && draftMode && !problemShown && (
            <Button variant="link" size="sm" className="h-auto w-full justify-start p-0 text-xs sm:w-auto" onClick={() => runCheck(true)} disabled={check.running} data-testid="preview-check-button">
              {check.running && <Loader2 className="animate-spin" />}Preview not loading? Check the connection
            </Button>
          )}
        </div>
      </section>

      <aside ref={panelRef} aria-label="Document" className="flex h-[85svh] shrink-0 flex-col border-t bg-background lg:h-auto lg:w-[440px] lg:border-t-0 lg:border-l xl:w-[520px]">
        <Suspense fallback={<div className="space-y-3 p-4"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-9 w-full" /><Skeleton className="h-32 w-full" /></div>}>
          <DocumentPanel
            open={openId ? { id: openId, typeDef: openTypeDef, type: openType } : null}
            focusRequest={openId && fieldPath ? { path: fieldPath, n: focusN } : null}
            pageDocs={pageDocs} connected={!!connected}
            onOpen={(d) => update({ id: d.id, type: d.type, path: null }, false)}
            onClose={() => update({ id: null, type: null, path: null }, false)}
          />
        </Suspense>
      </aside>
    </div>
  )
}

const validDoc = (d: unknown): d is PageDoc => !!d && typeof (d as PageDoc).id === 'string' && typeof (d as PageDoc).type === 'string'

function PresentationSkeleton() {
  return (
    <div className="flex h-full flex-col lg:flex-row" aria-busy="true" aria-label="Loading Presentation">
      <div className="flex min-h-[60svh] flex-1 flex-col">
        <div className="flex gap-2 border-b px-3 py-2"><Skeleton className="h-8 w-28" /><Skeleton className="h-8 flex-1" /><Skeleton className="h-8 w-32" /></div>
        <Skeleton className="m-4 flex-1 rounded-lg" />
      </div>
      <div className="space-y-3 border-t p-4 lg:w-[440px] lg:border-t-0 lg:border-l"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-24 w-full" /></div>
    </div>
  )
}
