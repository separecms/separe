// TES-763: what compiled knowledge costs and what it saves, measured on the demo's knowledge base (the editorial
// handbook of src/cli/seed/handbook-pages.ts as the base's sources) with the stand-in model: deterministic, no network,
// no cost. It answers two questions with numbers (printed as test diagnostics; KNOWLEDGE_EVAL_OUT=<file> writes them as
// JSON):
//
//   build      model calls and the characters sent and returned per build (a first build, a build with nothing
//              changed, a build after one source changed), and how many sources' passages each build reads
//   answering  the characters an agent reads to find a fact, three ways: the passages (search_documents { passages }),
//              the knowledge sources search (search_documents { knowledge }) with the page read in full, and the compiled
//              entries (search_knowledge_base, then get_knowledge_entry), plus the outline the prompt carries
//
// The asserted numbers are the efficiency rules: an unchanged base makes no model call and reads no passages; one
// changed source makes one call and reads only the passages of its topic.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { securityHarness } from './security-helpers.ts'
import { knowledgeStandIn, numericFacts } from '../src/knowledge/stand-in.ts'
import { knowledgeBuilder, type BuildReport } from '../src/knowledge/build.ts'
import { passages } from '../src/knowledge/passages.ts'
import { setProjectKnowledgeSettings, knowledgeBase } from '../src/knowledge/bases.ts'
import { knowledgeOutline, outlineText } from '../src/knowledge/service.ts'
import { markdownToBlocks } from '../src/content/markdown.ts'
import { releases } from '../src/releases/service.ts'
import { HANDBOOK_PAGES, handbookId } from '../src/cli/seed/handbook-pages.ts'
import type { LlmProvider, LlmRequest } from '../src/ai/provider.ts'
import type { Ctx } from '../src/content/service.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const out: Record<string, unknown> = {}
let ctx: Ctx
let token = ''

/** The stand-in, counting what is sent and returned. */
const counter = { calls: 0, plan: 0, write: 0, systemChars: 0, inputChars: 0, outputChars: 0 }
const standIn = knowledgeStandIn()
const counting: LlmProvider = {
  ...standIn,
  async complete(req: LlmRequest) {
    const r = await standIn.complete(req)
    counter.calls++
    if (req.input.includes('knowledge:plan')) counter.plan++; else counter.write++
    counter.systemChars += req.system.length
    counter.inputChars += req.input.length
    counter.outputChars += JSON.stringify(r.output).length
    return r
  },
}
/** How many times a build read a source's passages. */
let passageReads = 0
const svc = passages(app)
const of = svc.of.bind(svc)
svc.of = (...a: Parameters<typeof of>) => { passageReads++; return of(...a) }
const reset = () => { for (const k of Object.keys(counter) as (keyof typeof counter)[]) counter[k] = 0; passageReads = 0 }
const tokens = (chars: number) => Math.ceil(chars / 4)

/** A handbook body as Portable Text: Markdown items as blocks, a table or a callout as a paragraph of its text. */
function body(items: unknown[]): unknown[] {
  const md: string[] = []
  for (const it of items) {
    if (typeof it === 'string') md.push(it.replace(/@?\[([^\]]+)\]\((page|person|doc|user):[^)]+\)/g, '$1').replace(/^\[(TOC|breadcrumb)\]$/gm, '').replace(/<\/?div[^>]*>/g, ''))
    else if (it && typeof it === 'object') {
      const o = it as Record<string, unknown>
      if (o._type === 'table') md.push(`${o.caption}: ${(o.rows as { cells: string[] }[]).map((r) => r.cells.join(', ')).join('; ')}.`)
      else if (o._type === 'callout') md.push(String(o.text))
    }
  }
  return markdownToBlocks(md.join('\n\n'))
}

