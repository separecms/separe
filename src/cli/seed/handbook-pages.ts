// TES-443: the demo's Editorial handbook, the Notion-style type of the Demo site (a private type in
// production). Static content, so the seed stays fast and the AI assistant (whose knowledge source this is) has real rules
// to cite: 32 pages in four levels (and, TES-482, seven templates), six long-form pages that use every block the body allows, covers, icons, schema
// properties of many kinds (TES-650: all fields of the type) and saved views. Seeded by ./handbook.ts.
//
// Body items are Markdown strings (converted to Portable Text on write) or block values. Two placeholders are resolved
// at seed time: `](page:<id>)` becomes `](doc:handbook-<id>)` (TES-482: `[text](page:<id>)` is a link to that handbook
// page and `@[Title](page:<id>)` a mention of it; people are mentioned by their author profile, `@[Name](doc:<author id>)`),
// and `image: '<key>'` (covers, inline
// images, gallery images) becomes an uploaded image from HANDBOOK_IMAGES. English only, no secrets
// (test/seed-demo-trees.test.ts checks both).
import type { ViewInput } from '../../views/service.ts'

/** Who owns or did something: the demo admin (owner) or a member of the demo team (src/cli/seed/showcase.ts DEMO_TEAM roles). */
export type HandbookPerson = 'admin' | 'editor' | 'contributor' | 'developer' | 'translator'

/** TES-650: a meeting page's own fields (the handbook type's meetingDate, meetingType, facilitator, decisions and actionItemsDone). */
export interface HandbookMeeting { date: string; type: 'Weekly' | 'Monthly' | 'Retro'; facilitator: HandbookPerson | '@me'; decisions: number; done: boolean }

export interface HandbookPage {
  id: string
  parent: string | null
  order: number
  title: string
  icon: string
  summary: string
  state: 'current' | 'review' | 'outdated'
  owner?: HandbookPerson
  team?: 'editorial' | 'seo' | 'design' | 'development' | 'localization' | 'operations'
  audience?: string[]
  tags?: string[]
  reviewedAt?: string
  reviewDue?: string
  confidential?: boolean
  related?: string[]
  sourceUrl?: string
  cover?: { image: string; hotspot: { x: number; y: number; width: number; height: number } }
  /** TES-650: the Priority field (the Priorities board). */
  priority?: 'High' | 'Medium' | 'Low'
  meeting?: HandbookMeeting
  body: unknown[]
  /** Not published yet (a new page being written by this person), or published with a newer draft by this person. */
  draft?: { by: HandbookPerson; kind: 'new' } | { by: HandbookPerson; kind: 'changed'; set: Record<string, unknown> }
}

/** Generated images (no text in them, as the handbook asks): soft gradients with a few shapes. */
export const HANDBOOK_IMAGES: Record<string, { from: string; to: string; w: number; h: number; alt: string; subject?: [number, number] }> = {
  'cover-start': { from: '#f97316', to: '#facc15', w: 1500, h: 500, alt: 'Warm orange-to-yellow gradient with soft circles' },
  'cover-writing': { from: '#4f46e5', to: '#06b6d4', w: 1500, h: 500, alt: 'Indigo-to-cyan gradient with soft circles' },
  'cover-seo': { from: '#047857', to: '#a3e635', w: 1500, h: 500, alt: 'Green gradient with soft circles' },
  'cover-images': { from: '#db2777', to: '#f59e0b', w: 1500, h: 500, alt: 'Pink-to-amber gradient with soft circles' },
  'cover-publishing': { from: '#2B3FD8', to: '#7c3aed', w: 1500, h: 500, alt: 'Cobalt-to-violet gradient with soft circles' },
  'cover-rituals': { from: '#0f766e', to: '#38bdf8', w: 1500, h: 500, alt: 'Teal-to-sky gradient with soft circles' },
  'cover-templates': { from: '#334155', to: '#94a3b8', w: 1500, h: 500, alt: 'Slate gradient with soft circles' },
  'cover-onboarding': { from: '#ea580c', to: '#fb7185', w: 1500, h: 500, alt: 'Orange-to-rose gradient with soft circles' },
  'cover-retro': { from: '#7c2d12', to: '#f59e0b', w: 1500, h: 500, alt: 'Rust-to-amber gradient with soft circles' },
  // The focal point examples of "Images and media": one subject, three crops.
  'crop-landscape': { from: '#0ea5e9', to: '#1e3a8a', w: 1200, h: 675, alt: 'A white circle right of centre on a blue gradient, in a wide frame', subject: [0.68, 0.42] },
  'crop-square': { from: '#0ea5e9', to: '#1e3a8a', w: 800, h: 800, alt: 'The same white circle, centred in a square frame', subject: [0.5, 0.45] },
  'crop-portrait': { from: '#0ea5e9', to: '#1e3a8a', w: 640, h: 900, alt: 'The same white circle near the top of a tall frame', subject: [0.5, 0.3] },
  'focal-point': { from: '#a855f7', to: '#ec4899', w: 1200, h: 700, alt: 'A purple gradient with a ring marking the focal point', subject: [0.62, 0.4] },
}

/** The demo's CC0 sample clip from MDN (the same one as seed.ts DEMO_VIDEO_URL; played by the browser, never fetched by the seed). */
const SAMPLE_VIDEO = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4'

// ------------------------------------------------------------------------------------------------ block helpers

/** TES-482 (N4): a synced block that shows one of HANDBOOK_SNIPPETS. */
const synced = (id: string) => ({ _type: 'syncedBlock', _ref: `snippet-${id}`, _weak: true })
const callout = (tone: 'info' | 'warning' | 'success', text: string) => ({ _type: 'callout', tone, text })
const code = (language: string, filename: string, source: string, highlightedLines?: number[]) => ({ _type: 'code', language, filename, code: source, ...(highlightedLines ? { highlightedLines } : {}) })
const table = (caption: string, ...rows: string[][]) => ({ _type: 'table', headerRow: true, caption, rows: rows.map((cells) => ({ cells })) })
const divider = (style: 'line' | 'dots' | 'space' = 'line') => ({ _type: 'divider', style })
const inlineImage = (image: string, caption: string) => ({ _type: 'inlineImage', image, alt: HANDBOOK_IMAGES[image].alt, caption })
const gallery = (display: 'grid' | 'carousel', ...images: [string, string][]) => ({ _type: 'gallery', display, images: images.map(([image, caption]) => ({ image, alt: HANDBOOK_IMAGES[image].alt, caption })) })
const embed = (url: string, provider: string, title: string) => ({ _type: 'embed', url, provider, title })
const video = (alt: string, description: string) => ({ _type: 'video', url: SAMPLE_VIDEO, alt, description })
/** TES-722: an attachment (a file block): `file: '<key>'` becomes an uploaded private PDF from HANDBOOK_FILES. */
const attachment = (file: keyof typeof HANDBOOK_FILES) => ({ _type: 'file', file })
/** TES-982: a file of the media library that is private there: the page shows it, the lock says who else does not. */
export type LibraryFile = 'home-draft' | 'summit-budget'
const libraryImage = (library: LibraryFile, alt: string) => ({ _type: 'inlineImage', library, alt })
const libraryFile = (library: LibraryFile) => ({ _type: 'file', library })
/** TES-722: an audio block with the demo's synthesized chime, uploaded as a private file. */
const chime = (title: string, description: string) => ({ _type: 'audio', file: 'chime', title, description })

/** TES-722: the handbook's attachments (one-page PDFs, uploaded as private files like its images). */
export const HANDBOOK_FILES = {
  'onboarding-checklist': { title: 'Onboarding checklist (printable)', filename: 'onboarding-checklist.pdf' },
} as const

/** The choices of the handbook's Priority and Meeting type fields. */
export const HANDBOOK_PRIORITIES = ['High', 'Medium', 'Low'] as const
export const HANDBOOK_MEETING_TYPES = ['Weekly', 'Monthly', 'Retro'] as const
const meeting = (date: string, type: 'Weekly' | 'Retro', facilitator: HandbookPerson, decisions: number, done: boolean): HandbookMeeting => ({ date, type, facilitator, decisions, done })

// ------------------------------------------------------------------------------------------------ the pages

