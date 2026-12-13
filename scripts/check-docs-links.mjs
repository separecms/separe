#!/usr/bin/env node
// Checks relative Markdown links and #anchors in README.md, CONTRIBUTING.md, SECURITY.md, AGENTS.md, CHANGELOG.md,
// docs/**, internal/**, skills/**, plugins/*/CHANGELOG.md and examples/*/README.md.
// No dependencies. Usage: node scripts/check-docs-links.mjs [--verbose]
// Exit code 1 when a link points at a missing file or a missing heading anchor.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, dirname, resolve, relative, extname } from 'node:path'
import { markdownHeadings } from '../src/lib/markdown.ts'

const ROOT = resolve(import.meta.dirname, '..')
const verbose = process.argv.includes('--verbose')

// Pages that are announced but not written yet. While missing, links to them are reported as pending, not broken;
// once a page exists it is checked like any other (including anchors).
const PENDING = new Set([])

// Pages and headings removed on purpose (2026-11-23: file mode; 2026-11-26: upgrade notes in the guides; 2026-11-27:
// the Discussion tab and the comments section, TES-623; the forms Inbox is Submissions, TES-653; arranging dashboards,
// TES-640; the commands migrate and import, TES-654). The release notes and the changelog are history and are never
// edited, so their links to these stay; anywhere else such a link is broken.
const REMOVED = new Set(['docs/roadmap.md', 'docs/self-hosting/file-mode.md', 'docs/reference/configuration.md#file-mode-separeconfigjson', 'docs/guides/seo-insights.md#moving-from-1x',
  'docs/guides/comments.md#discussion-tab', 'docs/guides/comments.md#discussion-under-the-content',
  'docs/reference/http-api.md#forms-and-the-inbox', 'docs/guides/automations.md#triage-an-inbox-item',
  'docs/guides/dashboards.md#arrange-your-dashboard', 'docs/reference/cli.md#migrate', 'docs/reference/cli.md#import',
  // TES-818: commands folded into others (separe agents, instance, database, api, firewall in cli/server.md)
  'docs/reference/cli.md#mcp-configure', 'docs/reference/cli.md#sign-in', 'docs/reference/cli.md#search',
  'docs/reference/cli/content.md#preview-links', 'docs/reference/cli/content.md#firewall'])
// Pages split into a folder of pages, one per area (2026-11-28, TES-632: the HTTP API and MCP tools references;
// 2026-12-04, TES-721: the long guides and the error codes). The release notes and the changelog keep their links to the
// old anchors of the index page; such a link holds when the anchor is on one of the pages of the folder
// (docs/reference/http-api/*.md). Anywhere else it must name that page.
const SPLIT = new Set(['docs/reference/http-api.md', 'docs/reference/mcp-tools.md', 'docs/guides/images-and-media.md',
  'docs/guides/studio.md', 'docs/guides/notion-style-pages.md', 'docs/reference/http-api/error-codes.md',
  'docs/guides/seo.md', 'docs/extending/plugins.md', 'docs/guides/forms.md',
  'docs/guides/drafts-and-publishing.md', 'docs/guides/content-modeling.md',
  'docs/guides/access-control.md', 'docs/getting-started/demo.md',
  'docs/reference/cli.md', 'docs/reference/schema.md',
  'docs/reference/plugin-api.md', 'docs/reference/sdk.md', 'docs/guides/automations.md',
  'docs/guides/ai.md'])
// Pages that moved to another folder, and sections that moved to another page (docs/redirects.json, TES-721:
// { "<old path>": "<new path>", "<old path>#<anchor>": "<new path>#<anchor>" } relative to docs/). The release notes and
// the changelog keep their links to the old place; such a link is checked against the new one. Anywhere else it must
// name the new place.
const REDIRECTS = existsSync(join(ROOT, 'docs/redirects.json')) ? JSON.parse(readFileSync(join(ROOT, 'docs/redirects.json'), 'utf8')) : {}
const isHistory = (file) => file === 'CHANGELOG.md' || file.startsWith(join('docs', 'releases')) || /^plugins\/[^/]+\/CHANGELOG\.md$/.test(file)

function markdownFiles() {
  const out = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md', 'CHANGELOG.md', 'LICENSING.md', 'TRADEMARKS.md', 'CLA.md'].filter((f) => existsSync(join(ROOT, f)))
  const walk = (dir) => {
    for (const name of readdirSync(join(ROOT, dir))) {
      const rel = join(dir, name)
      if (statSync(join(ROOT, rel)).isDirectory()) walk(rel)
      else if (name.endsWith('.md')) out.push(rel)
    }
  }
  walk('docs')
  if (existsSync(join(ROOT, 'internal'))) walk('internal') // the maintainers' private notes: absent in a public checkout
  walk('skills')
  // TES-323: skills that plugins ship (plugins/<name>/skills/<skill>/SKILL.md) link into docs/ too.
  for (const p of readdirSync(join(ROOT, 'plugins'))) if (existsSync(join(ROOT, 'plugins', p, 'skills'))) walk(join('plugins', p, 'skills'))
  // TES-479: the changelogs that scripts/release.mjs writes (it checks the new sections too).
  for (const p of readdirSync(join(ROOT, 'plugins'))) if (existsSync(join(ROOT, 'plugins', p, 'CHANGELOG.md'))) out.push(join('plugins', p, 'CHANGELOG.md'))
  for (const ex of readdirSync(join(ROOT, 'examples'))) if (existsSync(join(ROOT, 'examples', ex, 'README.md'))) out.push(join('examples', ex, 'README.md'))
  return out
}