async function build(): Promise<BuildReport> {
  const started = Date.now()
  const r = await knowledgeBuilder(app).start(ctx.access, 'editorial', { provider: counting, trigger: 'api' })
  assert.equal(r.dryRun, false)
  if (r.dryRun) throw new Error('unreachable')
  await knowledgeBuilder(app).wait(r.build.id)
  const b = knowledgeBuilder(app).get(pid, 'editorial', r.build.id)
  assert.equal(b.status, 'succeeded', JSON.stringify(b.error))
  const rep = b.report as BuildReport
  return { ...rep, ms: Date.now() - started } as BuildReport
}
const mcp = async (name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project: pid, ...args } } } })
  const text = r.json.result.content[0].text as string
  assert.equal(r.json.result.isError, false, `${name}: ${text}`)
  return { text, json: JSON.parse(text) }
}

before(async () => {
  token = await h.token(['admin'])
  const owner = app.admin.userByEmail('owner@sec.test')!
  const project = app.project(pid)
  ctx = { project, ds: app.admin.dataset(pid, 'production')!, access: app.identity.userAccess(pid, owner)! }
  const d = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'handbook', type: 'document', tree: { maxDepth: 4 }, fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'text' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  ] } } })
  assert.equal(d.status, 200, d.text)
  app.content.actions(ctx, HANDBOOK_PAGES.map((p) => ({ actionType: 'create' as const, type: 'handbook', id: handbookId(p.id), attributes: {
    title: p.title, summary: p.summary, order: p.order, body: body(p.body), ...(p.parent ? { parent: { _type: 'reference', _ref: handbookId(p.parent) } } : {}),
  } })))
  app.content.actions(ctx, HANDBOOK_PAGES.map((p) => ({ actionType: 'publish' as const, id: handbookId(p.id) })))
  // The demo's base (src/cli/seed/knowledge.ts), without its hand-written entries: every topic is compiled.
  setProjectKnowledgeSettings(app, pid, { bases: [{ id: 'editorial', name: 'Editorial knowledge', dataset: 'production',
    purpose: 'Answer the team\'s questions about how we write, publish and look after the two sites: the house style, images and the publishing workflow. Core entries are the rules a writer must follow.',
    sources: [{ dataset: 'production', filter: '_type == "handbook"' }] }] })
})

after(() => {
  if (process.env.KNOWLEDGE_EVAL_OUT) writeFileSync(process.env.KNOWLEDGE_EVAL_OUT, JSON.stringify(out, null, 2))
})

test('build cost: a first build, a build with nothing changed, a build after one source changed', async (t) => {
  const sourceChars = HANDBOOK_PAGES.reduce((n, p) => n + svc.read(ctx, handbookId(p.id), { pageSize: 50 }).passages.reduce((m, x) => m + x.text.length, 0), 0)
  const sourcePassages = HANDBOOK_PAGES.reduce((n, p) => n + svc.read(ctx, handbookId(p.id)).total, 0)
  reset()
  const first = await build()
  const firstCost = { ...counter, passageReads, topics: first.topics.length, issues: first.issues.map((i) => `${i.kind}: ${i.topic}`), ms: (first as unknown as { ms: number }).ms }
  assert.equal(first.sources.read, HANDBOOK_PAGES.length)
  assert.equal(counter.plan, 1, 'one planning call places every new source')
  assert.equal(counter.write, first.topics.filter((x) => x.reason !== 'group').length, 'one writing call per topic')
  // The entries are reviewed as a release; publish it so agents read them.
  releases(app).publish(ctx, first.release!.id)

  reset()
  const idle = await build()
  const idleCost = { ...counter, passageReads }
  assert.equal(idle.topics.length, 0)
  assert.equal(idle.unchanged, first.topics.length)
  assert.equal(counter.calls, 0, 'nothing changed: no model call')
  assert.equal(passageReads, 0, 'nothing changed: no source\'s passages are read')

  reset()
  app.content.actions(ctx, [{ actionType: 'edit' as const, id: handbookId('alt-text'), patch: { set: { summary: 'Every image needs alt text: what it shows and why, in at most 125 characters.' } } }])
  const one = await build()
  const oneCost = { ...counter, passageReads }
  assert.deepEqual(one.topics.map((x) => [x.path, x.reason]), [['images-and-media/alt-text', 'changed']])
  assert.equal(counter.calls, 1, 'one changed source: one writing call')
  assert.equal(passageReads, 1, 'only the passages of the changed topic\'s sources are read')

  // A change without new text (the page's order) is a new revision too: measured, not asserted (the analysis of TES-763
  // proposes comparing the passages' text instead).
  reset()
  app.content.actions(ctx, [{ actionType: 'edit' as const, id: handbookId('numbers-and-dates'), patch: { set: { order: 11 } } }])
  const moved = await build()
  const movedCost = { calls: counter.calls, passageReads, topics: moved.topics.map((x) => `${x.path}:${x.reason}`) }

  const entries = app.content.viewFor(ctx, 'drafts').byType('knowledgeEntry')
  const entryChars = entries.reduce((n, e) => n + JSON.stringify(e).length, 0)
  out.build = {
    sources: { documents: HANDBOOK_PAGES.length, passages: sourcePassages, chars: sourceChars, tokens: tokens(sourceChars) },
    first: { ...firstCost, inputTokens: tokens(firstCost.systemChars + firstCost.inputChars), systemTokensPerCall: tokens(firstCost.systemChars / firstCost.calls), outputTokens: tokens(firstCost.outputChars) },
    unchanged: idleCost, noTextChange: movedCost, oneChanged: { ...oneCost, inputTokens: tokens(oneCost.systemChars + oneCost.inputChars) },
    storage: { entries: entries.length, entryChars, ratioToSources: Math.round((entryChars / sourceChars) * 100) / 100 },
  }
  t.diagnostic(JSON.stringify(out.build))
})