export const HANDBOOK_PAGES: HandbookPage[] = [
  // ============================================================ Start here
  {
    id: 'start-here', parent: null, order: 10, title: 'Start here', icon: '👋',
    summary: 'What this handbook is for, how it is organized and who to ask about what.',
    state: 'current', owner: 'admin', team: 'operations', audience: ['Editors', 'Authors', 'Translators', 'Developers', 'New starters'], tags: ['overview'],
    reviewedAt: '2026-11-02', reviewDue: '2027-05-01',
    cover: { image: 'cover-start', hotspot: { x: 0.7, y: 0.35, width: 0.3, height: 0.5 } },
    body: [`## What this handbook is for

This is the editorial handbook of the team behind the **Separe Demo** and the **Separe Journal**. It answers the questions we would otherwise ask each other twice: how we write, how a page goes live, what an image needs and who decides what.

If something here is wrong or missing, fix it. Every page has an owner (the **Owner** property at the top), but anyone on the team may edit any page. Your change is a draft until someone reviews it, like everything else we publish.

## How it is organized

- **[Start here](page:start-here)**: [onboarding](page:onboarding), [our two sites](page:our-sites) and who does what.
- **[Writing](page:writing)**: voice, style rules, titles and writing for translation.
- **[SEO](page:seo)**: search basics, keywords, internal links and technical checks.
- **[Images and media](page:images-and-media)**: choosing, sizing and describing images, video and embeds.
- **[Publishing](page:publishing)**: review, the schedule and corrections.
- **[Team rituals](page:rituals)**: our meetings, their notes and the monthly content review.
- **[Templates](page:templates)**: how a page starts from a template (New ▾).

## Who does what`,
    table('The team and what to ask them about',
      ['Person', 'Role', 'Ask them about'],
      ['Mira Novak', 'Editor', 'Reviews, the publishing schedule, voice and tone'],
      ['Leo Park', 'Contributor', 'Journal posts, briefs, the newsletter'],
      ['Sam Okafor', 'Developer', 'The websites, the content model, technical SEO'],
      ['Lena', 'Translator', 'German translations and the glossary'],
      ['Demo Admin', 'Editor-in-chief', 'Priorities, access, anything this handbook does not cover']),
    callout('info', 'The AI assistant in the Studio reads this handbook. Ask it "How long can a meta description be?" and it answers from these pages, with a link to the page it used.'),
    ],
  },
  {
    id: 'onboarding', parent: 'start-here', order: 10, title: 'Onboarding', icon: '🧭',
    summary: 'Your first two weeks on the content team: accounts, what to read, who to shadow and what to publish.',
    state: 'current', owner: 'editor', team: 'operations', audience: ['New starters'], tags: ['onboarding', 'checklist'],
    reviewedAt: '2026-10-12', reviewDue: '2027-04-12', related: ['our-sites', 'voice-and-tone', 'review-and-approval'],
    cover: { image: 'cover-onboarding', hotspot: { x: 0.68, y: 0.4, width: 0.3, height: 0.5 } },
    priority: 'High',
    body: [`Welcome to the team. This page walks you through your first two weeks. It is written for writers and editors; developers get the same first week, then spend the second one with Sam on the websites.

[TOC]

## Before your first day

Your manager sends you an invitation to the Studio. Accept it from the email, set a password and turn on two-factor authentication. The invitation is valid for 14 days. If it runs out, ask for a new one rather than borrowing someone else's login: the history of every document names the person who changed it, and we rely on that.

You do not need anything installed. The Studio runs in the browser and both websites are public. If you will work on the websites themselves, Sam sets up the Next.js project with you in your first week.

## Your first two weeks`,
    table('The plan for your first two weeks',
      ['When', 'What you do', 'With'],
      ['Day 1', 'Accounts, a tour of the Studio, read the pages listed below', 'Mira'],
      ['Day 2', 'Edit three published Journal posts: links, alt text and meta descriptions', 'Mira'],
      ['Day 3', 'Shadow a review: watch an editor check and publish a post', 'Mira'],
      ['Days 4 and 5', 'Write your first brief with the post brief template', 'Leo'],
      ['Week 2', 'Write and publish your first post, join the weekly editorial meeting', 'Your buddy']),
    `### Day one in detail

1. Sign in to the Studio and open **Content**. You see the Demo site's posts, pages and the rest of the content model.
2. Open **Editorial handbook** in the **production** dataset. The lock badge says it is private: the team reads it, the websites never do.
3. The page tree on the left is the whole handbook; the table on the right shows the same pages as a database.
4. Read these pages, in this order:
   1. [Our two sites](page:our-sites)
   2. [Voice and tone](page:voice-and-tone)
   3. [Style rules](page:style-rules)
   4. [Review and approval](page:review-and-approval)
5. Fill in your profile: your name and a photo, so reviewers know who wrote a draft.

The practical details of the first week, from channels to where files live, are on [Your first week](page:first-week).

### What you can and cannot do

New team members start with the **Contributor** role. A contributor can:

- create and edit drafts of posts and pages;
- upload images and files to the media library;
- ask the AI assistant for suggestions, which arrive as drafts too.

A contributor cannot publish, delete published content or change the content model. That is on purpose: every change goes through a second pair of eyes. After your first month, Mira and the editor-in-chief decide together whether you move to **Editor**.

#### If you need more access

Ask in the *#editorial* channel, not in a direct message, so the decision is visible to everyone. Access to the private **staging** dataset and to **Settings** is limited to editors and developers. The details are on [Accounts and access](page:accounts-and-access).

## How we work together

### Drafts are cheap, publishing is deliberate

Write in the Studio from the start. Drafts save as you type, keep their history and never reach the websites, so there is no reason to write somewhere else and paste it in later. Pasting from a word processor also brings hidden formatting with it, which the reviewer then has to remove.

> If it is not in the Studio, it does not exist. Our rule since the first launch, and the reason nobody has to ask "which version is the latest?"

### Ask early

A two-line question on Monday saves a rewrite on Thursday. Nobody expects you to know the style rules by heart in your first week. Search the handbook, ask the assistant, and ask a person when both fail: @[Mira Novak](doc:mira-novak) plans the Journal and knows who can help. If the answer was hard to find, add it to the handbook.

### Meetings you will join

- **Weekly editorial**, Mondays at 10:00 CET, 30 minutes: what goes out this week and what is blocked. Notes go into @[Meeting notes](page:meeting-notes).
- **Monthly content review**, the first Thursday of the month: numbers, what worked and what we stop doing. See @[Monthly content review](page:monthly-review).
- **Retros** after a launch or a bad week, when someone asks for one.

## Your buddy

For your first month you have a buddy: someone who is not your manager and answers the questions you would rather not ask in a channel. Your buddy reviews your first two posts with you line by line and explains the reasons behind each change. A good review teaches more than a good rule.`,
    callout('success', 'By the end of week two you have published one post, reviewed one post by someone else and know where to find every rule in this handbook. If not, tell your buddy: that is a problem with the onboarding, not with you.'),
    `## Checklist

- [x] Accept the invitation and turn on two-factor authentication
  - [x] Use an authenticator app rather than text messages
  - [ ] Store the recovery codes in your password manager
- [ ] Read the four pages listed under day one
- [ ] Edit three published posts (links, alt text, meta descriptions)
- [ ] Shadow one review
- [ ] Write a brief and get it approved
- [ ] Publish your first post
- [ ] Add one thing to this handbook that you wish you had known on day one

The same list on paper, for your first morning:`,
    attachment('onboarding-checklist'),
    `## Questions new starters ask

<details>
<summary>Do I need to know Markdown?</summary>

No. The editor formats as you type: start a line with \`-\` for a list or \`[]\` for a to-do, and press \`/\` for everything else.

</details>

<details>
<summary>Who approves my first post?</summary>

Your buddy reviews it with you, then an editor approves it as for everyone else ([Review and approval](page:review-and-approval)).

</details>`],
  },
  {
    id: 'first-week', parent: 'onboarding', order: 10, title: 'Your first week', icon: '📅',
    summary: 'The practical details of week one: channels, where things live and what to set up.',
    state: 'current', owner: 'editor', team: 'operations', audience: ['New starters'],
    reviewedAt: '2026-10-12', reviewDue: '2027-04-12',
    body: [`## Channels

- *#editorial*: everything about content, reviews and the schedule. Ask here first.
- *#websites*: bugs and requests for the two websites. Sam watches it.
- *#random*: everything else.

## Where things live

- **Posts, pages and authors** are in the **production** dataset. That is what the websites read.
- **This handbook** is in **production** too, as a private type. Only the team reads it; the websites never do. The same goes for the form submissions, which you read in **Submissions**.
- **Images and files** are in the media library of each dataset. Search it before you upload a photo that may already be there.
- **Drafts for a future launch** wait in a release (**Releases** in the Studio), not in a separate copy of the page.

## Set up in your first week

1. Your profile name and photo.
2. Two-factor authentication, see [Accounts and access](page:accounts-and-access).
3. Notifications: turn on mentions and review requests, leave the rest off until you know what you need.
4. A bookmark for the Studio and one for each website.`, synced('support-contacts')],
  },
  {
    id: 'accounts-and-access', parent: 'first-week', order: 10, title: 'Accounts and access', icon: '🔑',
    summary: 'Which role you get, what it allows, and how to ask for more.',
    state: 'outdated', owner: 'admin', team: 'development', audience: ['New starters', 'Developers'], tags: ['security', 'access'],
    reviewedAt: '2026-02-20', reviewDue: '2026-12-15', confidential: true,
    body: [`Everyone signs in with their own account. Shared logins are not allowed, and neither are tokens copied out of someone else's settings.`,
    table('Roles on the Demo site',
      ['Role', 'Can', 'Cannot'],
      ['Contributor', 'Write drafts, upload media', 'Publish, delete, change the schema'],
      ['Editor', 'Everything a contributor can, plus publish and schedule', 'Change settings or members'],
      ['Developer', 'Content, schema and modules', 'Settings, members and tokens'],
      ['Translator', 'German drafts of posts, pages and guide pages', 'Publish, read the handbook'],
      ['Owner', 'Everything', 'Nothing is off limits; use it with care']),
    `#### Asking for more

Post the request in *#editorial* with the reason. The editor-in-chief approves it and changes the role in **Settings › Members**. Access you no longer need is removed at the monthly content review.`,
    callout('warning', 'This page still describes the old member list. Sam is checking it against Settings › Members before the next review.'),
    synced('support-contacts')],
  },
  {
    id: 'buddy-system', parent: 'onboarding', order: 20, title: 'Buddy system', icon: '🤝',
    summary: 'How we pair new starters with a buddy for their first month. Draft: still being written.',
    state: 'review', owner: 'contributor', team: 'operations', audience: ['New starters', 'Editors'], tags: ['onboarding'],
    reviewDue: '2026-11-30',
    body: [`## Why a buddy

A buddy is the person a new starter asks the questions they would rather not ask in a channel. It is not their manager.

## What a buddy does

- Meets the new starter on day one and once a week after that.
- Reviews their first two posts with them, line by line.
- Tells Mira after week two how it is going.

## Open questions

- How do we pick a buddy when the team is small? @[Editor](person:editor) suggests a rota by Friday.
- Should translators have a buddy from the content team or from another translator? Ask @[Developer](person:developer), who paired with the last two.`],
    draft: { by: 'contributor', kind: 'new' },
  },
  {
    id: 'our-sites', parent: 'start-here', order: 20, title: 'Our two sites', icon: '🌐',
    summary: 'What belongs on the Separe Demo and what on the Separe Journal, and how one post appears on both.',
    state: 'current', owner: 'admin', team: 'editorial', audience: ['Editors', 'Authors', 'New starters'], tags: ['sites'],
    reviewedAt: '2026-07-01', reviewDue: '2027-01-01', related: ['publishing-schedule'],
    body: [`The project has two websites that share one content model and one team.`,
    table('The two sites',
      ['Site', 'Address', 'What goes there'],
      ['Separe Demo (main)', 'localhost:3000', 'Pages about the product and the services, the contact and consultation forms'],
      ['Separe Journal (blog)', 'blog.localhost:3000', 'Posts about content, agents and building websites']),
    `## One post, two sites

A post can appear on both sites. Choose the sites in the post's **Sites** field. A post about a new service usually belongs on both; a post about writing technique belongs on the Journal only.

## Pages

Pages of the main site form a tree (*About › Careers › Open positions*), and the tree gives them their addresses. Moving a page in the tree changes its address, and the old one redirects. Check with Sam before you move a page with many incoming links.`],
  },

  // ============================================================ Writing
  {
    id: 'writing', parent: null, order: 20, title: 'Writing', icon: '✍️',
    summary: 'How we write posts and pages for the Separe Demo and the Separe Journal.',
    state: 'current', owner: 'editor', team: 'editorial', audience: ['Editors', 'Authors'], tags: ['writing'],
    reviewedAt: '2026-10-02', reviewDue: '2027-04-02',
    cover: { image: 'cover-writing', hotspot: { x: 0.7, y: 0.35, width: 0.3, height: 0.5 } },
    sourceUrl: 'https://www.nngroup.com/articles/how-users-read-on-the-web/',
    body: [`Write for a busy reader who scans first. Lead with the answer, then the details.

## Five principles

1. **One idea per paragraph**, at most four sentences.
2. **Plain English.** Explain a technical term the first time you use it.
3. **Specific beats impressive.** "Loads in under a second" says more than "blazing fast".
4. **Show the source** of every number you quote, with a link.
5. **Cut the warm-up.** The first sentence of a post does work; it does not announce that work is coming.

## In this section

- [Voice and tone](page:voice-and-tone): how we sound.
- [Style rules](page:style-rules): headings, numbers, dates, links and spelling.
- [Titles, excerpts and meta descriptions](page:titles-and-descriptions): the short texts that matter most.
- [Writing for translation](page:writing-for-translation): how to make Lena's job easier.`],
  },
  {
    id: 'voice-and-tone', parent: 'writing', order: 10, title: 'Voice and tone', icon: '🗣️',
    summary: 'Friendly, concise and specific. Never salesy. How our voice stays the same while the tone changes.',
    state: 'current', owner: 'editor', team: 'editorial', audience: ['Editors', 'Authors', 'Translators'], tags: ['writing', 'voice'],
    reviewedAt: '2026-10-02', reviewDue: '2027-04-02', related: ['style-rules', 'titles-and-descriptions'],
    body: [`We sound like a helpful colleague, not an advert. Our **voice** is who we are and stays the same everywhere. Our **tone** changes with the situation: a release note is brisk, an apology is warm, a tutorial is patient.

## Our voice

### Friendly

We say *you* and *we*. We write the way we would explain something to a colleague at the next desk: clearly, without talking down, and without pretending to be more formal than we are.

### Concise

Every sentence earns its place. If a paragraph still works without a sentence, the sentence goes. Short does not mean curt: a friendly sentence is often a short one.

### Specific

We prefer examples to adjectives. "The page loads in 0.8 seconds on a mid-range phone" is specific. "Our pages are incredibly fast" is an advert, and readers skip adverts.

### Honest

We say what a feature does not do yet. We do not promise dates we do not control. When we get something wrong, we say so in the first sentence of the correction, not in the last.

## Tone by situation`,
    table('How the tone changes',
      ['Situation', 'Tone', 'Example'],
      ['Tutorial', 'Patient, step by step', 'Open the post. In the sidebar, choose Sites and tick Journal.'],
      ['Release note', 'Brisk, factual', 'Pages now show their reading time. No action needed.'],
      ['Error message', 'Calm, helpful', 'We could not save the draft. Check your connection and try again.'],
      ['Apology', 'Warm, direct', 'Yesterday\'s newsletter linked to the wrong post. Sorry. Here is the right one.'],
      ['Opinion piece', 'Confident, personal', 'I think most content models are too clever. Here is why.']),
    `## Words we use and avoid

### Use

- **Short, common words**: *use*, not *utilize*; *help*, not *facilitate*; *start*, not *commence*.
- **Active voice**: "The editor publishes the post", not "The post is published by the editor".
- **Contractions** in Journal posts: *it's*, *you'll*, *we're*. They read naturally. Product pages may skip them.

### Avoid

- **Hype**: *revolutionary*, *game-changing*, *seamless*, *next-generation*.
- **Filler**: *very*, *really*, *just*, *simply*. "Simply click Publish" makes a reader who is stuck feel worse.
- **Exclamation marks**, apart from one per post at most, and never in a heading.
- **Jargon without an explanation.** If you must use a term like *headless CMS*, say what it means the first time.

> A good test: read the sentence out loud. If you would not say it to a colleague, rewrite it.

## Examples

#### Before

*Our revolutionary new editor seamlessly empowers teams to effortlessly create stunning content!*

#### After

*The new editor shows the text full width, with the properties at the top. You see the page the way readers will.*

The second version is longer by a few words and says something. The first one says nothing a reader can check.`,
    callout('info', 'Unsure about a sentence? Ask the AI assistant to rewrite it "in our voice". It follows this page, and you still decide what goes in.'),
    `## Writing about people and the team

- Use first names after the first mention: "Mira Novak, our editor" and then "Mira".
- Quote people in their own words. Tidy grammar if you must, never the meaning.
- Ask before you name a customer or a colleague in a public post.

## When the tone is hard

Bad news, a delay, a price change: write the plain version first. "The Winter edition moves from 1 December to 8 December because the new cover is not ready." Then add the one sentence of context the reader needs, and stop. Softening bad news with three paragraphs of warm-up makes it feel worse, not better.

If you are not sure, ask Mira to read it before it goes out. That is what reviews are for; see [Review and approval](page:review-and-approval).

## Check your own draft

Before you ask for a review, read the draft once with only the voice in mind:

1. **Read the first paragraph out loud.** Does it sound like a person talking to a colleague?
2. **Search for the words we avoid**: *very*, *really*, *simply*, *seamless*. Most of them can go without a replacement.
3. **Count the exclamation marks.** One is the limit, and the heading has none.
4. **Find every adjective that praises us** (*powerful*, *beautiful*, *intuitive*) and replace it with what the reader can check: a number, an example, a screenshot.
5. **Look at the last paragraph.** If it repeats the first, cut it. A post ends when it has said what it came to say.

The voice takes a few weeks to pick up. Your first reviews will have comments about it, and that is expected.`],
  },
  {
    id: 'style-rules', parent: 'writing', order: 20, title: 'Style rules', icon: '📏',
    summary: 'Headings, capitals, numbers, dates, links, lists, spelling and product names.',
    state: 'review', owner: 'editor', team: 'editorial', audience: ['Editors', 'Authors', 'Translators'], tags: ['writing', 'style', 'checklist'],
    reviewedAt: '2026-03-14', reviewDue: '2026-11-30', related: ['voice-and-tone', 'numbers-and-dates', 'links'],
    sourceUrl: 'https://www.plainlanguage.gov/guidelines/',
    priority: 'High',
    body: [`These rules keep the two sites consistent. They are not about taste: when two of us would write something differently, this page decides. When it does not, the editor of the piece decides and adds the rule here.

## Headings

- **Sentence case**: "Connect an AI agent", not "Connect An AI Agent".
- **No full stop** at the end of a heading, and no exclamation mark.
- **Say what the section gives the reader.** "Pricing" is fine; "Our amazing pricing" is not.
- **Do not skip levels.** A post uses \`h2\` for its sections and \`h3\` inside them. Never jump from \`h2\` to \`h4\`.

### How deep to go

Most posts need only \`h2\`. Use \`h3\` when a section has parts a reader may want to jump to. If you reach for \`h4\`, the section is probably two sections.

#### The one exception

Reference pages, such as this one, may use \`h4\` for short labelled items like the one you are reading.

## Capitals

- Capitals for names: *Separe*, *Studio*, *Next.js*, *GitHub*.
- No capitals for ordinary nouns, even important ones: *the editor*, *the content model*, *a release*.
- Names of buttons and menus in **bold**, as they appear on screen: **Publish**, **Settings › Members**.

## Numbers, dates and units

The short version is below; the full rules and examples are on [Numbers, dates and units](page:numbers-and-dates).

- Spell out one to nine; use digits from 10.
- Always use digits with units: *3 MB*, *5 minutes*, *2 px*.
- Dates as *5 November 2026*. Times on the 24-hour clock with the time zone: *09:00 CET*.`,
    table('Quick reference',
      ['Write', 'Not', 'Why'],
      ['5 November 2026', 'Nov 5th, 2026', 'One format, readable everywhere'],
      ['09:00 CET', '9am', 'Two sites, readers in many time zones'],
      ['3 MB', 'three megabytes', 'Units always take digits'],
      ['email', 'e-mail', 'The common spelling'],
      ['website', 'web site', 'One word']),
    `## Lists

1. **Bulleted lists** for items in no particular order.
2. **Numbered lists** for steps, and only for steps. Each step is one action:
   - start with a verb: *Open*, *Choose*, *Type*;
   - put the result in the next sentence, not in the step.
3. **Punctuation**: no full stops after list items that are not sentences. Sentences end with a full stop, as everywhere.

## Links

Link the words that say where the link goes, never *here* or *click here*. The details, and when to link at all, are on [Links and references](page:links).

## Code and interface text

- Code, file names, field names and values in \`code\`: the \`excerpt\` field, \`separe.config.ts\`, the value \`true\`.
- Keyboard keys as words: *Enter*, *Shift + Enter*.
- Never put a command in the middle of a sentence. Put it in its own code block so readers can copy it.

## Spelling

- **US English** on both sites: *color*, *organize*, *center*. The German versions follow the glossary instead.
- **Product names** keep their own spelling: *Next.js*, *GitHub*, *JavaScript*, *Separe*.
- **Our terms**: *draft*, *release*, *dataset*, *content model*. Use them consistently; [Writing for translation](page:writing-for-translation) explains why it matters for German.`,
    callout('warning', 'This page is under review: Mira is merging the old "House style" document into it. Until the review is done, these rules win where the two disagree.'),
    `## Abbreviations

- **Spell it out first**, with the abbreviation in brackets: *content management system (CMS)*. After that, the abbreviation alone is fine.
- **Common ones need no explanation**: *URL*, *PDF*, *AI*.
- **No full stops** in abbreviations: *eg* is better written as *for example*, and *etc.* is better left out.
- **Plurals without an apostrophe**: *CMSs*, *PDFs*.

## Quotation marks

Use double quotation marks for quotes and for words as words: the word "draft" means something specific here. Use italics, not quotation marks, for titles of books and talks.

## Checklist before you ask for a review

1. Headings in sentence case, no levels skipped.
2. Numbers, dates and times in our format.
3. Every link says where it goes and works.
4. Button names in bold, code in code.
5. US spelling; product names as their makers write them.`],
  },
  {
    id: 'numbers-and-dates', parent: 'style-rules', order: 10, title: 'Numbers, dates and units', icon: '🔢',
    summary: 'When to spell out a number, how to write dates and times, and how to write units.',
    state: 'current', owner: 'editor', team: 'editorial', audience: ['Editors', 'Authors', 'Translators'],
    reviewedAt: '2026-09-10', reviewDue: '2027-03-10',
    body: [`## Numbers

- Spell out **one to nine**, use digits from **10**: *three posts*, *12 posts*.
- Digits in a sentence that mixes small and large numbers: *3 of 12 posts*.
- Thousands with a comma: *12,500 visitors*.
- Percentages with the sign and no space: *42%*.

## Dates

- Day, month in words, year: *5 November 2026*.
- Weekdays only when they help: *on Tuesday, 10 November*.
- In tables and properties, ISO dates are fine: *2026-11-05*.

## Times

- 24-hour clock with the time zone: *09:00 CET*. Both sites have readers outside Central Europe.
- Ranges with *to*: *09:00 to 11:00 CET*.

## Units

- Always digits, a space, then the unit: *3 MB*, *1,600 px*, *5 minutes*.
- Abbreviate units in tables, spell them out in running text when it reads better.`],
  },
  {
    id: 'links', parent: 'style-rules', order: 20, title: 'Links and references', icon: '🔗',
    summary: 'What to link, how to word link text, and how to link between our own pages.',
    state: 'current', owner: 'contributor', team: 'seo', audience: ['Editors', 'Authors'], tags: ['style', 'links'],
    reviewedAt: '2026-08-20', reviewDue: '2027-02-20', related: ['internal-linking'],
    body: [`## Link text

The link text says where the link goes: *read the [review checklist](page:review-and-approval)*, never *click [here](page:review-and-approval)*. Screen reader users often jump from link to link, and *here* tells them nothing.

## What to link

- The source of every number, quote and claim you did not make yourself.
- Our own pages when they help the reader go further. See [Internal linking](page:internal-linking) for how many and where.
- Not every mention of a product. One link to its home page is enough.

## Internal links

In the Studio, link to other content with a reference where the field offers one (for example **Related pages** on this handbook). References survive renames and moves; typed addresses do not.

## External links

- Link to the original source, not to an article about it.
- Prefer stable addresses: documentation over blog posts, permanent links over search results.
- External links open in the same tab. Readers know how to come back.`],
  },
  {
    id: 'citing-sources', parent: 'links', order: 10, title: 'Citing sources', icon: '🧾',
    summary: 'How to cite studies, numbers and quotes so readers can check them.',
    state: 'current', owner: 'contributor', team: 'editorial', audience: ['Authors'], tags: ['style', 'sources'],
    reviewedAt: '2026-08-20', reviewDue: '2027-02-20',
    sourceUrl: 'https://www.nngroup.com/articles/how-users-read-on-the-web/',
    body: [`Every number needs a source a reader can open. The rules:

1. **Link the claim, not the outlet.** *Most readers scan web pages* ([Nielsen Norman Group](https://www.nngroup.com/articles/how-users-read-on-the-web/)), not *According to Nielsen Norman Group…*.
2. **Give the year** when the number may have changed: *in a 2025 survey*.
3. **Quote exactly**, with quotation marks, and link the page the quote is on.
4. **No source, no number.** If you cannot find where a number comes from, leave it out.

> When in doubt, ask: could a sceptical reader check this in one click?`],
  },
  {
    id: 'titles-and-descriptions', parent: 'writing', order: 30, title: 'Titles, excerpts and meta descriptions', icon: '🏷️',
    summary: 'What goes in the title, the excerpt, the meta description and the slug, with the limits.',
    state: 'current', owner: 'contributor', team: 'seo', audience: ['Editors', 'Authors'], tags: ['writing', 'seo'],
    reviewedAt: '2026-09-21', reviewDue: '2027-03-21', related: ['seo', 'keyword-research'],
    priority: 'Medium',
    body: [table('The short texts and their limits',
      ['Field', 'Limit', 'Shows in'],
      ['Title', '60 characters', 'The page, search results, browser tabs'],
      ['Excerpt', '160 characters', 'The blog list, social previews'],
      ['Meta description', '120 to 160 characters', 'Search results'],
      ['Slug', '5 words or fewer', 'The address of the page']),
    `- **Title**: says what the reader gets. No clickbait, no year unless the post is about that year.
- **Excerpt**: one sentence. It is often the only text people read before they decide to click.
- **Meta description**: includes the main search phrase once. Leave it empty rather than repeat the excerpt word for word; the website then uses the excerpt.
- **Slug**: lowercase words from the title, no dates, no stop words such as *the* or *and*.

The SEO panel in the Studio counts the characters as you type and warns at the limits. More on search on [SEO](page:seo).`],
  },
  {
    id: 'writing-for-translation', parent: 'writing', order: 40, title: 'Writing for translation', icon: '🌍',
    summary: 'How to write English that translates well into German. Draft: new page, still being written.',
    state: 'review', owner: 'translator', team: 'localization', audience: ['Authors', 'Translators'], tags: ['translation', 'german'],
    reviewDue: '2026-12-10',
    priority: 'Medium',
    body: [`German is the second language of the Demo site. Both websites have it under /de; what is not translated yet shows in English, and translators work on it every week.

## Make it easy to translate

- **Short sentences.** One idea each. Long English sentences become very long German ones.
- **No idioms.** *A piece of cake* and *hit the ground running* do not survive translation.
- **Consistent terms.** Use the words in the glossary (**Settings › Translation**). If you call it a *draft* in one paragraph and a *working copy* in the next, the translator has to guess whether they differ.

## What not to translate

Product names, the names of Studio buttons and menus, and code. The glossary marks them as *do not translate*.`],
    draft: { by: 'contributor', kind: 'new' },
  },

  // ============================================================ SEO
  {
    id: 'seo', parent: null, order: 30, title: 'SEO', icon: '🔎',
    summary: 'How we help search engines and AI answers find our pages: intent, titles, structure, links and measuring.',
    state: 'current', owner: 'contributor', team: 'seo', audience: ['Editors', 'Authors'], tags: ['seo'],
    reviewedAt: '2026-10-20', reviewDue: '2027-01-20', related: ['titles-and-descriptions', 'internal-linking'],
    sourceUrl: 'https://developers.google.com/search/docs/fundamentals/seo-starter-guide',
    cover: { image: 'cover-seo', hotspot: { x: 0.7, y: 0.35, width: 0.3, height: 0.5 } },
    body: [`Search is how most readers find the Journal: about two thirds of its visits start at a search engine or an AI answer. Good SEO for us is not a trick. It is writing the page that best answers a real question, then making sure machines can read it.

## Start with the question

Before you write, write down the question the reader typed. *How do I connect an AI agent to my CMS?* is a question. *AI CMS* is a keyword, and it does not tell you what the reader wants.

### Search intent

Every question has an intent. Match the page to it:

1. **Learn**: the reader wants to understand something. Write an explainer with examples.
2. **Do**: the reader wants to get a task done. Write steps, with the result after each one.
3. **Compare**: the reader is choosing. Write an honest comparison, including where we are not the best fit.
4. **Go**: the reader wants a specific page, such as our pricing or the sign-in. Make sure that page exists and says so in its title.

A page that mixes two intents usually serves neither. Split it, and link the two.

### Finding the questions

The search phrases readers use are in **Insights › Search** in the Studio, from [Google Search Console](https://search.google.com/search-console). The method for picking which ones to write for is on [Keyword research](page:keyword-research).

## The parts that matter most`,
    table('Where each field shows, and what it needs',
      ['Field', 'Shows in', 'What it needs'],
      ['Title', 'Search results, the tab', 'The main phrase, near the start, under 60 characters'],
      ['Meta description', 'Search results', 'Why to click, 120 to 160 characters'],
      ['Headings', 'The page, AI answers', 'Questions and answers a reader scans for'],
      ['Alt text', 'Image search, screen readers', 'What the image shows'],
      ['Slug', 'The address', 'A few words from the title']),
    `The rules for titles and descriptions are on [Titles, excerpts and meta descriptions](page:titles-and-descriptions).

## Structure the page

### Answer first

Put the answer in the first paragraph, then the details. AI answers and search snippets often quote the first two sentences under a heading, so make them complete on their own.

### Headings as questions

A heading like *How long can a meta description be?* matches what people ask and what AI tools quote. Use them where the section answers a question; do not force every heading into one.

### One topic per page

One page per question beats one long page per topic. Long pages are fine when the topic is long, such as a guide. They are a problem when they bury three answers under each other.

## Link

Links tell search engines which pages matter and how they relate. Link new posts to two or three older ones, and update one older post to link back. The details are on [Internal linking](page:internal-linking).

## Make it readable for machines

The websites add structured data, a sitemap and share images for you, from the fields you fill in. You do not write JSON-LD by hand. What you do control:

- **Fill in the fields.** An empty excerpt means a weaker search snippet and a weaker share card.
- **Set the focal point** on the main image, so the share card crop shows the subject.
- **Do not hide text in images.** Search engines and screen readers cannot read it.

This is what the Journal sends to search engines for a post, built from its fields:`,
    code('html', 'head.html', `<title>Readable type for long articles · Separe Journal</title>
<meta name="description" content="A few CSS rules that make long text comfortable to read.">
<link rel="canonical" href="https://blog.localhost:3000/posts/type-for-long-articles">
<meta property="og:image" content="https://blog.localhost:3000/og/type-for-long-articles.jpg">`, [1, 2]),
    `Sam keeps the technical side in order; his checklist is on [Technical SEO checks](page:technical-seo).

## Measure, then change

#### What we look at

- Clicks and impressions per page in **Insights › Search**, monthly.
- The search phrases a page ranks for, and whether they match its intent.
- Pages with many impressions and few clicks: their title or description does not answer the question.

#### What we do about it

Pick the three pages with the most impressions and the lowest click rate each month and rewrite their titles and descriptions. Note what you changed in the [monthly content review](page:monthly-review), and check the effect a month later. Changing everything at once tells you nothing.`,
    callout('info', 'Google\'s own starter guide is short and worth reading once. It agrees with almost everything on this page.'),
    embed('https://developers.google.com/search/docs/fundamentals/seo-starter-guide', 'developers.google.com', 'SEO Starter Guide: The Basics | Google Search Central'),
    `## What we do not do

- **Keyword stuffing.** Repeating a phrase makes the text worse and does not help.
- **Writing for a word count.** A page is as long as its answer.
- **Buying links** or swapping them. One honest link from a page people read is worth more.
- **Chasing every update.** Search engines change often; good answers keep working.`],
  },
  {
    id: 'keyword-research', parent: 'seo', order: 10, title: 'Keyword research', icon: '🔑',
    summary: 'How we choose which search questions to write for, in five steps.',
    state: 'review', owner: 'contributor', team: 'seo', audience: ['Authors'], tags: ['seo', 'research'],
    reviewedAt: '2026-06-15', reviewDue: '2027-01-15',
    priority: 'Low',
    body: [`1. **List the questions** customers ask us: support emails, sales calls, the contact form.
2. **Check the phrases** in **Insights › Search**: which of them already bring impressions?
3. **Look at the results** for each phrase. What ranks today, and what intent does it serve?
4. **Pick the gaps**: questions where the current results are thin, old or answer a different intent.
5. **Write one page per question**, and add it to the publishing schedule.

## What we skip

- Phrases with no clear question behind them.
- Questions we cannot answer better than the pages already ranking.
- Anything that would take the Journal away from content, agents and building websites.`],
  },
  {
    id: 'internal-linking', parent: 'seo', order: 20, title: 'Internal linking', icon: '🕸️',
    summary: 'How many internal links a post needs, where to put them and how to keep them working.',
    state: 'current', owner: 'contributor', team: 'seo', audience: ['Editors', 'Authors'], tags: ['seo', 'links'],
    reviewedAt: '2026-09-05', reviewDue: '2027-03-05', related: ['links'],
    priority: 'Medium',
    body: [`## The rule of three

Every new post links to **two or three** older posts, and **one** older post is updated to link to the new one. More links are fine when they help; fewer leave the new post an orphan.

## Where

- In the text, where the older post answers the next question a reader may have.
- Not in a list of *related posts* at the end only. The website adds that list from the topics.

## Keeping links working

- Link with references where you can. They follow renames and moves.
- When you move or rename a page, the website redirects the old address. Check **Insights › SEO** for links that still point to the old one.
- The Studio's SEO panel suggests related posts to link to. Take the suggestions as a list to read, not a list to paste.`],
  },
  {
    id: 'technical-seo', parent: 'seo', order: 30, title: 'Technical SEO checks', icon: '🛠️',
    summary: 'The checks Sam runs every month on both websites: sitemaps, redirects, structured data and speed.',
    state: 'review', owner: 'developer', team: 'development', audience: ['Developers'], tags: ['seo', 'technical'],
    reviewedAt: '2026-05-04', reviewDue: '2026-12-05', confidential: true,
    sourceUrl: 'https://developers.google.com/search/docs/appearance/structured-data/article',
    priority: 'Medium',
    body: [`## Monthly checks

1. **Sitemaps**: both sites list every published page and no drafts.
2. **Redirects**: no chains longer than one hop; no redirect to a missing page.
3. **Structured data**: posts carry an \`Article\`, pages a \`WebPage\`. Test a sample in Google's Rich Results Test.
4. **Speed**: the largest image on the home pages loads in under 2.5 seconds on a mid-range phone.
5. **Indexing**: no important page marked \`noindex\` by mistake.

## What a post's structured data looks like

The website builds it from the post's fields. If a field is empty, the property is left out:`,
    code('json', 'post.jsonld', `{
  "@context": "https://schema.org",
  "@type": "Article",
  "headline": "Readable type for long articles",
  "datePublished": "2026-10-14T09:00:00+02:00",
  "author": { "@type": "Person", "name": "Ada Lovelace" },
  "image": "https://blog.localhost:3000/images/type-cover.jpg"
}`, [4, 5]),
    `Query the published posts that would produce an \`Article\` without an image:`,
    code('groq', 'missing-images.groq', '*[_type == "post" && !defined(mainImage.asset)]{ _id, title }')],
    draft: { by: 'developer', kind: 'changed', set: { state: 'current', reviewedAt: '2026-11-13', reviewDue: '2027-05-13', summary: 'The checks Sam runs every month on both websites: sitemaps, redirects, structured data, speed and AI crawlers.' } },
  },

  // ============================================================ Images and media
  {
    id: 'images-and-media', parent: null, order: 40, title: 'Images and media', icon: '🖼️',
    summary: 'Choosing, sizing, cropping and describing images, and when to use video and embeds.',
    state: 'current', owner: 'editor', team: 'design', audience: ['Editors', 'Authors'], tags: ['images', 'media'],
    reviewedAt: '2026-08-11', reviewDue: '2027-02-11', related: ['alt-text', 'video-and-embeds'],
    cover: { image: 'cover-images', hotspot: { x: 0.7, y: 0.35, width: 0.3, height: 0.5 } },
    body: [`Images make a post easier to scan and more likely to be shared. A bad image does the opposite: it slows the page down, crops badly on a phone and says nothing to a screen reader. This page is about getting them right.

## Choosing an image

### Our own first

Use our own photos and screenshots when you can. They show the real product and the real team. Licensed stock is the second choice; free stock with a vague licence is not a choice.

### Show, do not decorate

An image should show something the text talks about: a screen, a person, a result. A generic photo of a laptop on a desk tells the reader nothing and makes every post look the same.

### Licences

- Note the source and the licence in the image's **Credit** field in the media library.
- Never use an image found through a search engine without checking its licence.
- Screenshots of other products are fine when you discuss them; crop out personal data.

## Sizes and formats

Upload the largest version you have, at least **1,600 px wide**. The websites resize and convert images for every screen, so you never need to make small versions yourself.`,
    table('What to upload',
      ['Use', 'Minimum size', 'Shape', 'Format'],
      ['Post main image', '1,600 × 900 px', 'Landscape, 16:9', 'JPEG or WebP'],
      ['Page cover', '1,600 × 600 px', 'Wide banner', 'JPEG or WebP'],
      ['Screenshot', 'As captured', 'Any', 'PNG'],
      ['Author photo', '600 × 600 px', 'Square', 'JPEG'],
      ['Logo or icon', 'Vector', 'Any', 'SVG']),
    `Files over 20 MB are refused. If a photo is larger, export it again at 85% quality; nobody will see the difference.

## Cropping and the focal point

The websites crop the same image differently for each place it appears: wide on the post, square on the blog list, tall on a phone. They keep the **focal point** (the hotspot) in view. Set it on every main image and cover: open the image, choose **Edit**, and drag the circle onto the subject.

The same image, three crops, one focal point:`,
    gallery('grid', ['crop-landscape', 'Wide: the post page'], ['crop-square', 'Square: the blog list'], ['crop-portrait', 'Tall: a phone']),
    `Without a focal point, the crop keeps the centre, which is rarely where the subject is. Faces lose their eyes, screenshots lose the button you were talking about.`,
    inlineImage('focal-point', 'The ring marks the focal point. Every crop keeps it in view.'),
    `### Text in images

Never put text that matters inside an image. It cannot be translated, searched, read by screen readers or resized on a phone. Put it in the caption or in the text instead. The only exception is a screenshot, and then the text around it says what the reader should look at.

## Describing images

Every image needs alt text: a short description of what it shows and why it is there. It is read aloud by screen readers and shown when the image does not load ([W3C images tutorial](https://www.w3.org/WAI/tutorials/images/)). The rules and examples are on [Alt text](page:alt-text).

Captions are different: they are for everyone and say something the image cannot, such as where a photo was taken or what to notice in a screenshot. A caption is optional; alt text is not.`,
    callout('warning', 'An image without alt text cannot be published: the post\'s Main image field requires it. In the body, the reviewer checks it.'),
    `## Video and embeds

Video is worth it when movement matters: a short screen recording of a feature beats five screenshots.`,
    video('A flower opening in close-up', 'Sample footage: a CC0 clip from the MDN examples. Under two minutes, no sound, with a description.'),
    chime('The Separe chime', 'A three-note sample, synthesized for the demo.'),
    `Embeds (a post from another site, a map, a code sandbox) are worth it when the reader should interact with the original. Both have costs: they are heavier than images and depend on another service. When and how to use them is on [Video and embeds](page:video-and-embeds).

## The media library

#### Before you upload

Search the library first. The same photo uploaded twice is stored once, but its title, alt text and credit are not merged.

#### After you upload

Give the image a title a colleague would search for, alt text, a credit and a few tags. Five seconds now saves a search later.

#### Clean-up

Unused images stay in the library until someone deletes them. Once a quarter, Mira filters the library by **Not used** and removes what nobody needs.`],
  },
  {
    id: 'alt-text', parent: 'images-and-media', order: 10, title: 'Alt text', icon: '♿',
    summary: 'Every image needs alt text that says what the image shows. Rules, length and examples.',
    state: 'review', owner: 'editor', team: 'design', audience: ['Editors', 'Authors'], tags: ['images', 'accessibility', 'checklist'],
    reviewedAt: '2026-05-20', reviewDue: '2026-12-15', related: ['images-and-media'],
    sourceUrl: 'https://www.w3.org/WAI/tutorials/images/decision-tree/',
    priority: 'High',
    body: [`## The rules

- Describe **what the image shows and why it is there**, in at most **125 characters**.
- Do not start with *Image of* or *Picture of*. Screen readers already say it is an image.
- **Decorative images** (gradients, patterns) get a short description of the mood, for example *Blue-green gradient*.
- **Screenshots**: say what the screen shows and what matters on it, not every label.
- **Charts**: give the conclusion in the alt text and the numbers in the text or a table.

## Examples`,
    table('Weak and better alt text',
      ['Image', 'Weak', 'Better'],
      ['Team photo', 'Image of people', 'The content team at the autumn launch, around one laptop'],
      ['Screenshot', 'Screenshot of the Studio', 'The page editor with the Owner property open'],
      ['Chart', 'Chart', 'Search clicks doubled between May and October'],
      ['Gradient cover', 'cover.jpg', 'Warm orange-to-yellow gradient']),
    `The W3C's decision tree helps with the hard cases: [An alt Decision Tree](https://www.w3.org/WAI/tutorials/images/decision-tree/).`],
  },
  {
    id: 'video-and-embeds', parent: 'images-and-media', order: 20, title: 'Video and embeds', icon: '🎬',
    summary: 'When a video or an embed is worth its weight, and how to add one so it works for everyone.',
    state: 'current', owner: 'developer', team: 'design', audience: ['Editors', 'Authors'], tags: ['video', 'media'],
    reviewedAt: '2026-09-18', reviewDue: '2027-03-18',
    priority: 'Low',
    body: [`## Video

Use video when movement matters, keep it under two minutes, and never autoplay with sound. Add a description for people who cannot watch it. Short clips can be uploaded; longer ones go to a video platform and are linked by address.`,
    video('A flower opening in close-up', 'Sample footage: a CC0 clip from the MDN examples. Our clips have a one-line description like this one.'),
    `## Embeds

Paste the address of a post, a map or a sandbox into an **Embed** block. The Studio stores a snapshot, so the page still says something if the original disappears.`,
    embed('https://web.dev/articles/browser-level-image-lazy-loading', 'web.dev', 'Browser-level image lazy loading for the web'),
    `## Checklist

1. Is a still image or a screenshot enough? Then use that.
2. Does the video have a description, and captions if anyone speaks?
3. Does the page still make sense if the embed does not load?`],
  },

  // ============================================================ Publishing
  {
    id: 'publishing', parent: null, order: 50, title: 'Publishing', icon: '🚀',
    summary: 'From draft to live: who reviews, when we publish and how we correct mistakes.',
    state: 'current', owner: 'editor', team: 'editorial', audience: ['Editors', 'Authors'], tags: ['publishing'],
    reviewedAt: '2026-09-30', reviewDue: '2027-03-30',
    cover: { image: 'cover-publishing', hotspot: { x: 0.7, y: 0.35, width: 0.3, height: 0.5 } },
    body: [`Everything starts as a draft. Nothing goes live without a second pair of eyes.

## The flow

1. **Draft**: the author writes in the Studio. Drafts never reach the websites.
2. **Review**: a second editor checks it with the [review checklist](page:review-and-approval).
3. **Publish or schedule**: the reviewer publishes, or schedules it for the next slot in the [publishing schedule](page:publishing-schedule).
4. **Launch**: changes that must go live together (a new post, a new home page section) wait in a **release** and publish at once.

## Corrections

Fix factual mistakes in a published post right away, and add a note at the end: *Corrected on 12 November 2026: the price was 49 euros, not 39.* Typos need no note. Never delete a published post to hide a mistake; correct it.`],
  },
  {
    id: 'review-and-approval', parent: 'publishing', order: 10, title: 'Review and approval', icon: '✅',
    summary: 'Every post is reviewed by a second editor before it is published. What the reviewer checks, in order.',
    state: 'current', owner: 'editor', team: 'editorial', audience: ['Editors'], tags: ['publishing', 'review', 'checklist'],
    reviewedAt: '2026-09-30', reviewDue: '2027-03-30', related: ['style-rules', 'alt-text', 'reviewing-ai-drafts'],
    // TES-723: a breadcrumb, columns, a button, an equation and a toggle heading (the layout blocks of rich text).
    body: [`[breadcrumb]

A review is not a formality. It is the moment a second person reads the post as a reader would, before thousands of readers do. Every post and every page change is reviewed by an editor who did not write it.

## How a review works

1. The author marks the draft ready and assigns a reviewer in *#editorial*.
2. The reviewer reads the whole post once without changing anything.
3. The reviewer goes through the checklist below and either:
   - makes small fixes directly in the draft (typos, a broken link, a missing alt text), or
   - leaves comments for the author when the change needs the author's judgement.
4. When everything is settled, the reviewer publishes, or schedules it for the next slot.

<div class="columns">
<div class="column">

**The author**

- Marks the draft ready
- Answers comments within a day

</div>
<div class="column">

**The reviewer**

- Reads the whole post first
- Fixes small things, comments on the rest

</div>
</div>

Plan the time: reading at 250 words a minute, plus a quarter of an hour for the checklist.

$$
t_{\text{review}} \approx \frac{w}{250} + 15
$$

The next slots are on the blog's calendar:

[databaseView: query_view { "id": "post-calendar" }]

A review should take less than a working day. If it cannot, say so in the channel and give a time.

## The checklist

Go through it in this order. The early checks catch the problems that make the later ones pointless.

### 1. Does it answer the question?

- Read the title and the first paragraph only. Do you know what the post gives you?
- Does the post deliver what the title promises, and nothing that belongs in another post?

### 2. Is it true?

- Every number has a source link, and the link supports the number ([Citing sources](page:citing-sources)).
- Product details (prices, limits, dates) match what the product does today.
- Quotes are exact and the people quoted agreed to be named.

### 3. Does it read well?

- [Voice and tone](page:voice-and-tone): friendly, concise, specific. No hype.
- [Style rules](page:style-rules): headings, numbers, dates, spelling.
- Paragraphs of at most four sentences; lists for steps.

<details>
<summary><h3>4. Is it complete?</h3></summary>

#### Fields

- Title under 60 characters, excerpt under 160, meta description filled in or deliberately empty.
- Sites chosen; author, categories and topics set.

#### Images

- Every image has alt text ([Alt text](page:alt-text)) and the main image has a focal point.

#### Links

- Every link works and says where it goes. Two or three internal links ([Internal linking](page:internal-linking)).

</details>

[button secondary: Open the style rules](page:style-rules)

### 5. Is it ready to go live?

- The preview looks right on a phone and on a desktop.
- If it belongs with other changes, it is in the right release.`,
    callout('info', 'The AI assistant can run the checklist with you: open the draft and ask it to "review this against the handbook". It points at problems; you decide what to change.'),
    `## Comments that help

> Comment on the text, not the writer. "This paragraph makes two points; can we split it?" helps. "This is confusing" does not.

- Suggest a fix when you can.
- Mark what must change before publishing and what is a suggestion.
- One round of comments, ideally. If a post needs a second full round, talk instead of typing.

## Who can approve what`,
    table('Approval by kind of change',
      ['Change', 'Reviewed by', 'Published by'],
      ['New Journal post', 'Any editor', 'The reviewer'],
      ['Change to a main-site page', 'Mira', 'Mira'],
      ['Price or legal text', 'The editor-in-chief', 'The editor-in-chief'],
      ['Correction of a fact', 'Any editor', 'The reviewer, right away'],
      ['Typo fix', 'Nobody', 'Any editor']),
    `## After publishing

The review does not end when the post goes live. Within the first hour:

1. Open the post on the website, on a phone, and read the first screen.
2. Check the share preview by pasting the address into *#editorial*: title, excerpt and image should look right.
3. Check that the post appears on the blog list and on the topic pages it belongs to.

If something is wrong, fix it right away: a correction in the first hour needs no note. After that, follow the correction rules on [Publishing](page:publishing).

Once a month, the reviewer of each post looks at its numbers in the [monthly content review](page:monthly-review). A post nobody reads is not a failure of the review, but a post with a broken first screen is.`,
    divider('dots'),
    `Drafts written by the AI assistant or an agent are reviewed the same way, with a few extra checks: see [Reviewing AI drafts](page:reviewing-ai-drafts).`],
  },
  {
    id: 'reviewing-ai-drafts', parent: 'review-and-approval', order: 10, title: 'Reviewing AI drafts', icon: '🤖',
    summary: 'Extra checks for drafts and changes proposed by the AI assistant or an agent.',
    state: 'current', owner: 'editor', team: 'editorial', audience: ['Editors'], tags: ['review', 'ai'],
    reviewedAt: '2026-10-28', reviewDue: '2027-01-28', related: ['review-and-approval'],
    body: [`Changes proposed by the AI assistant or an agent are drafts like any other, and they arrive in the **Inbox** for review. Review them with the usual checklist, plus:

1. **Facts.** The assistant may sound sure about a number it made up. Check every number, name and date against a source.
2. **Links.** Open every link. A plausible address is not a working one.
3. **Voice.** AI drafts drift towards hype and filler. Cut *seamless*, *robust* and *in today's fast-paced world*.
4. **Scope.** Did it change only what it was asked to change? Compare with the published version in the history.

> The assistant writes the first draft. A person is always responsible for what we publish.`],
  },
  {
    id: 'publishing-schedule', parent: 'publishing', order: 20, title: 'Publishing schedule', icon: '🗓️',
    summary: 'When new posts go out on each site, and when page changes go live.',
    state: 'outdated', owner: 'editor', team: 'editorial', audience: ['Editors', 'Authors'], tags: ['publishing', 'schedule'],
    reviewedAt: '2025-12-01', reviewDue: '2026-11-01', related: ['our-sites'],
    body: [`- **Separe Journal** (the blog site): new posts on Tuesdays and Thursdays at 09:00 CET.
- **Separe Demo** (the main site): page changes go live as soon as they are reviewed.
- **Newsletter**: the first Friday of the month, with the month's best three posts.
- Corrections to a published post go out right away, with a note at the end of the post.`],
    draft: { by: 'editor', kind: 'changed', set: { state: 'review', body: `- **Separe Journal** (the blog site): new posts on Tuesdays and Thursdays at 08:00 CET from 5 January 2027.
- **Separe Demo** (the main site): page changes go live as soon as they are reviewed.
- **Newsletter**: the first Friday of the month, with the month's best three posts.
- **Launches**: changes that go live together wait in a release, scheduled for 08:00 CET.
- Corrections to a published post go out right away, with a note at the end of the post.` } },
  },

  // ============================================================ Team rituals
  {
    id: 'rituals', parent: null, order: 60, title: 'Team rituals', icon: '🔁',
    summary: 'The meetings we hold, why, and where their notes go.',
    state: 'current', owner: 'admin', team: 'operations', audience: ['Editors', 'Authors', 'Developers'], tags: ['meetings', 'process'],
    reviewedAt: '2026-10-05', reviewDue: '2027-04-05',
    cover: { image: 'cover-rituals', hotspot: { x: 0.7, y: 0.35, width: 0.3, height: 0.5 } },
    body: [`We keep meetings few and short, and we write down what they decide.`,
    table('Our meetings',
      ['Meeting', 'When', 'Length', 'Notes'],
      ['Weekly editorial', 'Mondays, 10:00 CET', '30 minutes', 'Meeting notes'],
      ['Monthly content review', 'First Thursday, 14:00 CET', '60 minutes', 'Monthly content review'],
      ['Retro', 'After a launch', '45 minutes', 'Meeting notes']),
    `- Notes go under [Meeting notes](page:meeting-notes), one page per meeting, made from the *Meeting notes* template (**New ▾** › **Meeting notes**).
- Decisions are written as decisions: *We publish on Tuesdays and Thursdays*, not *We talked about the schedule*.
- Every action item has one owner and a date.`],
  },
  {
    id: 'meeting-notes', parent: 'rituals', order: 10, title: 'Meeting notes', icon: '🗒️',
    summary: 'One page per meeting: date, who was there, what we decided and who does what.',
    state: 'current', team: 'operations', audience: ['Editors', 'Authors'], tags: ['meetings'],
    reviewedAt: '2026-11-09',
    // TES-522: a linked view filtered by This page: the meetings under this page (the shared Meeting notes view plus the
    // block's own filter "Parent page is This page").
    body: [`Each meeting gets a page under this one, newest first, with its date, facilitator and number of decisions:

[databaseView: query_view { "id": "meeting-notes", "linked": {"filter":[{"field":"parent","op":"==","value":"@page"}]} }]

Start a new one from the *Meeting notes* template: **New ▾** in the page sidebar, or **New** in the *Meeting notes* view, which starts from it. Every Monday the automation *Weekly editorial notes* can make the page for you (Automations; it is off until someone turns it on).`],
  },
  {
    id: 'meeting-2026-11-09', parent: 'meeting-notes', order: 10, title: 'Weekly editorial, 9 November 2026', icon: '📝',
    summary: 'The Winter edition release, the new handbook pages and the publishing time change.',
    state: 'current', owner: 'editor', tags: ['meetings', 'weekly'],
    meeting: meeting('2026-11-09', 'Weekly', 'editor', 3, false),
    body: [`## Agenda

1. This week's posts
2. The Winter edition release
3. Handbook clean-up

## Decisions

- The Winter edition release publishes on Monday at 08:00 CET, with the new Journal hero and the winter content plan post.
- Journal posts move from 09:00 to 08:00 CET from January. Mira updates the [publishing schedule](page:publishing-schedule).
- Every handbook page gets an owner and a review date by the end of November.

## Action items

- **Mira**: update the publishing schedule page (by 13 November).
- **Leo**: finish the [Buddy system](page:buddy-system) draft (by 20 November).
- **Sam**: check [Accounts and access](page:accounts-and-access) against the member list (by 16 November).

## The new home page

Not public before spring. The picture is private in the media library, so the website does not show it. Mira makes it public when she publishes the post about it.`, libraryImage('home-draft', 'The new home page in green, built from sections'), `## The summit budget

The first draft, for the team only. Comments by Friday.`, libraryFile('summit-budget')],
  },
  {
    id: 'meeting-2026-11-02', parent: 'meeting-notes', order: 20, title: 'Weekly editorial, 2 November 2026', icon: '📝',
    summary: 'October numbers, the alt text backlog and the German glossary.',
    state: 'current', owner: 'editor', tags: ['meetings', 'weekly'],
    meeting: meeting('2026-11-02', 'Weekly', 'admin', 2, true),
    body: [`## Notes

- October brought the most search clicks of the year, mostly to the two agent tutorials.
- 14 older posts still have images without alt text.
- Lena added 12 terms to the glossary.

## Decisions

- Leo fixes the alt text backlog, five posts a week, starting with the most visited.
- New terms go to the glossary before the first German draft that uses them.

## Action items

- **Leo**: alt text for the five most visited posts (by 9 November). Done.
- **Lena**: share the glossary in *#editorial* (by 4 November). Done.`],
  },
  {
    id: 'retro-autumn-launch', parent: 'meeting-notes', order: 30, title: 'Retro: autumn launch', icon: '🔍',
    summary: 'What went well and what did not when we launched the new Journal design in October.',
    state: 'current', owner: 'admin', tags: ['meetings', 'retro'],
    cover: { image: 'cover-retro', hotspot: { x: 0.68, y: 0.38, width: 0.3, height: 0.5 } },
    meeting: meeting('2026-10-22', 'Retro', 'admin', 4, false),
    body: [`The new Journal design went live on 14 October together with six new posts. This is what we learned.

## What went well

- **The release.** Everything that belonged together was in one release and went live at 09:00 sharp. Nobody stayed late.
- **Reviews.** Every post was reviewed two days before the launch, so launch day was quiet.
- **The preview.** Checking the new design with real content in the preview caught three layout problems before readers saw them.

## What did not

- **Images.** Four main images had no focal point, and the new square crops cut off faces.
- **Redirects.** Two old category addresses had no redirect for a day.
- **Communication.** The newsletter went out before the release was published, so its links pointed at missing pages for 20 minutes.

## What we change

1. The review checklist now includes the focal point. Done: see [Review and approval](page:review-and-approval).
2. Sam checks redirects for every address a release changes, the day before.
3. The newsletter is scheduled after the release, never before.
4. We hold a retro after every launch, even a small one.`,
    callout('success', 'Search clicks to the Journal rose by a third in the four weeks after the launch, compared with the four weeks before.')],
  },
  {
    id: 'monthly-review', parent: 'rituals', order: 20, title: 'Monthly content review', icon: '📊',
    summary: 'The first Thursday of the month: the numbers, what worked, what we stop doing.',
    state: 'current', owner: 'admin', team: 'operations', audience: ['Editors', 'Authors'], tags: ['meetings', 'analytics'],
    reviewedAt: '2026-11-05', reviewDue: '2027-05-05',
    body: [`## What we look at`,
    table('The monthly numbers',
      ['Number', 'Where', 'What it tells us'],
      ['Visits per post', 'Analytics › Content', 'What people read'],
      ['Search clicks and impressions', 'Insights › Search', 'What people find'],
      ['Newsletter clicks', 'The newsletter tool', 'What people choose to open'],
      ['Handbook pages due for review', 'Editorial handbook › Needs review', 'What we owe ourselves']),
    `## How the hour goes

1. Ten minutes: the numbers, prepared by the editor-in-chief.
2. Twenty minutes: the three posts that did best and the three that did worst. Why?
3. Twenty minutes: what we change. One or two things, not ten.
4. Ten minutes: the handbook pages due for review get an owner and a date.`],
  },

  // ============================================================ Templates
  // TES-482 (N1): the templates themselves are real templates (HANDBOOK_TEMPLATES below): private, never in the page
  // tree, the views or search. This page explains how to use them.
  {
    id: 'templates', parent: null, order: 70, title: 'Templates', icon: '🧩',
    summary: 'How a new page starts from a template, and which templates the handbook has.',
    state: 'current', owner: 'contributor', team: 'operations', audience: ['Editors', 'Authors'], tags: ['templates'],
    reviewedAt: '2026-11-22', reviewDue: '2027-05-22',
    cover: { image: 'cover-templates', hotspot: { x: 0.7, y: 0.35, width: 0.3, height: 0.5 } },
    body: [`Every new page can start from a template. Click the arrow next to **New page** in the sidebar (or next to **New** above a view), hover a template to see what it holds, and pick it. Child pages come along.

## Our templates

- **Handbook page**: the default. **New page** starts from it: you own the page, it needs review, and it is due for review in six months.
- **Meeting notes**: agenda, decisions and action items. The *Meeting notes* view starts from it.
- **Project brief**: the goal, the reader and what success looks like, with *Scope*, *Risks* and *Plan* as child pages.
- **Weekly report**: what went out this week, the numbers and what is next.
- **Post brief**: five questions to answer before writing a post.

## Placeholders

Values in a template that fill in when a page is made from it:

- **@me** in a person: whoever creates the page.
- **@today**, **@today+7d** in a date: the day it is created, or a week later.
- **$parent** in a related page: the page it is created under.

## Make your own

Open a page and choose **Save as template** in its menu (**…** next to Publish). Edit templates from **New ▾** › **Templates…**: there you can also make one the default, or delete it. Templates never reach the websites.`],
  },
]

