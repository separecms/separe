// The AI visibility part of the Studio module: an "AI readiness" panel next to the editor and an "AI visibility" tool page (the llms.txt and
// llms-full.txt editors with live previews, how the website serves them, AI crawler rules, crawler hits, page audit). Plain browser ES module: React and the Studio API come from the Studio's
// import map (no build step, no JSX). The checks are the same pure modules the server uses (./lib).
import { createElement as h, useEffect, useMemo, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, CodeBlock, CopyButton,
  EmptyState, ErrorState, Link, PageHeader, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs, TabsContent,
  TabsList, TabsTrigger, api, cn, icons, usePluginApi, usePluginOptions, useProject, useQuery,
} from '@separecms/studio'
import { REASONS, appliesTo } from '../lib/applies.js'
import { citationReadiness } from './lib/readiness.js'
import { firewallConflicts, firewallPresets, firewallRules } from './lib/policy.js'
import { useLlmsEditor } from './llms-state.js'
import { AiVisibilityWidget } from './widget.js'
import { LlmsTab } from './llms-editor.js'
import { FullTab } from './llms-full.js'
import { ServeTab } from './llms-serve.js'

const NAME = 'seo'

/** Robots tokens of a group, from the server's answer (the bot catalogue stays on the server; TES-327). */
const tokensOf = (robots, category) => robots.groups?.[category]?.tokens ?? []

const STATUS = {
  pass: { icon: 'CheckCircle2', tone: 'text-emerald-600 dark:text-emerald-400', label: 'Passed' },
  warn: { icon: 'AlertTriangle', tone: 'text-amber-600 dark:text-amber-400', label: 'Warning' },
  fail: { icon: 'XCircle', tone: 'text-destructive', label: 'Failed' },
  skip: { icon: 'Info', tone: 'text-muted-foreground', label: 'Not checked' },
}

function ScoreRing({ score, ready, size = 'md' }) {
  const tone = ready ? 'border-emerald-500' : score >= 50 ? 'border-amber-500' : 'border-destructive/60'
  return h('div', {
    className: cn('flex shrink-0 items-center justify-center rounded-full border-4 font-semibold tabular-nums', tone, size === 'sm' ? 'size-9 border-[3px] text-xs' : 'size-12 text-sm'),
    role: 'img', 'aria-label': `Citation readiness ${score} of 100`,
  }, score)
}

function CheckRow({ check }) {
  const s = STATUS[check.status] ?? STATUS.skip
  const Icon = icons[s.icon]
  return h('li', { className: 'flex gap-2.5 py-2' },
    h(Icon, { className: cn('mt-0.5 size-4 shrink-0', s.tone), 'aria-label': s.label }),
    h('div', { className: 'min-w-0 space-y-0.5' },
      h('div', { className: 'text-sm font-medium leading-snug' }, check.title),
      h('p', { className: 'text-xs leading-relaxed break-words text-muted-foreground' }, check.message),
      check.fix && check.status !== 'pass' ? h('p', { className: 'text-xs leading-relaxed text-foreground/80' }, check.fix) : null))
}

// ------------------------------------------------------------------------------------------------ document panel

