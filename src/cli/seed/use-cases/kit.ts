// The demo's use-case projects (./index.ts): what every one of them needs, in one place. A project file
// (./<name>.ts) describes its schema and content and calls these helpers; nothing here knows a project.
//
// Every content write goes through ContentService (app.content.actions), the releases service or the form intake, as
// the person the helper names, so the history, the inbox and the activity read like a team's work. Pictures are drawn
// here from SVG (no files in the repository, no network) and uploaded like an editor's upload.
import { assetFolders } from '../../../media/folders.ts'
import sharp from 'sharp'
import type { App } from '../../../server/context.ts'
import type { Ctx } from '../../../content/service.ts'
import type { Action } from '../../../content/types.ts'
import type { FieldDef, SchemaDefinition, TypeDef } from '../../../schema/types.ts'
import type { Structure } from '../../../structure/types.ts'
import type { Project, Role, User } from '../../../store/types.ts'
import { moduleEnabled, type ModuleName } from '../../../modules.ts'
import { personOf, resolveAccess } from '../../../auth/permissions.ts'
import { structureService } from '../../../structure/service.ts'
import { ViewService, type ViewInput } from '../../../views/service.ts'
import { comments } from '../../../comments/service.ts'
import { personMayRead } from '../../../workspace/mentions.ts'
import { notify } from '../../../inbox/notify.ts'
import { submitForm } from '../../../forms/submit.ts'
import { commitPrivate } from '../../../forms/retention.ts'
import { saveFormSettings } from '../../../forms/settings.ts'
import { saveInstruction, instructionStore, scopeIdOf } from '../../../ai/instructions/service.ts'
import type { Principal } from '../../../auth/permissions.ts'
import { discussions as discussionService, type DCtx } from '../../../discussions/service.ts'
import { notes as noteService } from '../../../notes/service.ts'
import { Dashboards, projectPlace } from '../../../dashboards/service.ts'
import type { DemoPinTool } from '../pins.ts'

/** The demo people a project can name (src/cli/seed/people.ts DEMO_TEAM keys), plus `admin`: the demo's owner. */
export type PersonKey = 'admin' | 'mira' | 'leo' | 'sam' | 'lena' | 'henrik' | 'priya' | 'jonas' | 'elif' | 'amara' | 'kenji' | 'sofia' | 'ines' | 'rahul' | 'anna'

/** One use-case project of the demo organization: what it is, how it is set up and how its content is written. */
export interface UseCase {
  /** A stable key (`company`); the project file is ./<key>.ts. */
  key: string
  /** The use case on separe.dev it shows (`/use-cases/<case>`). */
  case: string
  /** The project's name in the demo organization: short and plain (it is how `--refresh` finds the project). */
  name: string
  /** One sentence: what a prospect sees in it (the seed's summary and docs/getting-started/demo/what-the-demo-shows.md). */
  summary: string
  /** Nothing public: the production dataset is private, so anonymous callers and the website read nothing. */
  private: boolean
  /** The optional modules this project uses; every other module is off in it (src/modules.ts). */
  modules: ModuleName[]
  /** Plugins, and parts of plugins, this project turns on (the ones off in new projects, such as `menus` or `seo.images`). */
  plugins?: string[]
  /** Settings of those plugins, by plugin name, as Settings › Modules & plugins stores them. */
  pluginOptions?: Record<string, Record<string, unknown>>
  /**
   * The tools pinned to the sidebar of the person who opens the Studio (the project's owner), one to three that fit
   * the project and differ from the other projects' (../pins.ts). A tool that is off in the project is left out.
   */
  pins: readonly DemoPinTool[]
  /** The demo people who work in it and their role. The demo's owner is the project's owner. */
  members: Partial<Record<Exclude<PersonKey, 'admin'>, Role>>
  /** The project's settings (sites, languages and URLs, time zone) written before the schema. */
  settings?: Record<string, unknown>
  /** Writes the schema, the content and the rest (./<key>.ts). */
  seed(k: UseCaseKit): Promise<void>
}

