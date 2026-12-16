// TES-763 (M3): the stand-in model of the knowledge builder. It answers the builder's two requests (plan, write) without
// a model, deterministically, from the data the request carries: the demo seed builds the demo base with it, and the
// tests run the builder on it (no cost, no network). It is never offered as a project's model.
//
//   plan    one topic per source, below the topic of its parent source (a page tree keeps its shape), named after the
//           source's title; core when a word of the title is in the base's purpose
//   write   an extract: the summary is the first sentence, the body the first sentences of each passage, the critical
//           facts the sentences with a number; a fact two sources state with different numbers ("at most 125
//           characters" against "at most 150 characters") is a conflict, unless a resolution names the value to keep;
//           a topic whose sources say almost nothing is a gap
import type { LlmProvider, LlmRequest } from '../ai/provider.ts'
import { isObj } from '../lib/json.ts'

export const STAND_IN_MODEL = 'separe-stand-in'

interface PlanSource { id: string; title: string; parentTopic?: string | null; parent?: string | null }
interface WritePassage { document: string; key: string; title?: string; heading?: string; text: string }

/** The JSON payload of the request's data block (`<separe_data source="knowledge:…">`). */
function payload(input: string): { kind: string; data: Record<string, unknown> } | null {
  const m = /<separe_data source="knowledge:(\w+)">\n([\s\S]*?)\n<\/separe_data>/.exec(input)
  if (!m) return null
  try { const data = JSON.parse(m[2]); return isObj(data) ? { kind: m[1], data } : null } catch { return null }
}

export const slugSegment = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'topic'
const plain = (s: string) => s.replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim()
const sentences = (s: string) => plain(s).split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/).map((x) => x.trim()).filter((x) => x.length > 2)
const NUMBER = /(\d[\d,.]*)\s*(%|[A-Za-z]+)/g

/** The facts with a number in a sentence: "at most 125 characters" → the fact "at most how many characters", the value "125 characters". */
export function numericFacts(sentence: string): { fact: string; value: string }[] {
  const out: { fact: string; value: string }[] = []
  const words = sentence.replace(/[.,;:!?()]+$/g, '')
  for (const m of words.matchAll(NUMBER)) {
    const before = words.slice(0, m.index).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean).slice(-2)
    const unit = m[2].toLowerCase()
    if (before.length < 2) continue
    out.push({ fact: `${before.join(' ')} how many ${unit}`, value: `${m[1]} ${m[2]}`.replace(/ %$/, '%') })
  }
  return out
}

function plan(data: Record<string, unknown>) {
  const purpose = String(data.purpose ?? '').toLowerCase()
  const sources = (Array.isArray(data.sources) ? data.sources : []).filter(isObj) as unknown as PlanSource[]
  const placed = new Map<string, string>() // source id → its topic path
  const topics: { path: string; title: string; tag: 'core' | 'peripheral'; sources: string[] }[] = []
  const byPath = new Map<string, (typeof topics)[number]>()
  for (const s of sources) {
    const parent = (s.parent && placed.get(s.parent)) || s.parentTopic || ''
    const path = parent ? `${parent}/${slugSegment(s.title)}` : slugSegment(s.title)
    placed.set(s.id, path)
    const had = byPath.get(path)
    if (had) { had.sources.push(s.id); continue }
    const core = s.title.toLowerCase().split(/[^a-z]+/).some((w) => w.length >= 5 && purpose.includes(w))
    const t = { path, title: s.title, tag: core ? 'core' as const : 'peripheral' as const, sources: [s.id] }
    topics.push(t)
    byPath.set(path, t)
  }
  return { topics, gaps: [] }
}

function write(data: Record<string, unknown>) {
  const topic = isObj(data.topic) ? data.topic : {}
  const title = String(topic.title ?? 'Untitled')
  const passages = (Array.isArray(data.passages) ? data.passages : []).filter(isObj) as unknown as WritePassage[]
  const resolutions = (Array.isArray(data.resolutions) ? data.resolutions : []).filter(isObj) as { fact?: string; value?: string }[]
  const keep = new Map(resolutions.filter((r) => r.fact && r.value).map((r) => [String(r.fact), String(r.value)]))
  // Facts with a number, by fact: which values the sources state.
  const facts = new Map<string, Map<string, { document: string; passage: string; quote: string }>>()
  for (const p of passages) {
    for (const s of sentences(p.text)) {
      for (const f of numericFacts(s)) {
        const values = facts.get(f.fact) ?? new Map()
        if (!values.has(f.value)) values.set(f.value, { document: p.document, passage: p.key, quote: s.slice(0, 200) })
        facts.set(f.fact, values)
      }
    }
  }
  const conflicts: { fact: string; values: { value: string; document: string; passage: string }[] }[] = []
  const dropped = new Set<string>() // sentences that state a value a resolution did not keep
  for (const [fact, values] of facts) {
    const docs = new Set([...values.values()].map((v) => v.document))
    if (values.size < 2 || docs.size < 2) continue
    const kept = keep.get(fact)
    if (kept && values.has(kept)) { for (const [v, at] of values) if (v !== kept) dropped.add(at.quote); continue }
    conflicts.push({ fact, values: [...values].map(([value, at]) => ({ value, document: at.document, passage: at.passage })) })
  }
  const usable = (s: string) => ![...dropped].some((d) => d.startsWith(s.slice(0, 60)) || s.startsWith(d.slice(0, 60)))
  const paragraphs: string[] = []
  const citations: { document: string; passage: string }[] = []
  const critical: string[] = []
  let chars = 0
  for (const p of passages) {
    const ss = sentences(p.text).filter(usable)
    chars += ss.join(' ').length
    if (!ss.length) continue
    if (paragraphs.length < 6) {
      paragraphs.push(ss.slice(0, 2).join(' '))
      citations.push({ document: p.document, passage: p.key })
    }
    for (const s of ss) if (/\d/.test(s) && critical.length < 6 && s.length <= 200 && !critical.includes(s)) critical.push(s)
  }
  for (const [fact, value] of keep) if (facts.has(fact) && critical.length < 8) critical.push(fact.replace(' how many ', ` ${value.split(' ')[0]} `))
  const first = paragraphs[0] ? sentences(paragraphs[0])[0] ?? paragraphs[0] : ''
  const gaps = chars < 120 ? [`What should a reader know about ${title}? Its sources say almost nothing about it.`] : []
  return {
    title, summary: (first || `What the sources say about ${title}.`).slice(0, 280), body: paragraphs.join('\n\n') || `The sources say little about ${title} yet.`,
    critical, citations, conflicts, gaps,
  }
}

/** The stand-in as an LLM provider (tests: agents(app).setProvider(knowledgeStandIn()); the demo seed passes it to the builder). */
export function knowledgeStandIn(): LlmProvider {
  return {
    name: 'stand-in', model: STAND_IN_MODEL, canSeeImages: false,
    async complete(req: LlmRequest) {
      const p = payload(req.input)
      const output = !p ? {} : p.kind === 'plan' ? plan(p.data) : p.kind === 'topic' ? write(p.data) : {}
      const outText = JSON.stringify(output)
      return { output, model: STAND_IN_MODEL, provider: 'stand-in', usage: { inputTokens: Math.ceil((req.system.length + req.input.length) / 4), outputTokens: Math.ceil(outText.length / 4), costUsd: 0 } }
    },
  }
}
