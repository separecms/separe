// Help: the project documentation inside the Studio, read live from the server's docs/ folder.
// Routes: /help/* (instance) and /p/:pid/:ds/help/* (inside a project, keeps the project top bar).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { ArrowRight, BookOpen, CalendarClock, Sparkles, ChevronLeft, ChevronRight, Compass, FileText, History, Library, Menu, Rocket, Search, Wrench } from 'lucide-react'
import { useDocPage, useDocSearch, useDocsIndex, docPathOf, docSlug, latestRelease, formatDocDate, type DocSection, type DocHeading } from '@/lib/docs'
import { Pictogram, Wordmark } from '@/components/app/Brand'
import { MARK } from '@/components/app/brand-geometry'
import { BRAND } from '@/lib/brand'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ErrorState, Kbd } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { useShortcut } from '@/lib/hooks'
import { DocMarkdown } from './Markdown'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { toastError } from '@/lib/toast'
import { openWelcome, startTour, welcomeApi, welcomeKey } from '@/lib/welcome-state' // TES-778

/** The user manual's section (docs/manual/, TES-862): the first of the two parts of the docs, for people who work in the Studio. */
const MANUAL = 'using-the-studio'
const SECTION_ICON: Record<string, typeof BookOpen> = { [MANUAL]: BookOpen, 'getting-started': Rocket, guides: Compass, reference: Library, architecture: Wrench, project: History }

export function HelpPage({ inProject = false }: { inProject?: boolean }) {
  const params = useParams()
  const base = inProject ? `/p/${params.pid}/${params.ds}/help` : '/help'
  const slug = params['*'] ?? ''
  const path = docPathOf(slug)
  const index = useDocsIndex()
  const [navOpen, setNavOpen] = useState(false)
  const loc = useLocation()
  useEffect(() => setNavOpen(false), [loc.pathname])

  const sidebar = <HelpNav sections={index.data?.sections ?? []} loading={index.isLoading} base={base} current={path} version={index.data?.version} />
  const body = (
    <div className="mx-auto flex w-full max-w-[90rem] gap-8 px-4 sm:px-6">
      <aside className={cn('sticky hidden h-[calc(var(--app-h)-3rem)] self-start', inProject ? 'top-0' : 'top-12', ' w-64 shrink-0 overflow-y-auto border-r py-6 pr-4 lg:block')}>{sidebar}</aside>
      <Sheet open={navOpen} onOpenChange={setNavOpen}>
        <SheetContent side="left" className="w-80 overflow-y-auto p-0">
          <SheetHeader className="border-b"><SheetTitle className="flex items-center gap-2"><BookOpen className="size-4" />Help</SheetTitle></SheetHeader>
          <div className="p-4">{sidebar}</div>
        </SheetContent>
      </Sheet>
      <div className="min-w-0 flex-1 py-6">
        <div className="mb-4 flex items-center gap-2 lg:hidden">
          <Button variant="outline" size="sm" onClick={() => setNavOpen(true)}><Menu />Contents</Button>
        </div>
        {path === 'README.md' ? <HelpHome sections={index.data?.sections ?? []} base={base} version={index.data?.version} loading={index.isLoading} inProject={inProject} /> : <DocView path={path} base={base} sections={index.data?.sections ?? []} />}
      </div>
    </div>
  )
  // Inside a project the main area does not scroll; the Help page is its own scroll container there.
  return inProject ? <div className="h-full overflow-y-auto">{body}</div> : body
}

