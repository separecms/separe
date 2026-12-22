// The use case "Internal wikis and intranets" (separe.dev/use-cases/internal-wiki): the wiki of Kestrel Labs, an
// invented software company of 14 people in Berlin, Lisbon and at home. Everything is private: the production dataset
// and every type. Wiki pages are a Notion-style page tree (covers, emoji icons, properties, toggles, columns, a table of
// contents, linked database views, a synced block, mentions of people and pages); teams and a staff directory link to
// each other and to the pages a team owns; projects sit on a board and a timeline, meeting notes on a calendar; HR
// policies are a type of their own that the custom Contractor role cannot read. Comments on the exact words, a team
// forum (discussions) and notes complete it. The model and the content follow the use-case page (separe-web,
// cases/internal-wiki.ts, and scripts/use-case-shots/internal-wiki.mjs): wikiPage, team, person and hrPolicy keep the
// names the page shows.
import type { MemberDef, SchemaDefinition, TypeDef } from '../../../schema/types.ts'
import type { Permission } from '../../../store/types.ts'
import { discussions, type DCtx } from '../../../discussions/service.ts'
import { notes } from '../../../notes/service.ts'
import { templates } from '../../../templates/service.ts'
import type { Doc, ImageValue, PersonKey, UseCase, UseCaseKit } from './kit.ts'

type Who = Exclude<PersonKey, 'admin'> | 'admin'

// ------------------------------------------------------------------ the schema
const STATES = [{ value: 'current', title: 'Current' }, { value: 'review', title: 'Needs review' }, { value: 'outdated', title: 'Outdated' }]

/** The blocks of a wiki page: text, images, tables, code, files, callouts, toggles, a table of contents and the layout blocks. */
const WIKI_BLOCKS: MemberDef[] = [
  { type: 'block' },
  { type: 'image', fields: [{ name: 'alt', type: 'string' }, { name: 'caption', type: 'string' }] },
  { type: 'table' },
  { type: 'code' },
  { type: 'file' },
  { type: 'object', name: 'callout', description: 'A highlighted note: info, warning or success', fields: [
    { name: 'tone', type: 'string', options: { list: ['info', 'warning', 'success'] }, validation: { required: true } },
    { name: 'text', type: 'text', validation: { required: true } },
  ] },
  { type: 'toggle' },
  { type: 'tableOfContents' },
  { type: 'columns' },
  { type: 'button' },
] as MemberDef[]

export const WIKI_SCHEMA: SchemaDefinition = { types: [
  { name: 'wikiPage', type: 'document', title: 'Wiki page', icon: 'book-open', visibility: 'private', tree: { maxDepth: 4 },
    description: 'The company wiki: how we work, team spaces and onboarding. Every page has an owner and a review date. Private: staff read it in the Studio, websites and public tokens never do.',
    editor: { mode: 'document', properties: ['state', 'owner', 'team', 'reviewDue', 'lastReviewed', 'reviewOverdue', 'audience', 'tags', 'related', 'relatedFrom'],
      icon: true, cover: true, mentions: true },
    fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'state', type: 'string', title: 'State', initialValue: 'current', options: { list: STATES } },
      { name: 'owner', type: 'user', title: 'Owner', description: 'Who keeps this page true. Comments that mention the page owner reach them.' },
      { name: 'team', type: 'reference', title: 'Team', to: [{ type: 'team' }], inverse: { name: 'pages', title: 'Wiki pages' } },
      { name: 'reviewDue', type: 'date', title: 'Review due' },
      { name: 'lastReviewed', type: 'date', title: 'Last reviewed' },
      { name: 'reviewOverdue', type: 'formula', title: 'Review overdue', description: 'The review date has passed.',
        options: { expression: 'defined(reviewDue) && reviewDue < string::split(now(), "T")[0]', returns: 'boolean' } },
      { name: 'audience', type: 'array', title: 'Audience', of: [{ type: 'string' }], options: { list: ['Everyone', 'New starters', 'Engineering', 'Support', 'Leads'] } },
      { name: 'tags', type: 'array', title: 'Tags', of: [{ type: 'string' }], options: { layout: 'tags' } },
      { name: 'related', type: 'array', title: 'Related pages', of: [{ type: 'reference', to: [{ type: 'wikiPage' }] }], validation: { max: 5 }, inverse: { name: 'relatedFrom', title: 'Related from' } },
      { name: 'summary', type: 'text', options: { rows: 2 }, description: 'One or two sentences: the question this page answers.' },
      { name: 'body', type: 'array', of: [...WIKI_BLOCKS, { type: 'breadcrumb' }, { type: 'databaseView' }, { type: 'syncedBlock', to: [{ type: 'snippet' }] }] },
    ] },
  { name: 'team', type: 'document', title: 'Team', icon: 'users', visibility: 'private',
    description: 'The teams of Kestrel Labs: who leads them, where to reach them, their people and the wiki pages they own.',
    preview: { select: { title: 'name', subtitle: 'channel' } },
    editor: { mode: 'document', title: 'name', properties: ['lead', 'channel', 'headcount', 'members', 'pagesToReview', 'pages', 'projects'], icon: true, cover: true },
    fields: [
      { name: 'name', type: 'string', validation: { required: true } },
      { name: 'lead', type: 'reference', to: [{ type: 'person' }] },
      { name: 'channel', type: 'string', title: 'Chat channel' },
      { name: 'description', type: 'text', options: { rows: 2 } },
      { name: 'headcount', type: 'rollup', title: 'People', description: 'People in the staff directory on this team.', options: { relation: 'members', calc: 'count' } },
      { name: 'pagesToReview', type: 'rollup', title: 'Pages to review', description: 'Wiki pages of this team that are not current.', options: { relation: 'pages', calc: 'count', where: 'state != "current"' } },
      { name: 'body', type: 'array', of: WIKI_BLOCKS },
    ] },
  { name: 'person', type: 'document', title: 'Person', icon: 'user', visibility: 'private',
    description: 'The staff directory. A person can be linked to their Studio account, so a page owner and a directory entry are the same person.',
    preview: { select: { title: 'name', subtitle: 'jobTitle' } },
    orderings: [{ name: 'name', title: 'Name', by: [{ field: 'name', direction: 'asc' }] }],
    editor: { mode: 'document', title: 'name', properties: ['jobTitle', 'team', 'manager', 'location', 'startDate', 'email', 'user', 'skills', 'reports'] },
    fields: [
      { name: 'name', type: 'string', validation: { required: true } },
      { name: 'jobTitle', type: 'string', title: 'Job title' },
      { name: 'team', type: 'reference', to: [{ type: 'team' }], inverse: { name: 'members', title: 'People' } },
      { name: 'manager', type: 'reference', to: [{ type: 'person' }], inverse: { name: 'reports', title: 'Direct reports' } },
      { name: 'location', type: 'string', options: { list: ['Berlin', 'Lisbon', 'Remote'] } },
      { name: 'startDate', type: 'date', title: 'Started' },
      { name: 'email', type: 'string', title: 'Email' },
      { name: 'user', type: 'user', title: 'Studio account' },
      { name: 'skills', type: 'array', title: 'Ask me about', of: [{ type: 'string' }], options: { layout: 'tags' } },
      { name: 'body', type: 'array', title: 'How to work with me', of: [{ type: 'block' }] },
    ] },
  { name: 'hrPolicy', type: 'document', title: 'HR policy', icon: 'shield', visibility: 'private',
    description: 'Employment policies: leave, pay and where you may work. A type of its own, so the Contractor role leaves it out.',
    editor: { mode: 'document', properties: ['effectiveFrom', 'owner', 'version', 'appliesTo', 'nextReview'], icon: true },
    fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'effectiveFrom', type: 'date', title: 'Effective from' },
      { name: 'owner', type: 'user' },
      { name: 'version', type: 'string' },
      { name: 'appliesTo', type: 'array', title: 'Applies to', of: [{ type: 'string' }], options: { list: ['Employees in Germany', 'Employees in Portugal', 'Remote employees'] } },
      { name: 'nextReview', type: 'date', title: 'Next review' },
      { name: 'summary', type: 'text', options: { rows: 2 } },
      { name: 'body', type: 'array', of: WIKI_BLOCKS },
    ] },
  { name: 'project', type: 'document', title: 'Project', icon: 'flag', visibility: 'private',
    description: 'What the company is working on this quarter: one page per project with its goal, owner and dates.',
    editor: { mode: 'document', properties: ['status', 'priority', 'owner', 'team', 'start', 'end'], icon: true },
    fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'status', type: 'string', initialValue: 'planned', options: { list: [{ value: 'planned', title: 'Planned' }, { value: 'active', title: 'In progress' }, { value: 'paused', title: 'Paused' }, { value: 'done', title: 'Done' }] } },
      { name: 'priority', type: 'string', options: { list: ['High', 'Medium', 'Low'] } },
      { name: 'owner', type: 'user' },
      { name: 'team', type: 'reference', to: [{ type: 'team' }], inverse: { name: 'projects', title: 'Projects' } },
      { name: 'start', type: 'date' },
      { name: 'end', type: 'date', title: 'Target date' },
      { name: 'summary', type: 'text', options: { rows: 2 } },
      { name: 'body', type: 'array', of: WIKI_BLOCKS },
    ] },
  { name: 'meetingNote', type: 'document', title: 'Meeting note', icon: 'calendar', visibility: 'private',
    description: 'One page per meeting with decisions: the agenda, what we decided and who does what.',
    editor: { mode: 'document', properties: ['meetingDate', 'meetingType', 'facilitator', 'attendees', 'decisions'], icon: true, mentions: true },
    fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'meetingDate', type: 'date', title: 'Date' },
      { name: 'meetingType', type: 'string', title: 'Meeting', options: { list: ['Leads sync', 'All-hands', 'Retro', 'Planning'] } },
      { name: 'facilitator', type: 'user' },
      { name: 'attendees', type: 'array', of: [{ type: 'reference', to: [{ type: 'person' }] }] },
      { name: 'decisions', type: 'number', description: 'How many decisions the meeting made.', validation: { min: 0, integer: true } },
      { name: 'body', type: 'array', of: WIKI_BLOCKS },
    ] },
  { name: 'snippet', type: 'document', title: 'Synced block', icon: 'repeat', visibility: 'private',
    description: 'Content several wiki pages show as a synced block: edit it once and every page shows the change.',
    fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'body', type: 'array', of: [{ type: 'block' }] },
    ] },
] as TypeDef[] }

/** The custom role of the use case: reads everything but the HR policies, writes nothing, joins the discussions. */
export const CONTRACTOR_ROLE = {
  name: 'Contractor', description: 'Reads the wiki, teams, staff directory, projects and meeting notes, and joins discussions. No HR policies, no editing.',
  permissions: ['content:read', 'discussions:read', 'discussions:write'] as Permission[],
  types: { read: ['wikiPage', 'team', 'person', 'project', 'meetingNote', 'snippet'], write: [] as string[] }, datasets: ['production'],
}