/** What a project file gets: the project, a ctx as the owner and helpers that write the way the Demo site's seed does. */
export interface UseCaseKit {
  app: App
  project: Project
  /** The production dataset, as the demo's owner. */
  ctx: Ctx
  owner: User
  /** A demo person (or the owner when that person is not on this server). */
  user(k: PersonKey): User
  /** The production dataset as that person, with the owner's rights (the history names them). */
  as(k: PersonKey): Ctx
  /**
   * Is the module on in this project? An instance (or organization) can have it off, `demo --organization` on a real
   * server, say: the seed then leaves out what needs it, as the Demo site does. The kit's own helpers check it.
   */
  enabled(m: ModuleName): boolean
  /** `YYYY-MM-DD`, `days` from the seed (negative: before). */
  day(days: number): string
  /** An ISO time `days` from the seed at `hour` UTC (default: the seed's time of day). */
  at(days: number, hour?: number): string
  /**
   * Saves the schema as code deploys it (owner "code"). Fields of plugin types this server lacks (the SEO plugin's
   * `seo` and `seoSite` while it is off) are left out, as the Demo site does.
   */
  schema(def: SchemaDefinition): void
  /** The desk structure, as code deploys it. */
  structure(s: Structure): void
  /** Saved views by id (a type's tabs in the document list). */
  views(views: Record<string, ViewInput>, headers?: Record<string, { description?: string }>): void
  /** Creates and publishes documents (one batch, so references between them resolve), as `by` (default: the owner). */
  publish(docs: Doc[], by?: PersonKey): void
  /** Creates drafts (never published), as `by`. */
  draft(docs: Doc[], by?: PersonKey): void
  /** Runs content actions as `by`. */
  actions(actions: Action[], by?: PersonKey): void
  /** Draws SVG pictures (width × height of the SVG) and uploads them in parallel; returns image values by key. */
  pictures(list: Record<string, Picture>, opts?: { private?: boolean }): Promise<Record<string, ImageValue>>
  /** A one-page PDF with a title, uploaded as a file (a datasheet, a policy); returns the file value. */
  pdfFile(title: string, filename: string, opts?: { private?: boolean; /** A media folder's id (`folder`). */ folder?: string }): Promise<{ _type: 'file'; asset: { _type: 'reference'; _ref: string } }>
  /** A folder at the top of the media library; `private`: the files in it are for the team only. Returns its id. */
  folder(name: string, opts?: { private?: boolean }): string
  /**
   * A comment thread on a document as `by`, with replies; `@admin` in a body mentions the demo's owner (Waiting for me),
   * `@mira` and the others the demo people. The first post may anchor to a field, a block of it and the words quoted.
   * `react` adds a reaction to the first post, `resolve` resolves the thread as the last writer.
   */
  comment(documentId: string, thread: { by: PersonKey; body: string; field?: string; block?: string; text?: string }[], opts?: { react?: [PersonKey, string]; resolve?: boolean }): void
  /** An inbox item for the demo's owner: `by` asks for a review of a document. */
  askReview(by: PersonKey, doc: { id: string; type: string; title: string }, text: string): void
  /** A form's settings (statuses, retention, notify) as in Submissions › settings. */
  formSettings(type: string, settings: Record<string, unknown>): void
  /** Form submissions through the real intake (anonymous, from the website), then triaged like a team would. */
  submissions(type: string, list: Submission[]): Promise<string[]>
  /** A project instruction for the AI assistant and agents (Settings › AI › Instructions). */
  instruction(body: { slug: string; title: string; body: string; activation?: 'auto' | 'on_request'; appliesTo?: { types?: string[] }; description?: string }): void
  /** A Portable Text block with stable keys (`style`: normal, h2, h3, blockquote). */
  block(text: string, style?: string): Record<string, unknown>
  /** A reference value with a `_key`, for arrays. */
  ref(id: string, key?: string): { _type: 'reference'; _ref: string; _key: string }
  /** A one-page PDF's bytes. */
  pdf(title: string): Uint8Array
  /**
   * The project dashboard, deployed from code (Managed in code) as the Demo site's is: the Intro banner first (its own
   * section, key `welcome`, widget key `intro`), then the sections. Keys are unique across sections and widgets. A
   * widget this server does not have (a plugin's, off here) is left out.
   */
  dashboard(d: { intro: IntroSettings; sections: DashboardSectionInput[] }): void
  /** Team discussions (the discussions part): categories and threads with replies, as the people named. No email. */
  discussions(d: { categories: { key: string; name: string; description: string; color: string }[]; threads: Thread[] }): void
  /** Team notes (the notes part): a notebook and notes in it, shared with the project or personal. No email. */
  notes(d: { notebook: { id: string; title: string; icon: string; description: string; by: PersonKey }; notes: NoteSeed[] }): void
}