function ReadinessPanel({ id, document, typeDef, locale }) {
  const options = usePluginOptions(NAME)
  const { project, locales, can, to } = useProject()
  const geo = usePluginApi(NAME)
  // TES-958: the types SEO applies to (Content types in the SEO settings), like every other SEO feature.
  const row = useMemo(() => appliesTo(typeDef, { options, settings: project?.settings ?? {} }), [typeDef, options, project])
  const relevant = !!row?.on
  const base = String(id ?? '').replace(/^drafts\./, '')
  const q = useQuery({
    queryKey: ['plugin', NAME, project.id, 'audit', base, locale],
    queryFn: () => geo.get('/ai/audit', { query: { id: base, lang: locale } }),
    enabled: relevant && !!base,
    staleTime: 30_000,
    retry: false,
  })
  const live = useMemo(() => citationReadiness(document ?? {}, {
    lang: locale, locales: (locales ?? []).map((l) => l.id), summaryField: options.summaryField, publishedField: options.publishedField,
    authorField: options.authorField, freshnessMonths: options.freshnessMonths,
  }, q.data?.facts ?? {}), [document, locale, locales, options, q.data])

  if (!relevant) {
    return h(EmptyState, { icon: icons.Info, title: `Not used for ${row?.title ?? typeDef.title ?? typeDef.name}`,
      action: can('admin') && row && !row.locked ? h(Button, { variant: 'outline', size: 'sm', asChild: true }, h(Link, { to: to('settings', 'plugin-settings', NAME, 'content') }, 'Open Content types')) : undefined },
    `AI readiness shows on the types that get SEO. ${REASONS[row?.reason] ?? 'This type does not get it'}.`)
  }
  const failing = live.checks.filter((c) => c.status === 'fail' || c.status === 'warn')
  const passing = live.checks.filter((c) => c.status === 'pass' || c.status === 'skip')
  return h('div', { className: 'space-y-5' },
    h('div', { className: 'flex items-center gap-3' },
      h(ScoreRing, { score: live.score, ready: live.ready }),
      h('div', { className: 'min-w-0' },
        h('div', { className: 'text-sm font-medium' }, live.ready ? 'Ready to be cited' : failing.length ? `${failing.length} thing${failing.length === 1 ? '' : 's'} to improve` : 'Almost there'),
        h('div', { className: 'text-xs text-muted-foreground' }, `${locale.toUpperCase()} · updates as you type`))),
    q.isLoading ? h(Skeleton, { className: 'h-4 w-40' }) : null,
    q.error ? h('p', { className: 'text-xs text-muted-foreground' }, 'Server checks (URL, author, robots) are unavailable for unsaved documents.') : null,
    failing.length ? h('section', { 'aria-label': 'To improve' },
      h('h3', { className: 'text-xs font-medium tracking-wide text-muted-foreground uppercase' }, 'To improve'),
      h('ul', { className: 'divide-y' }, failing.map((c, i) => h(CheckRow, { key: `${c.id}-${i}`, check: c })))) : null,
    live.suggestedPatch ? h('div', { className: 'space-y-1.5 rounded-lg border bg-muted/30 p-3' },
      h('div', { className: 'flex items-center gap-1.5 text-xs font-medium' }, h(icons.Sparkles, { className: 'size-3.5' }), 'Summary draft from the opening text'),
      h('p', { className: 'text-xs leading-relaxed' }, Object.values(live.suggestedPatch.set)[0]),
      h(CopyButton, { text: String(Object.values(live.suggestedPatch.set)[0]), label: 'Copy draft', size: 'xs' })) : null,
    passing.length ? h('section', { 'aria-label': 'Passed' },
      h('h3', { className: 'text-xs font-medium tracking-wide text-muted-foreground uppercase' }, 'Passed'),
      h('ul', { className: 'divide-y' }, passing.map((c, i) => h(CheckRow, { key: `${c.id}-${i}`, check: c })))) : null,
    q.data?.facts?.markdownUrl ? h('div', { className: 'flex flex-wrap items-center gap-2 text-xs' },
      h(Badge, { variant: 'outline', className: 'font-normal' }, 'Markdown'),
      h('a', { href: q.data.facts.markdownUrl, target: '_blank', rel: 'noreferrer', className: 'min-w-0 truncate underline underline-offset-2' }, q.data.facts.markdownUrl)) : null)
}

// ------------------------------------------------------------------------------------------------ tool page

function useGeo(path, query = {}, extra = {}) {
  const { project } = useProject()
  const geo = usePluginApi(NAME)
  return useQuery({ queryKey: ['plugin', NAME, project.id, path, query], queryFn: () => geo.get(path, { query }), retry: false, ...extra })
}

function Loading() {
  return h('div', { className: 'space-y-3' }, h(Skeleton, { className: 'h-6 w-48' }), h(Skeleton, { className: 'h-40 w-full rounded-xl' }))
}