// ------------------------------------------------------------------ drawn pictures (gradient covers, a floor plan, a palette)
const cover = (a: string, b: string) => ({ width: 1600, height: 400, alt: 'A soft colour gradient',
  svg: `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1600" height="400" fill="url(#g)"/><circle cx="1280" cy="80" r="260" fill="#ffffff" opacity="0.12"/><circle cx="300" cy="420" r="200" fill="#ffffff" opacity="0.10"/><circle cx="820" cy="-40" r="120" fill="#ffffff" opacity="0.08"/></svg>` })

const room = (x: number, y: number, w: number, h: number, fill: string, label: string) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="#334155" stroke-width="6"/><text x="${x + w / 2}" y="${y + h / 2 + 12}" font-size="34" text-anchor="middle" fill="#1e293b">${label}</text>`
const desks = (x: number, y: number, n: number) => Array.from({ length: n }, (_, i) => `<rect x="${x + (i % 4) * 110}" y="${y + Math.floor(i / 4) * 90}" width="90" height="55" rx="6" fill="#cbd5e1"/>`).join('')

const PICTURES = {
  teal: cover('#0f766e', '#99f6e4'),
  dawn: cover('#f59e0b', '#fde68a'),
  slate: cover('#334155', '#94a3b8'),
  rose: cover('#be123c', '#fecdd3'),
  violet: cover('#6d28d9', '#c4b5fd'),
  amber: cover('#b45309', '#fcd34d'),
  green: cover('#15803d', '#bbf7d0'),
  floorplan: { width: 1600, height: 1000, alt: 'Floor plan of the Berlin office: open desks by the windows, two meeting rooms, a quiet room, the kitchen and the entrance',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" font-family="Helvetica, Arial, sans-serif"><rect width="1600" height="1000" fill="#f8fafc"/>
      <rect x="60" y="60" width="1480" height="880" fill="#ffffff" stroke="#334155" stroke-width="10"/>
      <rect x="60" y="60" width="1480" height="16" fill="#7dd3fc"/>
      <text x="420" y="130" font-size="34" text-anchor="middle" fill="#1e293b">Open desks (16)</text>${desks(170, 170, 16)}
      ${room(780, 60, 360, 300, '#e0f2fe', 'Meeting room Fjord')}${room(1140, 60, 400, 300, '#e0f2fe', 'Meeting room Delta')}
      ${room(780, 360, 300, 260, '#ede9fe', 'Quiet room')}${room(1080, 360, 460, 260, '#fef3c7', 'Kitchen')}
      ${room(60, 620, 520, 320, '#f1f5f9', 'Phone booths (3)')}${room(1180, 620, 360, 320, '#dcfce7', 'Entrance')}
      <text x="880" y="800" font-size="30" text-anchor="middle" fill="#475569">Lockers and coats</text>
      <rect x="1340" y="900" width="120" height="40" fill="#ffffff"/></svg>` },
  palette: { width: 1600, height: 900, alt: 'The Kestrel colours: Kestrel Blue, Dusk, Signal Orange, Field Green and Paper',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" font-family="Helvetica, Arial, sans-serif"><rect width="1600" height="900" fill="#f8f7f4"/>
      <text x="80" y="120" font-size="56" font-weight="bold" fill="#111827">Kestrel colours</text>
      ${[['#1d4ed8', 'Kestrel Blue'], ['#1e293b', 'Dusk'], ['#f97316', 'Signal Orange'], ['#16a34a', 'Field Green'], ['#f1ede4', 'Paper']].map(([c, n], i) =>
        `<rect x="${80 + i * 290}" y="200" width="260" height="480" rx="20" fill="${c}" stroke="#d6d3cc" stroke-width="2"/><text x="${80 + i * 290}" y="740" font-size="32" font-weight="bold" fill="#111827">${n}</text><text x="${80 + i * 290}" y="784" font-size="26" fill="#6b7280">${c}</text>`).join('')}</svg>` },
}

// ------------------------------------------------------------------ helpers
const callout = (tone: 'info' | 'warning' | 'success', text: string) => ({ _type: 'callout', tone, text })
const table = (caption: string, ...rows: string[][]) => ({ _type: 'table', headerRow: true, caption, rows: rows.map((cells) => ({ cells })) })
const code = (language: string, filename: string, source: string) => ({ _type: 'code', language, filename, code: source })
const synced = (id: string) => ({ _type: 'syncedBlock', _ref: id, _weak: true })
const ref = (id: string) => ({ _type: 'reference', _ref: id })
const coverOf = (v: ImageValue) => ({ _type: 'image', asset: v.asset })

/** A date `days` from the seed as people write it: "Monday 12 January". */
function longDate(k: UseCaseKit, days: number, weekday = true): string {
  return new Date(k.at(days)).toLocaleDateString('en-GB', { ...(weekday ? { weekday: 'long' } : {}), day: 'numeric', month: 'long', timeZone: 'UTC' })
}
/** Days from the seed to the Monday of this week (0 or negative). */
function thisMonday(k: UseCaseKit): number { return -((new Date(k.at(0)).getUTCDay() + 6) % 7) }

// ------------------------------------------------------------------ the staff directory and the teams (invented)
/** [team id, name, lead (person id), channel, cover, description] */
const TEAMS: [string, string, string, string, keyof typeof PICTURES, string][] = [
  ['team-engineering', 'Engineering', 'sam-okafor', '#eng', 'slate', 'Builds and runs the Kestrel apps: iOS, Android, the web app and the API behind them.'],
  ['team-design', 'Design', 'sofia-herrera', '#design', 'rose', 'Product design, the brand and user research.'],
  ['team-support', 'Customer support', 'rahul-mehta', '#support', 'violet', 'Answers customers in English, German and Portuguese, Monday to Friday from 7:00.'],
  ['team-people', 'People and operations', 'priya-raman', '#people-ops', 'teal', 'Hiring, onboarding, pay, the offices and travel.'],
  ['team-sales', 'Sales', 'tomas-ribeiro', '#sales', 'green', 'New customers and renewals, in Germany, Austria and Portugal.'],
]

/** [id, name, job title, team, location, started (days), manager, account, email, skills] */
type Staff = [string, string, string, string, 'Berlin' | 'Lisbon' | 'Remote', number, string | null, Exclude<PersonKey, 'admin'> | null, string, string[]]
const STAFF: Staff[] = [
  ['priya-raman', 'Priya Raman', 'Head of People and Operations', 'team-people', 'Berlin', -1480, null, 'priya', 'priya.raman@example.com', ['Payroll', 'Contracts', 'Leave', 'Hiring']],
  ['sam-okafor', 'Sam Okafor', 'Engineering Lead', 'team-engineering', 'Berlin', -1650, null, 'sam', 'sam.okafor@example.com', ['Architecture', 'On call', 'Laptops and accounts']],
  ['sofia-herrera', 'Sofía Herrera', 'Senior Product Designer', 'team-design', 'Lisbon', -1080, null, 'sofia', 'sofia.herrera@example.com', ['Design system', 'Brand', 'User research']],
  ['rahul-mehta', 'Rahul Mehta', 'Support Lead', 'team-support', 'Remote', -1140, null, 'rahul', 'rahul.mehta@example.com', ['Escalations', 'Zendesk', 'Customer feedback']],
  ['tomas-ribeiro', 'Tomás Ribeiro', 'Head of Sales', 'team-sales', 'Lisbon', -900, null, null, 'tomas.ribeiro@example.com', ['Pricing', 'Partnerships']],
  ['elif-yilmaz', 'Elif Yılmaz', 'Backend Engineer', 'team-engineering', 'Berlin', -720, 'sam-okafor', 'elif', 'elif.yilmaz@example.com', ['Go', 'PostgreSQL', 'Local setup']],
  ['lukas-brandt', 'Lukas Brandt', 'Backend Engineer', 'team-engineering', 'Berlin', -320, 'sam-okafor', null, 'lukas.brandt@example.com', ['Route planning', 'Billing']],
  ['amara-mensah', 'Amara Mensah', 'Frontend Engineer', 'team-engineering', 'Remote', -24, 'sam-okafor', 'amara', 'amara.mensah@example.com', ['React', 'Accessibility']],
  ['jonas-weber', 'Jonas Weber', 'Contract iOS Developer', 'team-engineering', 'Remote', -75, 'sam-okafor', 'jonas', 'jonas.weber@example.com', ['Swift', 'Offline sync']],
  ['nadia-haddad', 'Nadia Haddad', 'Product Designer', 'team-design', 'Lisbon', -260, 'sofia-herrera', null, 'nadia.haddad@example.com', ['Prototyping', 'Illustration']],
  ['greta-voss', 'Greta Voss', 'Support Specialist (German)', 'team-support', 'Berlin', -540, 'rahul-mehta', null, 'greta.voss@example.com', ['Billing questions', 'German customers']],
  ['joao-pereira', 'João Pereira', 'Support Specialist (Portuguese)', 'team-support', 'Lisbon', -150, 'rahul-mehta', null, 'joao.pereira@example.com', ['Portuguese customers', 'Onboarding calls']],
  ['kenji-watanabe', 'Kenji Watanabe', 'Office and IT Coordinator', 'team-people', 'Lisbon', -610, 'priya-raman', 'kenji', 'kenji.watanabe@example.com', ['Lisbon office', 'Travel', 'Expenses']],
  ['ines-costa', 'Inês Costa', 'Account Executive', 'team-sales', 'Lisbon', -380, 'tomas-ribeiro', 'ines', 'ines.costa@example.com', ['Demos', 'Renewals']],
]

/** "How to work with me", for the people who wrote one. */
const ABOUT: Record<string, string> = {
  'sam-okafor': 'I lead engineering and look after laptops and accounts until we hire someone for IT.\n\n- I answer Slack within a few hours. For anything urgent, call me.\n- I prefer a written question with a link over a call.\n- My one-to-ones are every second Tuesday. Bring the topic, not a status report.',
  'priya-raman': 'I run people and operations: pay, contracts, leave, hiring and the Berlin office.\n\n- Anything about a person goes to me in a direct message, never in a channel.\n- I am in the office on Tuesdays and Thursdays.\n- Payroll closes on the 20th. Changes after that go into the next month.',
  'sofia-herrera': 'I lead design. Bring me a problem, not a finished screen: the earlier I see it, the cheaper it is to change.\n\n- Design reviews are on Tuesdays and Thursdays at 14:00.\n- I visit a customer every second week. Ask to come along.',
  'rahul-mehta': 'I lead support from home in Leeds, so I am an hour behind Berlin.\n\n- If a customer is stuck, I would rather hear about it twice than not at all.\n- I share the five most common tickets in the leads sync every Monday.',
}

// ------------------------------------------------------------------ the wiki pages
interface Page {
  id: string; icon: string; title: string; parent: string | null; state: 'current' | 'review' | 'outdated'; owner: Who; team: string
  /** Days from the seed: the next review and the last one. */
  reviewDue: number; lastReviewed: number
  summary: string; cover?: keyof typeof PICTURES; audience?: string[]; tags?: string[]; related?: string[]
  body: unknown[]
}

/** The block the comment thread on "VPN already set up" sits on (a stable key). */
const VPN_KEY = 'firstday'

function firstWeekBody(k: UseCaseKit, m: (p: Who) => string, withSteps: boolean): unknown[] {
  return [
    'Welcome aboard. This page walks you through your first five days. Your buddy and your lead check in with you on Monday morning and again on Friday afternoon.\n\n[TOC]\n\n## Monday: equipment and accounts',
    { _type: 'block', _key: VPN_KEY, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${VPN_KEY}-s`, text: 'On day one, IT hands you a laptop with the VPN already set up. Sign in with the password from your welcome email and change it straight away.', marks: [] }] },
    ...(withSteps ? [`### Installing the VPN yourself

Laptops ordered since October come without the VPN. Install it from the self-service portal:

1. Open **Self Service** from the Dock and sign in with your Kestrel account.
2. Install **Kestrel VPN** and open it.
3. Sign in again and approve the push on your phone.

It takes about five minutes. If the portal does not list the VPN, ask in *#it-help*.`] : []),
    `Your lead adds you to your team channel and books a 30-minute intro with each person on your team. Lunch on the first day is on Kestrel; your buddy picks the place.

## Tuesday to Thursday: meet the teams

Join one support shift, one design review and the engineering stand-up. The calendar invites are already in your inbox. On the support shift you sit next to someone from ${m('rahul')}'s team and read along. Nobody expects you to answer a customer in your first week.

## Friday: the demo

Every Friday at 15:00 the teams show what they shipped. Say hello in *#general* and, if you like, introduce yourself in two sentences at the demo.

## Your checklist

- [ ] Change your password and turn on two-factor sign-in for Google and Slack
- [ ] Add your photo and job title to Slack and to your entry in the staff directory
- [ ] Read [Tools and accounts](doc:tools) and request what is missing
- [ ] Book the intro calls with your team
- [ ] Join one support shift
- [ ] Ship something small by Friday, even a typo fix`,
    callout('info', 'Contractors get the same first week without the support shift. Your lead is the person who signed your contract.'),
    `## Questions new starters ask

<details>
<summary>What if my laptop has not arrived?</summary>

Tell ${m('sam')} before 10:00. There are two spare laptops in each office, set up and ready to lend for a week.

</details>

<details>
<summary>When is my first one-to-one?</summary>

In your second week. Your lead books 30 minutes every two weeks from then on.

</details>

<details>
<summary>Where do I find the people I meet this week?</summary>

In the staff directory (Content › Staff directory): job title, team, location and what to ask each person about.

</details>`,
  ]
}