/**
 * TES-482 (N1): the handbook's templates. Stored with `_template: true` (private, in no tree, view or search). Values may
 * hold placeholders, written as they are stored: "@me" (owner, person properties), "@today" / "@today+30d" (dates),
 * "$parent" (related pages). `parent` names another template (a template's child pages).
 */
export interface HandbookTemplate extends Omit<HandbookPage, 'owner' | 'related' | 'draft' | 'state'> {
  description: string
  owner?: '@me'
  related?: '$parent'
  state?: HandbookPage['state']
}

export const HANDBOOK_TEMPLATES: HandbookTemplate[] = [
  {
    id: 'template-page', parent: null, order: 10, title: 'Handbook page', icon: '📄',
    description: 'The sections every handbook page has. You own it, and it is due for review in six months.',
    summary: 'The question this page answers, in one sentence.', state: 'review', owner: '@me', reviewedAt: '@today', reviewDue: '@today+180d',
    body: [`## Why

What this page is for, and who needs it.

## How

1. The first step.
2. The second step.

## Who to ask

- **Name**: for what.`],
  },
  {
    id: 'template-meeting-notes', parent: null, order: 20, title: 'Meeting notes', icon: '🗒️',
    description: 'Agenda, decisions and action items. Dated today, with you as the facilitator.',
    summary: 'What we decided and who does what.', state: 'current', owner: '@me', team: 'operations', tags: ['meetings', 'weekly'],
    meeting: { date: '@today', type: 'Weekly', facilitator: '@me', decisions: 0, done: false },
    body: [`## Agenda

1. This week's posts
2. Anything blocked

## Decisions

- We decided that …

## Action items

- **Name**: what (by date).`],
  },
  {
    id: 'template-project-brief', parent: null, order: 30, title: 'Project brief', icon: '🧭',
    description: 'The goal, the reader and what success looks like, with Scope, Risks and Plan as child pages.',
    summary: 'What we are making, for whom, and how we will know it worked.', state: 'review', owner: '@me', reviewDue: '@today+14d', related: '$parent',
    tags: ['projects'], priority: 'Medium',
    body: [`## The goal

One sentence: what changes for the reader when this ships.

## The reader

Who it is for, and what they do today.

## Success looks like

- A number we can check after a month.

## Not in this project

- What we leave out on purpose.`],
  },
  {
    id: 'template-project-scope', parent: 'template-project-brief', order: 10, title: 'Scope', icon: '🎯',
    description: '', summary: 'What is in, what is out.',
    body: [`## In

- …

## Out

- …`],
  },
  {
    id: 'template-project-risks', parent: 'template-project-brief', order: 20, title: 'Risks', icon: '⚠️',
    description: '', summary: 'What could go wrong, and what we do about it.',
    body: [table('Risks', ['Risk', 'Likelihood', 'What we do'], ['…', 'Medium', '…'])],
  },
  {
    id: 'template-project-plan', parent: 'template-project-brief', order: 30, title: 'Plan', icon: '🗓️',
    description: '', summary: 'The steps, each with one owner and a date.',
    body: [`1. **Kick-off** (owner, date)
2. **First draft** (owner, date)
3. **Review** (owner, date)
4. **Launch** (owner, date)`],
  },
  {
    id: 'template-weekly-report', parent: null, order: 40, title: 'Weekly report', icon: '📈',
    description: 'What went out this week, the numbers and what is next.',
    summary: 'The week in five minutes.', state: 'current', owner: '@me', reviewedAt: '@today', team: 'editorial', tags: ['reports', 'weekly'],
    body: [`## Published this week

- …

## The numbers

- Search clicks:
- Newsletter sign-ups:

## Next week

- …

## Blocked

- Nothing.`],
  },
  {
    id: 'template-post-brief', parent: null, order: 50, title: 'Post brief', icon: '📝',
    description: 'Five questions to answer before writing a post. An editor approves the brief, then you write.',
    summary: 'Five questions to answer before writing a post.', state: 'review', owner: '@me', reviewDue: '@today+7d', team: 'editorial', tags: ['writing'],
    body: [`## The question

What question does the post answer, in the reader's words?

## The reader

Who asks it, and what do they already know?

## The answer in two sentences

If you cannot write it yet, you are not ready to write the post.

## Sources

- The links you will cite.
- The people you will quote, and whether they agreed.

## Fields

- **Working title** (under 60 characters):
- **Sites**: Journal, main site or both
- **Topic**:
- **Planned date**:`],
  },
]

