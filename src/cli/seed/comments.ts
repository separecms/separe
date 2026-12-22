// TES-521, feat/comment-attachments: the demo's comment threads (docs/getting-started/demo/what-the-demo-shows.md,
// checked by test/demo-showcase.test.ts). Written as the people of the demo team (and one by the Demo agent token), on
// handbook pages, posts and a page-builder page: threads on the whole document, on a field, on a block of text with a quoted selection, on an object block (a table, a callout),
// on a page-builder section; mentions of different people, replies, an edited comment, a resolved thread, Markdown (a
// list, a link, code), attachments (a screenshot drawn here, a PDF), reactions, and threads that wait for the demo
// admin (demo@example.com) so "Waiting for me" shows something, and one comment in the Trash (TES-649: Trash ›
// Comments). No email goes out from the seed.
import sharp from 'sharp'
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { ApiToken, User } from '../../store/types.ts'
import { resolveAccess } from '../../auth/permissions.ts'
import { comments } from '../../comments/service.ts'
import { commentAttachments } from '../../workspace/attachments.ts'
import { personMayRead } from '../../workspace/mentions.ts'

type Person = 'admin' | 'editor' | 'contributor' | 'developer' | 'translator'
type Block = { _key?: string; _type?: string; children?: { text?: string }[] }