function pages(k: UseCaseKit, m: (p: Who) => string): Page[] {
  const mon = thisMonday(k)
  const rota = ['Elif Yılmaz', 'Lukas Brandt', 'Sam Okafor', 'Amara Mensah']
  return [
    // ============================================================ Welcome
    { id: 'welcome', icon: '🧭', title: 'Welcome to Kestrel', parent: null, state: 'current', owner: 'priya', team: 'team-people', reviewDue: 120, lastReviewed: -60, cover: 'teal',
      summary: 'Start here: what we do, how this wiki is organized and who to ask.', audience: ['Everyone', 'New starters'], tags: ['overview'],
      body: [`Kestrel Labs makes **Kestrel**, the scheduling app field-service teams use to plan jobs, route technicians and send the invoice from the van. About 2,300 companies use it, most of them plumbers, electricians and heating engineers with 5 to 50 people. We are 14 people in Berlin, Lisbon and at home.

This wiki is where we write down how we work, so nobody has to ask the same question twice. It is private: only people with a Kestrel account read it, and contractors read everything except the HR policies.

[TOC]

## Where to start

<div class="columns">
<div class="column">

### New here?

Read [Your first week](doc:first-week), then [Tools and accounts](doc:tools). Your buddy walks you through the rest.

</div>
<div class="column">

### Looking for someone?

[Who to ask](doc:who-to-ask) names one person per topic. The staff directory has everyone else.

</div>
<div class="column">

### Something broken?

The box at the bottom of this page says who to call. It is the same box on every page that needs it.

</div>
</div>

## The spaces

Each team keeps its own pages. The cards below are the top-level pages; open one to see the pages under it.

[databaseView: query_view { "id": "wiki-spaces" }]

## How pages stay true

Every page has an **Owner** and a **Review due** date at the top. When the date passes, the page shows up in the *Due for review* view and its owner checks it within a week. If something is wrong and you cannot fix it yourself, select the words and leave a comment. The owner is notified.`,
      synced('snippet-when-something-breaks')] },
    { id: 'first-week', icon: '👋', title: 'Your first week', parent: 'welcome', state: 'review', owner: 'priya', team: 'team-people', reviewDue: -3, lastReviewed: -95, cover: 'dawn',
      summary: 'What happens on your first five days, and what to set up before Friday.', audience: ['New starters'], tags: ['onboarding', 'checklist'], related: ['tools', 'who-to-ask'],
      body: firstWeekBody(k, m, false) },
    { id: 'tools', icon: '🔑', title: 'Tools and accounts', parent: 'welcome', state: 'current', owner: 'sam', team: 'team-engineering', reviewDue: 60, lastReviewed: -30,
      summary: 'The accounts you get on day one and how to request others.', audience: ['Everyone', 'New starters'], tags: ['it', 'accounts'],
      body: ['You get the first five accounts on your first day. Everything else you request in *#it-help* with one line on what you need it for.',
        table('The tools we use', ['Tool', 'What for', 'How you get it'],
          ['Google Workspace', 'Email, calendar and documents', 'Day one'],
          ['Slack', 'Chat, one channel per team', 'Day one'],
          ['1Password', 'Every shared password, in team vaults', 'Day one'],
          ['Separe', 'This wiki, the staff directory and the forum', 'Day one'],
          ['Zendesk', 'Customer tickets', 'Day one, read access; support writes'],
          ['GitHub', 'Code and code review', 'Engineering, from Sam'],
          ['Figma', 'Design files and the design system', 'Design; view access on request'],
          ['HubSpot', 'Customers and deals', 'Sales; read access on request']),
        `## Requesting a tool

1. Post in *#it-help*: the tool, what you need it for and whether others on your team need it too.
2. ${m('sam')} approves tools under 20 euros a month per person the same day. Anything above that goes to the leads sync on Monday.
3. Sam creates the account with your Kestrel email. Never sign up for a work tool with a private address.`,
        callout('warning', 'Never share a password in Slack or email. Put it in 1Password and share the item with the person or the team vault.')] },
    { id: 'who-to-ask', icon: '🙋', title: 'Who to ask', parent: 'welcome', state: 'current', owner: 'priya', team: 'team-people', reviewDue: 90, lastReviewed: -45,
      summary: 'One person per topic, from payroll to the office keys.', audience: ['Everyone'],
      body: [`One person per topic. If they are away, their team channel answers.

## People and money

- **Pay, contracts and leave:** ${m('priya')}
- **Expenses and travel bookings:** ${m('kenji')}
- **Hiring and referrals:** Hannah from the recruiting agency, through *#people-ops*

## Tools and the offices

- **Laptops, accounts and the VPN:** ${m('sam')}
- **The Berlin office, keys and the alarm:** ${m('priya')}
- **The Lisbon office:** ${m('kenji')}

## Product and customers

- **What customers ask for and complain about:** ${m('rahul')}
- **Brand, fonts and design reviews:** ${m('sofia')}
- **A deal, a demo or a renewal:** ${m('ines')}
- **Local setup and the API:** ${m('elif')}

Not sure? Ask in *#general*. Someone will point you to the right person, and the page gets a new line.`] },
    { id: 'glossary', icon: '📖', title: 'Kestrel words', parent: 'welcome', state: 'current', owner: 'rahul', team: 'team-support', reviewDue: 150, lastReviewed: -20,
      summary: 'The words we use in the app and with customers, and what they mean.', audience: ['Everyone', 'New starters'], tags: ['glossary'],
      body: [`The words we use with customers and in the app. When in doubt, use the word the app shows.

<details>
<summary>Job</summary>

One visit to a customer's site: a boiler service, a socket repair. A job has an address, a time window and one or more technicians.

</details>

<details>
<summary>Route</summary>

The order a technician drives to their jobs in one day. Kestrel plans it each morning at 5:00 and replans when a job is added.

</details>

<details>
<summary>Dispatcher</summary>

The person in the office who plans the jobs, usually the owner or their partner. Dispatchers use the web app; technicians use the phone app.

</details>

<details>
<summary>Seat</summary>

What a customer pays for: one technician who signs in to the app. Dispatchers are free.

</details>

<details>
<summary>Sync conflict</summary>

Two people changed the same job while one of them was offline. The app keeps both versions and asks the dispatcher to choose.

</details>`] },

    // ============================================================ How we work
    { id: 'how-we-work', icon: '🧩', title: 'How we work', parent: null, state: 'current', owner: 'admin', team: 'team-people', reviewDue: 100, lastReviewed: -40, cover: 'green',
      summary: 'Our habits, what we are working on and the meetings that decide things.', audience: ['Everyone'], tags: ['process'],
      body: [`Kestrel runs on a short list of habits. They are written down so new people do not have to guess them.

## Principles

1. **Write it down.** A decision that only happened in a call did not happen.
2. **Default to open.** Channels over direct messages, unless it is about a person.
3. **Small and often.** We release the apps every two weeks and the web app many times a day.
4. **The customer's day comes first.** A bug that keeps a technician from reaching a job beats any roadmap item.

## What we are working on

The projects of this quarter, by status. Open a card for its goal, owner and milestones.

[databaseView: query_view { "id": "projects-board" }]

## Meetings

Every meeting that decides something gets a page in *Meeting notes*. The calendar shows this month.

[databaseView: query_view { "id": "meetings-calendar" }]`] },
    { id: 'weekly-rhythm', icon: '🔁', title: 'Our week', parent: 'how-we-work', state: 'current', owner: 'admin', team: 'team-people', reviewDue: 80, lastReviewed: -25,
      summary: 'The meetings of a normal week, who joins them and the day without meetings.', audience: ['Everyone'], tags: ['meetings'], related: ['decisions'],
      body: [table('A normal week (Berlin time)', ['When', 'What', 'Who'],
        ['Monday 9:30', 'Leads sync, 30 minutes', 'Team leads; notes in Meeting notes'],
        ['Monday 10:00', 'Team stand-ups, 15 minutes', 'Each team'],
        ['Tuesday and Thursday 14:00', 'Design review', 'Anyone who booked a slot'],
        ['Wednesday', 'No meetings', 'Everyone'],
        ['Friday 15:00', 'Demo, 45 minutes', 'Everyone, contractors welcome'],
        ['Last Friday of the month 16:00', 'All-hands', 'Everyone']),
        `Wednesday stays free of meetings. If you really need one, ask the people you would invite first, in writing.

Cameras are optional in every meeting except your one-to-ones. Each meeting has an agenda in the invite; a meeting without one may be declined.`] },
    { id: 'decisions', icon: '✍️', title: 'Writing a decision', parent: 'how-we-work', state: 'current', owner: 'admin', team: 'team-people', reviewDue: 140, lastReviewed: -70,
      summary: 'When a decision needs a written record, and the four things that go in it.', audience: ['Everyone', 'Leads'], tags: ['process'],
      body: [`Decisions that change how a team works, cost money or are hard to undo get a short written record. It takes ten minutes and saves the same argument six months later.

## When to write one

- It affects more than one team.
- It costs more than 500 euros or a week of someone's time.
- Someone will ask "why did we do this?" later.

## What goes in it

1. **The question**, in one sentence.
2. **The options** you looked at, with one line each on what speaks for and against them.
3. **The decision**, and who made it.
4. **When we look at it again**, if ever.

Write it in the notes of the meeting where it was decided, under **Decisions**, and link it from the page it changes.`,
        callout('success', 'A good decision record fits on one screen. If it does not, the decision is probably two decisions.')] },
    { id: 'remote-work', icon: '🏡', title: 'Working remotely', parent: 'how-we-work', state: 'current', owner: 'priya', team: 'team-people', reviewDue: 110, lastReviewed: -35,
      summary: 'Core hours, your setup at home and meeting in person.', audience: ['Everyone'], tags: ['remote'],
      body: [`About half of us work from home most days. Remote is a normal way to work here, not a favour.

## Core hours

We overlap from 10:00 to 15:00 Berlin time. Outside those hours, nobody expects an answer. Put your working hours in your Slack profile and your calendar.

## Your setup

Kestrel pays for a desk, a chair and a screen for employees who work from home. The amounts are in [Equipment and home office budget](doc:home-office-budget). Contractors use their own equipment.

## Working from another country

Short stays are fine. Read [Working from abroad](doc:working-abroad) before you book anything longer than two weeks.

## Meeting in person

Each team meets in person at least twice a year, and everyone meets at the company offsite in spring. Book the trip as described in [Booking travel](doc:travel).`] },

    // ============================================================ Engineering
    { id: 'engineering', icon: '🛠️', title: 'Engineering', parent: null, state: 'current', owner: 'sam', team: 'team-engineering', reviewDue: 150, lastReviewed: -30, cover: 'slate',
      summary: 'How the engineering team plans, ships and runs the apps.', audience: ['Engineering'], tags: ['engineering'],
      body: [`The engineering team builds and runs Kestrel: the iOS and Android apps technicians use in the van, the web app dispatchers use in the office and the API behind both. We are five: three engineers, a contractor and ${m('sam')} as lead.

## How we work

- Work is planned in two-week cycles that end with a release of the mobile apps.
- Every change is reviewed by one other engineer before it is merged.
- The web app deploys itself after every merge to main, about eight times a day.

<div class="columns">
<div class="column">

### Apps

Swift for iOS, Kotlin for Android. Both work offline for up to three days.

</div>
<div class="column">

### Web and API

TypeScript and React for the web app; Go, PostgreSQL and Redis for the API, hosted in Frankfurt.

</div>
</div>

## Pages in this space

[databaseView: query_view { "id": "wiki-all", "linked": {"filter":[{"field":"parent","op":"==","value":"@page"}]} }]`] },
    { id: 'dev-setup', icon: '💻', title: 'Development setup', parent: 'engineering', state: 'current', owner: 'elif', team: 'team-engineering', reviewDue: 45, lastReviewed: -14,
      summary: 'From a new laptop to the API and the web app running locally, in about 30 minutes.', audience: ['Engineering', 'New starters'], tags: ['setup'],
      body: ['You need Docker, Git and access to the GitHub organization. Everything else the bootstrap script installs.',
        code('sh', 'terminal', 'git clone git@github.com:kestrel-labs/kestrel.git\ncd kestrel\nmake bootstrap   # Go, Node and a PostgreSQL in Docker\nmake seed        # a test company with 40 jobs and 6 technicians\nmake dev         # the API on :8080, the web app on :3000'),
        `Sign in to the web app with *dispatcher@example.com* and the password in the *Engineering* vault in 1Password.

## When it does not work

<details>
<summary>make bootstrap stops at the database</summary>

Another PostgreSQL is running on port 5432. Stop it, or set \`KESTREL_DB_PORT=5433\` in your \`.env\`.

</details>

<details>
<summary>The iOS app cannot reach the local API</summary>

The simulator reaches your laptop at \`localhost\`, a real phone does not. Use the address that \`make dev\` prints for phones.

</details>

Still stuck? Ask ${m('elif')} or post in *#eng* with the command and the last 20 lines of output.`] },
    { id: 'release-checklist', icon: '🚀', title: 'Release checklist', parent: 'engineering', state: 'current', owner: 'sam', team: 'team-engineering', reviewDue: 30, lastReviewed: -12,
      summary: 'The steps before, during and after a release of the mobile apps.', audience: ['Engineering'], tags: ['release', 'checklist'], related: ['on-call'],
      body: [`We release the iOS and Android apps every second Thursday. The release captain is the engineer on call that week.

## Tuesday: the freeze

- [ ] Freeze main at 12:00 and cut the branch \`release/x.y\`
- [ ] Run the full test suite on both platforms
- [ ] Write the release notes in English, German and Portuguese
- [ ] Send the build to TestFlight and the Play Store internal track

## Thursday: release day

- [ ] Check the crash reports of the beta: below 0.5 % of sessions
- [ ] Submit for review at 10:00
- [ ] Roll out Android to 20 % at once and to everyone on Monday

## After the release

- [ ] Post the release notes in *#general*
- [ ] Show support what changed, with screenshots
- [ ] Watch the crash reports for 48 hours`,
        callout('warning', 'Never release on a Friday. If the review takes longer than expected, the release waits until Monday.')] },
    { id: 'on-call', icon: '📟', title: 'On-call rotation', parent: 'engineering', state: 'current', owner: 'sam', team: 'team-engineering', reviewDue: 45, lastReviewed: -9,
      summary: 'Who is on call this week, and what on call means at Kestrel.', audience: ['Engineering', 'Support'], tags: ['on-call'], related: ['escalation'],
      body: [`One engineer is on call each week, from Monday 9:00 to the next Monday 9:00. On call means you keep your phone on, stay within 30 minutes of a laptop and answer a page within 15 minutes.`,
        table('Who is on call', ['Week from', 'On call', 'Back-up'],
          ...[0, 1, 2, 3].map((w) => [longDate(k, mon + w * 7), rota[w], rota[(w + 1) % 4]])),
        `## What pages you

- The API or the web app is down for more than two minutes. The monitor pages you on its own.
- Support escalates a severity 1 ticket, as described in [Escalation paths](doc:escalation).

## Pay

An on-call week is paid at 250 euros, plus a day off for every night you were woken. Swap weeks with each other and tell ${m('sam')}. Contractors are not on the rotation.`,
        synced('snippet-when-something-breaks')] },
    { id: 'incident-reviews', icon: '🧯', title: 'Incident reviews', parent: 'engineering', state: 'outdated', owner: 'sam', team: 'team-engineering', reviewDue: -20, lastReviewed: -200,
      summary: 'How we write up an incident, without blame, within five working days.', audience: ['Engineering'], tags: ['incidents'],
      body: [callout('warning', 'This page still describes the old process with a shared document. New reviews start from the Incident review template (New in the page tree). Sam is rewriting this page.'),
        `After every severity 1 incident we write a review within five working days. The review is blameless: it asks what made the mistake easy, not who made it.

## The review document

1. A timeline in Berlin time, from the first alert to the all-clear.
2. What customers saw, and how many of them.
3. What made it worse or slower to fix.
4. Three actions at most, each with an owner and a date.

## The review meeting

The person who led the response runs a 30-minute meeting with everyone involved. Support joins, because they talked to the customers. The document goes to *#eng* the same day.`] },

    // ============================================================ Design
    { id: 'design', icon: '🎨', title: 'Design', parent: null, state: 'current', owner: 'sofia', team: 'team-design', reviewDue: 100, lastReviewed: -50, cover: 'rose',
      summary: 'Brand assets, review rituals and the design system.', audience: ['Everyone'], tags: ['design'],
      body: [`Design is ${m('sofia')} and Nadia, both in Lisbon. We look after the product's design, the brand and user research.

## What we look after

- **The design system:** components in Figma and their twins in the web app, kept in step every cycle.
- **The brand:** the logo, type, colours and the voice of the website.
- **Research:** we visit two customers a month and watch them use the app in the van.

## Working with us

Bring us a problem, not a finished screen: the earlier we see it, the cheaper it is to change. Book a slot in a [design review](doc:design-reviews), or ask in *#design*.`] },
    { id: 'brand-assets', icon: '🖼️', title: 'Brand assets', parent: 'design', state: 'current', owner: 'sofia', team: 'team-design', reviewDue: 80, lastReviewed: -22,
      summary: 'Logos, fonts and colours, and what you may send to customers.', audience: ['Everyone'], tags: ['brand'],
      body: ['Everything below is in the *Brand* folder of the shared drive, in the formats you need for slides, documents and the web.',
        { _type: 'image', __picture: 'palette', caption: 'The five Kestrel colours. Signal Orange is for buttons and warnings only.' },
        table('Colours', ['Name', 'Hex', 'Use it for'],
          ['Kestrel Blue', '#1D4ED8', 'The logo, links and headings'],
          ['Dusk', '#1E293B', 'Text'],
          ['Signal Orange', '#F97316', 'Buttons and warnings'],
          ['Field Green', '#16A34A', 'Success and confirmations'],
          ['Paper', '#F1EDE4', 'Backgrounds of printed material']),
        `## Fonts

We use **Inter** for the app and the website and **Fraunces** for headings in print. Inter is free to share. Fraunces is licensed to Kestrel only: send customers the PDF brand guide, never the font files.

## The logo

Use the full logo on light backgrounds and the white one on Kestrel Blue or photos. Leave space around it the height of the bird's wing.`] },
    { id: 'design-reviews', icon: '🗂️', title: 'Design reviews', parent: 'design', state: 'review', owner: 'sofia', team: 'team-design', reviewDue: -8, lastReviewed: -170,
      summary: 'Tuesday and Thursday reviews: how to book a slot and what to bring.', audience: ['Everyone'], tags: ['design', 'meetings'],
      body: [`Design reviews are on Tuesdays and Thursdays from 14:00 to 15:00, in slots of 20 minutes. Anyone may book one: engineers, support, sales.

## Booking a slot

Post in *#design* by noon the day before, with a link to what you want to show and the one question you want answered.

## What to bring

- The problem in one sentence, and who has it.
- What you tried, even if it is a sketch on paper.
- The decision you need: "Is this good enough to build?" or "Which of these two?"`,
        callout('info', 'This page is being updated: from next month the Tuesday slot moves to Monday afternoon. Sofía is checking the new times with the teams.')] },

    // ============================================================ Customer support
    { id: 'support', icon: '🎧', title: 'Customer support', parent: null, state: 'current', owner: 'rahul', team: 'team-support', reviewDue: 90, lastReviewed: -28, cover: 'violet',
      summary: 'How support works and when to involve engineering.', audience: ['Everyone', 'Support'], tags: ['support'],
      body: [`Support answers Kestrel customers in English, German and Portuguese, by email and chat, Monday to Friday from 7:00 to 19:00 Berlin time. Technicians start early, so we do too.

## The numbers we watch

- A first reply within two hours. We reached it on 94 % of tickets last month.
- 80 % of tickets solved without engineering.
- Customer satisfaction above 4.6 out of 5.

## Pages in this space

[databaseView: query_view { "id": "wiki-all", "linked": {"filter":[{"field":"parent","op":"==","value":"@page"}]} }]

Everyone at Kestrel joins one support shift a quarter. Book yours with ${m('rahul')}.`] },
    { id: 'escalation', icon: '📞', title: 'Escalation paths', parent: 'support', state: 'current', owner: 'rahul', team: 'team-support', reviewDue: 40, lastReviewed: -16,
      summary: 'When a ticket goes to engineering, and how fast we answer.', audience: ['Support', 'Engineering'], tags: ['support', 'on-call'], related: ['on-call'],
      body: [table('Severity levels', ['Severity', 'Example', 'Who and how fast'],
        ['1: down', 'Nobody can sign in; routes are not planned', 'Page the on-call engineer now; update every 30 minutes'],
        ['2: broken', 'Invoices fail for one customer', 'Ticket to *#eng-triage*; answer within 4 working hours'],
        ['3: annoying', 'A wrong translation, a slow screen', 'Ticket to the backlog; answered in the next cycle']),
        `Before you escalate, check whether the problem is on one phone or for the whole company. A single phone is almost always an old app version or a full storage.

When you page, write what the customer sees, how many customers it affects and the ticket link. ${m('sam')} reviews every severity 1 page in the leads sync.`,
        synced('snippet-when-something-breaks')] },
    { id: 'support-tone', icon: '💬', title: 'How we write to customers', parent: 'support', state: 'current', owner: 'rahul', team: 'team-support', reviewDue: 120, lastReviewed: -55,
      summary: 'Plain words, the customer\'s name and a next step in every reply.', audience: ['Support', 'Everyone'], tags: ['support', 'writing'],
      body: [`Our customers read our replies on a phone, between two jobs. Write for that.

- Use their name and answer the question in the first sentence.
- Steps as a numbered list, one action per step, with the button names in bold.
- End with what happens next: "I will check again tomorrow at 9:00", not "Let us know if you have questions".
- No blame, no jargon. "The app did not sync" instead of "your device failed to reconcile".

> Hi Marta, the route is fixed: open the app and pull down on the day view to refresh. I will look at tomorrow's routes at 6:00 to make sure they are right. Rahul

Replies in German and Portuguese follow the same rules. Ask Greta or João to read your first ones.`] },

    // ============================================================ Offices and travel
    { id: 'office', icon: '🏢', title: 'Offices and travel', parent: null, state: 'current', owner: 'kenji', team: 'team-people', reviewDue: 70, lastReviewed: -33, cover: 'amber',
      summary: 'The Berlin and Lisbon offices, and how to book travel.', audience: ['Everyone'], tags: ['office'],
      body: [`Two offices and a lot of kitchen tables at home.

<div class="columns">
<div class="column">

### Berlin

Kreuzberg, third floor, 16 desks. Open from 8:00 to 20:00. ${m('priya')} has the keys.

</div>
<div class="column">

### Lisbon

Cais do Sodré, second floor, 10 desks. Open from 8:30 to 19:00. ${m('kenji')} has the keys.

</div>
</div>

Desks are not assigned. Leave yours empty in the evening; the cleaners come at 7:00.`] },
    { id: 'berlin-office', icon: '📍', title: 'The Berlin office', parent: 'office', state: 'current', owner: 'priya', team: 'team-people', reviewDue: 100, lastReviewed: -41,
      summary: 'The floor plan, the rooms and the rules of the quiet room.', audience: ['Everyone'], tags: ['office', 'berlin'],
      body: [{ _type: 'image', __picture: 'floorplan', caption: 'The third floor. The entrance is next to the lift.' },
        `## Rooms

- **Fjord and Delta** seat six each. Book them in the calendar; the screen in Delta takes USB-C.
- **The quiet room** is for focused work. No calls, no food.
- **Three phone booths** by the windows, for calls of up to an hour.

## Getting in

The door code changes on the first of each month and is in the *Office* vault in 1Password. The last one out sets the alarm: the keypad is left of the door, and the code is the same as the door's.`] },
    { id: 'lisbon-office', icon: '🌊', title: 'The Lisbon office', parent: 'office', state: 'current', owner: 'kenji', team: 'team-people', reviewDue: 60, lastReviewed: -19,
      summary: 'Getting in, the meeting room and the move next spring.', audience: ['Everyone'], tags: ['office', 'lisbon'],
      body: [`The Lisbon office is a shared floor with a design studio. We have ten desks, one meeting room (*Tejo*) and a share of the kitchen.

- The building opens at 8:30. Ask ${m('kenji')} for a badge in your first week.
- *Tejo* is booked in the calendar like the Berlin rooms.
- Lunch on Thursdays is together, at the place on the corner. Kestrel pays.`,
        callout('info', 'We outgrow this floor in spring. The search for a bigger office is the project "Lisbon office move" on the projects board.')] },
    { id: 'travel', icon: '✈️', title: 'Booking travel', parent: 'office', state: 'current', owner: 'kenji', team: 'team-people', reviewDue: 50, lastReviewed: -26,
      summary: 'Book trains and flights through the travel desk, and what we pay for.', audience: ['Everyone'], tags: ['travel', 'expenses'], related: ['remote-work'],
      body: [`## Booking

1. Ask your lead in writing: where, when and why.
2. Send the approval to ${m('kenji')}, who books trains, flights and hotels on the company card.
3. Anything you pay yourself goes on the expense form below, with the receipts, within 30 days.

## What we pay for

- Trains in second class; first class for trips over four hours.
- Flights in economy, with one checked bag.
- A hotel up to 140 euros a night in Berlin and Lisbon, 170 euros elsewhere.
- 28 euros a day for meals when you travel for work.`,
        { _type: 'file', __file: 'expense-form' }] },
    { id: 'wifi-printers', icon: '🖨️', title: 'Office Wi-Fi and printers', parent: 'office', state: 'current', owner: 'sam', team: 'team-engineering', reviewDue: 110, lastReviewed: -64,
      summary: 'Network names, guest access and the printers that work.', audience: ['Everyone'], tags: ['office', 'it'],
      body: [`## Wi-Fi

- **Kestrel** for staff laptops and phones. The password is in the *Office* vault in 1Password.
- **Kestrel-Guest** for visitors. The password changes every Monday and is on the screen at the entrance.

Never connect a test device to *Kestrel*: use *Kestrel-Guest* for phones that run beta builds.`,
        table('Printers', ['Office', 'Printer', 'Where'],
          ['Berlin', 'Brother HL, black and white', 'Next to the kitchen'],
          ['Berlin', 'Canon colour', 'Out of order, waiting for a part'],
          ['Lisbon', 'HP LaserJet, black and white', 'Second floor, by the stairs']),
        'Print from your laptop: the printers show up on the *Kestrel* network without a driver.'] },
  ]
}