/** The Intro widget's settings (src/dashboards/widgets/intro.ts). */
export interface IntroSettings {
  eyebrow?: string; title: string; body: string; image?: string; layout?: 'image-right' | 'image-left' | 'none'; tone?: 'default' | 'brand'
  ctas?: { label: string; url: string }[]
}
export interface DashboardSectionInput { key: string; title?: string; widgets: { key: string; widget: string; width: number; title?: string; settings?: Record<string, unknown> }[] }
/** One discussion: who starts it and when (days from the seed), its replies, the reply that answered it, a pin, a reaction. */
export interface Thread {
  by: PersonKey; title: string; category: string; body: string; days: number
  replies?: [PersonKey, string, number][]
  /** The index of the reply marked as the answer. */
  answer?: number
  pinned?: boolean
  /** A reaction to the first post. */
  react?: [PersonKey, string]
}
export interface NoteSeed {
  id: string; by: PersonKey; title: string; body: string; days: number; icon?: string
  visibility?: 'shared' | 'personal'; pinned?: boolean
  /** Documents it is linked to (ids). */
  links?: string[]
}

/** A document to write: `_id`, `_type` and its fields. */
export type Doc = { _id: string; _type: string } & Record<string, unknown>
export type ImageValue = { _type: 'image'; asset: { _type: 'reference'; _ref: string }; alt?: string }
export interface Picture { svg: string; alt: string; title?: string; width?: number; height?: number }
export interface Submission {
  /** The fields as the website sends them (the form's consent checkbox, when it has one, is ticked for all). `+N` dates are N days after the seed. */
  fields: Record<string, unknown>
  /** The page the form was on. */
  page: string
  /** The heading above the form. */
  formTitle?: string
  /** Its status in Submissions (default `new`). */
  status?: string
  /** Hours before the seed it arrived. */
  hoursAgo: number
  /** Who works on it, with a follow-up `followUp` days from the seed and an internal note. */
  assignee?: PersonKey
  followUp?: number
  note?: string
  /** An uploaded PDF (a CV): the field, its file name and the title printed on it. */
  file?: { field: string; name: string; title: string }
}