// ------------------------------------------------------------------ navigation + search
function HelpNav({ sections, loading, base, current, version }: { sections: DocSection[]; loading: boolean; base: string; current: string; version?: string }) {
  const list = (part: DocSection[]) => part.map((s) => <NavSection key={s.id} section={s} base={base} current={current} />)
  return (
    <nav aria-label="Documentation" className="space-y-5 text-sm">
      <Link to={base} className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-accent">
        <span className="flex items-center gap-[3px]"><Pictogram className="size-5" /><Wordmark className="h-4" /></span>
        <span className="text-muted-foreground">docs</span>
        {version && <Badge variant="outline" className="ml-auto h-5 px-1.5 font-mono text-[10px] font-normal">v{version}</Badge>}
      </Link>
      <DocSearch base={base} />
      {loading ? <div className="space-y-2">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-6" />)}</div> : (
        <>
          <div className="space-y-1">{list(sections.filter((s) => s.id === MANUAL))}</div>
          <div className="space-y-1" role="group" aria-labelledby="help-technical">
            <h2 id="help-technical" className="px-2 pb-1 text-xs font-medium text-muted-foreground">Developers and self-hosting</h2>
            {list(sections.filter((s) => s.id !== MANUAL))}
          </div>
        </>
      )}
    </nav>
  )
}

// Collapse state survives reloads; the branch holding the current page always opens.
const NAV_KEY = 'separe.help.nav'
function readNav(): Record<string, boolean> { try { return JSON.parse(localStorage.getItem(NAV_KEY) ?? '{}') } catch { return {} } }
function useNavOpen(id: string, containsCurrent: boolean, fallback: boolean): [boolean, (v: boolean) => void] {
  const [open, setOpen] = useState(() => containsCurrent || (readNav()[id] ?? fallback))
  useEffect(() => { if (containsCurrent) setOpen(true) }, [containsCurrent])
  return [open, (v: boolean) => { setOpen(v); try { localStorage.setItem(NAV_KEY, JSON.stringify({ ...readNav(), [id]: v })) } catch { /* ignore */ } }]
}

function NavSection({ section, base, current }: { section: DocSection; base: string; current: string }) {
  const Icon = SECTION_ICON[section.id] ?? FileText
  const has = section.pages.some((p) => p.path === current)
  const [open, setOpen] = useNavOpen(section.id, has, section.id === MANUAL || section.id === 'getting-started')
  // Pages without a ### group come first, then each group in index order.
  const parts = groupPages(section.pages)
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="group/sec flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-semibold text-foreground hover:bg-accent/60">
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 leading-snug">{section.title}</span>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/sec:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="ml-[15px] border-l pb-1 pl-2">
        {parts.map((g) => g.title
          ? <NavGroup key={g.title} id={`${section.id}/${g.title}`} title={g.title} pages={g.pages} base={base} current={current} />
          : <PageList key="" pages={g.pages} base={base} current={current} />)}
      </CollapsibleContent>
    </Collapsible>
  )
}

function NavGroup({ id, title, pages, base, current }: { id: string; title: string; pages: DocSection['pages']; base: string; current: string }) {
  const has = pages.some((p) => p.path === current)
  const [open, setOpen] = useNavOpen(id, has, false)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-0.5">
      <CollapsibleTrigger className="group/grp flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[13px] font-medium text-muted-foreground hover:bg-accent/60 hover:text-foreground">
        <ChevronRight className="size-3 shrink-0 transition-transform group-data-[state=open]/grp:rotate-90" />
        <span className="min-w-0 flex-1 leading-snug">{title}</span>
        <span className="text-[11px] tabular-nums opacity-60">{pages.length}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="ml-[13px] border-l pl-2">
        <PageList pages={pages} base={base} current={current} />
      </CollapsibleContent>
    </Collapsible>
  )
}