/** Typical questions about the handbook: the words an agent searches with and a phrase the answer must contain. */
const QUESTIONS: { q: string; words: string; fact: string }[] = [
  { q: 'How long can alt text be?', words: 'alt text characters', fact: '125 characters' },
  { q: 'How long is a meta description?', words: 'meta description', fact: '120 to 160' },
  { q: 'How wide must an uploaded image be?', words: 'upload image wide', fact: '1,600' },
  { q: 'Which numbers do we spell out?', words: 'spell out numbers', fact: 'one to nine' },
  { q: 'How do we write times?', words: 'time zone clock', fact: '24-hour clock' },
  { q: 'When does the Journal publish new posts?', words: 'Journal new posts', fact: 'Tuesdays and Thursdays' },
  { q: 'How large may a file be?', words: 'files refused MB', fact: '20 MB' },
  { q: 'Who reviews a post?', words: 'reviewed editor', fact: 'did not write it' },
  { q: 'How long can a title be?', words: 'title characters limit', fact: '60 characters' },
  { q: 'When does the newsletter go out?', words: 'newsletter', fact: 'first Friday' },
]

test('answering: the characters an agent reads to find a fact, from passages, from pages, from compiled entries', async (t) => {
  const base = knowledgeBase(app, pid, 'editorial')
  const outline = outlineText(knowledgeOutline(app, ctx.access, base))
  const rows: Record<string, unknown>[] = []
  let entryText = 0, entryJson = 0
  const sum = { passages: { chars: 0, found: 0 }, pages: { chars: 0, found: 0 }, entries: { chars: 0, found: 0 } }
  for (const x of QUESTIONS) {
    // 1. Passages: one search that returns each hit's best passage (the top three hits); when none holds the fact, the
    //    passages of the best hit with those words (get_passages { id, q }).
    const p = await mcp('search_documents', { q: x.words, types: ['handbook'], passages: true, pageSize: 3 })
    const pHits = p.json.hits as { id: string; passage?: { text: string } }[]
    let pChars = p.text.length
    let pFound = pHits.some((hit) => hit.passage?.text.includes(x.fact))
    if (!pFound && pHits[0]) { const more = await mcp('get_passages', { id: pHits[0].id, q: x.words }); pChars += more.text.length; pFound = more.text.includes(x.fact) }
    // 2. The knowledge sources search (snippets), then the best page read in full (read_page in the assistant).
    const k = await mcp('search_documents', { q: x.words, knowledge: true, docs: false, pageSize: 3 })
    const top = (k.json.hits as { id: string }[])[0]
    const page = top ? await mcp('get_document', { id: top.id, format: 'text' }) : { text: '' }
    const kFound = page.text.includes(x.fact)
    // 3. Compiled: search the entries, then open the best one (its body, critical facts and citations); when it does not
    //    hold the fact, the documented fallback: search the base's sources too (search_knowledge_base { sources: true }).
    const e = await mcp('search_knowledge_base', { base: 'editorial', q: x.words, pageSize: 3 })
    const best = (e.json.hits as { id: string }[])[0]
    const entry = best ? await mcp('get_knowledge_entry', { base: 'editorial', entry: best.id }) : { text: '', json: {} }
    let eChars = e.text.length + entry.text.length
    let eFound = entry.text.includes(x.fact)
    if (!eFound) {
      const more = await mcp('search_knowledge_base', { base: 'editorial', q: x.words, pageSize: 3, sources: true })
      eChars += more.text.length
      eFound = (more.json.hits as { kind: string; passage?: { text: string } }[]).some((hit) => hit.kind === 'source' && hit.passage?.text.includes(x.fact))
    }
    if (best) {
      const j = entry.json as { body?: string; critical?: string[]; summary?: string }
      entryText += (j.body ?? '').length + (j.summary ?? '').length + (j.critical ?? []).join('\n').length
      entryJson += entry.text.length
    }
    const row = { q: x.q, passages: { chars: pChars, found: pFound }, pages: { chars: k.text.length + page.text.length, found: kFound }, entries: { chars: eChars, found: eFound } }
    rows.push(row)
    for (const key of ['passages', 'pages', 'entries'] as const) { sum[key].chars += row[key].chars; if (row[key].found) sum[key].found++ }
  }
  const n = QUESTIONS.length
  const mean = Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, { tokens: tokens(v.chars / n), found: `${v.found}/${n}` }]))
  out.answering = {
    questions: n, outline: { chars: outline.length, tokens: tokens(outline.length), note: 'in every prompt of the assistant and of custom agents in the base\'s dataset' },
    entryOutput: { textShare: Math.round((entryText / Math.max(1, entryJson)) * 100) / 100, note: 'the share of get_knowledge_entry\'s answer that is the entry\'s text (summary, body, critical facts); the rest is citations, builtFrom, freshness and links' },
    mean, rows,
  }
  t.diagnostic(JSON.stringify(mean))
  t.diagnostic(`outline: ${outline.length} characters`)
  // The passages answer most questions from one search: the measurement is only useful while that holds.
  assert.ok(sum.passages.found >= n / 2, JSON.stringify(rows))
})