// ------------------------------------------------------------------ HR policies (contractors cannot read them)
/** [id, icon, title, effective from (days), version, applies to, next review (days), summary, body] */
const HR: [string, string, string, number, string, string[], number, string, unknown[]][] = [
  ['parental-leave', '🍼', 'Parental leave', -355, '2.0', ['Employees in Germany', 'Employees in Portugal', 'Remote employees'], 175,
    'What Kestrel adds to the statutory parental leave, and how to plan it with your lead.',
    [`Every parent at Kestrel gets the leave the law of their country gives them. On top of that, Kestrel pays:

- **Full pay for the first eight weeks** of leave, topping up the state benefit to your net salary.
- **Four extra weeks of paid leave** for the second parent, to be taken in the child's first year.
- **A phased return:** 80 % of your hours at full pay for the first month back.

## Planning it

Tell Priya as early as you are comfortable, at the latest eight weeks before the leave starts. Together with your lead you agree on who covers your work and how you would like to be kept up to date while you are away (or not at all).`,
      callout('info', 'Adoption and foster care count the same as birth. The leave starts on the day the child joins the family.')]],
  ['salary-review', '💶', 'Salary review process', -260, '3.1', ['Employees in Germany', 'Employees in Portugal', 'Remote employees'], 105,
    'When salaries are reviewed, how the bands work and how to ask for a review outside the cycle.',
    [`Salaries are reviewed once a year in March, effective from 1 April. Every role has a band with three steps: *Developing*, *Established* and *Leading*.`,
      table('Engineering bands (gross per year, Berlin)', ['Level', 'Developing', 'Established', 'Leading'],
        ['Engineer', '58,000', '66,000', '74,000'],
        ['Senior engineer', '74,000', '84,000', '94,000'],
        ['Lead', '92,000', '102,000', '112,000']),
      `## How the review works

1. In February you and your lead each write half a page on the past year.
2. The leads meet and place everyone in a step of their band.
3. In March your lead tells you the result in a one-to-one, with the reasons in writing.

Lisbon salaries follow the same steps with their own bands. Inflation is added to every band each April, before the review.

You may ask for a review outside the cycle once a year, when your role has changed. Write to Priya.`]],
  ['sick-leave', '🤒', 'Sick leave and reporting', -470, '1.4', ['Employees in Germany', 'Employees in Portugal', 'Remote employees'], 60,
    'How to report sick, when you need a doctor\'s note and what happens to your on-call week.',
    [`If you are ill, stay at home and get well. You do not need to work from bed.

## Reporting sick

1. Tell your lead before 10:00 on the first day, by phone or a direct message. No details needed.
2. Set your Slack status and decline your meetings.
3. From the fourth day, send a doctor's note to Priya (in Germany, the electronic note reaches us on its own).

Sick days do not count against your holiday. If you fall ill during your holiday, the days you were ill are given back with a doctor's note.

## On call

If you are on call and fall ill, tell the back-up engineer and Sam. They take over; you do not swap the week back later.`]],
  ['working-abroad', '🌍', 'Working from abroad', -170, '1.2', ['Employees in Germany', 'Employees in Portugal', 'Remote employees'], 190,
    'How long you may work from another country, and what to check before you go.',
    [`You may work from another country for up to **30 working days a year**, in the EU, the EEA, Switzerland or the United Kingdom.

## Before you go

- Ask your lead and Priya at least four weeks ahead, with the country and the dates.
- Priya checks the social security form (the A1 certificate within the EU) and sends it to you before you leave.
- You keep your core hours in Berlin time.

## What is not allowed

- Working from a country outside the list above, even for a day.
- Working abroad during your on-call week.`,
      callout('warning', 'Tax rules change with the number of days you spend in a country. Longer stays need advice from our payroll provider and are decided case by case.')]],
  ['home-office-budget', '🪑', 'Equipment and home office budget', -400, '1.1', ['Employees in Germany', 'Employees in Portugal', 'Remote employees'], 140,
    'The laptop, the screen and the home office budget every employee gets.',
    [`Every employee gets a laptop of their choice (a MacBook Pro or a ThinkPad), a screen, a keyboard and a mouse. Laptops are replaced every three years.

Employees who work from home at least two days a week get **a one-off budget of 800 euros** for a desk and a chair, and **25 euros a month** towards internet and electricity, paid with the salary.

## Buying

Buy what you need and claim it on the expense form with the receipt. Equipment bought with the budget is yours to keep after two years; the laptop and screen stay Kestrel's.`]],
]