/** Titles wrap rather than truncate: the tooltip is the page's summary, so a cut title could not be read anywhere. */
function PageList({ pages, base, current }: { pages: DocSection['pages']; base: string; current: string }) {
  return (
    <ul className="space-y-px py-0.5">
      {pages.map((p) => (
        <li key={p.path}>
          <Link to={`${base}/${docSlug(p.path)}`} aria-current={p.path === current ? 'page' : undefined} title={p.summary || undefined}
            className={cn('relative block rounded-md px-2 py-1 leading-snug transition-colors', p.path === current ? 'bg-accent font-medium text-accent-foreground before:absolute before:top-1.5 before:bottom-1.5 before:-left-[9px] before:w-0.5 before:rounded-full before:bg-brand' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')}>{p.title}</Link>
        </li>
      ))}
    </ul>
  )
}

/** The one search field (TES-825: in the sidebar only) that opens the search dialog; "/" opens it from anywhere on the Help page. */
function DocSearch({ base }: { base: string }) {
  const [open, setOpen] = useState(false)
  useShortcut('search', (e) => { e.preventDefault(); setOpen(true) }) // TES-786
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Search the documentation"
        className="flex h-9 w-full items-center gap-2 rounded-md border bg-background px-2.5 text-left text-sm text-muted-foreground shadow-xs transition-colors hover:border-foreground/20 dark:bg-input/30">
        <Search className="size-4" /><span className="flex-1">Search the docs</span><Kbd>/</Kbd>
      </button>
      <SearchDialog open={open} onOpenChange={setOpen} base={base} />
    </>
  )
}

function SearchDialog({ open, onOpenChange, base }: { open: boolean; onOpenChange: (v: boolean) => void; base: string }) {
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  const [active, setActive] = useState(0)
  const navigate = useNavigate()
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 150); return () => clearTimeout(t) }, [q])
  useEffect(() => { if (!open) { setQ(''); setDebounced('') } }, [open])
  const results = useDocSearch(debounced)
  const hits = debounced.trim().length > 1 ? results.data ?? [] : []
  useEffect(() => setActive(0), [debounced])
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [active])
  const go = (i: number) => {
    const h = hits[i]
    if (!h) return
    onOpenChange(false)
    navigate(`${base}/${docSlug(h.path)}`.replace(/\/$/, '') + (h.anchor ? `#${h.anchor}` : ''))
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[12vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-2xl" showCloseButton={false}>
        <DialogTitle className="sr-only">Search the documentation</DialogTitle>
        <div className="flex items-center gap-2 border-b px-4">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search guides, reference and the changelog" aria-label="Search the documentation"
            className="h-12 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
              else if (e.key === 'Enter') { e.preventDefault(); go(active) }
            }} />
          <Kbd>Esc</Kbd>
        </div>
        <div ref={list} role="listbox" className="max-h-[60vh] overflow-y-auto p-2">
          {debounced.trim().length < 2 ? <p className="px-3 py-8 text-center text-sm text-muted-foreground">Type at least two characters. Use ↑ ↓ to move and Enter to open.</p>
            : results.isFetching && !hits.length ? <p className="px-3 py-8 text-center text-sm text-muted-foreground">Searching…</p>
              : !hits.length ? <p className="px-3 py-8 text-center text-sm text-muted-foreground">No results for “{debounced}”.</p>
                : hits.map((h, i) => (
                  <button key={`${h.path}#${h.anchor}`} type="button" role="option" aria-selected={i === active} onMouseMove={() => setActive(i)} onClick={() => go(i)}
                    className={cn('block w-full rounded-md px-3 py-2.5 text-left', i === active && 'bg-accent')}>
                    <div className="flex items-center gap-1.5 text-sm font-medium"><FileText className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{h.title}{h.heading && <span className="text-muted-foreground"> › {h.heading}</span>}</span></div>
                    <div className="mt-1 line-clamp-2 pl-5 text-xs leading-relaxed text-muted-foreground"><Highlight text={h.snippet} q={debounced} /></div>
                  </button>
                ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Highlight({ text, q }: { text: string; q: string }) {
  const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length > 1).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!terms.length) return <>{text}</>
  const parts = text.split(new RegExp(`(${terms.join('|')})`, 'gi'))
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i} className="rounded-sm bg-brand/20 px-0.5 text-foreground">{p}</mark> : p))}</>
}

/** Pages without a group first, then each `###` group in index order. */
function groupPages(pages: DocSection['pages']) {
  const out: { title?: string; pages: DocSection['pages'] }[] = []
  for (const p of pages) {
    const last = out.find((g) => g.title === p.group)
    if (last) last.pages.push(p); else out.push({ title: p.group, pages: [p] })
  }
  return out.sort((a, b) => Number(!!a.title) - Number(!!b.title))
}

