// Built-in documentation: API types, queries and the mapping between docs paths and Studio URLs.
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { dateOnly } from './time'

export interface DocPageRef { path: string; title: string; summary: string; group?: string }
export interface DocSection { id: string; title: string; pages: DocPageRef[] }
export interface DocHeading { depth: number; text: string; anchor: string }
/** `updated`: the page's last content change (YYYY-MM-DD, from its front matter); null for the top-level project files. */
/** `redirectedFrom`: the path asked for, when the page moved (docs/redirects.json); `path` is where it is now. */
export interface DocPage { path: string; title: string; markdown: string; headings: DocHeading[]; updated: string | null; version: string; redirectedFrom?: string }

/** "2026-11-12" → "Nov 12, 2026" / "12 Nov 2026" in the Studio's format (a calendar day, so no time zone shifts it). */
export const formatDocDate = (day: string): string => dateOnly(day)
export interface DocHit { path: string; title: string; heading: string; anchor: string; snippet: string; score: number }

export const useDocsIndex = () => useQuery({ queryKey: ['docs', 'index'], queryFn: () => api<{ version: string; sections: DocSection[] }>('/v1/docs'), staleTime: 60_000 })
export const useDocPage = (path: string) => useQuery({ queryKey: ['docs', 'page', path], queryFn: () => api<DocPage>(`/v1/docs/page?path=${encodeURIComponent(path)}`), staleTime: 60_000 })
export const useDocSearch = (q: string) => useQuery({
  queryKey: ['docs', 'search', q], enabled: q.trim().length > 1, staleTime: 60_000,
  queryFn: () => api<{ results: DocHit[] }>(`/v1/docs/search?q=${encodeURIComponent(q)}`).then((r) => r.results),
})

