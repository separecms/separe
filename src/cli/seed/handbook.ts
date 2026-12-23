// TES-443: seeds the demo's Notion-style Editorial handbook (./handbook-pages.ts) into production, where `handbook` is a
// private type (one public dataset with private types, no separate handbook dataset): generated covers
// and body images (private files, TES-452), the pages (published, a few new drafts and a few published pages with newer drafts by other people)
// and the saved database views. Every write goes through ContentService. Runs after the showcase, because owners and person properties name the demo team.
import sharp from 'sharp'
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { User } from '../../store/types.ts'
import { resolveAccess } from '../../auth/permissions.ts'
import { ViewService } from '../../views/service.ts'
import { HANDBOOK_SNIPPETS, snippetId } from './handbook-pages.ts' // TES-482 (N4)
import { type LibraryFile, HANDBOOK_DEFAULT_TEMPLATE, HANDBOOK_FILES, HANDBOOK_IMAGES, HANDBOOK_PAGES, HANDBOOK_BACKLOG, HANDBOOK_TEMPLATES, HANDBOOK_VIEW_TEMPLATES, HANDBOOK_VIEWS, handbookId, readingTime, backlogId, type HandbookMeeting, type HandbookPage, type HandbookPerson } from './handbook-pages.ts'
import { templates } from '../../templates/service.ts' // TES-482 (N1)
import { demoChimeWav } from './audio.ts' // TES-722
import { automations } from '../../automations/service.ts'
import { moduleEnabled } from '../../modules.ts'

/** A gradient with soft circles; with `subject`, a white circle (or a ring for the focal point example) at that spot. */
async function render(key: string): Promise<Uint8Array> {
  const { from, to, w, h, subject } = HANDBOOK_IMAGES[key]
  const mark = !subject ? '' : key === 'focal-point'
    ? `<circle cx="${w * subject[0]}" cy="${h * subject[1]}" r="${h * 0.12}" fill="none" stroke="white" stroke-width="10"/><circle cx="${w * subject[0]}" cy="${h * subject[1]}" r="10" fill="white"/>`
    : `<circle cx="${w * subject[0]}" cy="${h * subject[1]}" r="${Math.min(w, h) * 0.16}" fill="white"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <circle cx="${w * 0.72}" cy="${h * 0.4}" r="${h * 0.32}" fill="rgba(255,255,255,0.18)"/>
    <circle cx="${w * 0.86}" cy="${h * 0.78}" r="${h * 0.18}" fill="rgba(255,255,255,0.12)"/>
    <circle cx="${w * 0.12}" cy="${h * 0.15}" r="${h * 0.1}" fill="rgba(255,255,255,0.1)"/>${mark}</svg>`
  return new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 82 }).toBuffer())
}

/** TES-650: a meeting page's fields; "@me" (a template's facilitator) stays as written and fills in when a page is made from it. */
function meetingFields(m: HandbookMeeting, userId: (k: HandbookPerson) => string): Record<string, unknown> {
  return { meetingDate: m.date, meetingType: m.type, facilitator: m.facilitator === '@me' ? '@me' : userId(m.facilitator), decisions: m.decisions, actionItemsDone: m.done }
}

