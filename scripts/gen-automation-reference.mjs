#!/usr/bin/env node
// TES-281: writes docs/reference/automations.md from the step and trigger registry
// (src/automations/definition/reference.ts). `--check` exits 1 when the file is out of date instead of writing it.
// Run it after changing src/automations/definition/registry.ts; test/automations-docs.test.ts checks it is current.
// The page's front matter (its `updated` date) is kept as it is; run node scripts/docs-updated.mjs afterwards.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { docFrontMatter } from '../src/lib/markdown.ts'

const { automationReference } = await import('../src/automations/definition/reference.ts')
const file = resolve(import.meta.dirname, '../docs/reference/automations.md')
const text = automationReference()
const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
const { body } = docFrontMatter(current)
if (process.argv.includes('--check')) {
  if (body !== text) { console.error('docs/reference/automations.md is out of date: run node scripts/gen-automation-reference.mjs'); process.exit(1) }
  console.log('docs/reference/automations.md is up to date')
} else {
  writeFileSync(file, current.slice(0, current.length - body.length) + text)
  console.log(`Wrote ${file}`)
}