/** TES-482 (N1): the handbook's default template (New page starts from it) and the Meeting notes view's own. */
export const HANDBOOK_DEFAULT_TEMPLATE = 'template-page'
export const HANDBOOK_VIEW_TEMPLATES: Record<string, string> = { 'meeting-notes': 'template-meeting-notes' }

/** All handbook ids, prefixed as stored. */
export const handbookId = (id: string) => `handbook-${id}`

/**
 * TES-482 (N4): the originals of the handbook's synced blocks (the `snippet` type). *Support contacts* shows in *Your
 * first week* and *Accounts and access*: editing it once changes both pages.
 */
export const HANDBOOK_SNIPPETS: { id: string; title: string; body: string }[] = [
  { id: 'support-contacts', title: 'Support contacts', body: `**Who to ask**

- Content, reviews and the schedule: *#editorial*, or Mira (editor-in-chief).
- The websites and the Studio: *#websites*, or Sam (development).
- Accounts, roles and two-factor sign-in: the project owner, through *#editorial*.

Urgent outside working hours: call the on-call number in the team calendar.` },
]
export const snippetId = (id: string) => `snippet-${id}`

/** Words of a page's prose (Markdown text, callouts and table cells; not code). */
export function handbookWords(p: Pick<HandbookPage, 'body'>): number {
  let text = ''
  for (const b of p.body) {
    if (typeof b === 'string') text += ` ${b.replace(/\]\([^)]*\)/g, ']')}`
    else if (b && typeof b === 'object') {
      const o = b as { _type?: string; text?: string; rows?: { cells: string[] }[] }
      if (o._type === 'callout') text += ` ${o.text}`
      if (o._type === 'table') text += ` ${o.rows!.flatMap((r) => r.cells).join(' ')}`
    }
  }
  return text.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length
}