/** Builds the kit of one project (./index.ts). */
export function useCaseKit(app: App, project: Project, owner: User, people: Partial<Record<PersonKey, User>>, now = Date.now()): UseCaseKit {
  const ds = app.dataset(project)
  const user = (k: PersonKey): User => (k === 'admin' ? owner : people[k] ?? owner)
  const as = (k: PersonKey): Ctx => ({ project: app.project(project.id), ds, access: resolveAccess({ kind: 'user', user: user(k) }, project.id, () => 'owner') })
  const ctx = as('admin')
  let n = 0
  const key = () => `k${(++n).toString(36)}`
  const create = (docs: Doc[]): Action[] => docs.map(({ _id, _type, ...attributes }) => ({ actionType: 'create' as const, type: _type, id: _id, attributes }))
  const kit: UseCaseKit = {
    app, project, ctx, owner, user, as,
    day: (days) => new Date(now + days * 86_400_000).toISOString().slice(0, 10),
    at: (days, hour) => { const d = new Date(now + days * 86_400_000); if (hour !== undefined) d.setUTCHours(hour, 0, 0, 0); return d.toISOString() },
    schema(def) {
      const available = new Set((app.schemas.pluginTypes?.(project.id) ?? []).map((t) => t.name))
      app.schemas.save(project.id, withPluginTypes(def, available), { author: owner.id, force: true, via: 'code' })
    },
    structure(s) { structureService(app).save(project.id, s, { author: owner.id, via: app.schemas.owner(project.id) }) }, // TES-945: the shop's schema is edited in the Studio
    views(views, headers = {}) {
      const svc = new ViewService(app)
      for (const [id, v] of Object.entries(views)) svc.put(ctx, id, v)
      for (const [type, h] of Object.entries(headers)) svc.headers.set(ctx, type, h)
    },
    publish(docs, by = 'admin') {
      if (!docs.length) return
      app.content.actions(as(by), create(docs), { quietEmails: true })
      app.content.actions(as(by), docs.map((d) => ({ actionType: 'publish' as const, id: d._id })))
    },
    draft(docs, by = 'admin') { if (docs.length) app.content.actions(as(by), create(docs), { quietEmails: true }) },
    actions(actions, by = 'admin') { app.content.actions(as(by), actions, { quietEmails: true }) },
    async pictures(list, opts = {}) {
      const entries = Object.entries(list)
      const bytes = await Promise.all(entries.map(([, p]) => render(p)))
      const docs = await Promise.all(entries.map(([k, p], i) => app.uploadAsset(ctx, bytes[i], { kind: 'image', filename: `${k}.jpg`, altText: p.alt, title: p.title ?? p.alt, ...(opts.private ? { private: true } : {}) })))
      return Object.fromEntries(entries.map(([k, p], i) => [k, { _type: 'image' as const, asset: { _type: 'reference' as const, _ref: docs[i].document._id }, alt: p.alt }]))
    },
    async pdfFile(title, filename, opts = {}) {
      const r = await app.uploadAsset(ctx, onePagePdf(title), { kind: 'file', filename, title, ...(opts.private ? { private: true } : {}), ...(opts.folder ? { folder: opts.folder } : {}) })
      return { _type: 'file', asset: { _type: 'reference', _ref: r.document._id } }
    },
    folder: (name, opts = {}) => assetFolders(app).create(ctx, { name, ...(opts.private ? { visibility: 'private' as const } : {}) }).folder.id,
    enabled: (m) => moduleEnabled(app, m, project.id),
    comment(documentId, thread, opts) {
      if (!moduleEnabled(app, 'workspace.comments', project.id)) return
      const cs = comments(app)
      // A mention of someone who may not read the document (an account without a password on a refresh's throwaway
      // instance, say) stays a plain name: the comment service refuses such a mention.
      const store = app.store.load(ds)
      const doc = (store.get(documentId) ?? store.get(`drafts.${documentId}`)) as Parameters<typeof personMayRead>[4] | undefined
      const mention = (u: User | undefined, k: string) => u && doc && personMayRead(app, app.project(project.id), ds, u, doc) ? `<@${u.id}>` : (u?.name ?? k)
      const body = (s: string) => s.replace(/@admin\b/g, () => mention(owner, 'admin')).replace(/@(mira|leo|sam|lena|henrik|priya|jonas|elif|amara|kenji|sofia|ines|rahul|anna)\b/g, (_, k: PersonKey) => mention(people[k], k))
      const [first, ...replies] = thread
      const anchor = first.field ? { field: first.field, ...(first.block ? { block: first.block } : {}), ...(first.text ? { text: first.text } : {}) } : null
      const root = cs.add(as(first.by), { documentId, body: body(first.body), ...(anchor ? { anchor } : {}) }, { emails: false })
      for (const r of replies) cs.add(as(r.by), { threadId: root.comment.id, body: body(r.body) }, { emails: false })
      if (opts?.react) cs.react(as(opts.react[0]), root.comment.id, opts.react[1], true)
      if (opts?.resolve) cs.resolve(as(thread[thread.length - 1].by), root.comment.id, true)
    },
    askReview(by, doc, text) {
      const u = user(by)
      notify(app, [owner], { kind: 'review.requested', key: `use-case:${doc.id}:review`, projectId: project.id, dataset: ds.name, email: false,
        actor: { kind: 'user', id: u.id, label: u.name || u.email },
        subject: { title: `${u.name || u.email} asks you to review “${doc.title}”`, text, path: `content/${doc.type}/${doc.id}`, documentId: doc.id, type: doc.type } })
    },
    formSettings(type, settings) { saveFormSettings(app, project.id, type, settings, { envRefs: true }) },
    async submissions(type, list) {
      if (!moduleEnabled(app, 'forms', project.id)) return []
      const anon = resolveAccess({ kind: 'anonymous' }, project.id, () => undefined)
      // The form's consent checkbox, when it has one, is ticked in every submission.
      const form = app.schemas.get(project.id).def.types.find((t) => t.name === type)
      const consent = form?.fields?.find((f) => f.type === 'boolean' && (f.options as { consent?: unknown } | undefined)?.consent)?.name
      const ids: string[] = []
      for (const [i, s] of list.entries()) {
        const fields = { ...(s.formTitle ? { _formTitle: s.formTitle } : {}), _page: s.page, ...relativeDates(s.fields, now), ...(consent ? { [consent]: true } : {}) }
        const files = s.file ? [{ field: s.file.field, file: new File([onePagePdf(s.file.title) as BlobPart], s.file.name, { type: 'application/pdf' }) }] : []
        const r = await submitForm(app, app.project(project.id), ds, type, { fields, files, access: anon, ip: `198.51.100.${20 + i}`, userAgent: 'Mozilla/5.0 (Separe seed)', origin: null, selfOrigin: app.config.publicUrl })
        ids.push(r.id)
      }
      // One write for all: the received time, the status and the work on each (system metadata, as a triage in Submissions).
      const store = app.store.load(ds)
      commitPrivate(app, ctx, list.map((s, i) => {
        const doc = store.get(ids[i])!
        const receivedAt = new Date(now - s.hoursAgo * 3_600_000).toISOString()
        const who = s.assignee ? personOf(as(s.assignee).access) : null
        const work = who ? { assignee: who, assignedAt: receivedAt, assignedBy: personOf(ctx.access), ...(s.followUp !== undefined ? { followUp: kit.day(s.followUp) } : {}),
          ...(s.note ? { notes: [{ _key: `seed-note-${i}`, text: s.note, by: who, at: new Date(now - Math.max(1, s.hoursAgo - 4) * 3_600_000).toISOString() }] } : {}) } : {}
        return { ...doc, _submission: { ...(doc._submission as object), status: s.status ?? 'new', receivedAt, ...work } } as never
      }), 'seed')
      return ids
    },
    instruction(body) {
      if (!moduleEnabled(app, 'ai', project.id)) return
      if (instructionStore(app).bySlug('project', scopeIdOf({ level: 'project', projectId: project.id }), body.slug)) return
      saveInstruction(app, { actor: { kind: 'system', id: null, label: 'Demo seed' }, principal: { kind: 'user', user: owner } as Principal }, { level: 'project', projectId: project.id }, body as Record<string, unknown>, null)
    },
    block: (text, style = 'normal') => ({ _type: 'block', _key: key(), style, markDefs: [], children: [{ _type: 'span', _key: key(), text, marks: [] }] }),
    ref: (id, k) => ({ _type: 'reference', _ref: id, _key: k ?? id }),
    pdf: onePagePdf,
    dashboard({ intro, sections }) {
      const svc = new Dashboards(app)
      const known = new Set(svc.known('project').map((d) => d.id))
      const all = [{ key: 'welcome', widgets: [{ key: 'intro', widget: 'intro', width: 12, settings: intro as unknown as Record<string, unknown> }] }, ...sections]
        .map((x) => ({ ...x, widgets: x.widgets.filter((w) => known.has(w.widget)) })).filter((x) => x.widgets.length)
      const r = svc.deploy({ ...projectPlace(app, ctx.access), project: app.project(project.id) }, { sections: all })
      if (r.error) throw new Error(`The dashboard of ${project.name} does not deploy: ${r.code}: ${r.error}${r.hint ? ` (${r.hint})` : ''}`)
    },
    discussions({ categories, threads }) {
      if (!moduleEnabled(app, 'workspace.discussions', project.id)) return
      const svc = discussionService(app)
      const dctx = (p: PersonKey): DCtx => ({ project: app.project(project.id), access: as(p).access })
      let step = 0
      const when = (days: number, hour = 9) => { const t = new Date(kit.at(days, hour)); t.setUTCMinutes(step++); return t.toISOString() }
      const quiet = { emails: false }
      const cats = Object.fromEntries(categories.map((c) => [c.key, svc.createCategory(dctx('admin'), { name: c.name, description: c.description, color: c.color }).id]))
      for (const t of threads) {
        const d = svc.start(dctx(t.by), { title: t.title, categoryId: cats[t.category], body: activeMentions(t.body) }, { ...quiet, at: when(t.days) }).discussion
        const posts = (t.replies ?? []).map(([rb, rt, rd]) => svc.reply(dctx(rb), d.id, { body: activeMentions(rt) }, { ...quiet, at: when(rd, 13) }).post)
        if (t.answer !== undefined && posts[t.answer]) svc.update(dctx(t.by), d.id, { answerId: posts[t.answer].id }, { at: when(t.replies![t.answer][2], 14) })
        if (t.pinned) svc.update(dctx('admin'), d.id, { pinned: true }, { at: when(t.days, 10) })
        if (t.react) svc.react(dctx(t.react[0]), d.posts[0].id, t.react[1], true)
      }
    },
    notes({ notebook, notes: list }) {
      if (!moduleEnabled(app, 'workspace.notes', project.id)) return
      const svc = noteService(app)
      const nb = svc.createNotebook(as(notebook.by), { id: notebook.id, title: notebook.title, icon: notebook.icon, description: notebook.description }) as { id: string }
      for (const n of list) {
        const shared = n.visibility !== 'personal'
        svc.create(as(n.by), { title: n.title, ...(shared ? { notebook: nb.id } : {}), visibility: shared ? 'shared' : 'personal', ...(n.pinned ? { pinned: true } : {}), ...(n.icon ? { icon: n.icon } : {}),
          ...(n.links?.length ? { links: n.links } : {}), body: n.body }, { id: n.id, createdAt: kit.at(n.days), quiet: true })
      }
    },
  }
  /** @mira and the others as mentions of active accounts; an account without a password stays a plain name. */
  function activeMentions(s: string) {
    return s.replace(/@(admin|mira|leo|sam|lena|henrik|priya|jonas|elif|amara|kenji|sofia|ines|rahul|anna)\b/g, (_, p: PersonKey) => { const u = user(p); return u.status === 'active' ? `<@${u.id}>` : u.name })
  }
  return kit
}

