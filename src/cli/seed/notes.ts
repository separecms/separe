// TES-586: the demo's notes (the notes module; docs/getting-started/demo/what-the-demo-shows.md, checked by
// test/demo-showcase.test.ts). Three notebooks (Team, Clients, Scratchpad) and eight notes written by the demo team over
// the last weeks: a pinned launch checklist linked to a post and the home page, with subscribers, a pending reminder,
// a discussion with replies and reactions, and two versions to compare; a moodboard with two pictures drawn here (no
// network; private files, as only a note uses them); client meeting notes; a personal note of the demo admin
// (demo@example.com) and one of the editor that nobody else, admins included, can read. No email goes out.
// Notes are pages like the handbook's: the notebooks and four notes have an emoji icon, three a cover (two library
// pictures, and the moodboard's own private palette, as private as its note) and their own properties (status, dates,
// an owner, a client).
import sharp from 'sharp'
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { User } from '../../store/types.ts'
import { resolveAccess } from '../../auth/permissions.ts'
import { comments } from '../../comments/service.ts'
import { notes } from '../../notes/service.ts'
import { notesNotify } from '../../notes/notify.ts'
import { markdownToBlocks } from '../../content/markdown.ts'

type Person = 'admin' | 'editor' | 'contributor' | 'developer'

