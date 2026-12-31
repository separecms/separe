#!/usr/bin/env node
// TES-862: the user manual (docs/manual/, for the people who work in the Studio) keeps its shape and its links to the
// technical pages. Part of the "docs links" gate. Usage: node scripts/check-docs-manual.mjs
//
//   - a title, then a sentence; at most MAX_WORDS words
//   - the last line is "For developers and admins:" with at least one technical page
//   - each of those pages links back with a line "In the Studio: [task](…manual/…)"
//   - no code, API path, tool name or error code (a label of the Studio in bold may say API or MCP: **MCP servers**)
//   - a sentence that says which roles can do something names real roles
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { BUILTIN_ROLES } from '../src/identity/service.ts'

export const MAX_WORDS = 700
const LAST = 'For developers and admins: '
const BACK = 'In the Studio: '
const linksOf = (line) => [...line.matchAll(/\]\(([^)#\s]+)/g)].map((m) => m[1])

/** What is wrong with one page: `path` is relative to docs/, `read` returns a page of docs/ or null when it is missing. */
export function manualProblems(path, md, read) {
  const out = []
  const lines = md.replace(/^---\n[\s\S]*?\n---\n/, '').trim().split('\n')
  const body = lines.join('\n')
  if (!/^# \S/.test(lines[0]) || !/^[A-Z]/.test(lines[2] ?? '')) out.push('starts with the title as a task, then a sentence that says what the reader gets')

  const words = body.split(/\s+/).length
  if (words > MAX_WORDS) out.push(`has ${words} words, at most ${MAX_WORDS}: split it into two tasks`)

  const last = lines.at(-1)
  const technical = last.startsWith(LAST) ? linksOf(last).map((l) => posix.join(posix.dirname(path), l)).filter((l) => !l.startsWith('manual/')) : []
  if (!technical.length) out.push(`ends with the line "${LAST}" and a link to at least one technical page`)
  for (const page of technical) {
    const back = read(page)?.split('\n').filter((l) => l.startsWith(BACK)).flatMap(linksOf).map((l) => posix.join(posix.dirname(page), l))
    if (!back) out.push(`links docs/${page}, which does not exist`)
    else if (!back.includes(path)) out.push(`docs/${page} does not link back: add "${BACK}[${lines[0].slice(2)}](${posix.relative(posix.dirname(page), path)})." under its first paragraph`)
  }

  const prose = body.replace(/\]\([^)]*\)/g, ']') // file names in links are not text
  if (/`|^( {4}|\t)\S/m.test(prose)) out.push('has code: write the words of the Studio in bold')
  const technicalWord = /\b\w+_\w+\b|\/v1\/|\/p\/|\b(?:GET|POST|PUT|PATCH|DELETE) \/|\b(?:MCP|JSON|GROQ|API)\b/.exec(prose.replace(/\*\*[^*\n]*\b(?:API|MCP)\b[^*\n]*\*\*/g, (label) => label.replace(/\b(?:API|MCP)\b/g, '')))
  if (technicalWord) out.push(`has the technical word "${technicalWord[0]}": it belongs on a technical page`)

  // "Only admins and owners can …", "Everybody except viewers can …", "Editors, developers and owners can publish."
  for (const [, who] of prose.matchAll(/^(?:Only |Everybody except )?([A-Za-z]+(?:, [a-z]+)* and [a-z]+|(?<=^(?:Only |Everybody except ))[a-z]+) can /gm)) {
    for (const role of who.split(/, | and /)) if (!BUILTIN_ROLES.includes(role.toLowerCase().replace(/s$/, ''))) out.push(`names the role "${role}", which does not exist (${BUILTIN_ROLES.join(', ')})`)
  }
  return out
}

if (import.meta.main) {
  const DOCS = resolve(import.meta.dirname, '../docs')
  const read = (page) => (existsSync(join(DOCS, page)) ? readFileSync(join(DOCS, page), 'utf8') : null)
  const pages = readdirSync(join(DOCS, 'manual')).filter((f) => f.endsWith('.md')).sort().map((f) => `manual/${f}`)
  let problems = 0
  for (const page of pages) for (const p of manualProblems(page, read(page), read)) { problems++; console.log(`✗ docs/${page} ${p}`) }
  console.log(`\nChecked ${pages.length} pages of the user manual: ${problems} problem${problems === 1 ? '' : 's'}.`)
  process.exit(problems ? 1 : 0)
}
