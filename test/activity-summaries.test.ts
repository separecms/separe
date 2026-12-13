// TES-716: every action type of the activity log reads as a sentence of its own, not the generic "Webhook deleted:
// wh_1". The action types come from the code: every action literal the sources record (app.activity.record({ action }),
// the recorders' own helpers such as #record(ctx, 'note.created', …), `const action = … ? 'a' : 'b'`). The type of
// ActivityInput.action (src/activity/actions.ts) already refuses an action without a sentence at typecheck; this test
// reads the sources too, so a recorder that passes a plain string cannot slip one past.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ACTION_TYPES, eventSummary, genericSummary, hasSummary } from '../src/activity/actions.ts'
import { categoryOf } from '../src/activity/types.ts'

const ROOT = join(import.meta.dirname, '..')
const ACTION = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/

function sources(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (p.endsWith('.ts')) out.push(p)
  }
  return out
}

/** The expression after `from` up to the first top-level `,`, `;`, `}` or `)` (strings and brackets skipped). */
function expression(s: string, from: number): string {
  let depth = 0, quote: string | null = null
  for (let i = from; i < s.length && i < from + 600; i++) {
    const c = s[i]
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return s.slice(from, i); depth-- }
    else if ((c === ',' || c === ';' || c === '\n') && depth === 0) return s.slice(from, i)
  }
  return s.slice(from, from + 600)
}
/** The action literals of a value expression ('a', cond ? 'a' : 'b'); not of functions or objects (their ids and messages). */
const literals = (expr: string) => (/=>|\{|\bfunction\b/.test(expr) ? [] : [...expr.matchAll(/'([^'\n]+)'/g)].map((m) => m[1]).filter((x) => ACTION.test(x)))

/** Every action literal the sources record, with where it was found. */
function recordedActions(): Map<string, string> {
  const found = new Map<string, string>()
  for (const file of sources(join(ROOT, 'src'))) {
    const s = readFileSync(file, 'utf8')
    const rel = file.slice(ROOT.length + 1)
    const add = (expr: string) => { for (const a of literals(expr)) if (!found.has(a)) found.set(a, rel) }
    // `action: <expr>` and `action = <expr>` (record() calls, events pushed for later, `const action = …`).
    for (const m of s.matchAll(/\baction\s*(?::|=(?!=|>))\s*/g)) add(expression(s, m.index! + m[0].length))
    // The recorders' helpers: the action is one of their first arguments.
    for (const m of s.matchAll(/(?:#record|#audit|#activity|\brecord|\baudit)\(/g)) {
      let at = m.index! + m[0].length
      for (let k = 0; k < 4; k++) { const e = expression(s, at); add(e); at += e.length + 1; if (s[at - 1] !== ',') break }
    }
  }
  return found
}

test('every action the code records has a sentence of its own (TES-716)', () => {
  const found = recordedActions()
  // The scan reads what the sources record; far fewer means the scan broke, not that the log shrank.
  assert.ok(found.size >= 250, `the scan found only ${found.size} actions`)
  const known = new Set<string>(ACTION_TYPES)
  const missing = [...found].filter(([a]) => !known.has(a) && !hasSummary(a)).map(([a, f]) => `${a} (${f})`)
  assert.deepEqual(missing, [], 'add a sentence for these actions to SUMMARIES in src/activity/actions.ts')
})

test('every action type reads as its own sentence, with and without details (TES-716)', () => {
  assert.ok(ACTION_TYPES.length >= 300, `only ${ACTION_TYPES.length} action types`)
  const targets = [{ type: 'thing', id: 'thing_1', label: 'Spring launch' }, { type: 'thing', id: 'thing_1', label: null }, {}]
  const details = [{}, { name: 'Deploy', title: 'Weekly digest', label: 'CI', email: 'editor@example.com', count: 3, fields: ['title', 'slug'], changes: { seo: true }, from: 'a', to: 'b' }]
  const bad: string[] = []
  for (const action of ACTION_TYPES) {
    for (const t of targets) for (const d of details) {
      const s = eventSummary(action, d, t)
      const why = !s ? 'empty' : s === genericSummary(action, t) ? 'generic' : /undefined|null|\[object|NaN|“”|\s{2}|\s$/.test(s) ? `reads "${s}"` : /^[a-z]/.test(s) ? `starts in lower case: "${s}"` : null
      if (why) bad.push(`${action} ${JSON.stringify(d).slice(0, 20)} ${JSON.stringify(t).slice(0, 40)}: ${why}`)
    }
  }
  assert.deepEqual(bad, [])
})

test('no time in a sentence: the Studio formats details.expiresAt in the reader\'s zone (TES-561, TES-821)', () => {
  const s = eventSummary('preview_link.created', { kind: 'document', expiresAt: '2026-12-17T12:02:06.659Z' }, { label: 'Edit in two passes' })
  assert.doesNotMatch(s, /\d{4}-\d\d-\d\d|UTC|valid until/)
  assert.match(s, /^Shared a preview link of /)
})

test('plugin actions, unknown actions and categories (TES-716)', () => {
  assert.equal(eventSummary('plugin.seo.configure', { keys: ['a'] }, {}), 'Changed the options of the plugin seo')
  assert.equal(eventSummary('plugin.seo.llm', {}, {}), 'The plugin seo asked the AI model')
  assert.equal(eventSummary('plugin.seo.report_sent', {}, { id: 'r1' }), 'Plugin seo: report sent (r1)')
  assert.equal(eventSummary('something.new', {}, { id: 'x1' }), 'Something new: x1', 'an action of a newer server reads in words')
  assert.equal(eventSummary('webhook.created', { name: 'Deploy' }, { type: 'webhook', id: 'wh_1', label: 'Deploy' }), 'Created the webhook “Deploy”')
  assert.equal(eventSummary('member.removed', { email: 'a@example.com' }, { type: 'user', id: 'usr_1' }), 'Removed a@example.com from the project')
  assert.equal(eventSummary('release.published', {}, { type: 'release', id: 'r1', label: 'Spring' }), 'Published the release “Spring”')
  assert.equal(eventSummary('project.modules', { changes: { forms: true, seo: false } }, { type: 'project', id: 'p1' }), 'Changed the modules of the project: forms on, seo off')
  // Every action type has a category of its own or the area its namespace names (system is the fallback).
  for (const a of ACTION_TYPES) assert.ok(categoryOf(a), a)
})
