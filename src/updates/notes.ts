// TES-355: release notes for the update check and `separe-server upgrade`. They come in two shapes, both Keep a
// Changelog: CHANGELOG.md (every version under `## [x.y.z] - date`, shipped in the @separecms/server package) and a GitHub
// release body (one version's `### Added` … sections, from `scripts/release.mjs --notes`). The parser is forgiving: any
// text it does not understand is ignored, and a release without notes is simply "no notes", never an error.
import { compareVersions, normalizeVersion } from '../lib/semver.ts'

export type NotesSections = Record<string, string[]>
export interface ReleaseNotes { version: string; date?: string; sections: NotesSections }
export interface NotesSummary {
  /** Up to five one-line highlights: Breaking first (`Breaking: …`), then Security (`Security: …`), Added, Changed, Removed, Fixed. */
  highlights: string[]
  /** Entries under **Security**. */
  security: number
  /** Entries under **Changed** and **Removed**. */
  changed: number
  removed: number
  /** TES-775: the entries under **Breaking** (one short line each): the changes that need something from you. */
  breaking: string[]
  /** The entries under **Security** (one short line each): what the release fixes. */
  fixes: string[]
}

const ORDER = ['Breaking', 'Security', 'Added', 'Changed', 'Removed', 'Fixed']
const MAX_BULLETS = 400

/** One version's notes: `### Section` headings with `- ` bullets (continuation lines are joined). */
export function parseNotesBody(body: string): NotesSections {
  const out: NotesSections = {}
  let section = 'Notes'
  let current: string[] | null = null
  let count = 0
  for (const raw of String(body ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const heading = /^#{2,4}\s+(.+?)\s*#*\s*$/.exec(raw)
    if (heading) { section = heading[1].replace(/[*_`]/g, '').trim(); current = null; continue }
    const bullet = /^[-*+]\s+(.*)$/.exec(raw)
    if (bullet) {
      if (++count > MAX_BULLETS) break
      current = out[section] ??= []
      current.push(bullet[1].trim())
      continue
    }
    if (current && /^\s+\S/.test(raw)) { // a continuation or a nested bullet: part of the entry above
      current[current.length - 1] += ' ' + raw.trim().replace(/^[-*+]\s+/, '')
      continue
    }
    if (!raw.trim()) current = null
  }
  return out
}

/** Every version section of a CHANGELOG.md (`## [0.31.0] - 2026-11-20`; `[Unreleased]` is skipped). */
export function parseChangelog(md: string): ReleaseNotes[] {
  const out: ReleaseNotes[] = []
  const text = String(md ?? '').replace(/\r\n?/g, '\n')
  const re = /^## \[?v?([0-9][^\]\s]*)\]?(?:\s*[-–]\s*(\d{4}-\d{2}-\d{2}))?.*$/gm
  const marks: { version: string; date?: string; start: number; end: number }[] = []
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const version = normalizeVersion(m[1])
    if (version) marks.push({ version, date: m[2], start: m.index, end: m.index + m[0].length })
  }
  const headings = [...text.matchAll(/^## /gm)].map((m) => m.index!)
  for (const mark of marks) {
    const next = headings.find((i) => i > mark.start) ?? text.length
    out.push({ version: mark.version, ...(mark.date ? { date: mark.date } : {}), sections: parseNotesBody(text.slice(mark.end, next)) })
  }
  return out
}

/** The entry as one short line: its bold lead (`**Title.** …` → `Title`), else its first sentence, links as text. */
export function entryTitle(entry: string): string {
  // Changelogs of releases up to 0.96 led some entries with "**Breaking:**" and ended them with "(migration)": read past both.
  const text = entry.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim().replace(/^\*\*Breaking:?\*\*:?\s*/i, '').replace(/\s*\(migration\)(?=\.?$)/i, '')
  const bold = /^\*\*(.+?)\*\*:?\s*/.exec(text)
  // The first sentence ends outside `code` spans (`{ name, visibility? }` is not a sentence end).
  const line = plainEmphasis((bold ? bold[1] : /^((?:`[^`]*`|[^`])+?[.!?])(\s|$)/.exec(text)?.[1] ?? text).replace(/[.:]\s*$/, '').trim())
  const cut = line.length > 160 ? line.slice(0, 157).trimEnd() : line
  // A `code` span cut in half would show its opening backtick: drop it.
  const even = (cut.match(/`/g)?.length ?? 0) % 2 ? cut.replace(/`(?=[^`]*$)/, '') : cut
  return cut === line ? even : `${even}…`
}

/** TES-775: the highlights are plain text (the Studio and the CLI show `code` spans only): bold and italics lose their marks. */
function plainEmphasis(text: string): string {
  return text.split(/(`[^`]*`)/).map((part) => part.startsWith('`') && part.endsWith('`') && part.length > 1 ? part
    : part.replace(/\*\*|__/g, '').replace(/(^|[^\w*])[*_](?=\S)([^*_]*?\S)[*_](?!\w)/g, '$1$2')).join('')
}

/** The highlights and counts of one or more versions' sections. */
export function summarizeNotes(list: NotesSections[]): NotesSummary {
  const all = (name: string) => list.flatMap((s) => s[name] ?? [])
  const changed = all('Changed'), removed = all('Removed'), security = all('Security')
  const highlights: string[] = []
  for (const name of ORDER) {
    for (const e of all(name)) {
      if (highlights.length >= 5) break
      const t = entryTitle(e)
      if (t && !highlights.includes(t)) highlights.push(name === 'Security' || name === 'Breaking' ? `${name}: ${t}` : t)
    }
  }
  return { highlights, security: security.length, changed: changed.length, removed: removed.length, breaking: all('Breaking').map(entryTitle).filter(Boolean), fixes: security.map(entryTitle).filter(Boolean) }
}

/** The versions after `from` up to and including `to`, newest first. */
export function notesSpan(releases: ReleaseNotes[], from: string, to: string): ReleaseNotes[] {
  return releases.filter((r) => compareVersions(r.version, from) > 0 && compareVersions(r.version, to) <= 0).sort((a, b) => compareVersions(b.version, a.version))
}

/**
 * TES-775: the "## Upgrade notes" section of a release's detailed notes (docs/releases/<version>.md), as Markdown, or
 * null when the release has none. Shown before the Update button of Server admin › Updates.
 */
export function upgradeNotesOf(md: string): string | null {
  const text = String(md ?? '').replace(/\r\n?/g, '\n')
  const m = /^##\s+Upgrade notes\s*$/m.exec(text)
  if (!m) return null
  const rest = text.slice(m.index + m[0].length)
  const end = rest.search(/^##\s/m)
  const body = (end >= 0 ? rest.slice(0, end) : rest).trim()
  return body ? body.slice(0, 20_000) : null
}