/** Remove fenced code blocks (``` and ~~~) so their content is not parsed as links or headings. */
function stripFences(text) {
  const lines = text.split('\n')
  let fence = null
  return lines.map((line) => {
    const m = /^\s*(`{3,}|~{3,})/.exec(line)
    if (m) {
      if (!fence) { fence = m[1][0]; return '' }
      if (m[1][0] === fence) { fence = null; return '' }
    }
    return fence ? '' : line
  }).join('\n')
}

const anchorCache = new Map()
function anchorsOf(file) {
  if (anchorCache.has(file)) return anchorCache.get(file)
  const text = stripFences(readFileSync(join(ROOT, file), 'utf8'))
  const anchors = new Set(markdownHeadings(text).map((h) => h.anchor))
  for (const m of text.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) anchors.add(m[1])
  anchorCache.set(file, anchors)
  return anchors
}

function linksOf(text) {
  const body = stripFences(text).replace(/`[^`\n]*`/g, '')
  const links = []
  for (const m of body.matchAll(/!?\[(?:[^\]\[]|\[[^\]]*\])*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) links.push(m[1])
  for (const m of body.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm)) links.push(m[1])
  return links
}

/**
 * The anchors of the pages a split page became (its folder, docs/reference/http-api/ for http-api.md), and of the pages
 * of a page in that folder that was split in turn (docs/reference/http-api/error-codes/).
 */
function splitAnchors(file) {
  const dir = file.replace(/\.md$/, '')
  const out = new Set()
  if (existsSync(join(ROOT, dir))) for (const n of readdirSync(join(ROOT, dir))) {
    if (!n.endsWith('.md')) continue
    for (const a of anchorsOf(join(dir, n))) out.add(a)
    if (SPLIT.has(join(dir, n))) for (const a of splitAnchors(join(dir, n))) out.add(a)
  }
  return out
}

let broken = 0
let moved = 0
let pending = 0
let historic = 0
let checked = 0
for (const file of markdownFiles()) {
  // Merge conflict markers left in a page (two pages shipped with them in 0.121.0).
  const marker = stripFences(readFileSync(join(ROOT, file), 'utf8')).split('\n').findIndex((l) => /^(<{7} |>{7} )/.test(l))
  if (marker >= 0) { broken++; console.log(`✗ ${file}: a merge conflict marker is left in the page`) }
  for (const raw of linksOf(readFileSync(join(ROOT, file), 'utf8'))) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) continue // http:, https:, mailto: …
    checked++
    const [pathPart, anchor] = raw.split('#')
    let target = pathPart ? relative(ROOT, resolve(ROOT, dirname(file), decodeURIComponent(pathPart))) : file
    const movedTo = target.startsWith('docs/') && !existsSync(join(ROOT, target)) ? REDIRECTS[target.slice(5)] : undefined
    if (movedTo && isHistory(file)) {
      moved++
      if (verbose) console.log(`… ${file}: ${raw}  (history: the page moved to docs/${movedTo})`)
      target = join('docs', movedTo)
    }
    const report = (msg) => { broken++; console.log(`✗ ${file}: ${raw}  (${msg})`) }
    if (PENDING.has(target) && !existsSync(join(ROOT, target))) {
      pending++
      if (verbose) console.log(`… ${file}: ${raw}  (pending 0.2 page)`)
      continue
    }
    if (isHistory(file) && (REMOVED.has(target) || REMOVED.has(`${target}#${anchor}`))) {
      historic++
      if (verbose) console.log(`… ${file}: ${raw}  (history: a removed page)`)
      continue
    }
    if (target.startsWith('..')) { report('points outside the repository'); continue }
    if (!existsSync(join(ROOT, target))) { report('file not found'); continue }
    if (anchor) {
      if (statSync(join(ROOT, target)).isDirectory() || extname(target) !== '.md') { report('anchor on a non-Markdown target'); continue }
      const a = decodeURIComponent(anchor)
      if (anchorsOf(target).has(a)) continue
      const anchorMoved = isHistory(file) && target.startsWith('docs/') ? REDIRECTS[`${target.slice(5)}#${a}`] : undefined
      if (anchorMoved) {
        const [toPage, toAnchor] = anchorMoved.split('#')
        if (existsSync(join(ROOT, 'docs', toPage)) && anchorsOf(join('docs', toPage)).has(toAnchor)) {
          moved++
          if (verbose) console.log(`… ${file}: ${raw}  (history: the section moved to docs/${anchorMoved})`)
          continue
        }
      }
      if (isHistory(file) && SPLIT.has(target) && splitAnchors(target).has(a)) {
        moved++
        if (verbose) console.log(`… ${file}: ${raw}  (history: moved to a page of ${target.replace(/\.md$/, '/')})`)
        continue
      }
      report(`no heading #${anchor} in ${target}`)
    }
  }
}

console.log(`\nChecked ${checked} relative links: ${broken} broken, ${pending} to pending 0.2 pages, ${historic} in release notes to removed pages, ${moved} in release notes to a split or moved page.`)
process.exit(broken ? 1 : 0)
