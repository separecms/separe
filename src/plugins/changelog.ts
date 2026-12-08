// TES-419: a plugin's CHANGELOG.md (Keep a Changelog) as entries, newest first, for Server admin › Modules & plugins › <plugin>,
// GET /v1/plugins/:name/changelog and the MCP tool get_plugin. scripts/release.mjs writes these files from the plugin's
// changes/*.md fragments at each Separe release (CONTRIBUTING.md#plugin-changelogs).

export interface ChangelogEntry {
  /** "1.2.0", or "Unreleased" for entries written by hand above the newest version. */
  version: string
  /** YYYY-MM-DD, or null. */
  date: string | null
  /** The entry's Markdown (### Added, ### Fixed, …) without its "## [version]" heading. */
  markdown: string
}

export interface PluginChangelog {
  /** The newest released version in the file, or null. */
  latest: string | null
  /** The text between the title and the first version, as Markdown (empty when none). */
  intro: string
  entries: ChangelogEntry[]
}

const HEADING = /^## \[([^\]]+)\](?:\s*[-–]\s*(\d{4}-\d{2}-\d{2}))?[^\n]*$/gm

/** Parse a Keep a Changelog file; an empty [Unreleased] section is left out. */
export function parseChangelog(text: string): PluginChangelog {
  const md = text.replace(/^﻿/, '').replace(/\r\n/g, '\n')
  const heads = [...md.matchAll(HEADING)]
  const intro = (heads.length ? md.slice(0, heads[0].index) : md).replace(/^#\s[^\n]*\n+/, '').trim()
  const entries: ChangelogEntry[] = []
  heads.forEach((h, i) => {
    const start = h.index! + h[0].length
    const body = md.slice(start, i + 1 < heads.length ? heads[i + 1].index : md.length).trim()
    const unreleased = h[1].trim().toLowerCase() === 'unreleased'
    if (unreleased && !body) return
    entries.push({ version: unreleased ? 'Unreleased' : h[1].trim(), date: h[2] ?? null, markdown: body })
  })
  return { latest: entries.find((e) => e.version !== 'Unreleased')?.version ?? null, intro, entries }
}
