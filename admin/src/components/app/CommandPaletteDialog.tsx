// ⌘K palette body (TES-341). Empty: places to go, the person's recent documents, Create, common actions and Help;
// never documents of the dataset and never private types. Typing searches the server (debounced, with the caller's
// access) and groups the results: Documents, Submissions (private submissions, for people who may read them), Types,
// Pages & settings, Actions and Help docs. TES-015: loaded on first open (CommandPalette.tsx keeps the hotkey).
// TES-517 (B17): one palette for the whole Studio, with sources that turn on by context and permission. The global
// source (account pages, organizations, every Server admin page, the person's projects, the theme, the Help docs) is always
// on; the project source (documents, types, tools, settings, create, automations) is on inside a project. The
// instance pages had a second palette (InstancePaletteDialog), which is gone.
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { ListChecks, BookOpen, Building2, Compass, Database, FilePlus2, FileText, FolderKanban, Globe, History, Inbox, KeyRound, Keyboard, Layers2, Loader2,
  Contrast, Moon, Palette as PaletteIcon, PanelLeftClose, PanelLeftOpen, Search, Settings2, ShieldCheck, Sparkles, Sun, Upload, UserPlus, UserRound, Webhook, Workflow, FileArchive, LayoutTemplate, MessageSquarePlus, NotebookPen } from 'lucide-react'