export async function seedHandbook(app: App, { ctx, owner, people, library, pdf }: { ctx: Ctx; owner: User; people: Record<string, User>; /** TES-982: files of the media library the pages use, by key. */ library: Record<LibraryFile, string>; /** TES-722: a PDF of one page for the attachments. */ pdf: (title: string) => Uint8Array }) {
  const pid = ctx.project.id
  const hctx: Ctx = ctx // production
  const user = (k: HandbookPerson): User => (k === 'admin' ? owner : people[k] ?? owner)
  // As the person (history names them), with the owner's rights like the rest of the showcase.
  const as = (k: HandbookPerson): Ctx => ({ ...hctx, access: resolveAccess({ kind: 'user', user: user(k) }, pid, () => 'owner') })
  const ids = new Set(HANDBOOK_PAGES.map((p) => p.id))
  const templateIds = new Set(HANDBOOK_TEMPLATES.map((t) => t.id))

  // Images: rendered in parallel and uploaded as private files of production (TES-452), like the Studio does when an
  // editor uploads into a private document: they are not in the media library, the website and public tokens never
  // see them, and the Studio shows the covers, galleries and inline images through short-lived signed URLs.
  const keys = Object.keys(HANDBOOK_IMAGES)
  const bytes = await Promise.all(keys.map(render))
  const asset: Record<string, string> = {}
  for (const [i, key] of keys.entries()) {
    const { alt } = HANDBOOK_IMAGES[key]
    const r = await app.uploadAsset(hctx, bytes[i], { kind: 'image', filename: `gradient-${String(i + 1).padStart(2, '0')}.jpg`, title: alt.replace(/ with .*$|, in .*$/, ''), altText: alt, private: true })
    asset[key] = r.document._id
  }
  const image = (key: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: asset[key] } })
  // TES-722: attachments (file blocks) are private files too, as an upload into a private page is.
  const files: Record<string, string> = {}
  for (const [key, f] of Object.entries(HANDBOOK_FILES)) {
    const r = await app.uploadAsset(hctx, pdf(f.title), { kind: 'file', filename: f.filename, title: f.title, private: true })
    files[key] = r.document._id
  }
  files.chime = (await app.uploadAsset(hctx, demoChimeWav(), { kind: 'file', filename: 'separe-chime.wav', title: 'Separe chime (synthesized sample)', private: true })).document._id

  // TES-482: `](page:<id>)` becomes `](doc:handbook-<id>)`: a link to the document (or, after `@[Title]`, a mention of
  // it), never a Studio URL. Links follow renames, count as references and show up as backlinks on the target page.
  // TES-482 (N3): `@[Name](person:<key>)` becomes `@[Name](user:<user id>)`: a mention of a demo person (the name is not
  // stored). Saving the page notifies them under the bell; the seed sends no email (quietEmails).
  const PEOPLE: readonly HandbookPerson[] = ['admin', 'editor', 'contributor', 'developer', 'translator']
  const md = (s: string) => s.replace(/\]\(page:([a-z0-9-]+)(#[A-Za-z0-9_-]+)?\)/g, (_, id: string, block?: string) => {
    if (!ids.has(id)) throw new Error(`handbook: a link to the unknown page "${id}"`)
    return `](doc:${handbookId(id)}${block ?? ''})`
  }).replace(/\]\(person:([a-z]+)\)/g, (_, k: string) => {
    if (!PEOPLE.includes(k as HandbookPerson)) throw new Error(`handbook: a mention of the unknown person "${k}"`)
    return `](user:${user(k as HandbookPerson).id})`
  })
  const block = (b: unknown): unknown => {
    if (typeof b === 'string') return md(b)
    const o = b as Record<string, unknown>
    if (typeof o.library === 'string') { const { library: key, ...rest } = o; return { ...rest, asset: { _type: 'reference', _ref: library[key as LibraryFile] } } }
    if (o._type === 'inlineImage') { const { image: key, ...rest } = o; return { ...image(key as string), ...rest, _type: 'inlineImage' } }
    if (o._type === 'gallery') return { ...o, images: (o.images as { image: string }[]).map(({ image: key, ...rest }) => ({ ...image(key), ...rest })) }
    if ((o._type === 'file' || o._type === 'audio') && typeof o.file === 'string') { const { file: key, ...rest } = o; return { ...rest, asset: { _type: 'reference', _ref: files[key as string] } } }
    return o
  }
  const attributes = (p: HandbookPage): Record<string, unknown> => {
    const minutes = readingTime(p)
    return {
      title: p.title, summary: p.summary, order: p.order, icon: p.icon, state: p.state,
      ...(p.parent ? { parent: handbookId(p.parent) } : {}),
      ...(p.owner ? { owner: user(p.owner).id } : {}),
      ...(p.team ? { team: p.team } : {}),
      ...(p.audience ? { audience: p.audience } : {}),
      ...(p.tags ? { tags: p.tags } : {}),
      ...(p.reviewedAt ? { reviewedAt: p.reviewedAt } : {}),
      ...(p.reviewDue ? { reviewDue: p.reviewDue } : {}),
      ...(minutes ? { readingTime: minutes } : {}),
      ...(p.confidential !== undefined ? { confidential: p.confidential } : {}),
      ...(p.related ? { related: p.related.map(handbookId) } : {}),
      ...(p.sourceUrl ? { sourceUrl: p.sourceUrl } : {}),
      ...(p.cover ? { cover: { ...image(p.cover.image), hotspot: p.cover.hotspot } } : {}),
      ...(p.priority ? { priority: p.priority } : {}),
      ...(p.meeting ? meetingFields(p.meeting, (k) => user(k).id) : {}),
      body: p.body.map(block),
    }
  }

  // Published pages first (one batch, so parents and related pages resolve), then the new pages being written, then the
  // newer drafts of published pages.
  // TES-482 (N4): the synced blocks' originals first, published, so the pages that show them resolve.
  app.content.actions(hctx, HANDBOOK_SNIPPETS.map((s) => ({ actionType: 'create' as const, type: 'snippet', id: snippetId(s.id), attributes: { title: s.title, body: s.body } })))
  app.content.actions(hctx, HANDBOOK_SNIPPETS.map((s) => ({ actionType: 'publish' as const, id: snippetId(s.id) })))
  const published = HANDBOOK_PAGES.filter((p) => p.draft?.kind !== 'new')
  const mentionsQuiet = { quietEmails: true } // TES-482 (N3): mentions notify under the bell, no email from the seed
  app.content.actions(hctx, published.map((p) => ({ actionType: 'create' as const, type: 'handbook', id: handbookId(p.id), attributes: attributes(p) })), mentionsQuiet)
  // TES-891: the demo admin publishes one page on its own, so it is among the pages they work with on the Notes screen (a
  // batch is one entry of the activity log, without its documents).
  const own = 'monthly-review'
  app.content.actions(hctx, published.filter((p) => p.id !== own).map((p) => ({ actionType: 'publish' as const, id: handbookId(p.id) })))
  app.content.actions(hctx, [{ actionType: 'publish', id: handbookId(own) }])
  for (const p of HANDBOOK_PAGES) {
    if (p.draft?.kind === 'new') app.content.actions(as(p.draft.by), [{ actionType: 'create', type: 'handbook', id: handbookId(p.id), attributes: attributes(p) }], mentionsQuiet)
  }
  await new Promise((r) => setTimeout(r, 5)) // the newer drafts are later than the published versions
  for (const p of HANDBOOK_PAGES) {
    if (p.draft?.kind !== 'changed') continue
    const set = Object.fromEntries(Object.entries(p.draft.set).map(([k, v]) => [k, typeof v === 'string' && k === 'body' ? md(v) : v]))
    app.content.actions(as(p.draft.by), [{ actionType: 'edit', id: handbookId(p.id), patch: { set } }], mentionsQuiet)
  }

  // TES-482 (N1): the templates (Handbook page, Meeting notes, Project brief with three child pages, Weekly report, Post
  // brief): drafts marked as templates, published so they read as finished. Placeholders stay as written ("@me",
  // "@today+180d", "$parent") and fill in when a page is made from them.
  const templateAttributes = (t: (typeof HANDBOOK_TEMPLATES)[number]): Record<string, unknown> => ({
    _template: true, ...(t.description ? { _templateDescription: t.description } : {}),
    title: t.title, icon: t.icon, order: t.order, ...(t.summary ? { summary: t.summary } : {}), ...(t.state ? { state: t.state } : {}),
    ...(t.parent ? { parent: handbookId(t.parent) } : {}),
    ...(t.owner ? { owner: t.owner } : {}), ...(t.team ? { team: t.team } : {}), ...(t.tags ? { tags: t.tags } : {}),
    ...(t.reviewedAt ? { reviewedAt: t.reviewedAt } : {}), ...(t.reviewDue ? { reviewDue: t.reviewDue } : {}),
    ...(t.related ? { related: [{ _type: 'reference', _key: 'parent', _ref: t.related }] } : {}),
    ...(t.priority ? { priority: t.priority } : {}),
    ...(t.meeting ? meetingFields(t.meeting, (k) => user(k).id) : {}),
    body: t.body.map(block),
  })
  for (const t of HANDBOOK_TEMPLATES) if (t.parent && !templateIds.has(t.parent)) throw new Error(`handbook: template ${t.id} sits under the unknown template "${t.parent}"`)
  app.content.actions(hctx, HANDBOOK_TEMPLATES.map((t) => ({ actionType: 'create' as const, type: 'handbook', id: handbookId(t.id), attributes: templateAttributes(t) })))
  app.content.actions(hctx, HANDBOOK_TEMPLATES.map((t) => ({ actionType: 'publish' as const, id: handbookId(t.id) })))
  templates(app).setDefault(hctx, 'handbook', handbookId(HANDBOOK_DEFAULT_TEMPLATE))

  // TES-482 (N2): the backlog items of a few pages, published. Their due dates follow the day of the seed, so *Technical
  // SEO checks* always has an overdue item and *Internal linking* open ones that are not due yet.
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
  for (const t of HANDBOOK_BACKLOG) if (!ids.has(t.page)) throw new Error(`handbook: backlog item ${t.id} belongs to the unknown page "${t.page}"`)
  app.content.actions(hctx, HANDBOOK_BACKLOG.map((t) => ({ actionType: 'create' as const, type: 'backlogItem', id: backlogId(t.id), attributes: {
    title: t.title, status: t.status, assignee: user(t.assignee).id, points: t.points, page: handbookId(t.page), notes: t.notes, ...(t.due !== undefined ? { due: day(t.due) } : {}),
  } })))
  app.content.actions(hctx, HANDBOOK_BACKLOG.map((t) => ({ actionType: 'publish' as const, id: backlogId(t.id) })))

  const views = new ViewService(app)
  for (const [id, v] of Object.entries(HANDBOOK_VIEWS)) views.put(hctx, id, HANDBOOK_VIEW_TEMPLATES[id] ? { ...v, template: handbookId(HANDBOOK_VIEW_TEMPLATES[id]) } : v)

  // TES-482 (N1): a repeating template: every Monday at 08:30 the week's meeting notes under Meeting notes. Off until
  // someone turns it on (Automations), so the demo does not grow by itself.
  if (moduleEnabled(app, 'automations', pid)) {
    automations(app).save(hctx, { id: 'weekly-editorial-notes', title: 'Weekly editorial notes', description: 'Every Monday morning, a Meeting notes page for the weekly editorial under Team rituals › Meeting notes. Off until you turn it on.',
      trigger: { type: 'schedule', cron: '30 8 * * 1', timezone: 'Europe/Bratislava' },
      steps: [{ id: 'notes', type: 'content.from_template', title: 'Meeting notes from the template', with: { template: handbookId('template-meeting-notes'), parent: handbookId('meeting-notes'), attributes: { title: 'Weekly editorial' } } }] } as never)
  }

  // TES-521: the comment threads of the handbook, posts and a page-builder page are in src/cli/seed/comments.ts.
}