/** The schema without the fields and members of plugin types this server does not have (the SEO plugin off). */
const PLUGIN_TYPES = new Set(['seo', 'seoSite'])
export function withPluginTypes(def: SchemaDefinition, available: Set<string>): SchemaDefinition {
  const missing = (type: string) => PLUGIN_TYPES.has(type) && !available.has(type)
  const strip = (fields: FieldDef[] | undefined): FieldDef[] | undefined => fields?.filter((f) => !missing(f.type)).map((f) => (f.of ? { ...f, of: f.of.filter((m) => !missing(m.type)) } : f))
  // The article editor's panels name fields: a panel loses the fields left out (a tree's built-in `parent` stays), and
  // a panel left empty goes.
  const panels = (t: TypeDef, fields: FieldDef[] | undefined) => {
    const editor = (t as { editor?: { panels?: { fields?: string[] }[] } }).editor
    if (!editor?.panels || !fields || !t.fields) return {}
    const kept = new Set(fields.map((f) => f.name))
    const gone = new Set(t.fields.map((f) => f.name).filter((n) => !kept.has(n)))
    if (!gone.size) return {}
    return { editor: { ...editor, panels: editor.panels.map((p) => ({ ...p, fields: (p.fields ?? []).filter((f) => !gone.has(f)) })).filter((p) => p.fields.length) } }
  }
  return { ...def, types: def.types.map((t: TypeDef) => { const fields = strip(t.fields); return { ...t, ...(t.fields ? { fields } : {}), ...panels(t, fields) } }) as TypeDef[] }
}

/** `+N` dates (N days after `now`) as YYYY-MM-DD; other values as they are. */
function relativeDates(fields: Record<string, unknown>, now: number): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === 'string' && /^\+\d+$/.test(v) ? new Date(now + Number(v.slice(1)) * 86_400_000).toISOString().slice(0, 10) : v]))
}

async function render(p: Picture): Promise<Uint8Array> {
  const w = p.width ?? 1600, h = p.height ?? 1067
  const svg = p.svg.trimStart().startsWith('<svg') ? p.svg : `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${p.svg}</svg>`
  return new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 84 }).toBuffer())
}

/** A one-page PDF with a heading, built by hand (correct xref offsets). */
export function onePagePdf(title: string): Uint8Array {
  const text = title.replace(/[()\\]/g, '').replace(/[^\x20-\x7e]/g, '-')
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET\nBT /F1 12 Tf 72 690 Td (Sample document of the Separe demo.) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Title (${text}) >>`,
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((x) => `${String(x).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(out)
}
