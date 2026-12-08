// TES-567: the demo's corrections and updates log. Blog posts keep one (`options.corrections: true` on `post`): Hello
// world has a correction, in English and on its German translation (each language keeps its own log), and Video on a
// fast website has an update. Shown in the Studio under the post's fields, on the website under the article
// (examples/next-site) and in the SEO plugin's JSON-LD (`correction`).
// Hello world is created with its correction (the Winter edition release copies the post later, correction included);
// the others get theirs as an editor or an agent would: the correction action, then a publish.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'

export const DEMO_CORRECTIONS: { id: string; kind: 'correction' | 'update'; date: string; text: string }[] = [
  { id: 'hello-world', kind: 'correction', date: '2026-11-02T14:30:00.000Z',
    text: 'An earlier version of this post said that Separe stores content as HTML. It stores Portable Text: structured blocks, not HTML.' },
  { id: 'hello-world--de', kind: 'correction', date: '2026-11-02T14:30:00.000Z',
    text: 'In einer früheren Fassung hieß es, Separe speichere Inhalte als HTML. Separe speichert Portable Text: strukturierte Blöcke statt HTML.' },
  { id: 'video-on-a-fast-website', kind: 'update', date: '2026-11-12T10:00:00.000Z',
    text: 'We added a section on captions and transcripts: how to write a WebVTT file and add it as a track of the video field.' },
]

/** The stored log of a document that is created with it (Hello world). */
export const demoCorrections = (id: string) => DEMO_CORRECTIONS.filter((c) => c.id === id).map((c, i) => ({ _key: `${c.kind}-${i + 1}`, _type: 'correction', date: c.date, kind: c.kind, text: c.text }))

/** The other notes, after the showcase (the German translation comes with it). */
export function seedCorrections(app: App, ctx: Ctx): void {
  const docs = app.store.load(ctx.ds)
  for (const c of DEMO_CORRECTIONS) {
    if (c.id === 'hello-world' || !docs.has(c.id)) continue
    app.content.actions(ctx, [{ actionType: 'addCorrection', id: c.id, kind: c.kind, text: c.text, date: c.date }, { actionType: 'publish', id: c.id }])
  }
}
