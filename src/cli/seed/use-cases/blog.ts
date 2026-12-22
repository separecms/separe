// The use case "Blogs, magazines and news sites" (separe.dev/use-cases/blog): The Kettleford Ledger, an invented local
// news magazine. Stories carry a byline with roles, sections (a taxonomy with a main section), tags, a series, a
// publishing date, a planned date, an embargo, a legal check and a corrections log for readers. The desk plans the
// week in the calendar: published stories, planned drafts, a scheduled publish, a story under embargo with its publish
// scheduled at the embargo time, and a scheduled release that launches a three-part series in one piece. Newsletters
// pick stories for the morning email, readers send news tips through a form, and feeds serve every story, section and
// author. The model and the content follow the use-case page (separe-web, cases/blog.ts) and the script that drew its
// screenshots (scripts/use-case-shots/blog.mjs): the type and field names the page shows are the names here.
import { defineForm } from '../../../../sdk/forms.js'
import type { SchemaDefinition, TypeDef } from '../../../schema/types.ts'
import { releases } from '../../../releases/service.ts'
import type { Action } from '../../../content/types.ts'
import type { Doc, ImageValue, PersonKey, UseCase, UseCaseKit } from './kit.ts'

const SITE = 'The Kettleford Ledger'
const TZ = 'Europe/London'

// ------------------------------------------------------------------ the schema
const LEGAL = [
  { value: 'none', title: 'Not needed' },
  { value: 'requested', title: 'Waiting for legal' },
  { value: 'cleared', title: 'Cleared by legal' },
]
const FORMATS = ['News', 'Analysis', 'Explainer', 'Feature', 'Interview', 'Opinion', 'Photo essay', 'Preview']

/** The story: the page's model.code, plus the tabs, the series, the newsletter fields and the legal check. */
const POST: TypeDef = {
  name: 'post', type: 'document', title: 'Story', icon: 'newspaper', featuredImage: 'mainImage',
  description: 'A story of the Ledger: news, features, previews and opinion. Plain words, short sentences, British spelling. A story under embargo cannot be published before its embargo time, by anyone.',
  groups: [
    { name: 'story', title: 'Story', default: true },
    { name: 'publishing', title: 'Publishing' },
    { name: 'newsletter', title: 'Newsletter' },
    { name: 'seo', title: 'SEO' },
  ],
  fieldsets: [
    { name: 'series', title: 'Series', description: 'Part of a running series: the series page lists its parts in order.', columns: 2, collapsible: true },
    { name: 'dates', title: 'Dates', description: 'Published is set on the first publish, Updated on every publish except a minor change.', columns: 2 },
    { name: 'hold', title: 'Embargo and legal', description: 'An embargo blocks every publish before its time, scheduled publishes at or after it go through.', columns: 2 },
  ],
  // The Story tab is a writing canvas: the headline, the standfirst and the text, the main image and the desk's fields
  // in the sidebar, the series, the newsletter and SEO below the text. The Publishing, Newsletter and SEO tabs keep
  // their own forms (the panels show on the Story tab only).
  editor: {
    mode: 'article', title: 'title', lead: 'standfirst', body: 'body', image: 'mainImage',
    panels: [
      { name: 'story', title: 'Story', group: 'story', fields: ['slug', 'format', 'placement'] },
      { name: 'byline', title: 'Byline', group: 'story', fields: ['byline'] },
      { name: 'organize', title: 'Sections and tags', group: 'story', fields: ['sections', 'tags'] },
      { name: 'dates', title: 'Dates', group: 'story', fields: ['plannedFor', 'publishedAt', 'updatedAt'] },
      { name: 'hold', title: 'Embargo and legal', group: 'story', fields: ['embargoUntil', 'legal'] },
      { name: 'series', title: 'Series', position: 'below', group: 'story', fields: ['series', 'seriesPart'], collapsed: true },
      { name: 'newsletter', title: 'Newsletter', position: 'below', group: 'story', fields: ['newsletterHeadline', 'newsletterTeaser'], collapsed: true },
      { name: 'seo', title: 'SEO and sharing', position: 'below', group: 'story', fields: ['seo'], collapsed: true },
      { name: 'readers', title: 'Notes for readers', description: 'Corrections, updates and clarifications, newest first. The website shows them under the story.', position: 'below', group: ['story', 'publishing'], fields: ['corrections'] },
    ],
  },
  preview: { select: { title: 'title', subtitle: 'byline', media: 'mainImage' } },
  orderings: [
    { name: 'newest', title: 'Newest', by: [{ field: 'publishedAt', direction: 'desc' }] },
    { name: 'planned', title: 'Planned date', by: [{ field: 'plannedFor', direction: 'asc' }] },
  ],
  options: {
    dates: { published: 'publishedAt', updated: 'updatedAt', planned: 'plannedFor' },
    embargo: 'embargoUntil',
    corrections: true,
    feed: { fullContent: true },
  },
  fields: [
    { name: 'title', type: 'string', title: 'Headline', group: 'story',
      validation: [{ required: true, max: 120 }, { max: 80, level: 'warning', message: 'Headlines over 80 characters wrap to three lines on the home page' }] },
    { name: 'slug', type: 'slug', group: 'story', options: { source: 'title' }, validation: { required: true } },
    { name: 'format', type: 'string', group: 'story', initialValue: 'News', options: { list: FORMATS },
      description: 'The label above the headline. Opinion pieces are marked as opinion for search engines too.' },
    { name: 'byline', type: 'byline', to: [{ type: 'author' }], group: 'story', validation: { required: true }, inverse: { name: 'stories', title: 'Stories' },
      description: 'Who wrote it, in the order to show them, and who took the photos or edited it. The first author is the lead author.' },
    { name: 'sections', type: 'array', group: 'story', options: { primary: true }, validation: { min: 1, max: 3 },
      of: [{ type: 'reference', to: [{ type: 'section' }] }],
      description: 'One to three sections. Star the main one: the breadcrumbs and the section label use it.' },
    { name: 'tags', type: 'array', group: 'story', validation: { max: 6 }, of: [{ type: 'reference', to: [{ type: 'tag' }], options: { allowCreate: true } }],
      description: 'Places, people and running topics. Type to add a new tag.' },
    { name: 'standfirst', type: 'text', group: ['story', 'seo'], options: { rows: 2 }, validation: { max: 240 },
      description: 'One or two sentences under the headline. Feeds and share cards use it as the summary.' },
    { name: 'mainImage', type: 'image', title: 'Main image', group: 'story', options: { hotspot: true }, fields: [
      { name: 'alt', type: 'string', validation: { required: true, message: 'Describe the photo for readers who cannot see it' } },
      { name: 'caption', type: 'string' },
      { name: 'credit', type: 'string' },
    ] },
    { name: 'body', type: 'array', group: 'story', of: [{ type: 'block' }] },
    { name: 'series', type: 'reference', group: 'story', fieldset: 'series', to: [{ type: 'series' }], inverse: { name: 'stories', title: 'Stories' } },
    { name: 'seriesPart', type: 'number', title: 'Part', group: 'story', fieldset: 'series', validation: { min: 1, max: 50, integer: true } },
    { name: 'publishedAt', type: 'datetime', title: 'Published', group: 'publishing', fieldset: 'dates' },
    { name: 'updatedAt', type: 'datetime', title: 'Updated', group: 'publishing', fieldset: 'dates' },
    { name: 'plannedFor', type: 'date', title: 'Planned for', group: 'publishing', fieldset: 'dates', description: 'The day the desk plans to run it. The calendar shows the draft on this day.' },
    { name: 'embargoUntil', type: 'datetime', title: 'Embargo until', group: 'publishing', fieldset: 'hold', description: 'Not published before this time, by anyone. Empty: no embargo.' },
    { name: 'legal', type: 'string', title: 'Legal check', group: 'publishing', fieldset: 'hold', initialValue: 'none', options: { list: LEGAL, layout: 'radio' },
      description: 'Stories about court cases, named people or inspections wait for a read by the lawyer.' },
    { name: 'placement', type: 'string', title: 'Home page', group: 'publishing',
      options: { list: [{ value: 'lead', title: 'Lead story' }, { value: 'top', title: 'Top stories' }, { value: 'section', title: 'Section pages only' }] },
      description: 'Where the website places it. The newest lead story takes the top of the home page.' },
    { name: 'newsletterHeadline', type: 'string', title: 'Newsletter headline', group: 'newsletter', validation: { max: 70 },
      description: 'A shorter headline for the morning email. Empty: the headline.' },
    { name: 'newsletterTeaser', type: 'text', title: 'Newsletter teaser', group: 'newsletter', options: { rows: 3 }, validation: { max: 280 },
      description: 'Two sentences for the email. Never put embargoed figures here.' },
    { name: 'seo', type: 'seo', title: 'SEO', group: 'seo' },
  ],
} as TypeDef

const AUTHOR: TypeDef = {
  name: 'author', type: 'document', title: 'Person', icon: 'user', featuredImage: 'photo',
  description: 'Reporters, photographers and editors of the Ledger. Each has an author page (/people/<slug>) and an author feed.',
  preview: { select: { title: 'name', subtitle: 'role', media: 'photo' } },
  orderings: [{ name: 'name', title: 'Name', by: [{ field: 'name', direction: 'asc' }] }],
  options: { schedule: false },
  fields: [
    { name: 'name', type: 'string', validation: { required: true } },
    { name: 'slug', type: 'slug', options: { source: 'name' }, validation: { required: true } },
    { name: 'role', type: 'string', description: 'As printed under the name: Education reporter, Photographer.' },
    { name: 'beat', type: 'array', of: [{ type: 'reference', to: [{ type: 'section' }] }], description: 'The sections this person covers.' },
    { name: 'bio', type: 'text', options: { rows: 3 }, validation: { max: 400 } },
    { name: 'photo', type: 'image', options: { hotspot: true } },
    { name: 'email', type: 'email' },
  ],
} as TypeDef

