// TES-281 (WS-M): the generated automation reference is current, every validation code is documented, and the
// guide covers what agents and people need.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { automationReference, ISSUE_CODES } from '../src/automations/definition/reference.ts'
import { stepTypes, triggerTypes } from '../src/automations/definition/registry.ts'
import { docFrontMatter } from '../src/lib/markdown.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const ROOT = resolve(import.meta.dirname, '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

test('docs/reference/automations.md is generated from the registry and up to date', () => {
  assert.equal(docFrontMatter(read('docs/reference/automations.md')).body, automationReference(), 'run: node scripts/gen-automation-reference.mjs')
  const ref = read('docs/reference/automations.md')
  for (const s of stepTypes()) assert.ok(ref.includes(`#### \`${s.type}\``), s.type)
  for (const t of triggerTypes()) assert.ok(ref.includes(`### \`${t.type}\``), t.type)
})

test('every validation code the validator emits is documented', () => {
  const src = read('src/automations/definition/validate.ts') + read('src/automations/definition/jsonschema.ts')
  const used = new Set([...src.matchAll(/(?:err|warn)\([^;]*?, '([a-z_]+)'/g), ...src.matchAll(/code: '([a-z_]+)'/g)].map((m) => m[1]))
  const documented = new Set(ISSUE_CODES.map(([c]) => c))
  for (const c of used) assert.ok(documented.has(c), `${c} is not in ISSUE_CODES`)
  for (const c of documented) assert.ok(used.has(c), `${c} is documented but never emitted`)
})

test('the guide, the index and llms.txt cover automations', () => {
  // TES-721: the guide is docs/guides/automations.md and its pages in docs/guides/automations/.
  const guide = [read('docs/guides/automations.md'), ...readdirSync(join(ROOT, 'docs/guides/automations')).filter((f) => f.endsWith('.md')).map((f) => read(`docs/guides/automations/${f}`))].join('\n')
  for (const h of ['## Concepts', '## Triggers', '## Steps', '## Expressions', '## Dry runs', '## Run-as and security', '## Limits', '## In the Studio', '## For agents']) assert.ok(guide.includes(h), h)
  assert.ok(read('docs/README.md').includes('guides/automations.md') && read('docs/README.md').includes('reference/automations.md'))
  for (const p of ['docs/reference/http-api.md', 'docs/reference/mcp-tools.md', 'docs/reference/cli.md', 'docs/reference/permissions.md', 'docs/reference/sdk.md']) assert.match(read(p), /automation/i, p)
})