import { tasksTo } from '@/lib/inbox'
import { pagesSidebarStore } from '@/lib/pagesSidebar'
import { PrivateIcon } from '@/components/app/Private'
import { RefImage } from '@/components/media/RefImage'
import { toast } from 'sonner'
import { Command, CommandDialog, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from '@/components/ui/command'
import { Skeleton } from '@/components/ui/skeleton'
import { Kbd } from '@/components/app/common'
import { useOptionalProject, useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { useDebounced, useMediaQuery } from '@/lib/hooks'
import { ACTIONS, actionKey, actionLabel, currentScreen, screenSources } from '@/lib/actions' // TES-785
import type { ShortcutId } from '@/lib/shortcuts' // TES-786
import { cn } from '@/lib/utils'
import { ShortcutKeys } from './ShortcutKeys'
import { DocumentPeekCard } from './DocumentPeek'
import { documentTypes, baseId, isDraftId, namedType, thumb } from '@/lib/schema'
import { display, mediaRef } from '@/lib/preview'
import { paletteSearch, paletteIdQuery, paletteFormQuery, matchScore, highlightParts } from '@/lib/palette'
import { contextSnippet, type SearchHighlight } from '@/lib/search' // TES-432
import { Snippet } from './Snippet'
import { typeIcon } from '@/lib/icons'
import { typeLink } from '@/lib/sites'
import { describeError } from '@/lib/api'
import { formTypes, isFormType, isPrivateType, isPrivateDocument } from '@/lib/forms'
import { forgetRecent, recentDocs } from '@/lib/recent'
import { useDocSearch, docSlug } from '@/lib/docs'
import { allTools, visibleSettings, DASHBOARD_NAV } from '@/lib/nav' // every tool and settings section the person may open
import { groupNav, parentTool, toolTabs, topTools } from '@/lib/nav-sections' // 2026-11-16: tools in the sidebar's sections and order
import { pluginIcon, usePluginTools } from '@/components/plugins/PluginsProvider'
import { toolPath } from '@/components/plugins/Slots'
import { needsDocumentLoad } from '@/lib/csp'
import { useStructureDestinations } from '@/components/structure/PaletteItems' // WS-J
import { createDocument } from '@/screens/desk/actions'
import { notesApi } from '@/lib/notes' // TES-586
import { templatesApi, useAllTemplates } from '@/lib/templates' // TES-482 (N1)
import type { TypeDef } from '@/lib/types'
import { useTheme } from './theme'
import { sidebarCollapsedStore, toggleSidebar } from '@/lib/sidebar' // TES-779
import { paletteStore, runAutomationStore, shortcutsSheetStore } from './CommandPalette'
import { paletteAutomations, useAutomations } from '@/lib/automations' // TES-491
import { openItemsImport } from '@/components/items/store' // TT
import { INSTANCE_SCOPE, assistantShown, openAssistant, useAssistantScope, useAssistantStatus } from '@/lib/assistant' // 0.37 (TES-373)
import { adminDestinations, useAdminNav } from '@/screens/instance/nav' // 0.37 (TES-376)
import { instanceSettingsPath, useInstancePluginSettings, useProjectPluginSettings } from '@/lib/plugin-settings' // 2026-11-17
import { adminOrgPath, orgSettingsPath, showOrgSwitcher, useCurrentOrg, useSingleOrganization } from '@/lib/organizations' // TES-416

type Icon = ComponentType<{ className?: string }>
/** One row: a place, an action or a search result. `kind` fills the right-hand column. */
interface Row { value: string; label: string; icon: Icon; run: () => void; kind?: string; trail?: string; hint?: string; /** TES-432: a document's matched words in context */ snippet?: string; keywords?: string; aria?: string; /** 0.43 (TES-413): a document's media (thumbnail URL, or an asset reference: TES-452 private ones are signed) */ media?: string; mediaRef?: string; /** 0.54: a private type or a document of one (the lock) */ private?: boolean; /** TES-586: a note's emoji icon, shown in place of the icon */ emoji?: string
  /** TES-786: the keys that do the same, shown at the right */ shortcut?: ShortcutId
  /** TES-785: a document → previews (from 1024 px wide) */ doc?: { id: string; type: string }
  /** TES-785: a screen action's registry id (data-action) */ action?: string; destructive?: boolean }
interface PaletteDoc { _id: string; _type: string; title?: unknown; slug?: string | null; media?: unknown; _visibility?: unknown; /** TES-432 */ _highlights?: SearchHighlight[] }

const HELP_LIMIT = 5
const LIMITS = { types: 6, pages: 8, actions: 6 }

/** Highlights the typed words in a label. */
function Marked({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>
  const parts = highlightParts(text, q)
  return <>{parts.map((s, i) => (i % 2 ? <mark key={i} className="rounded-[3px] bg-brand/20 px-px text-foreground">{s}</mark> : s))}</>
}

function Item({ row, q }: { row: Row; q: string }) {
  const I = row.icon
  const p = useOptionalProject()
  const icon = row.emoji ? <span className="w-4 shrink-0 text-center text-sm leading-none" aria-hidden>{row.emoji}</span> : <I className="text-muted-foreground" />
  return (
    <CommandItem value={row.value} onSelect={row.run} aria-label={row.aria} data-palette-row={row.value.split(':')[0]} data-action={row.action} className={cn('h-9 gap-2.5 px-2.5', row.destructive && 'text-destructive data-[selected=true]:text-destructive')}>
      {row.media
        ? <img src={thumb(row.media, 40)} alt="" className="size-5 shrink-0 rounded-sm border object-cover" data-testid="palette-media" />
        : row.mediaRef && p
          ? <RefImage pid={p.pid} ds={p.ds} assetRef={row.mediaRef} params="w=40&h=40&fit=crop&auto=format" alt="" className="size-5 shrink-0 rounded-sm border object-cover" data-testid="palette-media" fallback={icon} />
          : icon}
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="max-w-full shrink-0 truncate">
          {row.trail && <span className="text-muted-foreground">{row.trail} › </span>}
          <Marked text={row.label} q={q} />
        </span>
        {row.private && <PrivateIcon inline className="self-center" />}
        {row.snippet
          ? <Snippet snippet={row.snippet} className="hidden min-w-0 text-xs text-muted-foreground sm:block" />
          : row.hint && <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:block">{row.hint}</span>}
      </span>
      {row.shortcut && <ShortcutKeys id={row.shortcut} className="hidden pointer-fine:sm:flex" />}
      <CommandShortcut className="w-16 shrink-0 truncate text-right tracking-normal sm:w-32">{row.kind ?? ''}</CommandShortcut>
    </CommandItem>
  )
}

function Group({ heading, rows, q, children, testId }: { heading: string; rows: Row[]; q: string; children?: ReactNode; testId?: string }) {
  if (!rows.length && !children) return null
  return (
    <CommandGroup heading={heading} className="px-1.5 **:[[cmdk-group-heading]]:truncate **:[[cmdk-group-heading]]:px-2.5" data-testid={testId}>
      {rows.map((r) => <Item key={r.value} row={r} q={q} />)}
      {children}
    </CommandGroup>
  )
}

/** Rows of a static list that match the search, best first. */
function pick(rows: Row[], q: string, limit: number): Row[] {
  return rows.map((r) => ({ r, s: matchScore(q, `${r.trail ? `${r.trail} ` : ''}${r.label}`, `${r.hint ?? ''} ${r.keywords ?? ''}`) }))
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.r)
}

/** What the project source gives the palette: result rows, candidates the palette ranks, and the empty state's groups. */
interface ProjectRows {
  docs: Row[]; submissions: Row[]; docsLoading: boolean; docsError: unknown; pending: boolean
  /** TES-586: notes the person may read whose title or text matches (the notes module), with their icons. */
  notes: Row[]
  /** TES-432: the search index is being updated (documents may be missing for a moment). */
  docsIndexing: boolean
  /** Candidates, ranked against the search by the palette together with the global ones. */
  types: Row[]; pages: Row[]; actions: Row[]
  /** Offered first among the actions while typing (ask the assistant). */
  ask: Row[]
  /** The empty state, in order. */
  empty: { heading: string; rows: Row[] }[]
  /** Where Help opens: inside the project. */
  help: string
}

/** The project source: everything that needs a project (documents, types, tools, settings, create, automations). */
function ProjectSource({ open, search, children }: { open: boolean; search: string; children: (rows: ProjectRows) => ReactNode }) {
  const p = useProject()
  const { me } = useAuth()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const pagesSidebar = pagesSidebarStore.use() // 0.54: a Notion-style type is open
  const debounced = useDebounced(search, 200)
  const q = search.trim()
  const dq = debounced.trim()
  const typing = q.length > 0

  const go = (to: string) => { paletteStore.set(false); navigate(to) }
  const run = (fn: () => unknown) => { paletteStore.set(false); fn() }
  const userId = me?.user.id

  // WS-B type scope: only types the person may read. Private types (form submissions) only for content readers.
  const readable = documentTypes(p.schema).filter((t) => p.canReadType(t.name))
  const publicTypes = readable.filter((t) => !isPrivateType(t))
  const privateTypes = p.can('content:read') ? readable.filter(isPrivateType) : []
  const searchTypes = useMemo(() => [...publicTypes, ...privateTypes], [p.schema, p.canReadType, p.perms])
  // Form submissions go to Submissions group; other private types (such as the demo's handbook) are documents like any other.
  const submissionTypes = new Set(p.moduleOn('forms') ? privateTypes.filter(isFormType).map((t) => t.name) : []) // 0.54: without the forms module they open in Content

  // Documents: the server's search engine with the caller's access (it filters private and out-of-scope types too),
  // ranked and typo tolerant, plus the document whose id was typed (TES-432).
  // Form submissions are not in the search index (personal data): they are found by their title, slug and id.
  const pq = useMemo(() => (dq ? paletteSearch(searchTypes, dq, p.defaultLocale) : null), [searchTypes, dq, p.defaultLocale])
  const fq = useMemo(() => (dq ? paletteFormQuery(searchTypes, dq, p.defaultLocale) : null), [searchTypes, dq, p.defaultLocale])
  const docsQ = useQuery({
    queryKey: ['palette-docs', p.pid, p.ds, p.schemaVersion, dq, searchTypes.length],
    enabled: open && typing && !!(pq || fq),
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const idq = paletteIdQuery(searchTypes, dq, p.defaultLocale)
      const [found, byId, forms] = await Promise.all([
        pq ? p.papi.search<PaletteDoc>(p.ds, pq, 'studio.palette.search') : Promise.resolve(null),
        idq ? p.papi.query<PaletteDoc[]>(p.ds, idq.query, idq.params, 'drafts', 'studio.palette.id') : Promise.resolve([] as PaletteDoc[]),
        fq ? p.papi.query<PaletteDoc[]>(p.ds, fq.query, fq.params, 'drafts', 'studio.palette.forms') : Promise.resolve([] as PaletteDoc[]),
      ])
      const docs = [...byId, ...(found?.hits ?? []).map((h) => ({ ...(h.document ?? { _id: h.id, _type: h.type, title: h.title }), _highlights: h.highlights }) as PaletteDoc), ...forms]
      return { docs, indexing: !!found?.indexing }
    },
  })
  const { docs, submissions } = useMemo(() => {
    const seen = new Map<string, PaletteDoc>()
    for (const d of (typing ? docsQ.data?.docs : null) ?? []) { const id = baseId(d._id); if (!seen.has(id) || isDraftId(d._id)) seen.set(id, d) }
    const all = [...seen.entries()]
    return { docs: all.filter(([, d]) => !submissionTypes.has(d._type)), submissions: all.filter(([, d]) => submissionTypes.has(d._type)) }
  }, [docsQ.data, typing, privateTypes.length])
  // TES-586: notes are in no search index (private to their readers): the notes API finds them by their words.
  const notesOn = p.moduleOn('notes') && p.can('content:read')
  const notesQ = useQuery({
    queryKey: ['palette-notes', p.pid, p.ds, dq], enabled: open && typing && notesOn && dq.length > 1, placeholderData: keepPreviousData, retry: false,
    queryFn: () => notesApi(p.pid, p.ds).list({ q: dq, pageSize: 5 }),
  })
  const noteRows: Row[] = typing && notesOn && dq.length > 1 ? (notesQ.data?.notes ?? []).map((n) => ({
    value: `note:${n.id}`, label: n.title || 'Untitled note', icon: NotebookPen, emoji: n.icon ?? undefined, kind: 'Note', hint: n.excerpt || undefined, private: n.visibility === 'personal',
    run: () => go(p.to('notes', n.id)),
  })) : []
  const pending = typing && (search !== debounced || docsQ.isFetching)

  // Recent documents of this person (this browser), without private types or types they can no longer read.
  const recent = useMemo(() => {
    if (!open) return []
    const ok = (d: { type: string }) => { const t = namedType(p.schema, d.type); return !!t && p.canReadType(d.type) && !isPrivateType(t) }
    forgetRecent(userId, p.pid, p.ds, ok)
    return recentDocs(userId, p.pid, p.ds).filter(ok)
  }, [open, userId, p.pid, p.ds, p.schema, p.canReadType])

  const structure = useStructureDestinations(open)
  const assist = useAssistantStatus(useAssistantScope(), open) // 0.37 (TES-373): "Ask <assistant>" when this person may use it
  const assistName = assistantShown(assist.data) ? assist.data.name : null
  const canAsk = !!assist.data?.available // TES-934: a paused assistant opens (its conversations), but takes no question
  const pluginSettings = useProjectPluginSettings(open ? p.pid : undefined).data?.plugins // the settings of the plugins that are on (Configure in Settings › Modules & plugins)
  const pluginTools = usePluginTools()
  // TES-491: manual automations this person may run, started from here with their inputs.
  const canRun = p.moduleOn('automations') && p.can('automations:run') && p.can('automations:read')
  const autosQ = useAutomations(p.pid, open && canRun)
  const runnable = useMemo(() => (canRun ? paletteAutomations(autosQ.data) : []), [canRun, autosQ.data])
  // TES-482 (N1): the templates this person can use: "New <type>" starts from a type's default template, and each
  // template is a row of its own ("New Handbook page: Meeting notes").
  const templatesQ = useAllTemplates(p, open && p.can('content:write'))
  const tpl = templatesQ.data
  const rows = useMemo(() => {
    const EXTRA: Record<string, string> = { media: 'media library', content: 'structure desk', query: 'vision groq' }
    const tool = (t: { id: string; label: string; icon: Icon; hint: string }, kind = 'Page'): Row => ({ value: `go:${t.id}`, label: t.label, icon: t.icon, hint: t.hint, kind,
      keywords: `${t.id} ${kind} ${EXTRA[t.id] ?? ''}`, run: () => go(p.to(t.id)) })
    // 2026-11-16: the tools in the sidebar's order, each with its section (Content, Work, Insights, Developer), plugin
    // tools included. TES-517 (C1): the tabs of a tool follow it ("SEO › Share images").
    const plugins = topTools(pluginTools).flatMap((top) => toolTabs(top, pluginTools).map((t) => {
      const parent = parentTool(t, pluginTools)
      return { plugin: t.plugin, name: t.name, section: top.section, label: parent ? `${parent.title} › ${t.title}` : t.title, icon: pluginIcon(t.icon), path: p.to(...toolPath(t.plugin, t.name)) }
    }))
    const groups = groupNav(allTools(p).filter((t) => t !== DASHBOARD_NAV), plugins)
    const dashboard = allTools(p).includes(DASHBOARD_NAV) ? [tool(DASHBOARD_NAV)] : []
    const tools: Row[] = [...dashboard, ...groups.flatMap((g) => g.items.map((t): Row => ('plugin' in t
      ? { value: `go:plugins/${t.plugin}/${t.name}`, label: t.label, icon: t.icon, kind: g.section.label, keywords: `${t.plugin} ${t.name} plugin ${g.section.label}`, run: () => go(t.path) }
      : tool(t, g.section.label))))]
    // The empty state lists the editor's places (Dashboard, Content and Submissions); the other tools and All tasks are a search away.
    const editorPlace = (id: string) => groups.some((g) => (g.section.id === 'content' || g.section.id === 'work') && g.items.some((t) => {
      if ('plugin' in t || t.id !== id || t.id === 'automations') return false
      return (!t.when || t.when(p, { waiting: 0 })) && (t.id !== 'submissions' || formTypes(p.schema).length > 0)
    }))
    const goEmpty = tools.filter((r) => r.value === `go:${DASHBOARD_NAV.id}` || editorPlace(r.value.slice(3)))
    const help: Row = { value: 'go:help', label: 'Help', icon: BookOpen, hint: 'Guides and reference', kind: 'Page', keywords: 'documentation docs guides', run: () => go(p.to('help')) }
    // TES-879: Tasks is the Inbox's All tasks tab.
    const allTasks: Row = { value: 'go:inbox/tasks', label: 'All tasks', trail: 'Inbox', icon: ListChecks, hint: 'Every task of the project: AI proposals, agent drafts, requests, automation approvals and failed schedules', kind: 'Page', keywords: 'tasks approvals proposals requests queue', run: () => go(tasksTo(p.to)) }
    const settings: Row[] = visibleSettings(p).flatMap((t) => [
      { value: `settings:${t.id}`, label: t.label, trail: 'Settings', icon: t.icon, hint: t.hint, kind: 'Settings', keywords: t.id, run: () => go(p.to('settings', t.id)) },
      // Each tab of a section is a destination of its own (Settings › API › Webhooks).
      ...(t.tabs ?? []).map((x): Row => ({ value: `settings:${t.id}/${x.id}`, label: x.label, trail: `Settings › ${t.label}`, icon: t.icon, kind: 'Settings', keywords: x.id, run: () => go(p.to('settings', t.id, x.id)) })),
    ])
    // 2026-11-17: each plugin that is on with project settings, and each of its pages (Settings › Modules & plugins › SEO › Analysis).
    for (const x of pluginSettings ?? []) {
      settings.push({ value: `settings:plugin-settings/${x.name}`, label: x.title, trail: 'Settings › Modules & plugins', icon: pluginIcon(x.icon) as Icon, hint: `${x.title} settings for this project`, kind: 'Settings', keywords: `${x.name} plugin settings options`, run: () => go(p.to('settings', 'plugin-settings', x.name)) })
      if (x.pages.length > 1) for (const pg of x.pages) settings.push({ value: `settings:plugin-settings/${x.name}/${pg.id}`, label: pg.title, trail: `Settings › Modules & plugins › ${x.title}`, icon: pluginIcon(x.icon) as Icon, kind: 'Settings', keywords: `${x.name} ${pg.id} plugin settings`, run: () => go(p.to('settings', 'plugin-settings', x.name, pg.id)) })
    }
    const sections = visibleSettings(p).map((t): Row => ({ value: `settings:${t.id}`, label: t.label, icon: t.icon, hint: t.hint, kind: 'Settings', run: () => go(p.to('settings', t.id)) }))
    const desk: Row[] = structure.map((e) => ({ value: `desk:${e.key}`, label: e.label, trail: e.trail.length ? `Content › ${e.trail.join(' › ')}` : 'Content', icon: e.icon as Icon, kind: 'Content', private: e.private, run: () => go(e.to) }))
    // Forms are reached through Submissions; only people who may read submissions see them.
    const forms: Row[] = (p.moduleOn('forms') ? privateTypes.filter(isFormType) : []).map((t) => ({ value: `form:${t.name}`, label: t.title ?? t.name, trail: 'Submissions', icon: Inbox, private: true, kind: 'Submissions', keywords: `${t.name} form submissions`, run: () => go(p.to('submissions', t.name)) }))
    const types: Row[] = publicTypes.map((t) => ({ value: `type:${t.name}`, label: t.title ?? t.name, icon: typeIcon(t) as Icon, kind: 'Type', keywords: `${t.name} type`, run: () => go(typeLink(p.to, t, p.site)) }))
    const make = (t: TypeDef, template: string | null) => run(async () => {
      try {
        const id = template ? (await templatesApi(p).use(template)).id : await createDocument(p, t.name)
        qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds] }); navigate(p.to('content', t.name, id))
      } catch (e) { toast.error(describeError(e).title, { description: describeError(e).description }) }
    })
    const writable = p.can('content:write') ? publicTypes.filter((t) => !t.singleton && p.canWriteType(t.name)) : []
    const create: Row[] = [
      ...writable.map((t): Row => {
        const def = tpl?.defaults[t.name] ? tpl.templates.find((x) => x.id === tpl.defaults[t.name]) : undefined
        return { value: `new:${t.name}`, label: `New ${t.title ?? t.name}`, icon: FilePlus2, kind: 'Create', keywords: `create add ${t.name}`, ...(def ? { hint: `From “${def.title}”` } : {}), run: () => make(t, def?.id ?? null) }
      }),
      ...(tpl?.templates ?? []).flatMap((x): Row[] => {
        const t = writable.find((w) => w.name === x.type)
        return t ? [{ value: `new-template:${x.id}`, label: `New ${t.title ?? t.name}: ${x.title}`, icon: LayoutTemplate, kind: 'Template', keywords: `create add template ${t.name} ${x.description ?? ''}`, hint: x.description ?? undefined, run: () => make(t, x.id) }] : []
      }),
    ]
    // TES-586: write a note (the notes module): a new personal note, opened at once.
    if (p.moduleOn('notes') && p.can('content:write')) create.push({ value: 'new:separe.note', label: 'Write a note', icon: NotebookPen, kind: 'Notes', keywords: 'create add note notes notebook memo meeting', run: () => run(async () => {
      try { const n = await notesApi(p.pid, p.ds).create({ title: '' }); qc.invalidateQueries({ queryKey: ['notes', p.pid, p.ds] }); navigate(p.to('notes', n.id), { state: { fresh: true } }) } catch (e) { toast.error(describeError(e).title, { description: describeError(e).description }) }
    }) })
    const admin_ = p.can('admin')
    const common: Row[] = [
      ...(pagesSidebar ? [{ value: 'action:pages-sidebar', label: `${pagesSidebar.hidden ? 'Show' : 'Hide'} the page sidebar`, icon: pagesSidebar.hidden ? PanelLeftOpen : PanelLeftClose, shortcut: 'pages.sidebar' as const, kind: 'Pages', keywords: 'toggle sidebar pages tree focus full width', run: () => run(pagesSidebar.toggle) }] : []),
      ...(assistName ? [{ value: 'action:assistant', label: `Ask ${assistName}`, icon: Sparkles, hint: 'The AI assistant', shortcut: 'assistant' as const, kind: 'Assistant', keywords: 'ai assistant chat ask help write', run: () => run(() => openAssistant()) }] : []),
      ...(admin_ ? [{ value: 'action:invite', label: 'Invite a member', icon: UserPlus, kind: 'Settings', keywords: 'people team user add', run: () => go(p.to('settings', 'members')) }] : []),
      ...(admin_ ? [{ value: 'action:website', label: 'Connect a website', icon: Globe, kind: 'Settings', keywords: 'site frontend preview nextjs url', run: () => go(p.to('settings', 'websites')) }] : []),
      ...(admin_ ? [{ value: 'action:token', label: 'New API token', icon: KeyRound, kind: 'Settings', keywords: 'create key secret agent mcp', run: () => go(p.to('settings', 'api', 'tokens')) }] : []),
      ...(p.can('assets:write') ? [{ value: 'action:upload', label: 'Upload media', icon: Upload, kind: 'Media', keywords: 'image file video asset', run: () => go(p.to('media')) }] : []),
      // TES-585: start a project discussion (the discussions module).
      ...(p.moduleOn('discussions') && p.can('discussions:write') ? [{ value: 'action:new-discussion', label: 'New discussion', icon: MessageSquarePlus, kind: 'Discussions', keywords: 'create start forum thread topic question announcement idea team', run: () => go(`${p.to('discussions')}?new=1`) }] : []),
      ...(p.can('content:write') ? [{ value: 'action:import-items', label: 'Import documents', hint: 'Documents and media from an export archive (.tar.gz)', icon: FileArchive, kind: 'Content', keywords: 'import export archive tar move copy project documents media', run: () => run(openItemsImport) }] : []), // TT
    ]
    const automations: Row[] = runnable.map((a) => ({ value: `automation:${a.id}`, label: `Run “${a.title}”`, icon: Workflow, kind: 'Automation', hint: a.draft?.description || undefined,
      keywords: `run automation workflow manual ${a.id}`, run: () => run(() => runAutomationStore.set(a)) }))
    const more: Row[] = [
      ...(admin_ ? [{ value: 'action:webhook', label: 'Add a webhook', icon: Webhook, kind: 'Settings', keywords: 'create hook', run: () => go(p.to('settings', 'api', 'webhooks')) }] : []),
      ...(admin_ ? [{ value: 'action:cors', label: 'Add a CORS origin', icon: Globe, kind: 'Settings', keywords: 'origin domain browser', run: () => go(p.to('settings', 'api', 'cors')) }] : []),
      ...(p.can('content:write') ? [{ value: 'action:release', label: 'New release', icon: Layers2, kind: 'Releases', keywords: 'create schedule', run: () => go(p.to('releases')) }] : []),
      ...p.datasets.filter((d) => d.name !== p.ds).map((d) => ({ value: `action:dataset:${d.name}`, label: `Switch to dataset ${d.name}`, icon: Database, kind: d.visibility, keywords: 'dataset', run: () => go(`/p/${p.pid}/${d.name}`) })),
    ]
    const helpLinks: Row[] = [
      { value: 'help:docs', label: 'Documentation', icon: BookOpen, kind: 'Help', run: () => go(p.to('help')) },
      { value: 'help:studio', label: 'Studio guide', icon: Compass, kind: 'Help', run: () => go(`${p.to('help')}/guides/studio`) },
      { value: 'help:agent', label: 'Connect an AI agent', icon: Sparkles, kind: 'Help', run: () => go(`${p.to('help')}/getting-started/connect-an-agent`) },
      { value: 'help:keys', label: 'Keyboard shortcuts', icon: Keyboard, kind: 'Help', shortcut: 'shortcuts', keywords: 'keys hotkeys', run: () => { paletteStore.set(false); shortcutsSheetStore.set(true) } }, // TES-786: the sheet
      { value: 'help:changes', label: 'What\'s new', icon: History, kind: 'Help', run: () => go(`${p.to('help')}/${docSlug('../CHANGELOG.md')}`) },
    ]
    return { tools, goEmpty, help, allTasks, settings, sections, desk, forms, types, create, common, more, helpLinks, automations }
  }, [p, me, structure, assistName, pagesSidebar, pluginTools, pluginSettings, runnable, tpl])

  const docRow = ([id, d]: [string, PaletteDoc], inSubmissions: boolean): Row => {
    const t = namedType(p.schema, d._type)
    const title = display(d.title, p.defaultLocale) || (d.slug ? String(d.slug) : '') || id
    const m = inSubmissions ? null : mediaRef(d.media) // 0.43 (TES-413): the featured image (or preview media) as the row's thumbnail
    return { value: `${inSubmissions ? 'submission' : 'doc'}:${id}`, label: title, icon: (inSubmissions ? Inbox : typeIcon(t)) as Icon, kind: t?.title ?? d._type, media: m?.url || undefined, mediaRef: m?.url ? undefined : m?.ref, private: isPrivateDocument(t, d), // TES-455: private documents too
      snippet: contextSnippet(d._highlights, title), // TES-432: where the words matched
      doc: inSubmissions ? undefined : { id, type: d._type }, // TES-785: → previews it
      run: () => go(inSubmissions && isFormType(t) ? p.to('submissions', d._type, id) : p.to('content', d._type, id)) }
  }
  const docRows = docs.map((e) => docRow(e, false))
  const submissionRows = submissions.map((e) => docRow(e, true))
  const recentRows: Row[] = recent.map((d) => {
    const t = namedType(p.schema, d.type)
    return { value: `recent:${d.id}`, label: d.title || 'Untitled', icon: typeIcon(t) as Icon, kind: t?.title ?? d.type, doc: { id: d.id, type: d.type }, run: () => go(p.to('content', d.type, d.id)) }
  })

  const docsLoading = typing && !!(pq || fq) && (search !== debounced || (docsQ.isFetching && docsQ.isPlaceholderData) || docsQ.isLoading)
  return children({
    docs: docRows, submissions: submissionRows, notes: noteRows, docsLoading, docsError: docsQ.error, pending, docsIndexing: typing && !!docsQ.data?.indexing,
    types: rows.types,
    pages: [...rows.tools, rows.allTasks, rows.help, ...rows.forms, ...rows.desk, ...rows.settings, ...rows.helpLinks.slice(1)],
    actions: [...rows.common, ...rows.automations, ...rows.create, ...rows.more],
    // 0.37 (TES-373): typing a question offers it to the assistant.
    ask: assistName && canAsk && q.length > 2 ? [{ value: 'action:assistant-ask', label: `Ask ${assistName}: “${q.slice(0, 60)}”`, icon: Sparkles, kind: 'Assistant', run: () => run(() => openAssistant({ draft: q })) }] : [],
    empty: [
      { heading: 'Recent', rows: recentRows }, { heading: 'Go to', rows: rows.goEmpty }, { heading: 'Create', rows: rows.create.filter((r) => r.value.startsWith('new:')) },
      { heading: 'Actions', rows: rows.common }, { heading: 'Settings', rows: rows.sections }, { heading: 'Help', rows: rows.helpLinks },
    ],
    help: p.to('help'),
  })
}

