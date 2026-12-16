// TES-763: the demo's knowledge base (docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts): "Editorial knowledge" in production, built from the editorial handbook (its source is
// `_type == "handbook"`), with published entries in a small tree. Each entry cites the handbook passages it states,
// by key and revision; "Alt text" was built from an older revision of its page, so the Knowledge screen shows a changed
// source. M3: then a knowledge build runs on the stand-in model (deterministic, no cost): it rewrites "Alt text" (its
// two sources disagree: 125 against 150 characters, a conflict in Tasks) and writes the handbook pages no entry covers
// yet, into the release "Knowledge build: Editorial knowledge". Every write goes through ContentService.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import { markdownToBlocks } from '../../content/markdown.ts'
import { passages } from '../../knowledge/passages.ts'
import { ENTRY_TYPE } from '../../knowledge/model.ts'
import { projectKnowledgeSettings, setProjectKnowledgeSettings } from '../../knowledge/bases.ts'
import { handbookId } from './handbook-pages.ts'
import { knowledgeBuilder } from '../../knowledge/build.ts'
import { knowledgeStandIn } from '../../knowledge/stand-in.ts'

export const DEMO_KNOWLEDGE_BASE = 'editorial'
export const knowledgeEntryId = (slug: string) => `knowledge-${slug}`

interface DemoEntry {
  slug: string; parent?: string; order: number; title: string; tag: 'core' | 'peripheral'; summary: string; body: string; critical?: string[]
  /** The handbook pages it cites, each with a phrase of the passage it states. */
  cites: { page: string; phrase: string; old?: true }[]
  /** More pages it was built from (M3: "Alt text" also from the images page, which states another length). */
  alsoFrom?: string[]
}

const ENTRIES: DemoEntry[] = [
  { slug: 'writing', order: 10, title: 'Writing', tag: 'core', summary: 'How we write: the voice, numbers and dates, and the house style rules.',
    body: 'The house style of both sites. Start with the voice, then the rules for numbers, dates and units.', cites: [{ page: 'writing', phrase: '' }] },
  { slug: 'voice', parent: 'writing', order: 10, title: 'Voice and tone', tag: 'core', summary: 'Friendly, concise and specific: the voice stays, the tone changes with the situation.',
    body: 'Our **voice** stays the same everywhere: friendly, concise, specific, never salesy. The **tone** changes with the situation: brisk in a release note, warm in an apology, patient in a tutorial.\n\nWrite as you would explain something to a colleague at the next desk: say *you* and *we*.',
    critical: ['Never salesy', 'Say "you" and "we"'], cites: [{ page: 'voice-and-tone', phrase: 'helpful colleague' }] },
  { slug: 'numbers', parent: 'writing', order: 20, title: 'Numbers, dates and units', tag: 'core', summary: 'Spell out one to nine, write dates as 5 November 2026, times on the 24-hour clock with the zone.',
    body: 'Spell out **one to nine** and use digits from **10**. Dates read *5 November 2026*; ISO dates are fine in tables. Times use the 24-hour clock with the time zone (*09:00 CET*). Units: digits, a space, the unit (*3 MB*).',
    critical: ['One to nine in words, digits from 10', 'Dates: 5 November 2026', 'Times: 09:00 CET (24-hour clock with the zone)', 'Units: 3 MB (digits, a space, the unit)'],
    cites: [{ page: 'numbers-and-dates', phrase: 'Spell out' }] },
  { slug: 'images', order: 20, title: 'Images', tag: 'core', summary: 'What every image needs before it is published.',
    body: 'Every image is published with alt text; decorative images get a short description of the mood.', cites: [{ page: 'images-and-media', phrase: '' }] },
  { slug: 'alt-text', parent: 'images', order: 10, title: 'Alt text', tag: 'core', summary: 'Say what the image shows and why it is there, in at most 125 characters.',
    body: 'Describe **what the image shows and why it is there**, in at most **125 characters**. Do not start with *Image of*: screen readers already say it is an image. A chart\'s alt text gives the conclusion; the numbers go in the text.',
    critical: ['At most 125 characters', 'Never start with "Image of"'], cites: [{ page: 'alt-text', phrase: '125 characters', old: true }], alsoFrom: ['images-and-media'] },
  { slug: 'publishing', order: 30, title: 'Publishing', tag: 'peripheral', summary: 'How a post goes from draft to live: review, approval and scheduling.',
    body: 'A post is reviewed before it goes live; the handbook\'s Publishing section has the steps.', cites: [{ page: 'publishing', phrase: '' }] },
]

export async function seedKnowledge(app: App, ctx: Ctx) {
  const pid = ctx.project.id
  const current = projectKnowledgeSettings(app, pid)
  if (current.bases.some((b) => b.id === DEMO_KNOWLEDGE_BASE)) return // a seed over an existing project keeps its base
  setProjectKnowledgeSettings(app, pid, { bases: [...current.bases, {
    id: DEMO_KNOWLEDGE_BASE, name: 'Editorial knowledge', dataset: ctx.ds.name,
    purpose: 'Answer the team\'s questions about how we write, publish and look after the two sites: the house style, images and the publishing workflow. Core entries are the rules a writer must follow.',
    sources: [{ dataset: ctx.ds.name, filter: '_type == "handbook"' }],
  }] })
  const svc = passages(app)
  const citation = (c: DemoEntry['cites'][number], i: number) => {
    const id = handbookId(c.page)
    try {
      const read = svc.read(ctx, id)
      const hit = (c.phrase && read.passages.find((x) => x.text.includes(c.phrase))) || read.passages[0]
      return { _key: `c${i}`, _type: 'knowledgeCitation', document: id, revision: c.old ? 'an-older-revision' : read.rev, ...(hit ? { passage: hit.key } : {}) }
    } catch { return { _key: `c${i}`, _type: 'knowledgeCitation', document: id } }
  }
  const revOf = (page: string) => { try { return svc.read(ctx, handbookId(page)).rev } catch { return undefined } }
  const builtAt = new Date().toISOString()
  const attributes = (e: DemoEntry) => {
    const from = [...e.cites.map((c) => ({ page: c.page, old: !!c.old })), ...(e.alsoFrom ?? []).map((page) => ({ page, old: false }))]
    return {
      title: e.title, slug: { _type: 'slug', current: e.slug }, tag: e.tag, summary: e.summary, order: e.order,
      body: markdownToBlocks(e.body), ...(e.critical ? { critical: e.critical } : {}),
      citations: e.cites.map(citation),
      builtFrom: from.map((f, i) => { const rev = f.old ? 'an-older-revision' : revOf(f.page); return { _key: `b${i}`, _type: 'knowledgeSource', document: handbookId(f.page), ...(rev ? { revision: rev } : {}) } }), builtAt,
      ...(e.parent ? { parent: { _type: 'reference', _ref: knowledgeEntryId(e.parent) } } : {}),
    }
  }
  app.content.actions(ctx, ENTRIES.map((e) => ({ actionType: 'create' as const, type: ENTRY_TYPE, id: knowledgeEntryId(e.slug), attributes: attributes(e) })))
  app.content.actions(ctx, ENTRIES.map((e) => ({ actionType: 'publish' as const, id: knowledgeEntryId(e.slug) })))
  // M3: a build on the stand-in model, into a release for review (the AI module and the project's models are not used).
  const started = await knowledgeBuilder(app).start(ctx.access, DEMO_KNOWLEDGE_BASE, { provider: knowledgeStandIn(), trigger: 'api' })
  if (!started.dryRun) await knowledgeBuilder(app).wait(started.build.id)
}