// ------------------------------------------------------------------ projects and meeting notes
/** [id, icon, title, status, priority, owner, team, start, end (days), summary, body] */
const PROJECTS: [string, string, string, 'planned' | 'active' | 'paused' | 'done', 'High' | 'Medium' | 'Low', Who, string, number, number, string, string][] = [
  ['project-offline-mode', '📡', 'Offline mode for the field app', 'active', 'High', 'sam', 'team-engineering', -40, 35,
    'Technicians can see and finish their jobs for a whole day without signal.',
    '## Goal\n\nA technician in a cellar without signal can open the day\'s jobs, add photos and get a signature. The app syncs when it is back online.\n\n## Milestones\n\n- [x] Jobs and routes cached for the day\n- [x] Photos queued and uploaded later\n- [ ] Signatures offline\n- [ ] Sync conflicts shown to the dispatcher\n\n## Who\n\nJonas (iOS), Lukas (sync API) and Amara (the dispatcher\'s conflict screen).'],
  ['project-design-system', '🧱', 'Design system 2.0', 'active', 'Medium', 'sofia', 'team-design', -60, 20,
    'One set of components in Figma and in the web app, with dark mode.',
    '## Goal\n\nEvery screen of the web app uses components from the design system, and every component exists in Figma and in code with the same name.\n\n## Milestones\n\n- [x] Colours and type as tokens\n- [x] Buttons, inputs and tables\n- [ ] Dark mode\n- [ ] The last 12 screens moved over'],
  ['project-portuguese-support', '🇵🇹', 'Support in Portuguese', 'done', 'Medium', 'rahul', 'team-support', -150, -30,
    'Portuguese customers get answers in Portuguese, from 7:00 to 19:00.',
    '## Result\n\nJoão joined in the summer, the help centre has 64 articles in Portuguese and the first-reply time for Portuguese tickets fell from 9 hours to 1.5.\n\n## What we learned\n\nTranslate the 20 most-read help articles first; they answered half of the questions.'],
  ['project-lisbon-move', '📦', 'Lisbon office move', 'planned', 'Medium', 'kenji', 'team-people', 20, 75,
    'A bigger office in Lisbon for 16 people, before the lease ends in spring.',
    '## Goal\n\nAn office for 16 people within 15 minutes of Cais do Sodré, with two meeting rooms, from the end of the current lease.\n\n## Next steps\n\n- [ ] Visit the four shortlisted offices\n- [ ] Budget approved in the leads sync\n- [ ] Sign the lease'],
  ['project-hiring', '🧑‍💻', 'Hiring two backend engineers', 'active', 'High', 'priya', 'team-people', -20, 60,
    'Two backend engineers in Berlin or remote, starting next quarter.',
    '## Where we are\n\n- 142 applications, 18 first calls, 5 technical interviews\n- Two offers planned by the end of next month\n\nInterviewers: Sam, Elif and Lukas. The interview guide is in the *Hiring* folder.'],
  ['project-status-page', '🚦', 'Public status page', 'paused', 'Low', 'sam', 'team-engineering', -50, 10,
    'A status page customers can check before they write to support.',
    '## Why it is paused\n\nOffline mode needs Lukas until it ships. The status page continues afterwards; the design is finished.'],
  ['project-sso', '🔐', 'Single sign-on for customer accounts', 'planned', 'Low', 'elif', 'team-engineering', 40, 120,
    'Larger customers sign in to Kestrel with their own Microsoft or Google accounts.',
    '## Why\n\nThree of our ten largest customers asked for it at renewal. It is the most requested feature among companies with more than 30 technicians.'],
]