// ------------------------------------------------------------------ home
/** TES-825: a few cards for each part of the docs instead of one for every page (the contents on the left list them all). */
const START_MANUAL = ['find-your-way', 'create-and-edit', 'publish', 'upload-files', 'review', 'inbox'].map((n) => `manual/${n}.md`)
const START_TECHNICAL = ['getting-started/quick-start.md', 'getting-started/concepts.md', 'guides/content-modeling.md', 'getting-started/connect-an-agent.md']

function HelpHome({ sections, base, version, loading, inProject }: { sections: DocSection[]; base: string; version?: string; loading: boolean; inProject: boolean }) {
  return (
    <div className="mx-auto max-w-4xl space-y-10 pb-16">
      <header className="relative overflow-hidden rounded-2xl border bg-card px-6 py-10 sm:px-10">
        <HeroMark />
        <div className="relative max-w-xl space-y-4 md:max-w-[calc(100%-15rem)] lg:max-w-[calc(100%-18rem)]">
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><BookOpen className="size-4" />Help &amp; documentation{version && <Badge variant="outline" className="font-mono text-[10px] font-normal">v{version}</Badge>}</div>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">How can we help?</h1>
          <p className="text-muted-foreground">How to work in the Studio, step by step, and the guides and reference for developers. Every page matches the {BRAND.name} version you are running. Press <Kbd>/</Kbd> to search.</p>
        </div>
      </header>
      {inProject && <WelcomeAndTour base={base} />}
      <StartCards title="Using the Studio" icon={BookOpen} paths={START_MANUAL} sections={sections} base={base} loading={loading} testId="help-start-here" />
      <StartCards title="Developers and self-hosting" icon={Rocket} paths={START_TECHNICAL} sections={sections} base={base} loading={loading} testId="help-start-technical" />
      <WhatsNew base={base} />
    </div>
  )
}