/**
 * The global source: what a person reaches from anywhere. Account pages, the organizations, every Server admin section and
 * sub-page (instance admins, from screens/instance/nav.ts), the instance settings of plugins, their projects and the theme.
 */
function useGlobalRows(open: boolean, currentProject: string | undefined, currentOrg: string | undefined, go: (to: string) => void, run: (fn: () => unknown) => void) {
  const { me } = useAuth()
  const { resolved, setTheme, look, setLook, contrast, setContrast } = useTheme()
  const sidebarCollapsed = sidebarCollapsedStore.use()
  const nav = useAdminNav(open) // 0.37 (TES-376)
  const pluginSettings = useInstancePluginSettings(open && nav.admin).data?.plugins // Configure in Server admin › Modules & plugins
  const orgs = useCurrentOrg(currentOrg) // TES-416; 2026-11-22: the current organization's settings
  const single = useSingleOrganization() // TES-624
  return useMemo(() => {
    const adminHome: Row[] = nav.admin ? [{ value: 'go:admin', label: 'Server admin', icon: ShieldCheck, hint: 'Administration of this server: users, modules, plugins and services', kind: 'Page', keywords: 'admin instance server superadmin', run: () => go('/instance') }] : []
    // 2026-11-22: the organization's places (Projects, Settings, All organizations) are one group; the person's own (account) another.
    const org = orgs.supported ? orgs.current : undefined
    const inAdmin = orgs.superadmin && single.single
    const organization: Row[] = [
      { value: 'go:projects', label: 'Projects', icon: FolderKanban, kind: 'Page', hint: 'The current organization\'s home and projects', keywords: 'home organization overview all projects', run: () => go('/projects') },
      // TES-416: every organization with its projects (people in several organizations, and the superadmin)
      ...(orgs.supported && showOrgSwitcher(orgs.orgs) ? [{ value: 'go:organizations', label: 'All organizations', icon: Building2, kind: 'Page', hint: 'Every organization you can open, with its projects', keywords: 'organizations switch', run: () => go('/organizations') }] : []),
      ...(org ? [{ value: 'go:org-settings', label: 'Organization settings', icon: Settings2, kind: 'Page', hint: `Settings of ${org.name}`, keywords: 'organization settings members usage tokens', run: () => go(inAdmin ? adminOrgPath() : orgSettingsPath(org.id)) }] : []), // TES-624: Server admin › Organization
    ]
    const personal: Row[] = [
      { value: 'go:account', label: 'Account settings', icon: UserRound, kind: 'Page', keywords: 'profile password sessions', run: () => go('/account') },
      { value: 'go:account-connections', label: 'Connections', icon: UserRound, kind: 'Page', hint: 'Apps and agent tokens connected with your account (MCP, OAuth, personal tokens)', keywords: 'mcp oauth claude token agents connect connections agent access', run: () => go('/account/connections') }, // TES-446
    ]
    const places: Row[] = [...organization, ...adminHome, ...personal]
    // 0.37 (TES-376): every Server admin section and sub-page is a destination of its own (Server admin › Firewall), from the registry.
    const admin: Row[] = [...adminDestinations(nav.items).map((d): Row => ({ value: `admin:${d.key}`, label: d.label, trail: d.trail, icon: d.icon, hint: d.hint, kind: 'Server admin', keywords: d.keywords, run: () => go(d.to) })),
      ...(pluginSettings ?? []).flatMap((x): Row[] => [
        { value: `admin:plugin-settings/${x.name}`, label: x.title, trail: 'Server admin › Modules & plugins', icon: pluginIcon(x.icon) as Icon, hint: `${x.title} settings for every project`, kind: 'Server admin', keywords: `${x.name} plugin settings options`, run: () => go(instanceSettingsPath(x.name)) },
        ...(x.pages.length > 1 ? x.pages.map((pg): Row => ({ value: `admin:plugin-settings/${x.name}/${pg.id}`, label: pg.title, trail: `Server admin › Modules & plugins › ${x.title}`, icon: pluginIcon(x.icon) as Icon, kind: 'Server admin', keywords: `${x.name} ${pg.id} plugin settings`, run: () => go(instanceSettingsPath(x.name, pg.id)) })) : []),
      ])]
    const projects: Row[] = (me?.projects ?? []).filter((x) => x.id !== currentProject && !x.archivedAt).map((x) => ({ /* WS-G (TES-209) */
      value: `project:${x.id}`, label: x.name, trail: 'Projects', icon: FolderKanban, kind: 'Project', keywords: `${x.id} project open switch`,
      run: () => (needsDocumentLoad(x.id, x.settings) ? window.location.assign(`/admin/p/${x.id}`) : go(`/p/${x.id}`)) }))
    const theme: Row = { value: 'action:theme', label: `Switch to ${resolved === 'dark' ? 'light' : 'dark'} theme`, icon: resolved === 'dark' ? Sun : Moon, kind: 'Theme', keywords: 'toggle dark light mode appearance', run: () => run(() => setTheme(resolved === 'dark' ? 'light' : 'dark')) }
    // TES-779: the Studio's look (Classic or Calm, a visual style) and the Calm look's high contrast, as in the account menu's Appearance.
    const appearance: Row[] = [
      { value: 'action:look', label: `Switch to the ${look === 'calm' ? 'Classic' : 'Calm'} look`, icon: PaletteIcon, kind: 'Theme', keywords: 'calm classic look appearance quiet style surfaces', run: () => run(() => setLook(look === 'calm' ? 'classic' : 'calm')) },
      ...(look === 'calm' ? [{ value: 'action:contrast', label: `${contrast === 'high' ? 'Turn off' : 'Turn on'} high contrast`, icon: Contrast, kind: 'Theme', keywords: 'contrast accessibility appearance a11y', run: () => run(() => setContrast(contrast === 'high' ? 'standard' : 'high')) }] : []),
      ...(currentProject ? [{ value: 'action:sidebar', label: `${sidebarCollapsed ? 'Expand' : 'Collapse'} the sidebar`, icon: sidebarCollapsed ? PanelLeftOpen : PanelLeftClose, kind: 'Navigation', keywords: 'sidebar toggle navigation hide show icons', run: () => run(toggleSidebar) }] : []),
    ]
    return { adminHome, organization, personal, places, admin, projects, theme, appearance }
  }, [me, nav.admin, nav.items, pluginSettings, orgs.supported, orgs.orgs, orgs.superadmin, orgs.current, single.single, resolved, currentProject, look, contrast, sidebarCollapsed])
}