function meetings(k: UseCaseKit, m: (p: Who) => string): (Doc & { _by: Who })[] {
  const d = (n: number) => longDate(k, n, false)
  const mon = thisMonday(k)
  const people = (ids: string[]) => ids.map((id) => ({ ...ref(id), _key: id }))
  const leads = ['priya-raman', 'sam-okafor', 'sofia-herrera', 'rahul-mehta', 'tomas-ribeiro']
  const note = (id: string, days: number, type: string, title: string, facilitator: Who, attendees: string[], decisions: number, body: string, icon = '🗒️') =>
    ({ _id: id, _type: 'meetingNote', _by: facilitator, title, icon, meetingDate: k.day(days), meetingType: type, facilitator: k.user(facilitator).id, attendees: people(attendees), decisions, body: [body] })
  return [
    note('meeting-leads-1', mon - 21, 'Leads sync', `Leads sync, ${d(mon - 21)}`, 'admin', leads, 2,
      `## Agenda\n\n1. Support numbers of last week\n2. The Lisbon office\n3. Hiring\n\n## Decisions\n\n- We look for a bigger office in Lisbon. ${m('kenji')} shortlists four by the end of the month.\n- We hire two backend engineers instead of one.\n\n## Action items\n\n- [x] ${m('priya')} opens the second position\n- [x] ${m('kenji')} asks two agents for offices`),
    note('meeting-allhands-1', mon - 17, 'All-hands', `All-hands, ${d(mon - 17)}`, 'admin', STAFF.map(([id]) => id), 1,
      `## Agenda\n\n1. The quarter in numbers\n2. Offline mode: a demo by Jonas\n3. Questions\n\n## Notes\n\n- 2,310 paying companies, 61 more than last quarter. Churn stayed at 1.1 % a month.\n- Offline mode works for a full day without signal in the test van.\n\n## Decisions\n\n- The spring offsite is in Lisbon, in the second week of May.`, '📣'),
    note('meeting-leads-2', mon - 14, 'Leads sync', `Leads sync, ${d(mon - 14)}`, 'admin', leads, 1,
      `## Agenda\n\n1. Severity 1 incident of Thursday\n2. Status page\n\n## Decisions\n\n- The status page pauses until offline mode ships. ${m('sam')} updates the project page.\n\n## Action items\n\n- [x] ${m('sam')} writes the incident review\n- [ ] ${m('rahul')} adds the incident to the support macros`),
    note('meeting-retro-release', mon - 10, 'Retro', `Retro: release 4.12`, 'sam', ['sam-okafor', 'elif-yilmaz', 'lukas-brandt', 'amara-mensah', 'jonas-weber'], 2,
      `## What went well\n\n- The beta caught the crash on older Android phones before release.\n- Release notes were ready on Tuesday for the first time.\n\n## What did not\n\n- The iOS review took 31 hours and the release slipped to Friday morning.\n\n## Decisions\n\n- TestFlight builds go out on Monday instead of Tuesday.\n- The release checklist gets a step for it. ${m('jonas')} suggested it in a comment.`, '🔄'),
    note('meeting-leads-3', mon - 7, 'Leads sync', `Leads sync, ${d(mon - 7)}`, 'admin', leads, 1,
      `## Agenda\n\n1. Design reviews: new times\n2. Standing desks for Lisbon\n\n## Decisions\n\n- Design reviews move from Tuesday to Monday afternoon from next month.\n\n## Action items\n\n- [ ] ${m('sofia')} updates [Design reviews](doc:design-reviews)\n- [ ] ${m('kenji')} gets two quotes for standing desks`),
    note('meeting-planning', mon - 3, 'Planning', 'Planning for the next quarter', 'admin', leads, 3,
      `## Goals\n\n1. Ship offline mode to every customer.\n2. Two new backend engineers productive by the end of the quarter.\n3. First reply within two hours on 95 % of tickets.\n\n## Decisions\n\n- Single sign-on starts after offline mode, with ${m('elif')} as owner.\n- No new features in the web app until the design system move is done.\n- The budget for the Lisbon move is approved up to 4,000 euros a month.`, '🗺️'),
    note('meeting-allhands-2', mon + 11, 'All-hands', `All-hands, ${d(mon + 11)}`, 'admin', STAFF.map(([id]) => id), 0,
      `## Agenda\n\n1. The quarter plan, by the leads\n2. Welcome to Amara, who joined engineering\n3. The spring offsite\n4. Questions (add yours below)\n\n## Questions\n\n- `, '📣'),
  ]
}