test('conflicts without compiling: the stand-in\'s fact check over every source at once finds the conflict a topic-by-topic build misses', (t) => {
  // A build compares the sources of one topic only: from scratch, the planner gives each page its own topic, so the alt
  // text page (125 characters) and the images page (150 characters) are never compared (the first build above raised
  // no issue). The same model-free check over every passage of the base, by fact, does compare them.
  const facts = new Map<string, Map<string, Set<string>>>() // fact → value → documents
  for (const page of HANDBOOK_PAGES) {
    for (const passage of svc.read(ctx, handbookId(page.id), { pageSize: 50 }).passages) {
      for (const sentence of passage.text.split(/(?<=[.!?])\s+/)) {
        for (const f of numericFacts(sentence)) {
          const values = facts.get(f.fact) ?? new Map<string, Set<string>>()
          values.set(f.value, (values.get(f.value) ?? new Set()).add(page.id))
          facts.set(f.fact, values)
        }
      }
    }
  }
  const candidates = [...facts].filter(([, values]) => values.size >= 2 && new Set([...values.values()].flatMap((d) => [...d])).size >= 2)
    .map(([fact, values]) => ({ fact, values: [...values].map(([v, docs]) => `${v} (${[...docs].join(', ')})`) }))
  out.conflicts = { facts: facts.size, candidates: candidates.length, list: candidates }
  t.diagnostic(JSON.stringify(out.conflicts))
  assert.ok(candidates.some((c) => c.fact.includes('characters') && c.values.some((v) => v.startsWith('125 characters')) && c.values.some((v) => v.startsWith('150 characters'))), JSON.stringify(candidates))
})