/** A screenshot-like image: a browser window with the Studio's sign-in form and a cut-off header, drawn with no network. */
async function screenshot(): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600" font-family="Helvetica, Arial, sans-serif">
    <rect width="960" height="600" rx="14" fill="#f4f5fb"/>
    <rect width="960" height="44" rx="14" fill="#e3e6f3"/><rect y="30" width="960" height="14" fill="#e3e6f3"/>
    <circle cx="26" cy="22" r="7" fill="#ff5f57"/><circle cx="50" cy="22" r="7" fill="#febc2e"/><circle cx="74" cy="22" r="7" fill="#28c840"/>
    <rect x="160" y="11" width="640" height="22" rx="11" fill="#ffffff"/><text x="180" y="27" font-size="13" fill="#6b7080">demo.separe.dev/admin/login</text>
    <rect x="0" y="44" width="960" height="34" fill="#2b3fd8"/><text x="24" y="67" font-size="16" fill="#fff" font-weight="bold">Separe Stud</text>
    <rect x="300" y="140" width="360" height="330" rx="12" fill="#ffffff" stroke="#d9dcea"/>
    <text x="330" y="190" font-size="22" fill="#1b1d29" font-weight="bold">Sign in</text>
    <text x="330" y="228" font-size="13" fill="#6b7080">Email</text><rect x="330" y="236" width="300" height="38" rx="6" fill="#fff" stroke="#c9cddf"/>
    <text x="330" y="298" font-size="13" fill="#6b7080">Password</text><rect x="330" y="306" width="300" height="38" rx="6" fill="#fff" stroke="#c9cddf"/>
    <rect x="330" y="372" width="300" height="40" rx="6" fill="#2b3fd8"/><text x="452" y="398" font-size="15" fill="#fff">Continue</text>
    <rect x="320" y="132" width="340" height="56" rx="8" fill="none" stroke="#e5484d" stroke-width="4" stroke-dasharray="10 6"/>
    <text x="690" y="166" font-size="15" fill="#e5484d" font-weight="bold">Old SSO button is gone</text>
  </svg>`
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer())
}

const textOf = (b: Block) => (b.children ?? []).map((c) => c.text ?? '').join('')

export async function seedComments(app: App, { ctx, owner, people, agentToken, pdf }: { ctx: Ctx; owner: User; people: Record<string, User>; agentToken?: ApiToken; pdf: (title: string) => Uint8Array }) {
  const pid = ctx.project.id
  const user = (k: Person): User => (k === 'admin' ? owner : people[k] ?? owner)
  const as = (k: Person): Ctx => ({ ...ctx, access: resolveAccess({ kind: 'user', user: user(k) }, pid, () => 'owner') })
  const cs = comments(app)
  const files = commentAttachments(app)
  const quiet = { emails: false }
  const raw = app.store.load(ctx.ds)
  const doc = (id: string) => raw.get(`drafts.${id}`) ?? raw.get(id)
  const blocks = (id: string, field = 'body') => ((doc(id)?.[field] ?? []) as Block[])
  // A mention only of someone who may read the page (a second Demo site on a server whose admin is not its member).
  const canRead = (k: Person, id: string) => { const d = doc(id); return !!d && personMayRead(app, ctx.project, ctx.ds, user(k), d) }
  const mention = (k: Person, id: string) => (canRead(k, id) ? `<@${user(k).id}>` : `@${user(k).name || 'the team'}`)

  // ---------------------------------------------------------------- Onboarding (handbook): the TES-521 threads
  const onboarding = 'handbook-onboarding'
  const target = blocks(onboarding).find((b, i) => i > 0 && b._type === 'block' && b._key && b.children?.some((c) => c.text?.trim()))
  const first = cs.add(as('editor'), { documentId: onboarding, body: `Could we add the VPN step here? New starters asked twice last month. ${mention('developer', onboarding)}`,
    anchor: { field: 'body', ...(target?._key ? { block: target._key, text: textOf(target).slice(0, 80) } : {}) } }, quiet)
  cs.add(as('developer'), { threadId: first.comment.id, body: 'Yes, I will write it this week and link the IT page.' }, quiet)
  const reviewed = cs.add(as('admin'), { documentId: onboarding, body: `Reviewed for the winter intake. ${mention('editor', onboarding)} please check the buddy section before Monday.` }, quiet)
  const done = cs.add(as('contributor'), { documentId: onboarding, body: 'The summary still says "two weeks"; onboarding takes one week now.', anchor: { field: 'summary' } }, quiet)
  cs.add(as('editor'), { threadId: done.comment.id, body: 'Fixed, thanks.' }, quiet)
  cs.resolve(as('editor'), done.comment.id, true)
  // The plan table (an object block) has a thread too, shown with an indicator next to the table.
  const plan = blocks(onboarding).find((b) => b._type === 'table')
  if (plan?._key) cs.add(as('contributor'), { documentId: onboarding, body: 'Day 3 says "Shadow a review", but reviews moved to Thursdays. Should this row move?', anchor: { field: 'body', block: plan._key } }, quiet)
  cs.react(as('editor'), reviewed.comment.id, '👍', true)
  cs.react(as('developer'), reviewed.comment.id, '👍', true)

  // ---------------------------------------------------------------- Accounts and access (handbook)
  // A thread on the words "Asking for more" (a text selection), with a screenshot, a list, a link and code, that
  // mentions the demo admin and waits for them; an edited comment; a thread on the warning callout.
  const accounts = 'handbook-accounts-and-access'
  const asking = blocks(accounts).find((b) => b._type === 'block' && textOf(b).includes('Asking for more'))
  const shot = await files.upload(as('developer'), await screenshot(), 'sign-in-screen.png')
  const sso = cs.add(as('developer'), { documentId: accounts,
    body: `Two things before the next review, ${mention('admin', accounts)}:\n\n1. The **SSO button** in the screenshot is gone since the update\n2. The request form moved: [IT requests](https://example.com/it/requests)\n\nThe group for new editors is now \`editors-2026\`.`,
    anchor: { field: 'body', ...(asking?._key ? { block: asking._key, text: 'Asking for more' } : {}) }, attachments: [shot.id] }, quiet)
  cs.react(as('editor'), sso.comment.id, '👀', true)
  const callout = blocks(accounts).find((b) => b._type === 'callout')
  if (callout?._key) {
    const c = cs.add(as('editor'), { documentId: accounts, body: 'I checked the member list against Settings › Members: two people left in October.', anchor: { field: 'body', block: callout._key } }, quiet)
    cs.edit(as('editor'), c.comment.id, { body: 'I checked the member list against *Settings › Members*: two people left in October, and one moved to the translators.' })
  }

  // ---------------------------------------------------------------- Style rules (handbook): the discussion below the page
  const style = 'handbook-style-rules'
  if (doc(style)) {
    const guide = await files.upload(as('editor'), pdf('Style guide 2026 (draft)'), 'style-guide-2026.pdf')
    const d = cs.add(as('editor'), { documentId: style, body: 'The 2026 style guide draft is attached. Please read the section on numbers before Friday.', attachments: [guide.id] }, quiet)
    cs.add(as('developer'), { threadId: d.comment.id, body: 'The German site writes *1.000* for a thousand; can the guide say that numbers follow the language?' }, quiet)
    cs.add(as('contributor'), { threadId: d.comment.id, body: `Agreed. ${mention('editor', style)} I can draft that paragraph.` }, quiet)
    cs.react(as('developer'), d.comment.id, '🎉', true)
    cs.react(as('contributor'), d.comment.id, '🙏', true)
  }

  // ---------------------------------------------------------------- Posts
  // Hello world: a document-level thread that mentions the demo admin (waiting for them), with a reply and reactions.
  if (doc('hello-world')) {
    const hw = cs.add(as('editor'), { documentId: 'hello-world', body: `Can we feature this on the home page next week? ${mention('admin', 'hello-world')} you have the final say.` }, quiet)
    cs.add(as('contributor'), { threadId: hw.comment.id, body: 'I would swap the image for the newer one first.' }, quiet)
    cs.react(as('contributor'), hw.comment.id, '👍', true)
    cs.react(as('developer'), hw.comment.id, '❤️', true)
  }
  // Connect an AI agent: the Demo agent (its project token) suggests a fix on a field; the editor resolves it.
  if (doc('connect-an-agent')) {
    const agentCtx: Ctx | null = agentToken ? { ...ctx, access: resolveAccess({ kind: 'token', token: agentToken }, pid, () => undefined) } : null
    try {
      const a = cs.add(agentCtx ?? as('admin'), { documentId: 'connect-an-agent', anchor: { field: 'title' },
        body: 'The title has 71 characters; search results cut it after about 60. Suggestion: **Connect an AI agent to Separe in five minutes**.' }, quiet)
      cs.add(as('editor'), { threadId: a.comment.id, body: 'Good catch, shortened.' }, quiet)
      cs.resolve(as('editor'), a.comment.id, true)
    } catch { /* the agent token may not read posts in a trimmed demo */ }
  }
  // Type for long articles: the demo admin started a thread on a quoted sentence with a PDF; the editor answered last,
  // so it waits for the admin.
  if (doc('type-for-long-articles')) {
    const body = blocks('type-for-long-articles')
    const b = body.find((x) => x._type === 'block' && textOf(x).length > 40)
    const brief = await files.upload(as('admin'), pdf('Typography brief'), 'typography-brief.pdf')
    const t = cs.add(as('admin'), { documentId: 'type-for-long-articles', body: 'Does this match the typography brief (attached)? The line length looks long on wide screens.',
      anchor: { field: 'body', ...(b?._key ? { block: b._key, text: textOf(b).split(/(?<=[.!?])\s/)[0].slice(0, 120) } : {}) }, attachments: [brief.id] }, quiet)
    cs.add(as('editor'), { threadId: t.comment.id, body: 'It does, except the measure: the brief says `max-width: 68ch`, the site uses 75ch. Should I change the post or the site?' }, quiet)
  }

  // ---------------------------------------------------------------- A page-builder page: a thread on a section
  const home = doc('home') as { sections?: { _key?: string; _type?: string }[] } | undefined
  const hero = home?.sections?.find((s) => s._key)
  if (hero?._key) {
    const s = cs.add(as('contributor'), { documentId: 'home', anchor: { field: 'sections', block: hero._key },
      body: `This section's call to action still says "Start free trial". ${mention('developer', 'home')} is the trial page coming back, or should it say "Book a demo"?` }, quiet)
    cs.add(as('developer'), { threadId: s.comment.id, body: 'The trial page is gone for good. "Book a demo" it is.' }, quiet)
    cs.react(as('contributor'), s.comment.id, '✅', true)
  }

  // ---------------------------------------------------------------- TES-649: a comment the demo admin moved to the Trash
  const old = cs.add(as('admin'), { documentId: onboarding, body: 'Reminder to myself: the old VPN guide moved to the IT wiki.' }, quiet)
  cs.trash(as('admin'), old.comment.id)
}