/** A drawn picture for the moodboard: a colour swatch board or a wireframe, as PNG. */
async function board(kind: 'palette' | 'wireframe'): Promise<Uint8Array> {
  const svg = kind === 'palette'
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" font-family="Helvetica, Arial, sans-serif">
        <rect width="960" height="540" fill="#f6f4ef"/>
        <text x="48" y="72" font-size="30" font-weight="bold" fill="#1b1d29">Spring palette</text>
        <text x="48" y="104" font-size="16" fill="#6b7080">Warmer neutrals around the cobalt accent</text>
        ${[['#2b3fd8', 'Cobalt'], ['#f2c14e', 'Pollen'], ['#e86a5b', 'Clay'], ['#7fb38a', 'Sage'], ['#1b1d29', 'Ink']].map(([c, n], i) =>
          `<rect x="${48 + i * 176}" y="150" width="160" height="260" rx="14" fill="${c}"/><text x="${48 + i * 176}" y="440" font-size="18" font-weight="bold" fill="#1b1d29">${n}</text><text x="${48 + i * 176}" y="466" font-size="14" fill="#6b7080">${c}</text>`).join('')}
      </svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" font-family="Helvetica, Arial, sans-serif">
        <rect width="960" height="540" fill="#ffffff"/>
        <rect x="40" y="32" width="880" height="56" rx="10" fill="#eef0fb"/><rect x="64" y="52" width="120" height="16" rx="8" fill="#2b3fd8"/>
        ${[0, 1, 2, 3].map((i) => `<rect x="${600 + i * 76}" y="54" width="56" height="12" rx="6" fill="#c9cddf"/>`).join('')}
        <rect x="40" y="112" width="540" height="300" rx="14" fill="#f2c14e" opacity="0.35"/>
        <text x="72" y="180" font-size="34" font-weight="bold" fill="#1b1d29">Hero: one line, one button</text>
        <rect x="72" y="214" width="380" height="14" rx="7" fill="#c9cddf"/><rect x="72" y="240" width="300" height="14" rx="7" fill="#c9cddf"/>
        <rect x="72" y="300" width="150" height="46" rx="10" fill="#2b3fd8"/>
        <rect x="604" y="112" width="316" height="140" rx="14" fill="#eef0fb"/><rect x="604" y="272" width="316" height="140" rx="14" fill="#eef0fb"/>
        ${[0, 1, 2].map((i) => `<rect x="${40 + i * 300}" y="436" width="280" height="72" rx="12" fill="#f6f4ef" stroke="#d9dcea"/>`).join('')}
        <text x="620" y="190" font-size="15" fill="#6b7080">Latest posts</text><text x="620" y="350" font-size="15" fill="#6b7080">Upcoming events</text>
      </svg>`
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer())
}

const day = 864e5

export async function seedNotes(app: App, { ctx, owner, people }: { ctx: Ctx; owner: User; people: Record<string, User> }) {
  const pid = ctx.project.id
  const user = (k: Person): User => (k === 'admin' ? owner : people[k] ?? owner)
  const as = (k: Person): Ctx => ({ ...ctx, access: resolveAccess({ kind: 'user', user: user(k) }, pid, () => 'owner') })
  const svc = notes(app)
  const cs = comments(app)
  const raw = app.store.load(ctx.ds)
  const exists = (id: string) => raw.has(id) || raw.has(`drafts.${id}`)
  const links = (...ids: string[]) => ids.filter(exists)
  const ago = (days: number, hours = 0) => new Date(Date.now() - days * day - hours * 36e5).toISOString()
  const quiet = { emails: false }

  // ---------------------------------------------------------------- notebooks
  const book = (id: string, title: string, icon: string, description: string) => svc.createNotebook(as('admin'), { id, title, icon, description }) as { id: string }
  const team = book('notebook-team', 'Team', '👥', 'How we work: launches, decisions and the editorial calendar.')
  const clients = book('notebook-clients', 'Clients', '💼', 'Calls, findings and follow-ups with client accounts.')
  // TES-828: "Scratchpad", not "Personal": Personal is a visibility (the filter of the Notes screen), not a notebook.
  const scratchpad = book('notebook-scratchpad', 'Scratchpad', '✏️', 'Rough notes and first thoughts. Keep a note to yourself, or share it when it is ready.')
  // A cover from the media library: a drawn picture the seed uploaded (left out when the library does not have it).
  const library = (file: string) => {
    const a = [...raw.values()].find((d) => d._type === 'separe.imageAsset' && d.private !== true && d.originalFilename === file)
    return a ? { cover: a._id } : {}
  }
  const select = (name: string, value: string, options: string[]) => ({ name, kind: 'select', value, options })
  const year = new Date().getFullYear()

  const write = (k: Person, id: string, days: number, input: Parameters<typeof svc.create>[1]) => {
    svc.create(as(k), input, { id, createdAt: ago(days, 3), quiet: true })
    return id
  }

  // ---------------------------------------------------------------- 1. the pinned launch checklist (versions, subscribers, a reminder, a discussion)
  const launch = write('editor', 'note-winter-launch', 6, {
    title: 'Winter campaign launch checklist', notebook: team.id, visibility: 'shared', pinned: true,
    links: links('hello-world', 'home'),
    icon: '🚀', ...library('studio-and-website.jpg'),
    properties: [select('Status', 'In progress', ['Planned', 'In progress', 'Done']), { name: 'Launch', kind: 'date', value: `${year}-12-01` }, { name: 'Owner', kind: 'person', value: user('editor').id }],
    body: [
      'Everything that has to be ready before the winter campaign goes live on **1 December**.',
      '',
      '## Content',
      '- Final copy of the hero on the home page',
      '- Two posts scheduled for the first week',
      '- Alt text on every new image',
      '',
      '## Checks',
      '- Preview on a phone and a tablet',
      '- Links in the newsletter point at the campaign page',
    ].join('\n'),
  })
  notesNotify(app).subscribe(as('editor'), raw.get(launch)!, [owner.id, user('developer').id, user('contributor').id].filter((u, i, a) => a.indexOf(u) === i), user('editor').id)
  // A second version by someone else, so Versions has two to compare.
  // The developer adds two checks: the earlier blocks keep their keys, so Click to compare shows just the two new lines.
  svc.update(as('developer'), launch, { body: [...((raw.get(launch)!.body as unknown[]) ?? []), ...markdownToBlocks('- Cache purged for the home page after publishing\n- The share card shows the winter picture')] })
  svc.addReminder(as('editor'), launch, { at: new Date(Date.now() + 3 * day).toISOString().replace(/T.*/, 'T08:00:00.000Z'), text: 'Walk through the checklist with the team' })
  const q = cs.add(as('contributor'), { documentId: launch, body: 'Do we also need the German version of the hero for launch day, or can it follow a week later?' }, quiet)
  cs.add(as('editor'), { threadId: q.comment.id, body: 'It can follow. Launch in English first, the translation goes out the week after.' }, quiet)
  cs.react(as('contributor'), q.comment.id, '👍', true)
  const p2 = cs.add(as('developer'), { documentId: launch, body: 'I added the cache purge and the share card to the checks. Both are quick, but easy to forget.' }, quiet)
  cs.react(as('editor'), p2.comment.id, '🎉', true)
  cs.react(as('admin'), p2.comment.id, '👍', true)

  // ---------------------------------------------------------------- 2. a moodboard with pictures (private files of a note)
  const palette = await app.uploadAsset(as('contributor'), await board('palette'), { kind: 'image', private: true, filename: 'spring-palette.png', altText: 'Five colour swatches: cobalt, pollen, clay, sage and ink' })
  const wire = await app.uploadAsset(as('contributor'), await board('wireframe'), { kind: 'image', private: true, filename: 'home-wireframe.png', altText: 'A wireframe of the home page: header, hero with one button, two side panels and three cards' })
  const image = (id: string, alt: string) => ({ _type: 'image', _key: id.slice(-8).replace(/[^a-z0-9]/gi, 'x'), asset: { _type: 'reference', _ref: id }, alt })
  const md = (s: string) => s
  write('contributor', 'note-spring-moodboard', 12, {
    title: 'Moodboard for the spring redesign', notebook: team.id, visibility: 'shared', links: links('home'),
    icon: '🎨', cover: palette.document._id, // a private file: the note's readers read it
    properties: [select('Stage', 'Exploring', ['Exploring', 'Agreed']), { name: 'Tags', kind: 'multiSelect', value: ['Colour', 'Home page'], options: ['Colour', 'Home page', 'Typography'] }],
    body: md('Warmer neutrals next to the cobalt accent, and a calmer home page: one line and one button in the hero.'),
  })
  {
    const d = raw.get('note-spring-moodboard')!
    const body = [...((d.body as unknown[]) ?? []), image(palette.document._id, 'The spring palette'), image(wire.document._id, 'The home page wireframe')]
    svc.update(as('contributor'), 'note-spring-moodboard', { body })
  }

  // ---------------------------------------------------------------- 3–4. client notes
  write('admin', 'note-acme-kickoff', 9, {
    title: 'Acme Corp: kickoff call', notebook: clients.id, visibility: 'shared',
    icon: '🤝', ...library('workshop-table.jpg'),
    properties: [{ name: 'Client', kind: 'text', value: 'Acme Corp' }, { name: 'Call', kind: 'date', value: ago(9).slice(0, 10) }, { name: 'Brand guidelines received', kind: 'checkbox', value: false }],
    body: '**Attendees:** Acme marketing (2), our editor and developer.\n\n- They want the product pages in German and English by February\n- Brand guidelines arrive next week\n- Weekly check-in on Thursdays at 10:00',
    subscribers: [user('editor').id],
  })
  write('editor', 'note-northwind-audit', 17, {
    title: 'Northwind: content audit findings', notebook: clients.id, visibility: 'shared', links: links('type-for-long-articles'),
    body: '- 40 % of the blog posts have no meta description\n- Three landing pages share the same title\n- Old event pages still link to the 2024 programme\n\nNext: a clean-up sprint before their spring launch.',
  })

  // ---------------------------------------------------------------- 5. the demo admin's personal note
  write('admin', 'note-my-priorities', 1, {
    title: 'My priorities this week', notebook: scratchpad.id, visibility: 'personal', icon: '🎯',
    properties: [select('Focus', 'Planning', ['Planning', 'Writing', 'Reviews'])],
    body: '1. Review the winter launch checklist\n2. Answer the Acme brand questions\n3. Plan the Q1 editorial calendar',
  })

  // ---------------------------------------------------------------- 6–8. more of the team's notes
  write('editor', 'note-style-decisions', 24, {
    title: 'Editorial style decisions', notebook: team.id, visibility: 'shared', links: links('handbook-style-rules'),
    body: 'Decided in the editorial meeting:\n\n- Sentence case for every heading\n- Numbers: words up to nine, digits from 10\n- No exclamation marks in headlines',
  })
  write('contributor', 'note-newsletter-ideas', 3, {
    title: 'Ideas for the December newsletter', visibility: 'shared',
    body: '- A look back at the year in five posts\n- Behind the scenes of the summit\n- A short interview with a client',
  })
  // The editor's own note: personal, so nobody else (the demo admin included) can read it.
  write('editor', 'note-mira-draft', 2, {
    title: 'Draft feedback for Leo', notebook: scratchpad.id, visibility: 'personal',
    body: 'Great first drafts. Next step: shorter intros and one idea per paragraph.',
  })
  // TES-649: a shared note the demo admin deleted, in Trash › Notes.
  write('admin', 'note-old-launch-plan', 40, {
    title: `Launch plan ${year - 1}`, notebook: team.id, visibility: 'shared',
    body: 'Replaced by the winter campaign launch checklist.',
  })
  svc.remove(as('admin'), 'note-old-launch-plan')
  return { notebooks: [team.id, clients.id, scratchpad.id], launch }
}