/** The one palette: the global source, plus the project source inside a project. */
function Palette({ open, search, setSearch, project }: { open: boolean; search: string; setSearch: (s: string) => void; project: ProjectRows | null }) {
  const navigate = useNavigate()
  const current = useOptionalProject()
  const [selected, setSelected] = useState('')
  const debounced = useDebounced(search, 200)
  const q = search.trim()
  const dq = debounced.trim()
  const typing = q.length > 0
  const go = (to: string) => { paletteStore.set(false); navigate(to) }
  const run = (fn: () => unknown) => { paletteStore.set(false); fn() }
  const global = useGlobalRows(open, current?.pid, current?.organization?.id, go, run)
  const helpBase = project?.help ?? '/help'
  const wide = useMediaQuery('(min-width: 1024px)')

  // TES-785: the screen's actions (the open document, the selected rows: lib/actions.ts) come first. They run once the
  // palette has closed and given the focus back, so a dialog or popover they open keeps it (as from the screen's menu).
  const after = useRef<(() => void) | null>(null)
  const later = (fn: () => void) => { after.current = fn; paletteStore.set(false) }
  const sources = screenSources.use()
  const screen = useMemo(() => (project ? currentScreen(sources) : []), [project, sources])
  const contextGroups = screen.map((s) => ({
    // TES-803: two sources can share a title (the open place's pins and its list's actions): the group's id is its source's.
    id: `${s.kind}:${s.key}`,
    heading: s.kind === 'document' ? s.title || 'This document' : s.title,
    rows: s.actions.map((a): Row => {
      const def = ACTIONS[a.id]
      return { value: `ctx:${s.kind}:${actionKey(a)}`, label: actionLabel(a), icon: (a.icon ?? def.icon) as Icon, kind: s.kind === 'document' ? 'Document' : s.kind === 'place' ? 'Content' : s.kind === 'list' ? 'List' : 'Selection',
        keywords: def.keywords, shortcut: def.shortcut, action: a.id, destructive: def.destructive, run: () => later(a.run) }
    }),
  }))
  const CONTEXT_LIMIT = 8

  const helpQ = useDocSearch(typing && dq.length > 1 ? dq : '')
  const helpHits = typing && dq.length > 1 ? (helpQ.data ?? []).slice(0, HELP_LIMIT) : []
  const helpRows: Row[] = helpHits.map((h) => ({
    value: `helpdoc:${h.path}#${h.anchor}`, label: h.heading ? `${h.title} › ${h.heading}` : h.title, icon: FileText, kind: 'Help',
    aria: `Help: ${h.heading ? `${h.title} › ${h.heading}` : h.title}`,
    run: () => go(`${helpBase}/${docSlug(h.path)}`.replace(/\/$/, '') + (h.anchor ? `#${h.anchor}` : '')),
  }))
  const pending = typing && (search !== debounced || helpQ.isFetching || !!project?.pending)

  // Outside a project Help is a place of its own; inside one the project source brings its Help.
  const instanceHelp: Row[] = project ? [] : [{ value: 'go:help', label: 'Help', icon: BookOpen, hint: 'Guides and reference', kind: 'Page', keywords: 'documentation docs guides', run: () => go('/help') }]
  // TES-781: outside a project, "Ask <assistant>" opens the assistant of the server (when this person may use it).
  const outsideAssist = useAssistantStatus(INSTANCE_SCOPE, open && !project)
  const outsideName = !project && assistantShown(outsideAssist.data) ? outsideAssist.data.name : null
  const instanceAsk: Row[] = outsideName ? [{ value: 'action:assistant', label: `Ask ${outsideName}`, icon: Sparkles, hint: 'The AI assistant', shortcut: 'assistant' as const, kind: 'Assistant', keywords: 'ai assistant chat ask help server setup', run: () => run(() => openAssistant()) }] : []
  const instanceAskDraft: Row[] = outsideName && outsideAssist.data?.available && q.length > 2 ? [{ value: 'action:assistant-ask', label: `Ask ${outsideName}: “${q.slice(0, 60)}”`, icon: Sparkles, kind: 'Assistant', run: () => run(() => openAssistant({ draft: q })) }] : []
  // Search: static destinations are ranked here; documents and Help docs come from the server.
  const found = typing ? {
    context: contextGroups.map((g) => ({ ...g, rows: pick(g.rows, q, CONTEXT_LIMIT) })),
    types: pick(project?.types ?? [], q, LIMITS.types),
    pages: pick([...(project?.pages ?? []), ...global.places, ...instanceHelp, ...global.admin, ...global.projects], q, LIMITS.pages),
    actions: [...(project?.ask ?? instanceAskDraft), ...pick([...(project?.actions ?? instanceAsk), global.theme, ...global.appearance], q, LIMITS.actions)],
  } : null
  // Empty: the project's places (with Server admin for instance admins), or, outside a project, every instance destination.
  const empty = project
    ? [...contextGroups.map((g) => ({ ...g, rows: g.rows.slice(0, CONTEXT_LIMIT), context: true })),
      ...project.empty.map((g) => (g.heading === 'Go to' ? { ...g, rows: [...g.rows, ...global.adminHome] } : g))]
    : [{ heading: 'Organization', rows: global.organization }, { heading: 'Go to', rows: [...global.personal, ...instanceHelp] },
      { heading: 'Server admin', rows: [...global.adminHome, ...global.admin] }, { heading: 'Projects', rows: global.projects }, { heading: 'Actions', rows: [...instanceAsk, global.theme] }]

  const docRows = project?.docs ?? []
  const submissionRows = project?.submissions ?? []
  const noteRows = project?.notes ?? []
  // The visible rows, in order: the selection follows the list as results arrive.
  const visible: Row[] = typing
    ? [...found!.context.flatMap((g) => g.rows), ...found!.pages, ...found!.types, ...docRows, ...submissionRows, ...noteRows, ...found!.actions, ...helpRows]
    : empty.flatMap((g) => g.rows)
  const values = visible.map((r) => r.value)
  const firstValue = values[0] ?? ''
  // New results (or a new search) select the first row again, so Enter always opens the best match.
  useEffect(() => { setSelected(firstValue) }, [values.join('\n')])
  const nothing = typing && !pending && visible.length === 0

  // TES-785: → previews the selected document beside the list (from 1024 px wide, where there is room); ← closes it.
  const [peek, setPeek] = useState(false)
  const selectedRow = visible.find((r) => r.value === selected)
  const peekDoc = peek && wide && project ? selectedRow?.doc : undefined
  useEffect(() => { if (!open) setPeek(false) }, [open])
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!wide || !project) return
    const input = e.target instanceof HTMLInputElement ? e.target : null
    if (e.key === 'ArrowRight' && !peek && selectedRow?.doc && (!input || input.selectionStart === input.value.length)) { e.preventDefault(); setPeek(true) }
    else if (e.key === 'ArrowLeft' && peek) { e.preventDefault(); setPeek(false) }
  }

  return (
    <CommandDialog open={open} onOpenChange={(o) => paletteStore.set(o)} title="Command palette" description={project ? 'Jump to a document, type, page or action' : 'Jump to a page, a Server admin section or a project'}
      className={cn('top-2 max-w-[calc(100%-1rem)] gap-0 sm:top-[12vh] sm:max-w-[680px]', peekDoc && 'lg:max-w-[1000px]')}
      onCloseAutoFocus={(e) => { const fn = after.current; if (fn) { after.current = null; e.preventDefault(); fn() } }}>
      <Command shouldFilter={false} loop value={selected} onValueChange={setSelected} onKeyDown={onKeyDown} className="rounded-xl!">
        <CommandInput placeholder={project ? 'Search documents, pages, actions and help…' : 'Search pages, Server admin, projects and help…'} value={search} onValueChange={setSearch} aria-label="Search"
          wrapperClassName="p-2 pb-1.5" groupClassName="h-11! text-base" className="text-base sm:text-sm"
          end={pending ? <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Searching" /> : undefined} />
        <div className="flex min-h-0">
        <CommandList className="max-h-[calc(100svh-8.5rem)] min-w-0 flex-1 scroll-py-2 pb-1 sm:max-h-[min(62vh,560px)]" aria-busy={pending || undefined}>
          {typing ? (
            <>
              {/* TES-785: the open document's or the selection's actions first. */}
              {found!.context.map((g) => <Group key={g.id} heading={g.heading} rows={g.rows} q={q} testId="palette-context" />)}
              {/* TES-730: the Studio's own places first, then what the search finds in the content. */}
              <Group heading="Pages & settings" rows={found!.pages} q={q} />
              <Group heading="Types" rows={found!.types} q={q} />
              {project?.docsLoading && !docRows.length && !submissionRows.length ? (
                <div className="space-y-1.5 px-4 py-3" data-testid="palette-loading" aria-hidden>
                  <Skeleton className="h-3 w-20" />{[0, 1, 2].map((i) => <Skeleton key={i} className="h-7 w-full" />)}
                </div>
              ) : (
                <>
                  <Group heading="Documents" rows={docRows} q={q} />
                  <Group heading="Submissions" rows={submissionRows} q={q} />
                  <Group heading="Notes" rows={noteRows} q={q} />
                </>
              )}
              <Group heading="Actions" rows={found!.actions} q={q} />
              <Group heading="Help docs" rows={helpRows} q={q} />
              {nothing && (
                <div className="flex flex-col items-center gap-1 px-6 py-10 text-center" role="status" data-testid="palette-empty">
                  <Search className="mb-1 size-5 text-muted-foreground" />
                  <p className="text-sm font-medium">No results for “{q}”</p>
                  <p className="text-xs text-muted-foreground">{project ? 'Try another word or a document id.' : 'Try another word. Documents are searched inside a project.'}</p>
                </div>
              )}
              {project?.docsError ? <p className="px-4 py-2 text-xs text-destructive" role="alert">Document search failed: {describeError(project.docsError).title}</p> : null}
              {project?.docsIndexing ? <p className="px-4 py-2 text-xs text-muted-foreground" role="status" data-testid="palette-indexing">The search index is being updated: some documents may be missing for a moment.</p> : null}
            </>
          ) : empty.map((g) => <Group key={'id' in g ? `ctx:${g.id}` : g.heading} heading={g.heading} rows={g.rows} q="" testId={'context' in g ? 'palette-context' : undefined} />)}
        </CommandList>
        {peekDoc && <aside className="w-[320px] shrink-0 overflow-y-auto border-l sm:max-h-[min(62vh,560px)]"><DocumentPeekCard id={peekDoc.id} type={peekDoc.type} title={selectedRow?.label} /></aside>}
        </div>
        <div className="flex items-center gap-4 border-t px-3 py-2 text-xs text-muted-foreground pointer-coarse:hidden" data-testid="palette-footer">
          <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd>navigate</span>
          <span className="flex items-center gap-1"><Kbd>↵</Kbd>open</span>
          {wide && project && selectedRow?.doc && <span className="flex items-center gap-1" data-testid="palette-peek-hint"><Kbd>{peek ? '←' : '→'}</Kbd>{peek ? 'hide preview' : 'preview'}</span>}
          <span className="flex items-center gap-1"><Kbd>esc</Kbd>close</span>
          <span className="ml-auto hidden sm:inline">{!typing ? 'Type to search' : project ? 'Searching documents, pages and the docs' : 'Searching pages and the docs'}</span>
        </div>
      </Command>
    </CommandDialog>
  )
}

export default function CommandPaletteDialog() {
  const open = paletteStore.use()
  const inProject = !!useOptionalProject()
  const [search, setSearch] = useState('')
  useEffect(() => { if (!open) setSearch('') }, [open])
  const palette = (project: ProjectRows | null) => <Palette open={open} search={search} setSearch={setSearch} project={project} />
  return inProject ? <ProjectSource open={open} search={search}>{palette}</ProjectSource> : palette(null)
}