/** The reading time in minutes for pages long enough to need one (the rest leave the property empty). */
export const readingTime = (p: Pick<HandbookPage, 'body'>): number | undefined => {
  const words = handbookWords(p)
  return words >= 150 ? Math.max(1, Math.round(words / 200)) : undefined
}

/** The handbook's saved views (0.54, TES-448): tables and boards on its fields (TES-650: Priorities and Meeting notes too), and (TES-522) a timeline of the review periods. */
export const HANDBOOK_VIEWS: Record<string, ViewInput> = {
  'all-pages': { type: 'handbook', name: 'All pages', kind: 'table', columns: ['state', 'owner', 'team', 'reviewDue', 'readingTime'], sort: [{ field: 'title', dir: 'asc' }] },
  'by-state': { type: 'handbook', name: 'By state', kind: 'board', groupBy: 'state', columns: ['owner', 'reviewDue'], sort: [{ field: 'reviewDue', dir: 'asc' }] },
  'needs-review': { type: 'handbook', name: 'Needs review', kind: 'table', columns: ['state', 'owner', 'reviewedAt', 'reviewDue'],
    filter: [{ field: 'state', op: '!=', value: 'current' }, { field: 'reviewDue', op: '<=', value: '2026-12-31' }], sort: [{ field: 'reviewDue', dir: 'asc' }] },
  'by-team': { type: 'handbook', name: 'By team', kind: 'board', groupBy: 'team', columns: ['owner', 'state'], sort: [{ field: 'title', dir: 'asc' }] },
  'priorities': { type: 'handbook', name: 'Priorities', kind: 'board', groupBy: 'priority', columns: ['owner', 'reviewDue'],
    filter: [{ field: 'priority', op: 'defined' }], sort: [{ field: 'title', dir: 'asc' }] },
  'meeting-notes': { type: 'handbook', name: 'Meeting notes', kind: 'table', columns: ['meetingDate', 'meetingType', 'facilitator', 'decisions', 'actionItemsDone'],
    filter: [{ field: 'meetingDate', op: 'defined' }], sort: [{ field: 'meetingDate', dir: 'desc' }] },
  // TES-522: each page's review period as a bar, from the last review to the next one.
  'review-timeline': { type: 'handbook', name: 'Review timeline', kind: 'timeline', date: 'reviewedAt', endDate: 'reviewDue', columns: ['owner', 'state'], sort: [{ field: 'reviewedAt', dir: 'asc' }] },
  // TES-482 (N2): the pages with open backlog items, filtered and sorted on computed properties (two rollups and a formula).
  'open-work': { type: 'handbook', name: 'Open work', kind: 'table', columns: ['openItems', 'nextItemDue', 'overdue', 'owner'],
    filter: [{ field: 'openItems', op: '>', value: 0 }], sort: [{ field: 'nextItemDue', dir: 'asc' }] },
  // TES-482 (N2): the backlog items themselves, on a board by status and in a table.
  'backlog-board': { type: 'backlogItem', name: 'Board', kind: 'board', groupBy: 'status', columns: ['assignee', 'due', 'page'], sort: [{ field: 'due', dir: 'asc' }] },
  'backlog-all': { type: 'backlogItem', name: 'All items', kind: 'table', columns: ['status', 'assignee', 'due', 'points', 'page'], sort: [{ field: 'due', dir: 'asc' }] },
}

