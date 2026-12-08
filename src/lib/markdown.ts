// Markdown heading anchors, shared by the Help API (src/server/routes/docs.ts) and scripts/check-docs-links.mjs.
// No imports, so scripts can load it directly.

/** GitHub's heading slug (rehype-slug rules): rendered text, lowercased, punctuation removed, spaces → hyphens. */
export function headingSlug(heading: string): string {
  const text = heading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/`/g, '')
    .replace(/\*\*|__/g, '')
    .replace(/(^|\s)[*_]|[*_](\s|$)/g, '$1$2')
    .trim()
    .toLowerCase()
  return text.replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-')
}

/** ATX headings of Markdown whose code fences are already blanked, with GitHub anchors (duplicates get -1, -2 …). */
export function markdownHeadings(md: string): { depth: number; text: string; anchor: string }[] {
  const out: { depth: number; text: string; anchor: string }[] = []
  const counts = new Map<string, number>()
  for (const m of md.matchAll(/^(#{1,6})\s+(.+?)\s*#*\s*$/gm)) {
    const base = headingSlug(m[2])
    const n = counts.get(base) ?? 0
    counts.set(base, n + 1)
    out.push({ depth: m[1].length, text: m[2], anchor: n ? `${base}-${n}` : base })
  }
  return out
}

// ------------------------------------------------------------------ docs front matter
// Every page under docs/ starts with YAML front matter holding one field, the date of its last content change:
//   ---
//   updated: 2026-11-12
//   ---
// scripts/docs-updated.mjs sets it from git; the Help API, read_docs and /llms.txt read it with docFrontMatter.

const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

/** Splits the front matter off a docs page: `updated` (YYYY-MM-DD, null when missing) and the Markdown after it. */
export function docFrontMatter(md: string): { updated: string | null; body: string } {
  const m = FRONT_MATTER.exec(md)
  if (!m) return { updated: null, body: md }
  const u = /^updated:[ \t]*["']?(\d{4}-\d{2}-\d{2})["']?[ \t]*$/m.exec(m[1])
  return { updated: u ? u[1] : null, body: md.slice(m[0].length).replace(/^\r?\n/, '') }
}

/** The page with its front matter set to `updated: <date>` (replacing any front matter it had). */
export function withDocUpdated(md: string, date: string): string {
  return `---\nupdated: ${date}\n---\n\n${docFrontMatter(md).body}`
}
