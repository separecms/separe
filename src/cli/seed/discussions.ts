// TES-585: the demo's project discussions (docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts). Three categories (Announcements, Questions, Ideas) and six threads written by the demo
// team over the last two weeks: a pinned announcement, a question with a marked answer, a locked thread, mentions,
// replies, files (images drawn here with no network, a PDF), reactions, discussions demo@example.com has not read, and
// one that waits for them (they are mentioned and have not written since). No email goes out from the seed.
import sharp from 'sharp'
import type { App } from '../../server/context.ts'
import type { Project, User } from '../../store/types.ts'
import { resolveAccess } from '../../auth/permissions.ts'
import { discussions, type DCtx } from '../../discussions/service.ts'

type Person = 'admin' | 'owner' | 'editor' | 'contributor' | 'developer' | 'translator' | 'viewer'

/** A file list as a screenshot: how image files are named before upload (drawn, no network). */
async function namingExample(): Promise<Uint8Array> {
  const rows = [['hero-winter-2026-2400w.jpg', '#1f8a4c', 'Good'], ['team-photo-berlin-office.jpg', '#1f8a4c', 'Good'], ['IMG_4821 (1).JPG', '#e5484d', 'Rename'], ['Final FINAL v3.png', '#e5484d', 'Rename']]
  const list = rows.map(([name, color, label], i) => {
    const y = 104 + i * 64
    return `<rect x="40" y="${y}" width="720" height="52" rx="8" fill="#ffffff" stroke="#d9dcea"/>
      <rect x="58" y="${y + 12}" width="36" height="28" rx="4" fill="#c9d2f5"/><text x="110" y="${y + 32}" font-size="17" fill="#1b1d29" font-family="Menlo, monospace">${name}</text>
      <rect x="630" y="${y + 12}" width="110" height="28" rx="14" fill="${color}"/><text x="685" y="${y + 31}" font-size="14" fill="#fff" text-anchor="middle">${label}</text>`
  }).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400" font-family="Helvetica, Arial, sans-serif">
    <rect width="800" height="400" rx="14" fill="#f4f5fb"/>
    <text x="40" y="60" font-size="24" fill="#1b1d29" font-weight="bold">Image file names</text>
    <text x="40" y="86" font-size="14" fill="#6b7080">lowercase, words joined by hyphens, what it shows, no camera numbers</text>${list}
  </svg>`
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer())
}

/** A sketch of the home page hero with a winter photo (drawn, no network). */
async function heroSketch(): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" font-family="Helvetica, Arial, sans-serif">
    <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#cfe3f7"/><stop offset="1" stop-color="#f2f6fb"/></linearGradient></defs>
    <rect width="960" height="540" fill="url(#sky)"/>
    <polygon points="0,420 180,230 300,330 460,170 640,350 780,260 960,400 960,540 0,540" fill="#ffffff" stroke="#b9c6d8" stroke-width="3"/>
    <polygon points="460,170 520,230 490,228 470,250 440,215" fill="#dde6f1"/>
    <rect x="0" y="0" width="960" height="64" fill="#ffffff" opacity="0.85"/><text x="32" y="41" font-size="20" fill="#2b3fd8" font-weight="bold">Separe</text>
    <text x="80" y="170" font-size="44" fill="#1b1d29" font-weight="bold">Content that keeps up</text>
    <text x="80" y="214" font-size="20" fill="#3d4152">with every season</text>
    <rect x="80" y="246" width="180" height="48" rx="8" fill="#2b3fd8"/><text x="170" y="277" font-size="17" fill="#fff" text-anchor="middle">Book a demo</text>
    <rect x="24" y="96" width="420" height="230" rx="10" fill="none" stroke="#e5484d" stroke-width="4" stroke-dasharray="12 7"/>
    <text x="460" y="120" font-size="16" fill="#e5484d" font-weight="bold">Text stays readable on the snow?</text>
  </svg>`
  return new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 82 }).toBuffer())
}