function CrawlersTab({ robots }) {
  const { project, pid } = useProject()
  const settings = useQuery({ queryKey: ['project', pid, 'geo-firewall'], queryFn: () => api(`/v1/projects/${encodeURIComponent(pid)}`), retry: false, staleTime: 60_000 })
  const fw = settings.data?.project?.settings?.firewall ?? settings.data?.settings?.firewall ?? null
  const conflicts = fw ? firewallConflicts(robots.policy, fw, robots.groups) : []
  const card = (label, category, verdict, note) => h('div', { key: category, className: 'flex min-w-0 flex-col gap-2 rounded-lg border p-4' },
    h('div', { className: 'flex items-start justify-between gap-2' },
      h('div', { className: 'text-sm font-medium' }, label),
      h(Badge, { variant: 'outline', className: cn('shrink-0 font-normal', verdict === 'allow' ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400' : 'border-amber-500/40 text-amber-700 dark:text-amber-400') }, verdict === 'allow' ? 'Allowed' : 'Disallowed')),
    h('p', { className: 'text-xs text-muted-foreground' }, note),
    h('p', { className: 'mt-auto truncate font-mono text-[11px] text-muted-foreground', title: tokensOf(robots, category).join(', ') }, `${tokensOf(robots, category).slice(0, 3).join(', ')}, …`))
  const presets = firewallPresets(robots.policy)
  return h('div', { className: 'space-y-6' },
    conflicts.map((c) => h(Alert, { key: c.code, variant: c.level === 'warning' ? 'destructive' : undefined }, h(icons.AlertTriangle, null), h(AlertTitle, null, c.level === 'warning' ? 'Firewall conflict' : 'Note'), h(AlertDescription, null, `${c.message} ${c.hint ?? ''}`))),
    // 1. What the policy says, per kind of AI crawler.
    h(Card, null,
      h(CardHeader, null, h(CardTitle, null, 'Policy'), h(CardDescription, null, `Which AI crawlers may visit the website. Change it under Settings › Modules & plugins › SEO › Configure › AI crawlers (project "${project.name}").`)),
      h(CardContent, { className: 'grid gap-3 sm:grid-cols-3' },
        card('Training crawlers', 'training', robots.policy.training, 'Keeps content out of future models. No effect on AI search.'),
        card('Search and citation crawlers', 'search', robots.policy.search, 'Blocking removes the site from AI answers and citations.'),
        card('Assistant fetches', 'user', 'allow', 'A person asked an assistant about a page. Always allowed.'))),
    // 2. How the website asks crawlers to follow it.
    h(Card, null,
      h(CardHeader, null, h(CardTitle, null, 'robots.txt'), h(CardDescription, null, 'Merge these rules into the website\'s robots.txt. Well-behaved crawlers follow them; robots.txt only asks.')),
      h(CardContent, null, h(CodeBlock, { code: robots.robotsTxt, tall: true, label: 'robots.txt rules' }))),
    // 3. How the server enforces it.
    h(Card, null,
      h(CardHeader, null, h(CardTitle, null, 'Firewall'), h(CardDescription, null, 'The firewall enforces what robots.txt asks. Turn on these presets in Settings › Firewall.')),
      h(CardContent, { className: 'space-y-4 text-sm' },
        presets.length
          ? h('div', { className: 'flex flex-wrap gap-1.5' }, presets.map((p) => h(Badge, { key: p, variant: 'outline', className: 'font-mono font-normal' }, p)))
          : h('p', { className: 'text-muted-foreground' }, 'Nothing to block: your policy allows every AI crawler. Leave the "ai-search" preset off so the site stays citable.'),
        h('details', { className: 'group rounded-lg border' },
          h('summary', { className: 'flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden' },
            h(icons.ChevronRight, { className: 'size-4 transition-transform group-open:rotate-90' }), 'Optional: firewall rules that count the allowed AI crawlers'),
          h('div', { className: 'border-t p-3' }, h(CodeBlock, { code: JSON.stringify(firewallRules(robots.policy), null, 2), label: 'Firewall rules (JSON)' }))))))
}

function HitsTab() {
  const q = useGeo('/hits', { days: 30 })
  if (q.isLoading) return h(Loading)
  if (q.error) return h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
  const r = q.data
  if (r.tracking === 'off') return h(EmptyState, { icon: icons.Eye, title: 'Hit counting is off', variant: 'card' }, 'Turn on "Count AI crawler hits" under Settings › Modules & plugins › SEO › Configure › AI crawlers.')
  if (!r.total) return h(EmptyState, { icon: icons.Eye, title: 'No AI crawler visits counted yet', variant: 'card' }, 'Visits are counted when the website serves llms.txt and Markdown through the SEO helper (separe/next/seo), or reports page hits with seo.reportHit().')
  const tile = (label, n) => h('div', { key: label, className: 'space-y-1 rounded-xl border bg-card p-4' }, h('div', { className: 'text-xs text-muted-foreground' }, label), h('div', { className: 'text-2xl font-semibold tabular-nums' }, n.toLocaleString()))
  return h('div', { className: 'space-y-6' },
    h('div', { className: 'grid grid-cols-2 gap-3 sm:grid-cols-4' }, tile('All AI bots', r.total), tile('Search', r.byGroup.search), tile('Training', r.byGroup.training), tile('Assistants', r.byGroup.user)),
    h('div', { className: 'overflow-x-auto rounded-xl border' },
      h(Table, null,
        h(TableHeader, null, h(TableRow, null, h(TableHead, null, 'Bot'), h(TableHead, { className: 'hidden sm:table-cell' }, 'Kind'), h(TableHead, { className: 'text-right' }, 'llms.txt'), h(TableHead, { className: 'text-right' }, 'Markdown'), h(TableHead, { className: 'hidden text-right sm:table-cell' }, 'Pages'), h(TableHead, { className: 'text-right' }, 'Total'))),
        h(TableBody, null, r.bots.map((b) => h(TableRow, { key: b.token },
          h(TableCell, null, h('div', { className: 'font-medium' }, b.token), h('div', { className: 'text-xs text-muted-foreground' }, b.vendor)),
          h(TableCell, { className: 'hidden sm:table-cell' }, h(Badge, { variant: 'outline', className: 'font-normal' }, b.categoryTitle ?? b.category)),
          h(TableCell, { className: 'text-right tabular-nums' }, b.llms), h(TableCell, { className: 'text-right tabular-nums' }, b.md),
          h(TableCell, { className: 'hidden text-right tabular-nums sm:table-cell' }, b.html), h(TableCell, { className: 'text-right font-medium tabular-nums' }, b.total)))))),
    h('p', { className: 'text-xs text-muted-foreground' }, `Last ${r.days} days. Crawlers visit the website, not the CMS, so these come from what the website forwards.`))
}

function PagesTab() {
  const { to } = useProject()
  const q = useGeo('/ai/audit', { limit: 100 })
  if (q.isLoading) return h(Loading)
  if (q.error) return h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
  const r = q.data
  if (!r.documents.length) return h(EmptyState, { icon: icons.Gauge, title: 'No published pages with a URL', variant: 'card' }, 'Publish documents of a type that has a permalink.')
  return h('div', { className: 'space-y-3' },
    h('p', { className: 'text-sm text-muted-foreground' }, `${r.ready} of ${r.audited} page(s) ready to be cited · average ${r.averageScore}/100`),
    h('div', { className: 'overflow-x-auto rounded-xl border' },
      h(Table, null,
        h(TableHeader, null, h(TableRow, null, h(TableHead, { className: 'w-14' }, 'Score'), h(TableHead, null, 'Page'), h(TableHead, { className: 'hidden md:table-cell' }, 'To improve'))),
        h(TableBody, null, r.documents.map((d) => h(TableRow, { key: d.id },
          h(TableCell, null, h(ScoreRing, { score: d.score, ready: d.ready, size: 'sm' })),
          h(TableCell, { className: 'max-w-0 sm:max-w-none' },
            h(Link, { className: 'block truncate font-medium hover:underline', to: to('content', d.type, d.id) }, d.title),
            h('div', { className: 'truncate text-xs text-muted-foreground' }, d.url)),
          h(TableCell, { className: 'hidden md:table-cell' }, h('div', { className: 'flex flex-wrap gap-1' }, d.issues.length ? d.issues.map((i) => h(Badge, { key: i, variant: 'outline', className: 'font-normal' }, i)) : h('span', { className: 'text-xs text-muted-foreground' }, 'Nothing')))))))))
}

const TABS = [
  { value: 'llms', label: 'llms.txt' }, { value: 'full', label: 'llms-full.txt' }, { value: 'serve', label: 'Serve on your site' },
  { value: 'crawlers', label: 'Crawlers' }, { value: 'pages', label: 'Pages' }, { value: 'hits', label: 'Hits' },
]
const tabFromHash = () => {
  const v = typeof location !== 'undefined' ? location.hash.replace(/^#/, '') : ''
  return TABS.some((t) => t.value === v) ? v : 'llms'
}

function GeoTool() {
  const { to } = useProject()
  const [tab, setTab] = useState(tabFromHash)
  useEffect(() => {
    const on = () => setTab(tabFromHash())
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  const choose = (v) => { setTab(v); history.replaceState(history.state, '', `#${v}`) }
  const ed = useLlmsEditor({ full: tab === 'full' })
  const preview = useGeo('/llms-preview', {}, { enabled: tab === 'crawlers' })
  return h('div', { className: 'mx-auto w-full max-w-[110rem] space-y-6 px-4 py-6 sm:px-6 sm:py-8' },
    h(PageHeader, {
      title: 'AI visibility', icon: icons.Sparkles,
      description: 'How AI answer engines see the website: its llms.txt and Markdown pages, which AI crawlers may visit, and which pages are ready to be cited.',
      actions: h(Button, { variant: 'outline', size: 'sm', asChild: true }, h(Link, { to: to('settings', 'plugin-settings', NAME, 'crawlers'), 'data-testid': 'tool-settings' }, h(icons.Settings, { className: 'size-4', 'aria-hidden': true }), 'Settings')),
    }),
    h(Tabs, { value: tab, onValueChange: choose },
      h('div', { className: 'overflow-x-auto' }, h(TabsList, null, TABS.map((t) => h(TabsTrigger, { key: t.value, value: t.value }, t.label)))),
      h(TabsContent, { value: 'llms', className: 'pt-4' }, h(LlmsTab, { ed })),
      h(TabsContent, { value: 'full', className: 'pt-4' }, h(FullTab, { ed })),
      h(TabsContent, { value: 'serve', className: 'pt-4' }, h(ServeTab, { ed })),
      h(TabsContent, { value: 'crawlers', className: 'pt-4' }, preview.isLoading ? h(Loading) : preview.error ? h(ErrorState, { error: preview.error, onRetry: () => preview.refetch() }) : preview.data ? h(CrawlersTab, { robots: preview.data.robots }) : null),
      h(TabsContent, { value: 'pages', className: 'pt-4' }, h(PagesTab)),
      h(TabsContent, { value: 'hits', className: 'pt-4' }, h(HitsTab))))
}

/** What the part adds to the SEO plugin's Studio module (../index.js). */
export const aiPart = {
  documentPanels: [{ part: 'ai', name: 'ai-readiness', title: 'AI readiness', icon: icons.Sparkles, component: ReadinessPanel }],
  // A tab of the SEO page (its own sidebar entry in Insights while the search part is off).
  tools: [{ part: 'ai', name: 'ai', title: 'AI visibility', icon: 'Sparkles', section: 'insights', parent: 'seo/seo', component: GeoTool }],
  // TES-518: AI visibility on the project dashboard (the data comes from server/widgets.js).
  dashboardWidgets: [{ part: 'ai', name: 'ai-visibility', scope: 'project', icon: 'Sparkles', link: { tool: 'ai' }, component: AiVisibilityWidget }],
}