/** A docs reference from the server ("docs/self-hosting/email.md#dns") as its page in Help ("/help/self-hosting/email#dns"). */
export function helpHref(ref: string): string {
  const [file, anchor] = ref.replace(/^docs\//, '').split('#')
  return `/help/${docSlug(file)}${anchor ? `#${anchor}` : ''}`
}

/** "guides/studio.md" → "guides/studio"; "../CHANGELOG.md" → "project/changelog"; "README.md" → "". */
export function docSlug(path: string): string {
  if (path === 'README.md') return ''
  if (path.startsWith('../')) return `project/${path.slice(3, -3).toLowerCase()}`
  return path.replace(/\.md$/, '')
}
const TOP = ['README', 'CHANGELOG', 'CONTRIBUTING', 'SECURITY', 'TODO', 'AGENTS']
/** Inverse of docSlug. */
export function docPathOf(slug: string): string {
  const s = slug.replace(/^\/+|\/+$/g, '')
  if (!s) return 'README.md'
  if (s.startsWith('project/')) {
    const name = TOP.find((t) => t.toLowerCase() === s.slice(8).toLowerCase())
    return name ? `../${name}.md` : `${s}.md`
  }
  return `${s}.md`
}

/** Resolves a link written inside `fromPath` ("../reference/cli.md#serve") to a docs path + anchor, or null when it leaves the docs. */
export function resolveDocLink(fromPath: string, href: string): { path: string; anchor: string } | null {
  const [file, anchor = ''] = href.split('#')
  if (!file) return { path: fromPath, anchor }
  if (!/\.md$/i.test(file)) return null
  const base = fromPath.split('/').slice(0, -1)
  const parts = [...base]
  for (const seg of decodeURI(file).split('/')) {
    if (seg === '..') { if (parts.length) parts.pop(); else parts.push('..') }
    else if (seg && seg !== '.') parts.push(seg)
  }
  // Collapse "..", allowing a single leading ".." (top-level project files).
  const out: string[] = []
  for (const p of parts) { if (p === '..' && out.length && out[out.length - 1] !== '..') out.pop(); else out.push(p) }
  const path = out.join('/')
  // A top-level file linking back into docs/ ("docs/releases/0.54.0.md" in CHANGELOG.md) stays in the Help.
  if (path.startsWith('../docs/')) return { path: path.slice(8), anchor }
  if (path.startsWith('../')) return TOP.includes(path.slice(3, -3)) ? { path, anchor } : null
  if (path.startsWith('..')) return null
  return { path, anchor }
}

/** A repo path (for links that point at source files, examples or plugins outside docs/). */
export function repoPathOf(fromPath: string, href: string): string {
  const parts = ['docs', ...fromPath.split('/').slice(0, -1)]
  for (const seg of href.split('#')[0].split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return decodeURIComponent(parts.join('/'))
}

/** Which guide explains each Studio tool (contextual help from the top bar). */
export const TOOL_HELP: Record<string, string> = {
  dashboard: 'guides/dashboards.md',
  content: 'guides/studio/lists-and-views.md', // TES-721: Content, its lists and views
  media: 'guides/images-and-media.md',
  schema: 'guides/content-modeling.md',
  settings: 'guides/studio/settings.md', // TES-721
  translations: 'guides/localization.md',
  discussions: 'guides/discussions.md', // TES-585
  query: 'guides/querying.md', // WS-A: query playground
  submissions: 'guides/forms/submissions.md', // TES-721
  plugins: 'extending/plugins.md',
  releases: 'guides/releases.md', // TES-010
  calendar: 'guides/calendar.md', // TES-501
  notes: 'guides/notes.md', // TES-586
  knowledge: 'guides/knowledge.md', // TES-763
  presentation: 'guides/visual-editing.md', // TES-009
  automations: 'guides/automations.md', // TES-281
  analytics: 'self-hosting/analytics.md', // 0.32 (TES-362): was Settings › Traffic
  tasks: 'guides/ai-agents.md', // 0.17: one Tasks queue (agent drafts, approval requests, automation steps)
  inbox: 'guides/inbox.md', // TES-771: the one Inbox (Needs you, Updates, My work)
  activity: 'guides/activity.md', // 0.34 (TES-365): replaces the Agent activity feed
  email: 'self-hosting/email.md', // TES-517: Insights › Email log
  trash: 'guides/drafts-and-publishing/trash.md', // 0.40 (TES-387); TES-721: its own page
}

/** `notes`: the docs path of the release's detailed notes ("releases/0.54.0.md"), null when the section links none. */
export interface Release { version: string; date: string; anchor: string; highlights: string[]; total: number; notes: string | null }

/** One changelog bullet as a short line: its bold lead ("**Audio field:** …" → "Audio field"), else its text; "Breaking: …" for breaking changes. */
export function releaseHighlight(item: string): string {
  const plain = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s*\((TES-[^)]*)\)/g, '').replace(/[`*]/g, '').trim()
  // TES-820: a long entry ends at its first clause ("; ", then ": "), never mid-sentence with an ellipsis; one without
  // a clause boundary is shown whole.
  const clip = (s: string) => {
    if (s.length <= 140) return s
    for (const sep of ['; ', ': ']) { const i = s.indexOf(sep, 30); if (i > 0) return s.slice(0, i) }
    return s
  }
  const bold = /^\*\*(.+?)\*\*:?\s*/.exec(item)
  if (bold && /^breaking:?$/i.test(bold[1].trim())) return `Breaking: ${clip(plain(item.slice(bold[0].length)).replace(/\s*\(migration\)\.?$/, '').replace(/\.$/, ''))}`
  return clip(plain(bold ? bold[1] : item).replace(/[:.]$/, ''))
}

/**
 * The latest released section of CHANGELOG.md ("## [x.y.z] - date"): each top-level entry as a highlight (the plugin
 * list left out) and the link to its detailed notes.
 */
export function latestRelease(markdown: string): Release | null {
  const m = /^## \[(\d+\.\d+\.\d+[^\]]*)\](?:\s*-\s*(\S+))?\s*$/m.exec(markdown)
  if (!m) return null
  const rest = markdown.slice(m.index + m[0].length)
  const body = rest.slice(0, rest.search(/^## /m) === -1 ? undefined : rest.search(/^## /m))
  const entries = body.split(/^### /m).filter((part) => !/^Plugins\b/.test(part)).join('\n')
  const highlights = [...entries.matchAll(/^- (.+)$/gm)].map((x) => releaseHighlight(x[1]))
  const notes = /\]\((?:\.\.\/)?docs\/(releases\/[^)#\s]+\.md)\)/.exec(body)?.[1] ?? null
  const heading = m[0].replace(/^## /, '')
  const anchor = heading.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-')
  return { version: m[1], date: m[2] ?? '', anchor, highlights, total: highlights.length, notes }
}