/** TES-482 (N2): an item of the handbook's backlog, a small project tracker. `due` is days from the day of the seed (negative: past). */
export interface BacklogItem { id: string; page: string; title: string; status: 'todo' | 'doing' | 'done'; assignee: HandbookPerson; due?: number; points: number; /** The item's notes, as Markdown. */ notes: string }

/**
 * TES-482 (N2): the handbook's backlog. *Technical SEO checks* has an overdue item (its Overdue formula is on), *Internal
 * linking* has open items that are not due yet, *Alt text* has only done items (no open item), and *Publishing schedule*
 * has one item due yesterday. TES-828: "backlog items", not "tasks": Work › Tasks is the queue of what waits for a person.
 */
export const HANDBOOK_BACKLOG: BacklogItem[] = [
  { id: 'seo-redirects', page: 'technical-seo', title: 'Check the redirects of the autumn launch', status: 'todo', assignee: 'developer', due: -3, points: 3,
    notes: `## Why
The autumn launch moved 14 guides to new addresses. An old address that answers 404 loses its visitors and its links.

## Steps
- [x] Export the old addresses from the launch plan.
- [ ] Request each one and note the status code.
- [ ] Add a redirect for every address that does not answer 301.
- [ ] Check that no redirect points at another redirect.

## Done when
Every old address answers 301 and lands on the right guide in one step.` },
  { id: 'seo-sitemap', page: 'technical-seo', title: 'Split the sitemap per site', status: 'doing', assignee: 'developer', due: 4, points: 2,
    notes: `## Why
Both websites share one sitemap today. Search engines report errors for the two sites together, so a problem on one hides in the other.

## Plan
1. One sitemap per site, each listed in that site's \`robots.txt\`.
2. A sitemap index for the sites that have more than one language.
3. Submit both in the search console and remove the shared one.

## Progress
The main site has its own sitemap. The second site follows after the redirect check.` },
  { id: 'seo-hreflang', page: 'technical-seo', title: 'Add hreflang to the German pages', status: 'done', assignee: 'translator', due: -10, points: 2,
    notes: `## What was done
Every page with a German translation now names both languages in its head, and the German page names the English one back.

## Checked
- [x] The home page, the guides and the legal pages on both sites.
- [x] **x-default** points at the English page.
- [x] Pages without a translation carry no hreflang at all.

> [!WARNING]
> A pair must point both ways. A one-way pair is ignored.` },
  { id: 'linking-hubs', page: 'internal-linking', title: 'Pick a hub page for each topic', status: 'todo', assignee: 'editor', due: 7, points: 3,
    notes: `## Goal
Each topic gets one hub page that links to every guide of the topic, and every guide links back to it.

## Topics to decide
- Writing and voice
- Search and technical checks
- Images and accessibility
- Publishing and reviews

## How to pick
Take the page that already has the most visits from search. If two are close, take the one with the broader title.` },
  { id: 'linking-orphans', page: 'internal-linking', title: 'Link the five orphan guides', status: 'doing', assignee: 'contributor', due: 12, points: 2,
    notes: `## The five guides
No other page links to them, so readers only find them through search.

- Numbers and units (linked)
- Link text (linked)
- Sources and citations
- Short texts and their limits
- German on the Demo site

## Rule
Add two links to each guide: one from its hub page and one from a related guide, in a sentence that says what the reader finds there.` },
  { id: 'alt-text-audit', page: 'alt-text', title: 'Audit the alt text of the ten most read posts', status: 'done', assignee: 'contributor', due: -6, points: 3,
    notes: `## Result
Ten posts, 46 images. 31 had useful alt text, 9 repeated the caption, 6 had none.

## What we changed
- Rewrote the nine that repeated the caption: the alt text now says what the image shows.
- Wrote the six missing ones.
- Marked four images as decorative.

## Follow-up
The decorative images raised a question that the handbook did not answer. See the backlog item about an example for decorative images.` },
  { id: 'alt-text-decorative', page: 'alt-text', title: 'Explain decorative images with an example', status: 'done', assignee: 'editor', points: 1,
    notes: `## What was added
The *Alt text* page now has a short section with one example of each case.

- **Informative:** a chart of visits per month. The alt text names the trend and the numbers that matter.
- **Decorative:** a coloured band between two sections. It gets an empty alt text, so a screen reader skips it.

## The test we wrote down
> Read the page aloud without the image. If nothing is missing, the image is decorative.` },
  { id: 'schedule-holidays', page: 'publishing-schedule', title: 'Plan the posts over the holidays', status: 'todo', assignee: 'editor', due: -1, points: 2,
    notes: `## Dates
The team is away from 24 December to 2 January. Two posts are scheduled for each week.

## To do
- Pick four posts that do not depend on the news.
- Have them reviewed by 18 December.
- Schedule them in one release per week.
- Name who watches the inbox on working days.

## Note
Nothing that needs a same-day answer goes out in these two weeks.` },
]

/** The document id of a handbook backlog item. */
export const backlogId = (id: string) => `backlog-${id}`