export async function seedDiscussions(app: App, { project, owner, people, pdf }: { project: Project; owner: User; people: Record<string, User>; pdf: (title: string) => Uint8Array }) {
  const svc = discussions(app)
  const user = (k: Person): User => (k === 'admin' ? owner : people[k] ?? owner)
  const as = (k: Person): DCtx => ({ project, access: resolveAccess({ kind: 'user', user: user(k) }, project.id, () => 'owner') })
  const admin = as('admin')
  // A mention only of someone who may read discussions (a second Demo site on a server whose admin is not its member).
  const mention = (k: Person) => (svc.canPersonRead(project, user(k)) ? `<@${user(k).id}>` : `@${user(k).name || 'the team'}`)
  const quiet = { emails: false }
  // The threads happened over the last two weeks: each post at its own time, oldest first.
  const now = Date.now()
  let step = 0
  const at = (daysAgo: number, hour = 10) => new Date(now - daysAgo * 864e5 + hour * 36e5 - 12 * 36e5 + (step++) * 60_000).toISOString()

  const cat = (name: string, description: string, color: string) => svc.createCategory(admin, { name, description, color }).id
  const announcements = cat('Announcements', 'News for the whole team: changes, dates and decisions.', 'blue')
  const questions = cat('Questions', 'Ask how something works. Mark the reply that answers it.', 'green')
  const ideas = cat('Ideas', 'Proposals for the website and the way we work.', 'amber')

  // ---------------------------------------------------------------- 1. a pinned announcement (read by the admin: they wrote last)
  const welcome = svc.start(admin, { title: 'Welcome to the team discussions', categoryId: announcements,
    body: `This is where we talk about the project as a team, away from the content itself.\n\n- **Announcements** for news and decisions\n- **Questions** when you are stuck: mark the reply that answers it\n- **Ideas** for proposals\n\nMention someone with @ to bring them in, and follow a discussion to hear about every reply. ${mention('editor')} ${mention('developer')}` }, { ...quiet, at: at(14, 9) }).discussion
  svc.update(admin, welcome.id, { pinned: true }, { at: at(14, 9) })
  const hi = svc.reply(as('editor'), welcome.id, { body: 'Great, this replaces the long email threads. I will post the editorial calendar updates here.' }, { ...quiet, at: at(14, 11) })
  svc.react(as('developer'), hi.post.id, '👍', true)
  svc.reply(as('developer'), welcome.id, { body: 'Questions about the schema and the website go to **Questions**, please, so the answers are easy to find later.' }, { ...quiet, at: at(13, 9) })
  svc.reply(admin, welcome.id, { body: 'Thanks both. Pinned it so it stays at the top.' }, { ...quiet, at: at(13, 12) })
  svc.react(as('contributor'), welcome.posts[0].id, '🎉', true)
  svc.react(as('translator'), welcome.posts[0].id, '🎉', true)

  // ---------------------------------------------------------------- 2. an answered question, with a screenshot
  const shot = await svc.upload(as('contributor'), await namingExample(), 'image-file-names.png')
  const naming = svc.start(as('contributor'), { title: 'How should we name image files before uploading them?', categoryId: questions, attachments: [shot.id],
    body: 'I am cleaning up the media library and found names like `IMG_4821 (1).JPG`. Is there a rule? The screenshot shows what I would do.' }, { ...quiet, at: at(10, 10) }).discussion
  const answer = svc.reply(as('developer'), naming.id, { body: 'Yes: lowercase, words joined by hyphens, and what the picture shows, e.g. `team-photo-berlin-office.jpg`. Separe makes the web sizes itself, so no `-small` or `-2400w` is needed. Alt text goes in the asset, not the name.' }, { ...quiet, at: at(10, 13) })
  svc.reply(as('editor'), naming.id, { body: `Agreed. ${mention('contributor')} could you add this to the style rules in the handbook?` }, { ...quiet, at: at(9, 10) })
  svc.reply(as('contributor'), naming.id, { body: 'Done, and I renamed the twelve files I found. Thanks!' }, { ...quiet, at: at(9, 15) })
  svc.update(as('contributor'), naming.id, { answerId: answer.post.id }, { at: at(9, 15) })
  svc.react(as('contributor'), answer.post.id, '🙏', true)
  svc.react(as('editor'), answer.post.id, '✅', true)

  // ---------------------------------------------------------------- 3. a locked question (answered by the admin, then locked)
  const tz = svc.start(as('translator'), { title: 'Which time zone do scheduled posts use?', categoryId: questions,
    body: 'I scheduled the German post for 9:00 and it went out at 8:00. Is the schedule in UTC?' }, { ...quiet, at: at(8, 9) }).discussion
  const tzAnswer = svc.reply(admin, tz.id, { body: 'Schedules use the project time zone (Settings › General). It was still UTC; I set it to Europe/Berlin, so 9:00 is 9:00 now. Locking this: the answer is in the handbook under **Publishing**.' }, { ...quiet, at: at(8, 11) })
  svc.update(as('translator'), tz.id, { answerId: tzAnswer.post.id }, { at: at(8, 12) })
  svc.update(admin, tz.id, { locked: true }, { at: at(8, 12) })

  // ---------------------------------------------------------------- 4. an announcement with a PDF (unread for the admin)
  const guide = await svc.upload(as('editor'), pdf('Winter intake: first week'), 'winter-intake-first-week.pdf')
  const intake = svc.start(as('editor'), { title: 'Winter intake: two new editors start on 2 December', categoryId: announcements, attachments: [guide.id],
    body: 'Two editors join us in December. The plan for their first week is attached; each one gets a buddy from the team. Reply here if you can be a buddy.' }, { ...quiet, at: at(5, 10) }).discussion
  svc.reply(as('contributor'), intake.id, { body: 'I can be a buddy for the first one.' }, { ...quiet, at: at(5, 14) })
  svc.react(as('developer'), intake.posts[0].id, '👍', true)

  // ---------------------------------------------------------------- 5. an idea that waits for the admin (they are mentioned and have not written since)
  const shipped = svc.start(as('editor'), { title: 'A monthly "what we shipped" post', categoryId: ideas,
    body: 'Every month, one short post on the blog with what changed on the website: new pages, the best articles, what we fixed. It would also give the newsletter a fixed slot.' }, { ...quiet, at: at(4, 10) }).discussion
  svc.reply(admin, shipped.id, { body: 'I like it. Who writes the first one?' }, { ...quiet, at: at(4, 12) })
  svc.reply(as('developer'), shipped.id, { body: 'I can pull the list of changed pages from the activity log each month.' }, { ...quiet, at: at(3, 10) })
  svc.reply(as('editor'), shipped.id, { body: `Then I write it. ${mention('admin')} can we publish on the first Monday of each month? I need your yes before I put it in the calendar.` }, { ...quiet, at: at(2, 9) })

  // ---------------------------------------------------------------- 6. an idea with a sketch (unread for the admin)
  const sketch = await svc.upload(as('contributor'), await heroSketch(), 'home-hero-winter-sketch.jpg')
  const hero = svc.start(as('contributor'), { title: 'Swap the home page hero for a winter photo', categoryId: ideas, attachments: [sketch.id],
    body: 'The autumn photo looks out of place now. Here is a quick sketch with a mountain photo. Could the headline stay readable on the snow?' }, { ...quiet, at: at(1, 10) }).discussion
  svc.reply(as('developer'), hero.id, { body: 'Readable if we add a light gradient behind the text. I can try it on staging first.' }, { ...quiet, at: at(1, 13) })
  svc.react(as('editor'), hero.posts[0].id, '❤️', true)
  svc.react(as('developer'), hero.posts[0].id, '👀', true)

  // ---------------------------------------------------------------- TES-649: a discussion the demo admin moved to the Trash
  const moved = svc.start(admin, { title: 'Office plants rota', body: 'Started in the wrong project: this belongs to the office team.' }, { ...quiet, at: at(6, 15) }).discussion
  svc.trash(admin, moved.id)
}