/** The first pages of one part of the docs, as cards. */
function StartCards({ title, icon: Icon, paths, sections, base, loading, testId }: { title: string; icon: typeof BookOpen; paths: string[]; sections: DocSection[]; base: string; loading: boolean; testId: string }) {
  const pages = sections.flatMap((s) => s.pages)
  const start = paths.map((path) => pages.find((p) => p.path === path)).filter((p): p is DocSection['pages'][number] => !!p)
  return (
    <section className="space-y-3" data-testid={testId}>
      <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight"><Icon className="size-5 text-muted-foreground" />{title}</h2>
      {loading ? <div className="grid gap-3 sm:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)}</div> : (
        <div className="grid gap-3 sm:grid-cols-2">
          {start.map((p) => (
            <Link key={p.path} to={`${base}/${docSlug(p.path)}`} className="group rounded-xl border bg-card p-4 transition-colors hover:border-foreground/20 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
              <div className="flex items-center justify-between gap-2 font-medium">{p.title}<ArrowRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" /></div>
              {p.summary && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{p.summary}</p>}
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}

/**
 * TES-778: Welcome and tour, inside a project (where the tour's anchors are): the welcome dialog again, the tour of the
 * Studio, or start over so both show at the next visit (DELETE /v1/auth/onboarding, on every device).
 */
function WelcomeAndTour({ base }: { base: string }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const reset = async () => {
    setBusy(true)
    try { qc.setQueryData(welcomeKey, await welcomeApi.reset()); toast.success('The welcome shows again at your next visit') } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <section className="flex flex-col gap-4 rounded-2xl border bg-card p-5 sm:flex-row sm:items-center sm:p-6" data-testid="help-welcome">
      <div className="min-w-0 flex-1 space-y-1">
        <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight"><Compass className="size-5 text-brand" />Welcome and tour</h2>
        <p className="text-sm text-muted-foreground">The welcome for your role and a one-minute tour of what is where. <Link to={`${base}/guides/studio#your-first-minutes`} className="underline underline-offset-4 hover:text-foreground">How it works</Link></p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={reset} disabled={busy} data-testid="help-welcome-reset">Start over</Button>
        <Button variant="outline" onClick={openWelcome} data-testid="help-welcome-open">Show the welcome</Button>
        <Button onClick={startTour} data-testid="help-tour-start">Take the tour</Button>
      </div>
    </section>
  )
}

/** Latest release from CHANGELOG.md: version, date and its first highlights. */
function WhatsNew({ base }: { base: string }) {
  const q = useDocPage('../CHANGELOG.md')
  const r = q.data ? latestRelease(q.data.markdown) : null
  if (!r) return null
  const shown = r.highlights.slice(0, 6)
  return (
    <section className="rounded-2xl border bg-card p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight"><Sparkles className="size-5 text-brand" />What&rsquo;s new in v{r.version}</h2>
        {r.date && <span className="text-sm text-muted-foreground">Released {formatDocDate(r.date) || r.date}</span>}
      </div>
      <ul className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {shown.map((h) => <li key={h} className="flex gap-2"><span className="mt-2 size-1.5 shrink-0 rounded-[2px] bg-brand" />{h}</li>)}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm font-medium">
        {r.notes && (
          <Link to={`${base}/${docSlug(r.notes)}`} className="inline-flex items-center gap-1 hover:underline" data-testid="whats-new-notes">
            Detailed notes for v{r.version}<ArrowRight className="size-3.5" />
          </Link>
        )}
        <Link to={`${base}/project/changelog#${r.anchor}`} className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline">
          Changelog{r.total > shown.length ? ` (${r.total} entries in this release)` : ''}<ArrowRight className="size-3.5" />
        </Link>
      </div>
    </section>
  )
}

/** The header mark at hero size: the brand mark as everywhere else (website, header, CLI), one colour, never two-tone. */
function HeroMark() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute top-1/2 right-10 hidden -translate-y-1/2 md:block lg:right-14">
      <div className="absolute inset-0 -m-10 rounded-full bg-brand/10 blur-3xl" />
      <svg viewBox="0 0 32 32" className="relative size-44 lg:size-52">
        <path d={MARK.band.d} fill="none" strokeWidth={MARK.band.width} strokeLinecap="round" className="stroke-mark" />
        <circle cx={MARK.table.cx} cy={MARK.table.cy} r={MARK.table.r} className="fill-mark" />
      </svg>
    </div>
  )
}

// ------------------------------------------------------------------ page
function DocView({ path, base, sections }: { path: string; base: string; sections: DocSection[] }) {
  const q = useDocPage(path)
  const loc = useLocation()
  const navigate = useNavigate()
  // TES-721: a page that moved (docs/redirects.json) answers with its new path; show it at its own address.
  useEffect(() => {
    if (q.data && q.data.path !== path) navigate(`${base}/${docSlug(q.data.path)}${loc.hash}`, { replace: true })
  }, [q.data, path, base, loc.hash, navigate])
  // Scroll to the hash after the page renders (and to the top on page change).
  useEffect(() => {
    if (!q.data) return
    const id = decodeURIComponent(loc.hash.slice(1))
    requestAnimationFrame(() => {
      if (id) document.getElementById(id)?.scrollIntoView({ block: 'start' })
      else {
        const scroller = document.getElementById('help-top')?.closest('.overflow-y-auto')
        if (scroller) scroller.scrollTo({ top: 0 }); else window.scrollTo({ top: 0 })
      }
    })
  }, [q.data, loc.hash])
  useEffect(() => {
    if (q.data) document.title = `${q.data.title} · ${BRAND.name} docs`
    return () => { document.title = BRAND.name }
  }, [q.data])

  const flat = useMemo(() => sections.flatMap((s) => s.pages.map((p) => ({ ...p, section: s.title }))), [sections])
  const at = flat.findIndex((p) => p.path === path)
  const prev = at > 0 ? flat[at - 1] : null
  const next = at >= 0 && at < flat.length - 1 ? flat[at + 1] : null
  const section = at >= 0 ? flat[at].section : path.startsWith('../') ? 'Project' : path.startsWith('releases/') ? 'Releases' : 'Documentation'

  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} className="mx-auto max-w-3xl" />
  return (
    <div className="flex gap-10">
      <article className="min-w-0 max-w-3xl flex-1 scroll-mt-20 pb-16" id="help-top">
        <div className="mb-4 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground">
          <Link to={base} className="hover:text-foreground">Help</Link><ChevronRight className="size-3.5" /><span>{section}</span>{at >= 0 && flat[at].group && <><ChevronRight className="size-3.5" /><span>{flat[at].group}</span></>}
          {q.data?.updated && (
            <time dateTime={q.data.updated} className="ml-auto flex items-center gap-1 text-xs" data-testid="doc-updated">
              <CalendarClock className="size-3.5" aria-hidden />Last updated {formatDocDate(q.data.updated)}
            </time>
          )}
        </div>
        {q.isLoading || !q.data ? (
          <div className="space-y-4"><Skeleton className="h-9 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /><Skeleton className="h-40 w-full" /></div>
        ) : (
          <>
            <DocMarkdown markdown={q.data.markdown} path={q.data.path} base={base} />
            <footer className="mt-12 space-y-6 border-t pt-6">
              <div className="grid gap-3 sm:grid-cols-2">
                {prev ? <PagerLink to={`${base}/${docSlug(prev.path)}`} dir="prev" title={prev.title} /> : <span />}
                {next && <PagerLink to={`${base}/${docSlug(next.path)}`} dir="next" title={next.title} />}
              </div>
              <p className="text-xs text-muted-foreground">Source: <code className="font-mono">{path.startsWith('../') ? path.slice(3) : `docs/${path}`}</code> · v{q.data.version}</p>
            </footer>
          </>
        )}
      </article>
      {q.data && <Toc headings={q.data.headings} />}
    </div>
  )
}

function PagerLink({ to, dir, title }: { to: string; dir: 'prev' | 'next'; title: string }) {
  return (
    <Link to={to} className={cn('group rounded-xl border p-4 transition-colors hover:border-foreground/20', dir === 'next' && 'text-right sm:col-start-2')}>
      <div className={cn('flex items-center gap-1 text-xs text-muted-foreground', dir === 'next' && 'justify-end')}>{dir === 'prev' ? <><ChevronLeft className="size-3.5" />Previous</> : <>Next<ChevronRight className="size-3.5" /></>}</div>
      <div className="mt-1 font-medium">{title}</div>
    </Link>
  )
}

function Toc({ headings }: { headings: DocHeading[] }) {
  const items = useMemo(() => headings.filter((h) => h.depth === 2 || h.depth === 3), [headings])
  const [active, setActive] = useState<string | null>(null)
  useEffect(() => {
    const els = items.map((h) => document.getElementById(h.anchor)).filter((e): e is HTMLElement => !!e)
    if (!els.length) return
    const io = new IntersectionObserver((entries) => {
      const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
      if (visible[0]) setActive(visible[0].target.id)
    }, { rootMargin: '-64px 0px -70% 0px' })
    els.forEach((e) => io.observe(e))
    return () => io.disconnect()
  }, [items])
  if (items.length < 2) return null
  return (
    <aside className="sticky top-20 hidden max-h-[calc(100svh-7rem)] w-56 shrink-0 self-start overflow-y-auto xl:block">
      <div className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">On this page</div>
      <ul className="space-y-1 border-l text-sm">
        {items.map((h) => (
          <li key={h.anchor}>
            <a href={`#${h.anchor}`} className={cn('-ml-px block border-l py-0.5 transition-colors', h.depth === 3 ? 'pl-6' : 'pl-3', active === h.anchor ? 'border-foreground font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>{h.text}</a>
          </li>
        ))}
      </ul>
    </aside>
  )
}