// ------------------------------------------------------------------ the project
export const wiki: UseCase = {
  key: 'wiki', case: 'internal-wiki', name: 'Team wiki',
  summary: 'Kestrel Labs, a 14-person software company: a private wiki of Notion-style pages in a tree with covers, owners and review dates, teams and a staff directory, projects on a board and a timeline, meeting notes on a calendar, HR policies the Contractor role cannot read, comments on the text, a team forum and notes.',
  private: true,
  modules: ['workspace.comments', 'workspace.discussions', 'workspace.notes', 'ai'],
  pins: ['notes', 'trash'],
  members: { priya: 'admin', sam: 'developer', sofia: 'editor', rahul: 'editor', elif: 'editor', amara: 'editor', kenji: 'editor', ines: 'viewer' },
  settings: { timeZone: 'Europe/Berlin' },
  async seed(k) {
    k.schema(WIKI_SCHEMA)
    const pid = k.project.id

    // The Contractor role: Jonas reads the wiki, teams, people, projects and meetings, never the HR policies.
    const store = k.app.identity.store
    const contractor = store.createRole(pid, CONTRACTOR_ROLE)
    const jonas = k.user('jonas')
    if (jonas.id !== k.owner.id) store.setMember(pid, jonas.id, 'viewer', contractor.id)

    const name = (p: Who) => k.user(p).name || k.user(p).email
    const m = (p: Who) => `@[${name(p)}](user:${k.user(p).id})`

    // Pictures and the expense form: private files, as an upload into a private document is.
    const pic = await k.pictures(PICTURES, { private: true })
    const expenseForm = await k.pdfFile('Travel expense form', 'kestrel-travel-expense-form.pdf', { private: true })
    const resolve = (b: unknown): unknown => {
      if (typeof b !== 'object' || b === null) return b
      const o = b as Record<string, unknown>
      if (o.__picture) { const { __picture, ...rest } = o; const p = pic[__picture as keyof typeof PICTURES]; return { ...rest, _type: 'image', asset: p.asset, alt: p.alt } }
      if (o.__file) return { _type: 'file', asset: expenseForm.asset }
      return o
    }

    // The views first: pages embed some of them.
    k.views({
      'wiki-all': { type: 'wikiPage', name: 'All pages', kind: 'table', columns: ['state', 'owner', 'team', 'reviewDue'], sort: [{ field: 'title', dir: 'asc' }], position: 0 },
      'wiki-spaces': { type: 'wikiPage', name: 'Spaces', kind: 'gallery', cover: 'cover', cardSize: 'medium', columns: ['owner', 'team'], filter: [{ field: 'parent', op: '!defined' }], sort: [{ field: 'order', dir: 'asc' }], position: 1 },
      'wiki-by-state': { type: 'wikiPage', name: 'By state', kind: 'board', groupBy: 'state', columns: ['owner', 'reviewDue'], sort: [{ field: 'reviewDue', dir: 'asc' }], position: 2 },
      'wiki-review': { type: 'wikiPage', name: 'Due for review', kind: 'table', columns: ['owner', 'state', 'reviewDue', 'reviewOverdue'],
        filter: [{ field: 'reviewDue', op: '<=', value: k.day(30) }], sort: [{ field: 'reviewDue', dir: 'asc' }], position: 3 },
      'wiki-review-timeline': { type: 'wikiPage', name: 'Review timeline', kind: 'timeline', date: 'lastReviewed', endDate: 'reviewDue', columns: ['owner', 'state'], sort: [{ field: 'lastReviewed', dir: 'asc' }], position: 4 },
      'staff': { type: 'person', name: 'Staff directory', kind: 'table', columns: ['jobTitle', 'team', 'location', 'startDate'], sort: [{ field: 'name', dir: 'asc' }], position: 0 },
      'staff-by-location': { type: 'person', name: 'By location', kind: 'board', groupBy: 'location', columns: ['jobTitle', 'team'], sort: [{ field: 'name', dir: 'asc' }], position: 1 },
      'teams-gallery': { type: 'team', name: 'Teams', kind: 'gallery', cover: 'cover', cardSize: 'medium', columns: ['lead', 'channel', 'headcount'], sort: [{ field: 'name', dir: 'asc' }], position: 0 },
      'projects-board': { type: 'project', name: 'Board', kind: 'board', groupBy: 'status', groupOrder: ['planned', 'active', 'paused', 'done'], columns: ['owner', 'priority', 'end'], sort: [{ field: 'end', dir: 'asc' }], position: 0 },
      'projects-timeline': { type: 'project', name: 'Timeline', kind: 'timeline', date: 'start', endDate: 'end', columns: ['owner', 'status'], sort: [{ field: 'start', dir: 'asc' }], position: 1 },
      'projects-table': { type: 'project', name: 'All projects', kind: 'table', columns: ['status', 'priority', 'owner', 'team', 'start', 'end'], sort: [{ field: 'start', dir: 'desc' }], position: 2 },
      'meetings-calendar': { type: 'meetingNote', name: 'Calendar', kind: 'calendar', date: 'meetingDate', columns: ['meetingType'], position: 0 },
      'meetings-table': { type: 'meetingNote', name: 'All meetings', kind: 'table', columns: ['meetingDate', 'meetingType', 'facilitator', 'decisions'], sort: [{ field: 'meetingDate', dir: 'desc' }], position: 1 },
      'hr-all': { type: 'hrPolicy', name: 'All policies', kind: 'table', columns: ['effectiveFrom', 'version', 'owner', 'nextReview'], sort: [{ field: 'title', dir: 'asc' }], position: 0 },
    }, {
      wikiPage: { description: 'The company wiki. Every page has an owner and a review date; pages past their date show in Due for review.' },
      person: { description: 'Everyone at Kestrel Labs, linked to their team and their Studio account.' },
      project: { description: 'What we are working on this quarter. Each card links to its page with the goal and milestones.' },
      hrPolicy: { description: 'Employment policies for employees. Contractors do not see this list.' },
    })

    // The synced block: one box several pages show.
    k.publish([{ _id: 'snippet-when-something-breaks', _type: 'snippet', title: 'When something breaks', body: `**When something breaks**

- **The app is down or customers cannot sign in:** page the on-call engineer through the support escalation number, then post in *#incidents*.
- **Your laptop, the VPN or an account:** Sam Okafor, in *#it-help*.
- **Office keys, the alarm or the building:** Priya Raman (Berlin) or Kenji Watanabe (Lisbon).
- **Pay, leave or your contract:** Priya Raman, in a direct message.` }], 'sam')

    // Teams and the staff directory (one batch: teams name a lead, people name a team and a manager).
    k.publish([
      ...TEAMS.map(([id, teamName, lead, channel, c, description]): Doc => ({ _id: id, _type: 'team', name: teamName, lead: ref(lead), channel, description, cover: coverOf(pic[c]),
        icon: { 'team-engineering': '🛠️', 'team-design': '🎨', 'team-support': '🎧', 'team-people': '🌱', 'team-sales': '🤝' }[id],
        body: [`${description}\n\nReach us in *${channel}*. The wiki pages, people and projects of the team are listed at the top of this page.`] })),
      ...STAFF.map(([id, personName, jobTitle, team, location, started, manager, account, email, skills]): Doc => ({ _id: id, _type: 'person', name: personName, jobTitle, team: ref(team), location,
        startDate: k.day(started), email, skills, ...(manager ? { manager: ref(manager) } : {}), ...(account ? { user: k.user(account).id } : {}),
        ...(ABOUT[id] ? { body: ABOUT[id] } : {}) })),
    ], 'priya')

    // The wiki: each top-level section with its pages, written by the section's owner.
    const all = pages(k, m)
    const order = new Map<string, number>()
    const wikiDoc = (p: Page): Doc => {
      const n = (order.get(p.parent ?? '') ?? 0) + 10
      order.set(p.parent ?? '', n)
      return { _id: p.id, _type: 'wikiPage', title: p.title, icon: p.icon, order: n, state: p.state, owner: k.user(p.owner).id, team: ref(p.team),
        reviewDue: k.day(p.reviewDue), lastReviewed: k.day(p.lastReviewed), summary: p.summary,
        ...(p.parent ? { parent: p.parent } : {}), ...(p.cover ? { cover: coverOf(pic[p.cover]) } : {}),
        ...(p.audience ? { audience: p.audience } : {}), ...(p.tags ? { tags: p.tags } : {}),
        ...(p.related ? { related: p.related.map((r) => ({ ...ref(r), _key: r })) } : {}),
        body: p.body.map(resolve) }
    }
    // Each page is written by its owner; the tree is published in one batch, so links between sections resolve.
    const docs = all.map(wikiDoc)
    for (const owner of new Set(all.map((p) => p.owner))) k.draft(docs.filter((_, i) => all[i].owner === owner), owner)
    k.actions(docs.map((d) => ({ actionType: 'publish' as const, id: d._id })), 'priya')

    // Templates: a how-to page (the default for New) and an incident review; a meeting note for the leads sync.
    k.publish([
      { _id: 'template-how-to', _type: 'wikiPage', _template: true, _templateDescription: 'Steps for one task. You own it, and it is due for review in six months.',
        title: 'How to …', icon: '📄', order: 900, state: 'current', owner: '@me', lastReviewed: '@today', reviewDue: '@today+180d', summary: 'The task this page explains, in one sentence.',
        body: ['## Before you start\n\nWhat you need: access, tools, an hour.\n\n## Steps\n\n1. The first step.\n2. The second step.\n\n## Who to ask\n\n- **Name**: for what.'] },
      { _id: 'template-incident', _type: 'wikiPage', _template: true, _templateDescription: 'A blameless incident review: timeline, impact, what made it worse and up to three actions.',
        title: 'Incident review: …', icon: '🧯', order: 910, state: 'review', owner: '@me', team: ref('team-engineering'), lastReviewed: '@today', reviewDue: '@today+14d', tags: ['incidents'],
        summary: 'What happened, who it affected and what we change.',
        body: ['## Timeline (Berlin time)\n\n- 00:00 First alert\n- 00:00 All clear\n\n## What customers saw\n\nHow many customers, for how long.\n\n## What made it worse\n\n- \n\n## Actions\n\n- [ ] **Name**: what, by when'] },
      { _id: 'template-leads-sync', _type: 'meetingNote', _template: true, _templateDescription: 'Agenda, decisions and action items of the Monday leads sync. Dated today.',
        title: 'Leads sync', icon: '🗒️', meetingDate: '@today', meetingType: 'Leads sync', facilitator: '@me', decisions: 0,
        body: ['## Agenda\n\n1. Support numbers of last week\n2. \n\n## Decisions\n\n- \n\n## Action items\n\n- [ ] **Name**: what'] },
    ], 'sam')
    templates(k.app).setDefault(k.ctx, 'wikiPage', 'template-how-to')
    templates(k.app).setDefault(k.ctx, 'meetingNote', 'template-leads-sync')

    // HR policies, projects and meeting notes.
    k.publish(HR.map(([id, icon, title, from, version, appliesTo, next, summary, body]): Doc => ({ _id: id, _type: 'hrPolicy', title, icon, effectiveFrom: k.day(from), owner: k.user('priya').id,
      version, appliesTo, nextReview: k.day(next), summary, body: body.map((b) => typeof b === 'string' ? b.replace(/\bPriya\b/, m('priya')).replace(/\bSam\b/, m('sam')) : b) })), 'priya')
    const byOwner = <T extends { _by: Who }>(list: T[]) => { const g = new Map<Who, Doc[]>(); for (const { _by, ...d } of list) g.set(_by, [...(g.get(_by) ?? []), d as unknown as Doc]); return g }
    for (const [by, list] of byOwner(PROJECTS.map(([id, icon, title, status, priority, owner, team, start, end, summary, body]) => ({ _by: owner, _id: id, _type: 'project', title, icon, status, priority,
      owner: k.user(owner).id, team: ref(team), start: k.day(start), end: k.day(end), summary, body: [body] })))) k.publish(list, by)
    for (const [by, list] of byOwner(meetings(k, m))) k.publish(list, by)

    // Work in progress: Sam adds the self-service VPN steps to Your first week (a newer draft), Amara writes a new page,
    // Priya extends the days abroad (a newer draft she asks the owner to review).
    k.actions([{ actionType: 'edit', id: 'first-week', patch: { set: { body: firstWeekBody(k, m, true) } } }], 'sam')
    k.draft([{ _id: 'frontend-conventions', _type: 'wikiPage', title: 'Frontend conventions', icon: '🧑‍🎨', parent: 'engineering', order: 50, state: 'review', owner: k.user('amara').id,
      team: ref('team-engineering'), reviewDue: k.day(14), summary: 'How we name components, write CSS and test the web app.', tags: ['frontend'],
      body: [`A first draft. ${m('sam')} and ${m('sofia')}, please add what I missed.\n\n## Components\n\n- One component per file, named like the design system component it implements.\n- Props are typed; no default exports.\n\n## Styles\n\n- Design tokens only, no hex values in components.\n\n## Tests\n\n- Every component that takes input has a keyboard test.`] }], 'amara')
    k.actions([{ actionType: 'edit', id: 'working-abroad', patch: { set: { version: '1.3', summary: 'How long you may work from another country (now 45 working days), and what to check before you go.' } } }], 'priya')
    k.askReview('priya', { id: 'working-abroad', type: 'hrPolicy', title: 'Working from abroad' }, 'The draft raises the days abroad from 30 to 45, as we agreed in the planning. Can you approve it before I publish?')

    // Comments: on the exact words of a page, from editors, a viewer and the contractor.
    const thread = (documentId: string, anchor: { field: string; block?: string; text?: string } | null, posts: [Who, string][], o: { resolve?: boolean; react?: [Who, string] } = {}) =>
      k.comment(documentId, posts.map(([by, body], i) => ({ by, body, ...(i === 0 && anchor ? anchor : {}) })), o)
    thread('first-week', { field: 'body', block: VPN_KEY, text: 'VPN already set up' }, [
      ['sofia', 'Is this still true? Amara\'s laptop came without the VPN when she started. @sam'],
      ['sam', 'Not any more. New starters install it from the self-service portal now, it takes five minutes. I have added the steps to the draft.'],
      ['priya', 'Thanks. I set the page to Needs review until the steps are published.'],
    ], { react: ['amara', '👍'] })
    thread('release-checklist', { field: 'body' }, [
      ['jonas', 'The iOS review took 31 hours last time. Should the TestFlight build go out on Monday instead of Tuesday?'],
      ['sam', 'Yes, we agreed in the retro. I will change the step this week.'],
    ])
    thread('wifi-printers', null, [
      ['rahul', 'The second-floor printer in Lisbon is back. Can someone update the list? @kenji'],
      ['kenji', 'Updated. The Berlin colour printer is still waiting for its part.'],
    ], { resolve: true })
    thread('glossary', null, [
      ['ines', 'Customers in Portugal often say "ordem de serviço" (work order) when they mean a job. Could we add it, so sales and support use the same word?'],
      ['rahul', 'Good idea. I will add a Work order entry next to Job.'],
    ])
    thread('incident-reviews', null, [
      ['elif', 'This still describes the shared document. @sam can we point to the Incident review template instead?'],
      ['sam', 'Yes. I am rewriting the page this week; the template is already in New.'],
    ])
    thread('salary-review', { field: 'body' }, [
      ['priya', 'The bands get this year\'s inflation in April. @admin can you confirm the 3.2 % before I update the table?'],
    ])
    thread('project-offline-mode', null, [
      ['sam', 'Open question for @admin: when two people edit a job offline, do we let the dispatcher choose, or keep the newest change? I suggest the dispatcher chooses.'],
      ['jonas', 'The iOS side can handle either. Choosing needs one more screen in the web app.'],
    ])

    // Discussions: three categories and the threads of the last weeks (no email from the seed).
    if (k.enabled('workspace.discussions')) {
      const dsvc = discussions(k.app)
      const dctx = (p: Who): DCtx => ({ project: k.project, access: k.as(p).access })
      let step = 0
      const when = (days: number, hour = 9) => { const t = new Date(k.at(days, hour)); t.setUTCMinutes(step++); return t.toISOString() }
      const quiet = { emails: false }
      // Only an active account can be mentioned (an owner who has not set a password yet stays a plain name).
      const body = (s: string) => s.replace(/@(admin|priya|sam|sofia|rahul|elif|amara|kenji|ines|jonas)\b/g, (_, p: Who) => { const u = k.user(p); return u.status === 'active' ? `<@${u.id}>` : u.name })
      const cat = (catName: string, description: string, color: string) => dsvc.createCategory(dctx('admin'), { name: catName, description, color }).id
      const cats = { announce: cat('Announcements', 'News from the leads. Only admins pin.', 'blue'), questions: cat('Questions', 'Ask anything. Mark the reply that answered you.', 'green'),
        it: cat('IT and tools', 'Accounts, laptops, the VPN and the printers.', 'amber') }
      const discuss = (by: Who, title: string, categoryId: string, text: string, days: number, replies: [Who, string, number][] = []) => {
        const d = dsvc.start(dctx(by), { title, categoryId, body: body(text) }, { ...quiet, at: when(days) }).discussion
        const posts = replies.map(([rb, rt, rd]) => dsvc.reply(dctx(rb), d.id, { body: body(rt) }, { ...quiet, at: when(rd, 13) }).post)
        return { d, posts }
      }
      const demo = discuss('jonas', 'Can contractors join the Friday demo?', cats.questions, 'I am on a contract until spring. Is the Friday demo open to me, and where is the link?', -12,
        [['priya', 'Yes, everyone working with us is welcome. The link is in the calendar invite; I have added you.', -12], ['jonas', 'Got it, thanks.', -11]])
      dsvc.update(dctx('jonas'), demo.d.id, { answerId: demo.posts[0].id }, { at: when(-11, 14) })
      const fonts = discuss('rahul', 'Where do I find the brand fonts?', cats.questions, 'A customer asked for our fonts for a co-branded webinar. Which files can I send?', -9,
        [['sofia', 'The fonts are on the Brand assets page. Send the PDF guide, not the font files: our licence for Fraunces does not cover sharing them.', -9], ['rahul', 'Perfect, sending the guide.', -8]])
      dsvc.update(dctx('rahul'), fonts.d.id, { answerId: fonts.posts[0].id }, { at: when(-8, 14) })
      dsvc.react(dctx('ines'), fonts.posts[0].id, '🙏', true)
      discuss('sam', 'VPN client update on Friday', cats.it, `The VPN client updates itself on ${longDate(k, thisMonday(k) + 4)} at 18:00. If it asks for your password on Monday, that is expected.`, -6,
        [['jonas', 'Does this include the macOS client on contractor laptops?', -6], ['sam', 'Yes, every laptop we manage.', -5]])
      discuss('sofia', 'Which expenses need a receipt?', cats.questions, 'Do I need a receipt for a train ticket under 20 euros? @priya', -4)
      const rota = discuss('sam', `A back-up for on call from ${longDate(k, thisMonday(k) + 14)}`, cats.announce, 'Every on-call week gets a back-up engineer, who is paged when a page is not answered within 15 minutes. The On-call rotation page has the schedule.', -3,
        [['rahul', 'Does support still page the person on call directly?', -3], ['sam', 'Yes, through the same escalation number. The back-up only hears about it after 15 minutes.', -2]])
      dsvc.react(dctx('elif'), rota.d.posts[0].id, '👍', true)
      const closed = discuss('priya', `Berlin office closed on ${longDate(k, 9)}`, cats.announce, 'The building replaces the lift that day, and the third floor is closed. Work from home; the Lisbon office is open as usual.', -2)
      dsvc.update(dctx('admin'), closed.d.id, { pinned: true }, { at: when(-2, 10) })
      discuss('kenji', 'Standing desks for Lisbon', cats.it, 'Two quotes for four standing desks: 1,960 and 2,340 euros, both delivered within three weeks. @admin can I order the cheaper one? It needs your yes above 1,500 euros.', -1)
    }

    // Notes: a notebook of the operations team, a shared note linked to a project, and the owner's own note.
    if (k.enabled('workspace.notes')) {
      const nsvc = notes(k.app)
      const ops = nsvc.createNotebook(k.as('kenji'), { id: 'notebook-operations', title: 'Operations', icon: '🧰', description: 'Offices, travel and the things that keep Kestrel running.' }) as { id: string }
      nsvc.create(k.as('kenji'), { title: 'Lisbon office visits', notebook: ops.id, visibility: 'shared', pinned: true, icon: '🏢', links: ['project-lisbon-move'],
        properties: [{ name: 'Status', kind: 'select', value: 'In progress', options: ['Planned', 'In progress', 'Done'] }],
        body: '## Shortlist\n\n- **Rua do Alecrim:** 18 desks, two rooms, 3,600 euros a month. Bright, but no lift.\n- **Santos:** 20 desks, a terrace, 4,100 euros. Ten minutes further from the station.\n- **Avenida 24 de Julho:** 16 desks, 3,200 euros. Noisy street side.\n\nVisits with Sofía next week.', subscribers: [k.user('priya').id, k.user('sofia').id] },
        { id: 'note-lisbon-visits', createdAt: k.at(-5), quiet: true })
      nsvc.create(k.as('priya'), { title: 'Onboarding: what new starters asked', notebook: ops.id, visibility: 'shared', icon: '🙋', links: ['first-week'],
        body: 'Collected from the last three new starters, for the next update of *Your first week*:\n\n- Where is the staff directory?\n- Can I expense a second screen at home?\n- Who approves my holiday?' },
        { id: 'note-onboarding-questions', createdAt: k.at(-15), quiet: true })
      nsvc.create(k.as('admin'), { title: 'All-hands: points to make', visibility: 'personal', icon: '📝',
        body: '- Thank support for the Portuguese launch\n- The offsite dates\n- Why single sign-on waits until offline mode ships' },
        { id: 'note-allhands-points', createdAt: k.at(-1), quiet: true })
    }

    k.structure({ title: 'Content', items: [
      { kind: 'type', type: 'wikiPage', title: 'Wiki', icon: 'book-open' },
      { kind: 'divider', title: 'Work' },
      { kind: 'type', type: 'project', title: 'Projects', icon: 'flag' },
      { kind: 'type', type: 'meetingNote', title: 'Meeting notes', icon: 'calendar', ordering: [{ field: 'meetingDate', direction: 'desc' }] },
      { kind: 'divider', title: 'People' },
      { kind: 'type', type: 'team', title: 'Teams', icon: 'users' },
      { kind: 'type', type: 'person', title: 'Staff directory', icon: 'user', ordering: [{ field: 'name', direction: 'asc' }] },
      { kind: 'type', type: 'hrPolicy', title: 'HR policies', icon: 'shield', hiddenFor: ['Contractor'] },
      { kind: 'divider' },
      { kind: 'type', type: 'snippet', title: 'Synced blocks', icon: 'repeat' },
    ] })
    // The dashboard: what the project is (no picture: the wiki's are private files), then the pages due and the team.
    k.dashboard({
      intro: {
        eyebrow: 'Kestrel Labs', title: 'The private wiki of a software company', layout: 'none', tone: 'brand',
        body: 'Kestrel Labs is a 14-person software company in Berlin and Lisbon. Its wiki lives here: Notion-style pages in a tree, each with an owner and a review date, next to teams, a staff directory, projects and meeting notes. Nothing is public.\n\n- **Open a page** and write as in Notion: type / for blocks, @ to mention a colleague or a page.\n- **Discussions** is the team forum, and **Notes** holds quick notes, shared or your own.',
        ctas: [{ label: 'Open the wiki', url: 'content/wikiPage' }, { label: 'Go to Discussions', url: 'discussions' }],
      },
      sections: [
        { key: 'wiki', title: 'Wiki', widgets: [
          { key: 'review', widget: 'query', width: 6, title: 'Pages due for review', settings: { view: 'wiki-review', display: 'list', limit: 5 } },
          { key: 'recent', widget: 'recently-edited', width: 6, settings: { limit: 6 } },
        ] },
        { key: 'team', title: 'Team', widgets: [
          { key: 'comments', widget: 'comments-for-you', width: 6 },
          { key: 'forum', widget: 'text', width: 6, title: 'Discussions and notes', settings: { text: '**Discussions** is the team forum: announcements from the leads, questions with a marked answer, and IT and tools.\n\n**Notes** has the Operations notebook, shared with everyone, and room for your own notes.' } },
        ] },
      ],
    })
    k.instruction({ slug: 'wiki-answers', title: 'Answering from the wiki', body: 'Answer questions from the Kestrel wiki and cite the page you used. Name the page owner when a page is marked Needs review or Outdated, so the reader can check with them. Questions about pay, leave or contracts go to the HR policies, and for anything personal, to Priya Raman. Use Berlin time and plain words.' })
  },
}