const SECTION: TypeDef = {
  name: 'section', type: 'document', title: 'Section', icon: 'folder', taxonomy: {},
  description: 'The sections of the Ledger (News, Council, Schools …). Each has a page (/sections/<slug>) and a feed. Drag to change the order of the menu.',
  fields: [
    { name: 'color', type: 'color', description: 'The colour of the section label on the website.' },
    { name: 'seo', type: 'seo', title: 'SEO' },
  ],
} as TypeDef

const TAG: TypeDef = {
  name: 'tag', type: 'document', title: 'Tag', icon: 'tag', taxonomy: {},
  description: 'Places, organisations and running topics a story is about (River Kett, Buses). Each tag has a page and a feed.',
  fields: [],
} as TypeDef

const SERIES: TypeDef = {
  name: 'series', type: 'document', title: 'Series', icon: 'layers', featuredImage: 'image',
  description: 'A run of stories on one subject, published as parts. The series page lists them in part order.',
  preview: { select: { title: 'title', subtitle: 'status', media: 'image' } },
  fields: [
    { name: 'title', type: 'string', validation: { required: true, max: 80 } },
    { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
    { name: 'status', type: 'string', initialValue: 'running', options: { layout: 'radio', list: [{ value: 'planned', title: 'Planned' }, { value: 'running', title: 'Running' }, { value: 'finished', title: 'Finished' }] } },
    { name: 'description', type: 'text', options: { rows: 3 }, validation: { max: 300 } },
    { name: 'image', type: 'image', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string' }] },
    { name: 'editor', type: 'reference', title: 'Series editor', to: [{ type: 'author' }] },
  ],
} as TypeDef

const NEWSLETTER: TypeDef = {
  name: 'newsletter', type: 'document', title: 'Newsletter', icon: 'mail',
  description: 'An edition of the Ledger\'s emails: the stories it carries and when it goes out. The email service reads published editions over the API and sends each at its send time, then writes back the results.',
  fieldsets: [{ name: 'results', title: 'Results', description: 'Written back by the email service after the send.', columns: 3, collapsible: true }],
  preview: { select: { title: 'title', subtitle: 'sendAt' } },
  orderings: [{ name: 'send', title: 'Send time', by: [{ field: 'sendAt', direction: 'desc' }] }],
  options: { schedule: false },
  fields: [
    { name: 'title', type: 'string', title: 'Subject line', validation: [{ required: true, max: 90 }, { max: 60, level: 'warning', message: 'Phones cut subject lines after about 60 characters' }] },
    { name: 'edition', type: 'string', validation: { required: true }, options: { layout: 'radio', list: [{ value: 'morning', title: 'Morning briefing' }, { value: 'weekend', title: 'Weekend read' }] } },
    { name: 'sendAt', type: 'datetime', title: 'Send at', validation: { required: true } },
    { name: 'status', type: 'string', initialValue: 'planned', options: { list: [{ value: 'planned', title: 'Planned' }, { value: 'ready', title: 'Ready to send' }, { value: 'sent', title: 'Sent' }] } },
    { name: 'preheader', type: 'string', description: 'The grey line after the subject in the inbox.', validation: { max: 110 } },
    { name: 'intro', type: 'text', options: { rows: 3 }, validation: { max: 500 } },
    { name: 'stories', type: 'array', validation: { min: 1, max: 8 }, of: [{ type: 'reference', to: [{ type: 'post' }] }], inverse: { name: 'newsletters', title: 'In newsletters' },
      description: 'In the order of the email. Each uses its newsletter headline and teaser.' },
    { name: 'recipients', type: 'number', fieldset: 'results', validation: { min: 0, integer: true } },
    { name: 'opens', type: 'number', fieldset: 'results', validation: { min: 0, integer: true } },
    { name: 'clicks', type: 'number', fieldset: 'results', validation: { min: 0, integer: true } },
  ],
} as TypeDef

const SITE_SETTINGS: TypeDef = {
  name: 'siteSettings', type: 'document', title: 'Site settings', icon: 'settings', singleton: true, options: { comments: false },
  description: 'The name of the Ledger, its contact addresses and the publisher search engines see.',
  fields: [
    { name: 'siteName', type: 'string', validation: { required: true } },
    { name: 'tagline', type: 'string' },
    { name: 'newsdeskEmail', type: 'email', title: 'Newsdesk email' },
    { name: 'correctionsPolicy', type: 'text', options: { rows: 4 }, description: 'Shown on the corrections page and linked from every note for readers.' },
    { name: 'seo', type: 'seoSite', title: 'SEO' },
  ],
} as TypeDef

export const NEWS_TIP = defineForm({
  name: 'newsTip', title: 'News tips', icon: 'inbox',
  description: 'Tips from readers, sent from the "Tell us" page. The desk checks each one before anyone writes a word.',
  fields: [
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'phone', type: 'phone', title: 'Phone' },
    { name: 'area', type: 'string', title: 'Where', options: { list: ['Kettleford town centre', 'Northfield', 'Mill Lane and the river', 'The Kett valley villages', 'Somewhere else'] } },
    { name: 'tip', type: 'text', title: 'What happened', required: true, max: 4000 },
    { name: 'canName', type: 'boolean', title: 'You may name me in a story' },
    { name: 'consent', type: 'boolean', consent: true, title: 'I agree that the Ledger keeps my details for six months to follow up my tip.' },
  ],
}) as unknown as TypeDef

export const BLOG_SCHEMA: SchemaDefinition = { types: [POST, AUTHOR, SECTION, TAG, SERIES, NEWSLETTER, SITE_SETTINGS, NEWS_TIP] }

// ------------------------------------------------------------------ drawn pictures (flat scenes of Kettleford)
const W = 1600, H = 1000
/** A scene drawn on a 1600 × 1000 canvas, rendered at 1200 × 750. */
const scene = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="750" viewBox="0 0 ${W} ${H}">${body}</svg>`
const sky = (c = '#dfe8ef') => `<rect width="${W}" height="${H}" fill="${c}"/>`
const ground = (c = '#b7b09f', y = 760) => `<rect y="${y}" width="${W}" height="${H - y}" fill="${c}"/>`
const house = (x: number, y: number, w: number, h: number, c: string, roof = '#7a4b3a') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/><polygon points="${x - 12},${y} ${x + w / 2},${y - h * 0.45} ${x + w + 12},${y}" fill="${roof}"/>${[0, 1].map((i) => `<rect x="${x + w * 0.2 + i * w * 0.38}" y="${y + h * 0.25}" width="${w * 0.22}" height="${h * 0.22}" fill="#f4efe3"/>`).join('')}`
const tree = (x: number, y: number, r = 60) => `<rect x="${x - 8}" y="${y}" width="16" height="${r * 1.4}" fill="#6b5a46"/><circle cx="${x}" cy="${y - r * 0.3}" r="${r}" fill="#6f8f6a"/>`

const PICTURES = {
  bridge: { title: 'Bridge Street bridge', alt: 'A stone bridge with three arches over the river, with a road closed sign on the near side',
    svg: scene(`${sky()}<rect y="560" width="${W}" height="440" fill="#7d9bb0"/>${[260, 700, 1140].map((x) => `<path d="M${x} 560 A200 160 0 0 1 ${x + 400} 560" fill="#7d9bb0" stroke="#a69c8a" stroke-width="40"/>`).join('')}<rect x="200" y="440" width="1300" height="100" fill="#b3a893"/><rect x="200" y="420" width="1300" height="24" fill="#cfc6b3"/><rect x="120" y="330" width="16" height="230" fill="#555"/><rect x="60" y="300" width="140" height="70" fill="#d24b3a"/><rect x="72" y="326" width="116" height="16" fill="#fff"/>`) },
  market: { title: 'Makers\' market on the square', alt: 'A town square with wooden market stalls, strings of lights and a tall tree',
    svg: scene(`${sky('#c9d3e0')}${ground('#c2b8a5', 700)}${house(80, 360, 260, 340, '#e3d3b8')}${house(1260, 340, 280, 360, '#d9c6a7')}<polygon points="800,160 690,520 910,520" fill="#4f6f4c"/><rect x="788" y="520" width="24" height="70" fill="#6b5a46"/>${[400, 560, 980, 1140].map((x) => `<rect x="${x}" y="560" width="130" height="140" fill="#a7774f"/><polygon points="${x - 10},560 ${x + 65},500 ${x + 140},560" fill="#c94b3b"/>`).join('')}<path d="M340 400 Q800 480 1260 400" stroke="#ffd56a" stroke-width="6" fill="none" stroke-dasharray="4 26"/>`) },
  school: { title: 'Northfield Primary', alt: 'A brick primary school with a clock above the door and a playground in front',
    svg: scene(`${sky()}${ground('#9fae86', 700)}<rect x="320" y="300" width="960" height="400" fill="#b5654a"/><polygon points="300,300 800,170 1300,300" fill="#5a4b44"/><circle cx="800" cy="250" r="40" fill="#f4efe3"/><rect x="740" y="520" width="120" height="180" fill="#3d4c5c"/>${[400, 560, 960, 1120].map((x) => `<rect x="${x}" y="400" width="100" height="90" fill="#e8eef2"/>`).join('')}<rect x="200" y="760" width="1200" height="12" fill="#e0e0d8"/>`) },
  council: { title: 'Kettleford town hall', alt: 'The town hall with columns, a flag on the roof and wide steps',
    svg: scene(`${sky('#d8e2ea')}${ground('#bdb5a3', 760)}<rect x="360" y="320" width="880" height="380" fill="#e6dcc9"/><polygon points="330,320 800,170 1270,320" fill="#cdbfa6"/>${Array.from({ length: 6 }, (_, i) => `<rect x="${420 + i * 150}" y="350" width="44" height="350" fill="#f3ece0"/>`).join('')}<rect x="300" y="700" width="1000" height="30" fill="#cfc6b3"/><rect x="260" y="730" width="1080" height="30" fill="#c2b8a5"/><rect x="796" y="60" width="8" height="110" fill="#555"/><rect x="804" y="62" width="90" height="56" fill="#3c5d8a"/>`) },
  bakery: { title: 'Hollins bakery', alt: 'A corner bakery with a striped awning, bread in the window and a bicycle outside',
    svg: scene(`${sky()}${ground('#a9a294', 780)}<rect x="300" y="240" width="1000" height="540" fill="#e9dcc3"/>${Array.from({ length: 10 }, (_, i) => `<rect x="${300 + i * 100}" y="380" width="100" height="70" fill="${i % 2 ? '#f4efe3' : '#4d7a6b'}"/>`).join('')}<rect x="380" y="480" width="420" height="220" fill="#cfe0ec"/>${[440, 540, 640].map((x) => `<ellipse cx="${x + 40}" cy="660" rx="44" ry="22" fill="#c98f4f"/>`).join('')}<rect x="900" y="480" width="140" height="300" fill="#4d7a6b"/><circle cx="1180" cy="740" r="40" fill="none" stroke="#333" stroke-width="8"/><circle cx="1300" cy="740" r="40" fill="none" stroke="#333" stroke-width="8"/><path d="M1180 740 L1230 680 L1300 740 M1230 680 L1260 680" stroke="#333" stroke-width="8" fill="none"/>`) },
  hardware: { title: 'Pratt\'s hardware on Corner Street', alt: 'A narrow hardware shop with a dark red sign, tools in the window, and brooms and buckets on the pavement',
    svg: scene(`${sky('#d6e0e8')}${ground('#a39d92', 800)}<rect x="420" y="160" width="760" height="640" fill="#d9cbb2"/><rect x="420" y="300" width="760" height="90" fill="#7a2e2e"/><rect x="520" y="330" width="560" height="30" fill="#e8d9a8"/><rect x="470" y="430" width="420" height="300" fill="#cfe0ec"/>${Array.from({ length: 3 }, (_, r) => `<rect x="480" y="${500 + r * 80}" width="400" height="8" fill="#8b6a4e"/>${Array.from({ length: 8 }, (_, c) => `<rect x="${496 + c * 48}" y="${458 + r * 80}" width="22" height="42" fill="${['#c94b3b', '#3c5d8a', '#d6a24a', '#4d7a6b'][(r + c) % 4]}"/>`).join('')}`).join('')}<rect x="940" y="430" width="180" height="370" fill="#3d4c5c"/>${[300, 340, 380].map((x) => `<rect x="${x}" y="560" width="10" height="240" fill="#8b6a4e"/><rect x="${x - 18}" y="760" width="46" height="40" fill="#c9a26e"/>`).join('')}${[1230, 1310].map((x) => `<path d="M${x} 720 L${x + 60} 720 L${x + 52} 800 L${x + 8} 800 Z" fill="#6d7680"/>`).join('')}`) },
  football: { title: 'Kettleford Town ground', alt: 'A small football ground with a stand, floodlights and players on a green pitch',
    svg: scene(`${sky('#cfdde8')}<rect y="520" width="${W}" height="480" fill="#7fa36a"/><rect x="100" y="300" width="1400" height="220" fill="#6d7680"/><rect x="100" y="280" width="1400" height="24" fill="#3f454c"/>${[60, 1520].map((x) => `<rect x="${x}" y="80" width="14" height="440" fill="#555"/><rect x="${x - 30}" y="70" width="74" height="40" fill="#eee"/>`).join('')}<rect x="200" y="600" width="1200" height="6" fill="#eef"/><circle cx="800" cy="760" r="90" fill="none" stroke="#eef" stroke-width="6"/>${[520, 700, 980, 1120].map((x, i) => `<circle cx="${x}" cy="${700 + (i % 2) * 60}" r="16" fill="${i < 2 ? '#c94b3b' : '#2f4f8a'}"/><rect x="${x - 10}" y="${716 + (i % 2) * 60}" width="20" height="40" fill="${i < 2 ? '#c94b3b' : '#2f4f8a'}"/>`).join('')}`) },
  theatre: { title: 'The Corn Exchange', alt: 'A theatre stage with red curtains drawn open and rows of seats in front',
    svg: scene(`<rect width="${W}" height="${H}" fill="#2d2a33"/><rect x="200" y="120" width="1200" height="560" fill="#4a3f36"/><path d="M200 120 Q420 400 300 680 L200 680 Z" fill="#a8323a"/><path d="M1400 120 Q1180 400 1300 680 L1400 680 Z" fill="#a8323a"/><rect x="200" y="100" width="1200" height="50" fill="#8a2a31"/><ellipse cx="800" cy="460" rx="200" ry="60" fill="#e8cf8a" opacity="0.5"/>${Array.from({ length: 3 }, (_, r) => Array.from({ length: 12 }, (_, c) => `<rect x="${170 + c * 110}" y="${760 + r * 70}" width="80" height="50" rx="10" fill="#6b2a2f"/>`).join('')).join('')}`) },
  river: { title: 'The Kett in flood', alt: 'The river risen over its banks into a riverside meadow, with sandbags in front of a cottage',
    svg: scene(`${sky('#c3cdd6')}<rect y="520" width="${W}" height="480" fill="#7f97a6"/>${house(1100, 380, 260, 200, '#e3d6bf')}${Array.from({ length: 8 }, (_, i) => `<ellipse cx="${1080 + i * 40}" cy="600" rx="24" ry="14" fill="#b39a72"/>`).join('')}${tree(240, 420)}${tree(420, 460, 50)}<rect y="600" width="${W}" height="10" fill="#9fb3bf"/>`) },
  weir: { title: 'The weir at Kett Mill', alt: 'A low weir across the river with white water below it, willows on the bank and a footbridge in the distance',
    svg: scene(`${sky('#d3e1ea')}${ground('#8fa77a', 470)}<rect y="540" width="${W}" height="460" fill="#6f8fa3"/><rect y="600" width="${W}" height="26" fill="#b9b0a0"/>${Array.from({ length: 20 }, (_, i) => `<path d="M${i * 82} 630 q20 30 40 0 q20 30 40 0" stroke="#eef4f7" stroke-width="8" fill="none"/>`).join('')}${tree(180, 400, 70)}${tree(330, 430, 55)}${tree(1400, 410, 65)}<path d="M820 470 Q1000 400 1180 470" stroke="#5e5248" stroke-width="10" fill="none"/><rect x="815" y="470" width="10" height="70" fill="#5e5248"/><rect x="1175" y="470" width="10" height="70" fill="#5e5248"/>`) },
  bus: { title: 'The 41 bus', alt: 'A green single-deck bus at a stop with a shelter',
    svg: scene(`${sky()}${ground('#9b978f', 700)}<rect x="260" y="380" width="900" height="320" rx="30" fill="#3f7a5a"/>${Array.from({ length: 6 }, (_, i) => `<rect x="${300 + i * 140}" y="420" width="110" height="110" fill="#cfe0ec"/>`).join('')}<circle cx="420" cy="710" r="56" fill="#2b2b2b"/><circle cx="1000" cy="710" r="56" fill="#2b2b2b"/><rect x="1260" y="380" width="200" height="320" fill="none" stroke="#555" stroke-width="12"/><rect x="1260" y="370" width="200" height="20" fill="#555"/><rect x="1100" y="400" width="50" height="60" fill="#f4d35e"/>`) },
  allotment: { title: 'Mill Lane allotments', alt: 'Allotment plots with rows of vegetables, a shed and a water butt',
    svg: scene(`${sky()}${ground('#8a6d4f', 500)}${Array.from({ length: 5 }, (_, r) => Array.from({ length: 14 }, (_, c) => `<circle cx="${120 + c * 100}" cy="${560 + r * 90}" r="26" fill="${['#6f8f6a', '#9ab36b', '#5c7a58'][r % 3]}"/>`).join('')).join('')}<rect x="1300" y="320" width="200" height="180" fill="#7a8c6a"/><polygon points="1290,320 1400,260 1510,320" fill="#4a3f36"/><rect x="1200" y="420" width="70" height="90" fill="#33414a"/>`) },
}
type PictureKey = keyof typeof PICTURES

// ------------------------------------------------------------------ the content (invented)
const slug = (current: string) => ({ _type: 'slug', current })
const ref = (id: string) => ({ _type: 'reference', _ref: id })

/** [id, name, role, beat, bio] */
const AUTHORS: [string, string, string, string[], string][] = [
  ['mira-castell', 'Mira Castell', 'Editor', ['council', 'opinion'], 'Edits the Ledger and writes a column about the town council. Before the Ledger she spent eleven years on the Kett Valley Gazette.'],
  ['jonah-pike', 'Jonah Pike', 'Local government reporter', ['council', 'news'], 'Covers the council, planning, transport and the river. Sits in every full council meeting, usually at the back.'],
  ['aiyana-brooks', 'Aiyana Brooks', 'Education reporter', ['schools', 'news'], 'Writes about schools, the library and young people in Kettleford. Grew up in Northfield.'],
  ['felix-marr', 'Felix Marr', 'Sport', ['sport'], 'Follows Kettleford Town home and away, and the cricket club from April. Has missed four home games in nine seasons.'],
  ['hana-okoye', 'Hana Okoye', 'Photographer', ['news', 'culture'], 'Takes most of the photos in the Ledger. Her pictures of the Kett in flood ran in two national papers.'],
  ['theo-lindgren', 'Theo Lindgren', 'Business and culture', ['business', 'culture'], 'Covers shops, markets and what is on. Writes the High Street Lives series.'],
]
const FACES: [string, string][] = [['#e6c3a1', '#3b2a20'], ['#c58c62', '#1f1a17'], ['#f0d0b4', '#b8742f'], ['#8d5a3b', '#1b1512'], ['#e9c9a9', '#6b6b6b'], ['#d7a77f', '#4a2f22']]
const face = (i: number) => {
  const [skin, hair] = FACES[i % FACES.length]
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 600 600"><rect width="600" height="600" fill="${['#d9e3ec', '#e8e0d2', '#dfe8dc'][i % 3]}"/><circle cx="300" cy="250" r="120" fill="${skin}"/><path d="M180 240 Q300 90 420 240 Q420 150 300 130 Q180 150 180 240 Z" fill="${hair}"/><rect x="170" y="400" width="260" height="200" rx="110" fill="${['#3c5d8a', '#4d7a6b', '#7a4b3a'][i % 3]}"/></svg>`
}

/** [id, title, code, colour, description] */
const SECTIONS: [string, string, string, string, string][] = [
  ['news', 'News', 'NEWS', '#1f4e79', 'What happened in Kettleford and the Kett valley today.'],
  ['council', 'Council', 'CNCL', '#5b3f8c', 'The town and county councils: budgets, planning, roads and the people who decide.'],
  ['schools', 'Schools', 'SCHL', '#2f7d5b', 'Schools, nurseries and the library, and the families who use them.'],
  ['business', 'Business', 'BUSN', '#a0522d', 'Shops, markets, jobs and the high street.'],
  ['sport', 'Sport', 'SPRT', '#b8322a', 'Kettleford Town, the cricket club and grassroots sport.'],
  ['culture', 'Culture', 'CULT', '#8a6d1f', 'The Corn Exchange, festivals, music and what is on this week.'],
  ['opinion', 'Opinion', 'OPIN', '#555555', 'Columns and letters. Opinion pieces are the writer\'s view, not the Ledger\'s.'],
]
/** [id, title] */
const TAGS: [string, string][] = [
  ['roadworks', 'Roadworks'], ['buses', 'Buses'], ['river-kett', 'River Kett'], ['flooding', 'Flooding'], ['council-budget', 'Council budget'],
  ['libraries', 'Libraries'], ['kettleford-town-fc', 'Kettleford Town FC'], ['high-street', 'High street'], ['markets', 'Markets'],
  ['corn-exchange', 'Corn Exchange'], ['primary-schools', 'Primary schools'], ['secondary-schools', 'Secondary schools'], ['allotments', 'Allotments'],
  ['mill-lane', 'Mill Lane'], ['care-homes', 'Care homes'],
]

/** The day offset of the first `weekday` (0 Sunday … 6 Saturday) at or after `from` days from the seed. */
function weekdayFrom(k: UseCaseKit, from: number, weekday: number): number {
  let d = from
  while (new Date(`${k.day(d)}T12:00:00Z`).getUTCDay() !== weekday) d++
  return d
}
/** "Monday 4 January", `days` from the seed. */
const longDate = (k: UseCaseKit, days: number) => new Date(`${k.day(days)}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
/** "Tuesday", `days` from the seed. */
const dayName = (k: UseCaseKit, days: number) => new Date(`${k.day(days)}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })
/** "4 January". */
const shortDate = (k: UseCaseKit, days: number) => new Date(`${k.day(days)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })
/** "January". */
const monthOf = (k: UseCaseKit, days: number) => new Date(`${k.day(days)}T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' })
/** An ISO time `days` from the seed at hh:mm UTC. */
const atTime = (k: UseCaseKit, days: number, hour: number, minute = 0) => { const d = new Date(k.at(days, hour)); d.setUTCMinutes(minute); return d.toISOString() }

/** Paragraphs: "## " starts a subheading, "> " a quote. */
const text = (k: UseCaseKit, lines: string[]) => lines.map((l) => (l.startsWith('## ') ? k.block(l.slice(3), 'h2') : l.startsWith('> ') ? k.block(l.slice(2), 'blockquote') : k.block(l)))

interface Story {
  id: string; title: string; format: string; byline: [string, string?][]; sections: string[]; tags: string[]
  standfirst: string; pic?: PictureKey; caption?: string; body: string[]
  published?: number; plannedFor?: number; series?: [string, number]; legal?: string; placement?: string
  newsletterHeadline?: string; newsletterTeaser?: string; seo?: Record<string, unknown>
}

/** Everything the desk wrote, with its dates relative to the seed. */
function stories(k: UseCaseKit): Story[] {
  const closes = weekdayFrom(k, 14, 1) // a Monday at least two weeks out
  const dropIn = weekdayFrom(k, 3, 4) // the next Thursday
  const year = Number(k.day(0).slice(0, 4)) + 1
  const budgetYear = `${year}/${String((year + 1) % 100).padStart(2, '0')}`
  return [
    { id: 'bridge-street-closure', title: `Bridge Street bridge to close for six weeks in ${monthOf(k, closes)}`, format: 'News', published: -1, placement: 'lead',
      byline: [['jonah-pike'], ['hana-okoye', 'photos']], sections: ['council', 'news'], tags: ['roadworks', 'buses', 'river-kett'], pic: 'bridge',
      caption: 'The middle arch of the Bridge Street bridge, where water gets into the stonework.',
      standfirst: `Repairs to the arches will close the bridge to traffic from ${shortDate(k, closes)}. Buses go via Mill Lane.`,
      newsletterHeadline: 'Bridge Street bridge closes for six weeks', newsletterTeaser: 'Cars, buses and bicycles are off the bridge while the arches are repaired. Pedestrians keep a fenced path, and the 41 bus takes ten minutes longer.',
      seo: { metaTitle: 'Bridge Street bridge closes for six weeks of repairs', metaDescription: `The Bridge Street bridge in Kettleford closes to traffic from ${shortDate(k, closes)} for six weeks of repairs. Diversions, buses and the drop-in session.`, focusKeyphrase: 'Bridge Street bridge closure' },
      body: [
        `Bridge Street bridge will close to cars, buses and bicycles from ${longDate(k, closes)} for six weeks, while the council repairs the arches and resurfaces the road.`,
        'Pedestrians can still cross on a fenced path on the upstream side. The 41 bus will run along Mill Lane and Station Road instead, adding about ten minutes to the journey into the centre.',
        '## Why the work is needed',
        'An inspection three months ago found water getting into the middle arch, and loose stones on the downstream face. The council\'s engineers say the bridge is safe today, but that a second winter without repairs would mean a longer closure later.',
        'The work costs 1.2 million pounds, paid from the county\'s roads budget. The contractor, Asterby Civil, will work from 7:30 to 18:00 on weekdays, with no work at weekends.',
        '## What changes for you',
        'Drivers coming from the north should use the ring road and the Station Road junction. The car park on Bridge Street stays open and is reached from the town side.',
        'Shops on the far side of the bridge say they worry about losing passing trade. The council will put up signs telling visitors they are open, and the Chamber of Trade plans a weekend of offers in the second week.',
        '> Six weeks is the shortest time the contractor could give us. We timed it to miss the market weekends and the exams.',
        'That was Councillor Ruth Adeyemi, who chairs the transport committee.',
        '## What comes next',
        `Residents can ask questions at a drop-in session in the town hall on ${longDate(k, dropIn)}, from 16:00 to 19:00. The council will publish weekly updates on its website while the bridge is closed.`,
      ] },
    { id: 'market-returns', title: 'Makers\' market returns to the square with 64 stalls', format: 'News', published: -3, placement: 'top',
      byline: [['theo-lindgren'], ['hana-okoye', 'photos']], sections: ['business', 'culture'], tags: ['markets', 'high-street'], pic: 'market',
      standfirst: 'Opening night is Friday, with late shopping until 21:00 every Thursday.',
      body: [
        'The makers\' market is back on the square from Friday, with 64 stalls, eleven more than last year. Most are from the Kett valley: cheese from Asterby, wool from the Harwick farms, and the cider press that ran out by 19:00 on the first night last time.',
        'Stalls open from 10:00 to 18:00, and until 21:00 on Thursdays. The square is closed to cars for the whole run, and the short-stay car park on Corn Street is free after 16:00.',
        '## A waiting list for the first time',
        'The organisers, the Kettleford Chamber of Trade, turned down 30 applications. "We could have filled the square twice," said its chair, Polly Hatch. Traders from the high street get the stalls nearest the shops, so visitors walk past their doors.',
        'Pitch fees stay at 40 pounds a day. The chamber says the money pays for the lights, the stewards and the cleaning, and that it does not make a profit on the market.',
      ] },
    { id: 'northfield-new-head', title: 'Northfield Primary names its new head teacher', format: 'News', published: -4,
      byline: [['aiyana-brooks']], sections: ['schools'], tags: ['primary-schools'], pic: 'school',
      standfirst: 'Grace Whitlow, deputy head for six years, takes over in April.',
      body: [
        'Northfield Primary has appointed Grace Whitlow as its head teacher. She has been deputy head for six years and takes over in April, when Martin Feld retires after 19 years in charge.',
        'The governors interviewed four candidates over two days. Pupils from the school council asked each of them three questions, including what they would do about the playground drains.',
        '> I know the children, the families and the drains. I am not going to change what works.',
        'Ms Whitlow taught at schools in Harwick and Asterby before Northfield. The school was rated good at its last inspection, and its 312 places are full for September.',
      ] },
    { id: 'kettleford-town-cup-run', title: 'Kettleford Town reach the county cup quarter-finals', format: 'News', published: -5,
      byline: [['felix-marr']], sections: ['sport'], tags: ['kettleford-town-fc'], pic: 'football',
      standfirst: 'A late header from Sam Osei settled a cold night at Mill Field.',
      body: [
        `Kettleford Town are in the quarter-finals of the county cup for the first time in eight seasons, after a 2-1 win over Asterby Rovers at Mill Field on ${dayName(k, -6)} night.`,
        'Rovers led at half-time through a penalty. Kofi Mensah levelled with a low shot after an hour, and Sam Osei headed in a corner from Liam Byrne with four minutes left.',
        'A crowd of 612 watched, the biggest at Mill Field this season. The club sold out of pies before kick-off.',
        '## Harwick next',
        'The draw sends Town to Harwick, who play two divisions higher. The tie is the week after next, and the club will run a coach for supporters.',
      ] },
    { id: 'council-budget', title: `Council sets out a ${budgetYear} budget with two library hours cut`, format: 'Analysis', published: -6, placement: 'top',
      byline: [['jonah-pike'], ['mira-castell', 'editing']], sections: ['council', 'news'], tags: ['council-budget', 'libraries'], pic: 'council',
      standfirst: 'The draft budget keeps all three libraries open but shortens Saturday hours.',
      body: [
        `The town council's draft budget for ${budgetYear} keeps all three of Kettleford's libraries open, but closes them two hours earlier on Saturdays, at 13:00 instead of 15:00.`,
        'The change saves 38,000 pounds a year. The council has to find 1.4 million in savings, after its grant from the county fell for the third year running.',
        '## Where the rest of the money comes from',
        'Car parking charges rise by 20 pence an hour in the town centre. Garden waste collections move from every two weeks to every three weeks in winter. Council tax goes up by 4.9 %, the most the council can raise it without a local vote.',
        'Grants to the Corn Exchange and the youth club stay the same. The council will sell the empty depot on Station Road, which it values at 600,000 pounds.',
        '## What happens now',
        'The draft is open for comments for four weeks. Full council votes on the final budget at the end of February.',
      ] },
    { id: 'corn-exchange-season', title: 'The Corn Exchange announces a new season of 22 shows', format: 'Preview', published: -8,
      byline: [['theo-lindgren']], sections: ['culture'], tags: ['corn-exchange'], pic: 'theatre',
      standfirst: 'Comedy, two touring operas and the youth theatre\'s first musical.',
      body: [
        'The Corn Exchange has announced 22 shows for its new season, its biggest programme since the theatre reopened after the roof repairs.',
        'Two touring opera companies visit: a Tosca with a cast of 14 and a children\'s Magic Flute that lasts an hour. The comedy nights move from Thursdays to Fridays, after the bar asked for it.',
        'The Kettleford Youth Theatre puts on its first musical, a version of Bugsy Malone with 40 young people from the town. Tickets for it cost 8 pounds.',
        'Booking opens online on Monday at 10:00 and at the box office at noon. Members of the friends\' scheme can book from Saturday.',
      ] },
    { id: 'hollins-bakery-90', title: 'Hollins bakery turns 90 with the same sourdough starter', format: 'Feature', published: -10, series: ['high-street-lives', 2],
      byline: [['theo-lindgren'], ['hana-okoye', 'photos']], sections: ['business'], tags: ['high-street'], pic: 'bakery',
      standfirst: 'Three generations of the Hollins family have baked on Corner Street since the bakery opened.',
      body: [
        'At 4:30 every morning, Ruth Hollins feeds a jar of flour and water that her grandfather started when the bakery opened, ninety years ago this month.',
        'The starter has moved house twice. During the 1968 flood it spent a week in a neighbour\'s airing cupboard on Hill Road. "It is the only member of staff who has never had a day off," Ruth says.',
        '## Bread, then cake, then bread again',
        'Her father switched to sliced white in the 1970s, when that was what people wanted. Ruth went back to sourdough in 2009 and now sells about 300 loaves on a Saturday.',
        'The shop employs nine people. The rent is the biggest worry: it has doubled in ten years. Ruth says the bakery will see its hundredth birthday if the landlord lets it.',
      ] },
    { id: 'flood-warning-kett', title: 'Flood warning on the Kett lifted after three days', format: 'News', published: -13,
      byline: [['jonah-pike'], ['aiyana-brooks', 'contributor']], sections: ['news'], tags: ['river-kett', 'flooding', 'mill-lane'], pic: 'river',
      standfirst: 'Water reached the meadow paths but no homes were flooded.',
      body: [
        'The flood warning for the River Kett at Kettleford was lifted late last night, three days after heavy rain upstream raised the river by almost two metres.',
        'Water covered the riverside meadow and the footpath to Kett Mill. Mill Lane was closed for two days, and volunteers handed out 400 sandbags from the fire station.',
        'The Environment Agency says the flood wall on Mill Lane held. The river peaked 30 centimetres below its top two days ago.',
        'Residents can report damage to the council\'s flood line. The council will clear the meadow paths this week.',
      ] },
    { id: 'library-late-opening', title: 'Opinion: the library is worth two more hours on Saturdays', format: 'Opinion', published: -2,
      byline: [['mira-castell']], sections: ['opinion', 'council'], tags: ['libraries', 'council-budget'],
      standfirst: 'Cutting Saturday hours saves little and costs the readers who can only come at weekends.',
      body: [
        'The council wants to close the libraries at 13:00 on Saturdays. It would save 38,000 pounds, about a quarter of one per cent of the savings it has to find.',
        'Saturday afternoon is when working parents bring their children, and when the computers are busiest. The library\'s own counts show 140 visits between 13:00 and 15:00 on an average Saturday at the central branch alone.',
        'There are other ways to find the money. The council could close one branch an hour earlier on a weekday, when the counts are lowest. It could ask the friends of the library, who raised 12,000 pounds last year, to pay for the Saturday staff.',
        'The budget is open for comments for four weeks. If you use the library on a Saturday, tell the council. It counts the replies.',
      ] },
    { id: 'hardware-shop-40', title: 'Forty years behind the counter at Pratt\'s hardware', format: 'Feature', published: -24, series: ['high-street-lives', 1],
      byline: [['theo-lindgren'], ['hana-okoye', 'photos']], sections: ['business'], tags: ['high-street'], pic: 'hardware',
      standfirst: 'Dennis Pratt still sells screws by the one, and he still knows which drawer they are in.',
      body: [
        'Dennis Pratt opened his hardware shop on Corner Street with a loan from his uncle and a van he bought from the gas board. Forty years later he still opens at 8:00, six days a week.',
        'The shop has 1,100 small wooden drawers. Customers bring in a broken hinge or an odd screw, and Dennis finds its match. "People can buy a box of a hundred online. They come here when they need one," he says.',
        '## The shop after Dennis',
        'His daughter Kerry runs the online orders, which now make up a fifth of the takings. She plans to keep the drawers.',
      ] },
  ] satisfies Story[]
}

/** Drafts: planned stories, one for legal, one scheduled, one under embargo, the next part of a series. */
function drafts(k: UseCaseKit): Story[] {
  return [
    { id: 'bus-41-timetable', title: 'The 41 bus gets a new timetable next month', format: 'News', plannedFor: 6,
      byline: [['jonah-pike']], sections: ['news'], tags: ['buses'], pic: 'bus',
      standfirst: 'Buses every 20 minutes on weekdays, and a later last bus on Fridays.',
      body: ['Kett Valley Buses will run the 41 every 20 minutes on weekdays from the start of next month, up from every half hour.', 'The last bus from the town centre on Fridays leaves at 23:40 instead of 22:10. Sunday services stay hourly.', '[Waiting for the operator\'s figures on passenger numbers.]'] },
    { id: 'allotments-waiting-list', title: 'Mill Lane allotments: the waiting list is now four years', format: 'News', plannedFor: 9,
      byline: [['aiyana-brooks']], sections: ['news'], tags: ['allotments', 'mill-lane'], pic: 'allotment',
      standfirst: 'Ninety-one names for 38 plots. The council looks at a second site.',
      body: ['There are 91 names on the waiting list for the 38 plots at Mill Lane. The newest name will wait about four years.', 'The council is looking at the field behind the old depot on Station Road as a second site.'] },
    { id: 'cup-quarter-final-preview', title: 'Cup quarter-final: what Kettleford Town need to beat Harwick', format: 'Preview', plannedFor: 12,
      byline: [['felix-marr']], sections: ['sport'], tags: ['kettleford-town-fc'], pic: 'football',
      standfirst: 'The manager on injuries, the away end and a sell-out at Mill Field.',
      body: ['Town travel to Harwick with two first-choice defenders out and 380 supporters on the coaches.'] },
    { id: 'kett-valley-in-pictures', title: 'The Kett valley in pictures: a season on the river', format: 'Photo essay', plannedFor: 20,
      byline: [['hana-okoye', 'photos'], ['mira-castell']], sections: ['culture'], tags: ['river-kett'], pic: 'weir',
      standfirst: 'Floods, a cup run and the market: three months in twelve photos.',
      body: ['[Hana to choose the twelve photos. Captions of no more than 40 words each.]'] },
    { id: 'cobbler-mill-lane', title: 'The cobbler of Mill Lane mends 60 pairs a week', format: 'Feature', plannedFor: 16, series: ['high-street-lives', 3],
      byline: [['theo-lindgren']], sections: ['business'], tags: ['high-street', 'mill-lane'],
      standfirst: 'Ade Bello learned the trade in Lagos and has kept Kettleford walking for twelve years.',
      body: ['Ade Bello\'s shop on Mill Lane is two metres wide. In it he mends about 60 pairs of shoes a week, cuts keys and engraves the cups for the bowls club.', 'He learned the trade from his uncle in Lagos and came to Kettleford twelve years ago.', '[Photos booked with Hana for Tuesday morning.]'] },
    { id: 'care-home-inspection', title: 'Riverside House care home rated inadequate by inspectors', format: 'News', plannedFor: 3, legal: 'requested',
      byline: [['jonah-pike']], sections: ['news'], tags: ['care-homes'],
      standfirst: 'Inspectors found too few staff at night and medicines recorded late. The owners say they have hired four carers.',
      body: [
        'Inspectors have rated Riverside House, a care home for 42 residents on the Harwick road, inadequate, and placed it in special measures.',
        'Their report found too few staff on night shifts on two of the three nights they visited, and medicines given but not recorded until the next morning.',
        '[Waiting for the owners\' full statement. Do not name the staff members in the report.]',
      ] },
    { id: 'bank-holiday-hours', title: 'Shops, buses and bins: bank holiday opening hours in Kettleford', format: 'Explainer',
      byline: [['theo-lindgren']], sections: ['news', 'business'], tags: ['buses', 'high-street'], pic: 'bakery',
      standfirst: 'What is open on Monday, which buses run and when the bins are collected.',
      newsletterHeadline: 'What is open on the bank holiday', newsletterTeaser: 'The supermarkets keep shorter hours, the 41 runs a Sunday service and Monday\'s bins move to Tuesday.',
      body: [
        '## Shops', 'The supermarkets on Station Road open from 10:00 to 16:00. Hollins bakery opens until noon. Most shops on Corner Street are closed.',
        '## Buses', 'The 41 runs the Sunday timetable, every hour from 9:10.',
        '## Bins', 'Monday\'s collections move to Tuesday, and the rest of the week moves one day later. The recycling centre is open from 9:00 to 16:00.',
      ] },
    { id: 'school-places', title: 'Secondary school places: 94 % of Kettleford children get their first choice', format: 'News',
      byline: [['aiyana-brooks']], sections: ['schools', 'news'], tags: ['secondary-schools'], pic: 'school',
      standfirst: 'The county publishes the offers at 9:00. The Ledger has them in advance, under embargo.',
      body: [
        '94 % of Kettleford children starting secondary school in September have a place at their first-choice school, up from 89 % last year.',
        'Every child who applied on time has a place at one of their three choices. Kett Valley Academy had 410 applications for 240 places.',
        'The county says the new block at the academy, which opens in September, added 60 places.',
        'Families can appeal until the end of next month. The Ledger will publish a guide to appeals next week.',
      ] },
  ] satisfies Story[]
}

/** The River Kett series: three parts that go live together with the series page, held in a scheduled release. */
function riverSeries(k: UseCaseKit, pic: Record<string, ImageValue>) {
  const part = (id: string, n: number, title: string, standfirst: string, byline: [string, string?][], image: ImageValue | undefined, body: string[]) =>
    ({ id, document: storyDoc(k, { id, title, format: 'Feature', byline, sections: ['news'], tags: ['river-kett'], standfirst, body, series: ['river-kett', n] }, pic, image) })
  return [
    part('who-looks-after-the-kett', 1, 'Who looks after the Kett?', 'Four bodies share the river through Kettleford. None of them is in charge of all of it.', [['jonah-pike']], pic.river, [
      'The Environment Agency looks after the flood wall. The county looks after the bridges. The council owns the meadow, and the Kett Mill estate owns the weir and the river bed beside it.',
      'When the meadow paths flooded, residents rang all four. This series asks each of them what they do, and what they will do next winter.',
    ]),
    part('mill-lane-flood-wall', 2, 'The flood wall on Mill Lane, ten years on', 'It held again this winter. The agency says it needs 300,000 pounds of repairs within five years.', [['jonah-pike'], ['hana-okoye', 'photos']], pic.river, [
      'The flood wall on Mill Lane was built after the floods of ten years ago. It has held back the river four times since.',
      'An inspection this year found cracks in two of its sections. The agency says the wall is sound, but that the repairs cannot wait for another decade.',
    ]),
    part('swimming-in-the-kett', 3, 'Swimming in the Kett: what the water tests show', 'Volunteers tested the water at the weir every week of the summer. Two weeks in three it was safe to swim.', [['aiyana-brooks'], ['hana-okoye', 'photos']], pic.weir, [
      'The Kett Wild Swimmers tested the water below Kett Mill weir every Saturday from May to September. On 14 of the 21 Saturdays, it met the standard for bathing water.',
      'The bad weeks all came after heavy rain, when the sewage works upstream overflowed into the river. The water company says it will spend 2 million pounds on the works by the end of next year.',
    ]),
  ]
}

/** A story as a document, without its publishing dates. */
function storyDoc(k: UseCaseKit, s: Story, pic: Record<string, ImageValue>, image = s.pic ? pic[s.pic] : undefined): Record<string, unknown> {
  return {
    title: s.title, slug: slug(s.id), format: s.format,
    byline: s.byline.map(([person, role = 'author']) => ({ _type: 'bylineCredit', _key: `${person}-${role}`, person: ref(person), role })),
    sections: s.sections.map((id) => k.ref(id)), primarySection: ref(s.sections[0]),
    tags: s.tags.map((id) => k.ref(`tag-${id}`)),
    standfirst: s.standfirst,
    ...(image ? { mainImage: { ...image, ...(s.caption ? { caption: s.caption } : {}), credit: s.byline.find(([, r]) => r === 'photos') ? 'Hana Okoye' : 'The Kettleford Ledger' } } : {}),
    body: text(k, s.body),
    ...(s.series ? { series: ref(s.series[0]), seriesPart: s.series[1] } : {}),
    legal: s.legal ?? 'none',
    ...(s.placement ? { placement: s.placement } : {}),
    ...(s.newsletterHeadline ? { newsletterHeadline: s.newsletterHeadline } : {}),
    ...(s.newsletterTeaser ? { newsletterTeaser: s.newsletterTeaser } : {}),
    ...(s.seo ? { seo: s.seo } : {}),
  }
}

/** Creates and publishes documents as `by`, keeping their dates (a minor change: the publish does not touch Updated). */
function publishAsIs(k: UseCaseKit, docs: Doc[], by: PersonKey) {
  const create: Action[] = docs.map(({ _id, _type, ...attributes }) => ({ actionType: 'create', type: _type, id: _id, attributes }))
  k.actions(create, by)
  k.actions(docs.map((d): Action => ({ actionType: 'publish', id: d._id, minorChange: true })), by)
}

/** News tips as readers sent them, then checked by the desk. */
const TIPS = [
  { status: 'new', hoursAgo: 2, page: '/tell-us',
    fields: { name: 'Gwen Morley', email: 'gwen.morley@example.com', area: 'Mill Lane and the river', canName: true,
      tip: 'The handrail on the footbridge by the weir has been broken for three weeks. Someone tied it up with blue rope. My grandson nearly went through it on Sunday.' } },
  { status: 'new', hoursAgo: 6, page: '/tell-us',
    fields: { name: 'Raj Kapoor', email: 'raj.k@example.com', phone: '+44 7700 900412', area: 'Northfield', canName: false,
      tip: 'The new warehouse behind Northfield Road runs lorries all night. We counted 23 between midnight and 5:00 on Tuesday. The planning permission said no deliveries after 22:00.' } },
  { status: 'checking', hoursAgo: 26, page: '/tell-us', assignee: 'mira' as const, followUp: 1, note: 'Rang the school office. The head confirms the breakfast club closes after half term; a statement to parents goes out Friday. Story for Aiyana.',
    fields: { name: 'Sarah Lyle', email: 'sarah.lyle@example.com', area: 'Northfield', canName: false,
      tip: 'Parents at Northfield Primary were told the breakfast club is closing because they cannot find staff. About 40 children use it. Nobody has said what we are supposed to do at 7:45.' } },
  { status: 'story', hoursAgo: 70, page: '/tell-us', assignee: 'kenji' as const, note: 'Commissioned: Aiyana is writing it (Mill Lane allotments draft, planned next week).',
    fields: { name: 'Tom Ellery', email: 'tom.ellery@example.com', area: 'Mill Lane and the river', canName: true,
      tip: 'I have been on the Mill Lane allotments waiting list for three years. The council told me last week there are still more than 80 people ahead of me. Is anyone looking for more land?' } },
  { status: 'no_story', hoursAgo: 140, page: '/tell-us', assignee: 'kenji' as const, note: 'A parking ticket the council has already cancelled. Thanked him, no story.',
    fields: { name: 'Bernard Quist', email: 'b.quist@example.com', area: 'Kettleford town centre', canName: true,
      tip: 'I got a parking ticket on Corn Street while the machine was broken. The council should not be fining people for its own broken machines.' } },
]

export const blog: UseCase = {
  key: 'blog', case: 'blog', name: 'News magazine',
  summary: 'The Kettleford Ledger, a local news magazine: stories with bylines, sections, tags and series, a story under embargo, a scheduled publish, a scheduled series launch, corrections for readers, planned drafts in the calendar, newsletters, news tips from readers and feeds per section and author.',
  private: false,
  modules: ['feeds', 'workspace.comments', 'forms', 'ai', 'workspace.discussions', 'workspace.notes'],
  plugins: ['seo.images'],
  pins: ['calendar', 'discussions'],
  members: { mira: 'editor', kenji: 'editor', sofia: 'contributor', leo: 'contributor', sam: 'developer', priya: 'admin', ines: 'viewer' },
  settings: {
    timeZone: TZ,
    sites: [{ id: 'main', name: SITE, url: 'https://www.example.com' }],
    i18n: {
      languages: [{ id: 'en', tag: 'en-GB', title: 'English', nativeName: 'English', enabled: true }],
      defaultLanguage: 'en',
      routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
      permalinks: {
        post: { pattern: '/news/{slug}', archive: true },
        section: { pattern: '/sections/{slug}', archive: true },
        tag: { pattern: '/tags/{slug}', archive: true },
        author: { pattern: '/people/{slug}', archive: true },
        series: { pattern: '/series/{slug}', archive: true },
      },
    },
    feeds: { terms: true, authors: true, title: SITE, description: 'News from Kettleford and the Kett valley.' },
  },
  async seed(k) {
    k.schema(BLOG_SCHEMA)
    k.formSettings('newsTip', { retentionDays: 182, notify: { emails: ['newsdesk@example.com'] },
      statuses: [{ value: 'new', title: { en: 'New' }, color: 'blue' }, { value: 'checking', title: { en: 'Checking' }, color: 'amber' },
        { value: 'story', title: { en: 'Story commissioned' }, color: 'green' }, { value: 'no_story', title: { en: 'No story' }, color: 'gray' }, { value: 'spam', title: { en: 'Spam' }, color: 'gray' }] })
    const pic = await k.pictures({
      ...PICTURES,
      ...Object.fromEntries(AUTHORS.map(([id, name], i) => [`face-${id}`, { svg: face(i), alt: `Drawn portrait of ${name}`, title: name }])),
    })

    // People, sections, tags and the site settings: the desk's furniture, set up by the editor.
    k.publish([
      ...AUTHORS.map(([id, name, role, beat, bio]): Doc => ({ _id: id, _type: 'author', name, slug: slug(id), role, bio, email: `${id.split('-')[0]}@example.com`,
        beat: beat.map((s) => k.ref(s)), photo: pic[`face-${id}`] })),
      ...SECTIONS.map(([id, title, code, color, description], i): Doc => ({ _id: id, _type: 'section', title, slug: slug(id), code, color, description, order: (i + 1) * 10 })),
      ...TAGS.map(([id, title], i): Doc => ({ _id: `tag-${id}`, _type: 'tag', title, slug: slug(id), order: (i + 1) * 10 })),
      { _id: 'high-street-lives', _type: 'series', title: 'High Street Lives', slug: slug('high-street-lives'), status: 'running', editor: ref('theo-lindgren'),
        description: 'The people who keep Kettleford\'s high street open: one shop, one family, one story a month.', image: pic.hardware },
      { _id: 'siteSettings', _type: 'siteSettings', siteName: SITE, tagline: 'News from Kettleford and the Kett valley', newsdeskEmail: 'newsdesk@example.com',
        correctionsPolicy: 'When we get something wrong, we correct the story and say so at the end of it, with the date. A typo is fixed without a note. A correction that changes the meaning of a story is also listed on this page.',
        seo: { siteName: SITE, tagline: 'News from Kettleford and the Kett valley', kind: 'organization', description: 'News from Kettleford and the Kett valley, published every weekday.', image: pic.bridge } },
    ], 'mira')

    // The published stories, with their real publish times; most went out at 7:30, the opinion piece at noon.
    const published = stories(k)
    const asDoc = (s: Story): Doc => {
      const at = atTime(k, s.published!, s.format === 'Opinion' ? 12 : 7, s.format === 'Opinion' ? 0 : 30)
      return { _id: s.id, _type: 'post', ...storyDoc(k, s, pic), publishedAt: at, updatedAt: at }
    }
    publishAsIs(k, published.filter((s) => ['council', 'opinion'].includes(s.sections[0])).map(asDoc), 'mira')
    publishAsIs(k, published.filter((s) => !['council', 'opinion'].includes(s.sections[0])).map(asDoc), 'kenji')

    // Notes for readers: a correction and an update, each published with its change (Updated moves to the note's time).
    const flooded = atTime(k, -12, 10, 15), lateNight = atTime(k, -2, 15, 40)
    k.actions([
      { actionType: 'edit', id: 'flood-warning-kett', patch: { set: { standfirst: 'Water reached the meadow paths and two cellars on Mill Lane, but no homes were flooded.', updatedAt: flooded } } },
      { actionType: 'addCorrection', id: 'flood-warning-kett', kind: 'correction', date: flooded, text: 'An earlier version said no buildings were affected. Two cellars on Mill Lane took in water.' },
      { actionType: 'publish', id: 'flood-warning-kett', minorChange: true },
    ], 'mira')
    k.actions([
      { actionType: 'edit', id: 'market-returns', patch: { set: { standfirst: 'Opening night is Friday, with late shopping until 21:00 every Thursday and a food court on the green.', updatedAt: lateNight } } },
      { actionType: 'addCorrection', id: 'market-returns', kind: 'update', date: lateNight, text: 'Added the food court on the green, which the organisers confirmed today.' },
      { actionType: 'publish', id: 'market-returns', minorChange: true },
    ], 'kenji')

    // A change waiting in the draft of the bridge story: the reopening date. Publishing it asks "What changed?".
    const reopens = weekdayFrom(k, 14, 1) + 42
    const bridge = k.app.store.load(k.ctx.ds).get('bridge-street-closure') as unknown as { body: Record<string, unknown>[] }
    k.actions([{ actionType: 'edit', id: 'bridge-street-closure', patch: { set: {
      standfirst: `Repairs to the arches will close the bridge to traffic from ${shortDate(k, weekdayFrom(k, 14, 1))} until ${shortDate(k, reopens)}. Buses go via Mill Lane.`,
      body: [bridge.body[0], k.block(`The council confirmed today that the bridge reopens on ${longDate(k, reopens)}.`), ...bridge.body.slice(1)],
    } } }], 'kenji')

    // Drafts: planned stories, one waiting for legal, one scheduled, one under embargo, and a part a contributor wrote.
    const plan = drafts(k)
    const draftDoc = (s: Story): Doc => ({ _id: s.id, _type: 'post', ...storyDoc(k, s, pic), ...(s.plannedFor !== undefined ? { plannedFor: k.day(s.plannedFor) } : {}) })
    const embargo = atTime(k, 3, 8)
    k.draft(plan.filter((s) => !['cobbler-mill-lane', 'school-places'].includes(s.id)).map(draftDoc), 'kenji')
    k.draft(plan.filter((s) => s.id === 'cobbler-mill-lane').map(draftDoc), 'sofia')
    k.draft(plan.filter((s) => s.id === 'school-places').map((s) => ({ ...draftDoc(s), embargoUntil: embargo })), 'mira')
    const rel = releases(k.app)
    const desk = k.as('mira')
    rel.scheduleDocument(desk, { documentId: 'bank-holiday-hours', action: 'publish', at: atTime(k, 2, 6), timezone: TZ })
    rel.scheduleDocument(desk, { documentId: 'school-places', action: 'publish', at: embargo, timezone: TZ })

    // A series launched in one piece: the series page and its three parts, held in a release scheduled for Saturday morning.
    const launchDay = weekdayFrom(k, 4, 6)
    const launch = rel.create(desk, { title: 'The River Kett series', description: 'Three parts and the series page go live together on Saturday morning.' })
    rel.putVersion(desk, launch.id, 'river-kett', { type: 'series', document: { title: 'The River Kett', slug: slug('river-kett'), status: 'running', editor: ref('jonah-pike'),
      description: 'Who looks after the river through Kettleford, what the flood wall needs and whether the water is clean enough to swim in.', image: pic.weir } })
    for (const p of riverSeries(k, pic)) rel.putVersion(desk, launch.id, p.id, { type: 'post', document: { ...p.document, publishedAt: atTime(k, launchDay, 7) } })
    rel.update(desk, launch.id, { summary: 'Adds the series The River Kett and its three parts: who looks after the river, the Mill Lane flood wall and the water tests at the weir. Nothing is taken offline.' })
    rel.schedule(desk, launch.id, { publishAt: atTime(k, launchDay, 7), timezone: TZ })

    // Newsletters: three morning briefings sent, a weekend read sent, and tomorrow's briefing ready.
    const edition = (id: string, days: number, kind: 'morning' | 'weekend', title: string, preheader: string, intro: string, picks: string[], results?: [number, number, number]): Doc => ({
      _id: id, _type: 'newsletter', title, edition: kind, sendAt: atTime(k, days, kind === 'morning' ? 6 : 8), status: results ? 'sent' : 'ready', preheader, intro,
      stories: picks.map((s) => k.ref(s)), ...(results ? { recipients: results[0], opens: results[1], clicks: results[2] } : {}) })
    k.publish([
      edition('briefing-1', -6, 'morning', 'Budget: what the council wants to cut', 'Library hours, parking charges and garden waste.', 'Good morning. The council published its draft budget last night. Jonah has read all 212 pages so you do not have to.', ['council-budget', 'kettleford-town-cup-run'], [8412, 4127, 1306]),
      edition('weekend-1', -5, 'weekend', 'Ninety years of Hollins bread', 'Plus the Corn Exchange season and a cup run.', 'This weekend: the bakery with a ninety-year-old starter, 22 shows at the Corn Exchange and the best night at Mill Field this season.', ['hollins-bakery-90', 'corn-exchange-season', 'kettleford-town-cup-run'], [8390, 4855, 1712]),
      edition('briefing-2', -3, 'morning', 'The makers\' market is back on the square', '64 stalls and late shopping on Thursdays.', 'Good morning. The square closes to cars from Friday.', ['market-returns', 'northfield-new-head'], [8433, 3960, 1144]),
      edition('briefing-3', -1, 'morning', 'Bridge Street bridge closes for six weeks', 'Diversions, buses and a drop-in session.', 'Good morning. If you cross the Kett to get to work, read this first.', ['bridge-street-closure', 'library-late-opening'], [8461, 4390, 2031]),
    ], 'kenji')
    k.draft([edition('briefing-4', 1, 'morning', 'Why the library matters on a Saturday', 'Mira on the budget, and the latest on the bridge.', 'Good morning. Comments on the budget close in three weeks.', ['library-late-opening', 'bridge-street-closure', 'market-returns'])], 'kenji')

    await k.submissions('newsTip', TIPS.map((t) => ({ ...t, formTitle: 'Tell us what is happening' })))

    k.structure({ title: 'Content', items: [
      { kind: 'document', type: 'siteSettings', title: 'Site settings', icon: 'settings' },
      { kind: 'divider', title: 'Newsroom' },
      { kind: 'type', type: 'post', title: 'Stories', icon: 'newspaper', ordering: [{ field: 'publishedAt', direction: 'desc' }] },
      { kind: 'group', id: 'desk', title: 'Desk', icon: 'list-checks', description: 'What the desk works on today.', children: [
        { kind: 'list', id: 'planned', title: 'Planned', icon: 'calendar', types: ['post'], filter: '!defined(publishedAt) && defined(plannedFor)', ordering: [{ field: 'plannedFor', direction: 'asc' }], badge: 'count' },
        { kind: 'list', id: 'embargoed', title: 'Under embargo', icon: 'lock', types: ['post'], filter: 'defined(embargoUntil) && embargoUntil > now()', badge: { tone: 'warning' } },
        { kind: 'list', id: 'legal', title: 'Waiting for legal', icon: 'scale', types: ['post'], filter: 'legal == "requested"', badge: { tone: 'danger' } },
        { kind: 'list', id: 'corrected', title: 'With notes for readers', icon: 'message-square-warning', types: ['post'], filter: 'count(corrections) > 0', ordering: [{ field: 'updatedAt', direction: 'desc' }] },
      ] },
      { kind: 'dynamic', id: 'by-section', title: 'By section', display: 'folder', source: { taxonomy: 'section' }, child: { kind: 'type', type: 'post', filter: 'references($value)' } },
      { kind: 'type', type: 'series', title: 'Series', icon: 'layers' },
      { kind: 'type', type: 'newsletter', title: 'Newsletters', icon: 'mail', ordering: [{ field: 'sendAt', direction: 'desc' }] },
      { kind: 'divider', title: 'People and sections' },
      { kind: 'type', type: 'author', title: 'People', icon: 'user', ordering: [{ field: 'name', direction: 'asc' }] },
      { kind: 'type', type: 'section', title: 'Sections', icon: 'folder' },
      { kind: 'type', type: 'tag', title: 'Tags', icon: 'tag' },
      { kind: 'divider', title: 'Readers' },
      { kind: 'type', type: 'newsTip', title: 'News tips', icon: 'inbox', badge: { filter: '_submission.status == "new"', tone: 'accent' } },
      { kind: 'divider' },
      { kind: 'link', title: 'Website', url: 'https://www.example.com', icon: 'globe' },
    ] })
    k.views({
      'story-desk': { type: 'post', name: 'Desk', kind: 'table', columns: ['byline', 'primarySection', 'format', 'publishedAt', 'plannedFor', 'legal'], sort: [{ field: '_updatedAt', dir: 'desc' }] },
      'story-covers': { type: 'post', name: 'Covers', kind: 'gallery', cover: 'mainImage', cardSize: 'medium', columns: ['byline', 'publishedAt'], sort: [{ field: 'publishedAt', dir: 'desc' }], filter: [{ field: 'mainImage', op: 'defined' }] },
      'story-calendar': { type: 'post', name: 'Published', kind: 'calendar', date: 'publishedAt', columns: ['byline'] },
      'story-formats': { type: 'post', name: 'By format', kind: 'board', groupBy: 'format', columns: ['byline', 'plannedFor'] },
      'story-sections': { type: 'post', name: 'By section', kind: 'chart', chart: { by: 'sections' } },
      'newsletter-sends': { type: 'newsletter', name: 'Sends', kind: 'table', columns: ['edition', 'sendAt', 'status', 'recipients', 'opens', 'clicks'], sort: [{ field: 'sendAt', dir: 'desc' }] },
      'newsletter-calendar': { type: 'newsletter', name: 'Calendar', kind: 'calendar', date: 'sendAt', columns: ['edition'] },
      'newsletter-opens': { type: 'newsletter', name: 'Opens by edition', kind: 'chart', chart: { by: 'edition', sum: 'opens' } },
      'people-list': { type: 'author', name: 'Masthead', kind: 'gallery', cover: 'photo', cardSize: 'small', columns: ['role'], sort: [{ field: 'name', dir: 'asc' }] },
    }, {
      post: { description: 'Every story of the Ledger. Drafts with a planned date show in the Calendar; a story under embargo cannot be published before its time.' },
      newsletter: { description: 'The morning briefing goes out at 6:00 on weekdays, the weekend read at 8:00 on Saturdays. The email service fills in the results.' },
    })

    k.comment('bridge-street-closure', [
      { by: 'kenji', body: `The council confirmed the reopening date this morning, ${shortDate(k, reopens)}. It is in the draft. @admin can you publish it as an update, so readers get a note?`, field: 'standfirst' },
      { by: 'mira', body: 'Choose Update in the dialog and write one sentence for readers: the council confirmed the reopening date today.' },
    ])
    k.comment('care-home-inspection', [
      { by: 'mira', body: '@admin this needs a legal read before it goes anywhere. The owners have not answered our questions yet, and the report names two staff members.', field: 'body' },
      { by: 'kenji', body: 'Their press office promised a statement by Thursday. I have set the legal check to Waiting for legal.' },
    ])
    k.askReview('sofia', { id: 'cobbler-mill-lane', type: 'post', title: 'The cobbler of Mill Lane mends 60 pairs a week' }, 'Part 3 of High Street Lives. Is the opening strong enough, or should it start in the shop?')
    k.instruction({ slug: 'house-style', title: 'House style', appliesTo: { types: ['post', 'newsletter'] },
      description: 'How the Ledger writes: headlines, numbers, names and embargoes.',
      body: 'Write like a local reporter: plain words, short sentences, British spelling. Headlines in sentence case, no question marks, no more than 80 characters. Numbers as figures from 10, times as 9:00 and 18:30, money in pounds written out ("1.2 million pounds"). Give a person their full name and role on first mention, then the surname. Never use "slams", "blasts" or "shock". Never put figures from a story under embargo into a newsletter teaser or anywhere outside the story itself before the embargo ends.' })

    // The desk's talk and notes: the bank holiday, an embargo question, an opening line; the River Kett launch plan.
    k.discussions({
      categories: [
        { key: 'desk', name: 'News desk', description: 'What we run this week, and who is on it.', color: 'blue' },
        { key: 'standards', name: 'Standards and legal', description: 'Corrections, embargoes and anything that needs the lawyer.', color: 'amber' },
      ],
      threads: [
        { by: 'mira', title: 'Embargoed figures and the morning briefing', category: 'standards', days: -4,
          body: 'The school places story is under embargo until the county publishes. @kenji should the morning briefing mention it at all?',
          replies: [['kenji', 'I would leave it out of the teaser and link it once it is live.', -4], ['mira', 'Yes: no figures in any teaser before the embargo ends. Link it from the next briefing after it publishes.', -3]], answer: 1 },
        { by: 'kenji', title: 'Who covers the desk on the bank holiday?', category: 'desk', days: -2, pinned: true, react: ['mira', '👍'],
          body: 'The bank holiday explainer is scheduled and publishes itself early in the morning. I still need someone on the desk for the day itself. @sofia @leo',
          replies: [['sofia', 'I can take the morning until 13:00.', -2], ['leo', 'I take the afternoon and the football.', -1]] },
        { by: 'sofia', title: 'Cobbler feature: open in the shop or in Lagos?', category: 'desk', days: -1,
          body: 'Part 3 of High Street Lives is in review. Do we open in the shop at 7:00, or with how Ade learned the trade? @mira',
          replies: [['mira', 'In the shop. Readers know it; Lagos is the second paragraph.', -1]], answer: 0 },
      ],
    })
    k.notes({
      notebook: { id: 'notebook-desk', title: 'News desk', icon: '📰', description: 'Plans and checklists of the Ledger desk.', by: 'kenji' },
      notes: [
        { id: 'note-river-series', by: 'kenji', title: 'River Kett series: launch plan', icon: '🌊', days: -3, pinned: true, links: ['flood-warning-kett'],
          body: '- The three parts and the series page go live together in a release on Saturday at 07:00\n- Hana\'s weir photo leads part 3\n- Monday\'s morning briefing links all three parts\n- Ask the Environment Agency for a line on the flood wall repairs' },
        { id: 'note-ledger-ideas', by: 'admin', visibility: 'personal', title: 'Ideas for the new year', icon: '📝', days: -2,
          body: '- A live blog for full council meetings\n- A reader panel for the budget consultation\n- A photo essay slot on the home page' },
      ],
    })

    k.dashboard({
      intro: {
        eyebrow: SITE, title: 'A local news magazine', layout: 'image-right', image: pic.bridge.asset._ref,
        body: 'The Ledger covers Kettleford and the Kett valley. Its newsroom runs here: stories with bylines, sections and tags, planned drafts in the calendar, a story under embargo, a series launch in a scheduled release and news tips from readers.\n\nOpen a story to see the writing canvas, then the calendar to see the week. The desk talks in **Discussions** and plans in **Notes**.',
        ctas: [{ label: 'Open the lead story', url: 'content/post/bridge-street-closure' }, { label: 'Plan the week', url: 'calendar' }],
      },
      sections: [
        { key: 'desk', title: 'The desk', widgets: [
          { key: 'upcoming', widget: 'upcoming', width: 6 },
          { key: 'comments', widget: 'comments-for-you', width: 6 },
          { key: 'blockers', widget: 'publish-blockers', width: 12 },
        ] },
        { key: 'stories', title: 'Stories and readers', widgets: [
          { key: 'sections', widget: 'query', width: 6, title: 'Stories by section', settings: { view: 'story-sections', display: 'chart' } },
          { key: 'tips', widget: 'submissions', width: 6, title: 'News tips' },
          { key: 'desk-table', widget: 'query', width: 12, title: 'Latest on the desk', settings: { view: 'story-desk', display: 'table', limit: 6 } },
        ] },
      ],
    })
  },
}
