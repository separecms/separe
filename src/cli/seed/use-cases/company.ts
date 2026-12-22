// The use case "Company and marketing websites" (separe.dev/use-cases/company): the website of Halvard Acoustics, an
// invented maker of acoustic panels. Pages are built from nine kinds of sections (four with layout variants, one hidden
// and one scheduled on the home page), products and case studies are their own types, a contact form takes requests that
// name the product page they came from, a scheduled release holds a product launch, and the SEO and Share images plugins
// read the same documents. The model and the content follow the use-case page (separe-web, cases/company.ts).
import { defineForm } from '../../../../sdk/forms.js'
import type { FieldDef, MemberDef, SchemaDefinition, TypeDef } from '../../../schema/types.ts'
import { releases } from '../../../releases/service.ts'
import type { Doc, ImageValue, UseCase, UseCaseKit } from './kit.ts'

const SITE = 'Halvard Acoustics'
/** The contact page's path: Contact sits under Company in the page tree. */
const CONTACT = '/company/contact'

// ------------------------------------------------------------------ the schema
const variant = (initial: string, list: { value: string; title: string; description: string }[]): FieldDef =>
  ({ name: 'variant', type: 'string', title: 'Variant', initialValue: initial, options: { layout: 'radio', list } }) as FieldDef

/** The page builder's sections. No preview images: the Studio draws a wireframe of each from its fields. */
const SECTIONS = [
  { type: 'object', name: 'hero', title: 'Hero',
    preview: { category: 'Hero', description: 'The opening banner: a headline, a short pitch and a button.' },
    fields: [
      variant('split', [
        { value: 'centered', title: 'Centered', description: 'Headline centred, no image needed.' },
        { value: 'split', title: 'Split', description: 'Text on the left, a photo on the right.' },
        { value: 'background', title: 'Background photo', description: 'A full-bleed photo behind the headline.' },
      ]),
      { name: 'eyebrow', type: 'string' },
      { name: 'heading', type: 'string', validation: { required: true, max: 80 } },
      { name: 'subheading', type: 'text', options: { rows: 2 } },
      { name: 'image', type: 'image', options: { hotspot: true } },
      { name: 'buttonLabel', type: 'string' },
      { name: 'buttonHref', type: 'string', title: 'Button link' },
    ],
    presets: [
      { title: 'Product launch', description: 'Split layout with a button to the product.', value: { variant: 'split', heading: 'Introducing a new panel', buttonLabel: 'See the panel' } },
      { title: 'Landing page', description: 'Centred headline for a campaign page.', value: { variant: 'centered', heading: 'Better sound for your rooms' } },
    ] },
  { type: 'object', name: 'features', title: 'Features',
    preview: { category: 'Content', description: 'Benefits or steps, each with a title and a short text.' },
    fields: [
      variant('grid', [
        { value: 'grid', title: 'Grid', description: 'Cards side by side, for three or six items.' },
        { value: 'list', title: 'List', description: 'Stacked rows, for steps in order.' },
      ]),
      { name: 'heading', type: 'string' },
      { name: 'items', type: 'array', of: [{ type: 'object', name: 'feature', fields: [
        { name: 'title', type: 'string', validation: { required: true } },
        { name: 'text', type: 'text', options: { rows: 2 } },
      ] }] },
    ] },
  { type: 'object', name: 'stats', title: 'Stats',
    preview: { category: 'Content', description: 'Two to four numbers with a label each.' },
    fields: [
      variant('row', [
        { value: 'row', title: 'Row', description: 'Numbers in a row on the page background.' },
        { value: 'band', title: 'Band', description: 'Numbers on a coloured band.' },
      ]),
      { name: 'heading', type: 'string' },
      { name: 'items', type: 'array', validation: { max: 4 }, of: [{ type: 'object', name: 'stat', fields: [
        { name: 'value', type: 'string', validation: { required: true } },
        { name: 'label', type: 'string', validation: { required: true } },
      ] }] },
    ] },
  { type: 'object', name: 'productGrid', title: 'Product grid',
    preview: { category: 'Products', description: 'Cards of chosen products, with their photo and NRC.' },
    fields: [
      { name: 'heading', type: 'string' },
      { name: 'products', type: 'array', validation: { max: 6 }, of: [{ type: 'reference', to: [{ type: 'product' }] }] },
    ] },
  { type: 'object', name: 'caseStudies', title: 'Case studies',
    preview: { category: 'Proof', description: 'Up to three projects, with the client and the result.' },
    fields: [
      { name: 'heading', type: 'string' },
      { name: 'items', type: 'array', validation: { max: 3 }, of: [{ type: 'reference', to: [{ type: 'caseStudy' }] }] },
    ] },
  { type: 'object', name: 'testimonial', title: 'Testimonial',
    preview: { category: 'Proof', description: 'One quote from a client, with their name and company.' },
    fields: [
      { name: 'quote', type: 'text', validation: { required: true, max: 400 } },
      { name: 'name', type: 'string' },
      { name: 'role', type: 'string' },
    ] },
  { type: 'object', name: 'faq', title: 'FAQ',
    preview: { category: 'Content', description: 'Questions that open to their answers.' },
    fields: [
      { name: 'heading', type: 'string' },
      { name: 'items', type: 'array', of: [{ type: 'object', name: 'question', fields: [
        { name: 'question', type: 'string', validation: { required: true } },
        { name: 'answer', type: 'text', validation: { required: true } },
      ] }] },
    ] },
  { type: 'object', name: 'callToAction', title: 'Call to action',
    preview: { category: 'Call to action', description: 'A short prompt with one button.' },
    fields: [
      variant('banner', [
        { value: 'banner', title: 'Banner', description: 'A full-width band.' },
        { value: 'card', title: 'Card', description: 'A card inside the content column.' },
      ]),
      { name: 'heading', type: 'string', validation: { required: true } },
      { name: 'text', type: 'text', options: { rows: 2 } },
      { name: 'buttonLabel', type: 'string' },
      { name: 'buttonHref', type: 'string', title: 'Button link' },
    ] },
  { type: 'object', name: 'contactForm', title: 'Contact form',
    preview: { category: 'Forms', description: 'The contact form, with a heading and a short intro.' },
    fields: [
      { name: 'heading', type: 'string' },
      { name: 'intro', type: 'text', options: { rows: 2 } },
    ] },
] as MemberDef[]

const CONTENT_SEO = [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }]

export const CONTACT_REQUEST = defineForm({
  name: 'contactRequest', title: 'Contact requests', icon: 'inbox',
  description: 'Quote, sample and installation requests from the website. A request sent from a product page names the product.',
  fields: [
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'company', type: 'string', title: 'Company', max: 200 },
    { name: 'topic', type: 'string', title: 'Topic', required: true, options: { list: ['Quote', 'Samples', 'Installation', 'Something else'] } },
    { name: 'product', type: 'reference', title: 'Product', to: 'product' },
    { name: 'message', type: 'text', title: 'Message', required: true, max: 3000 },
    { name: 'consent', type: 'boolean', consent: true, title: 'I agree that my details are kept for one year to answer my request.' },
  ],
}) as unknown as TypeDef

export const COMPANY_SCHEMA: SchemaDefinition = { types: [
  { name: 'page', type: 'document', title: 'Page', icon: 'file-text', featuredImage: true, tree: { maxDepth: 3 },
    description: 'A page of the website, built from sections. Hide a section to take it off the site without deleting it.',
    groups: CONTENT_SEO,
    preview: { select: { title: 'title', subtitle: 'slug.current' } },
    fields: [
      { name: 'title', type: 'string', group: 'content', validation: { required: true } },
      { name: 'slug', type: 'slug', group: 'content', options: { source: 'title' }, validation: { required: true } },
      { name: 'sections', type: 'array', group: 'content', of: SECTIONS },
      { name: 'seo', type: 'seo', title: 'SEO', group: 'seo' },
    ] },
  { name: 'product', type: 'document', title: 'Product', icon: 'package', featuredImage: 'image',
    description: 'A product line: its absorption rating, fire class, lead time and datasheet. Product grids on pages show these entries.',
    groups: CONTENT_SEO,
    fieldsets: [{ name: 'specs', title: 'Specifications', columns: 3 }],
    // The product page is written like an article: the name, the summary as the lead and the text on the canvas, the
    // photo and the specifications in the sidebar, SEO below the text.
    editor: {
      mode: 'article', title: 'title', lead: 'summary', body: 'body', image: 'image',
      panels: [
        { name: 'product', title: 'Product', fields: ['slug', 'category'] },
        { name: 'specs', title: 'Specifications', description: 'Printed on the product page and in product grids.', fields: ['nrc', 'fireClass', 'leadTimeDays'] },
        { name: 'datasheet', title: 'Datasheet', fields: ['datasheet'] },
        { name: 'seo', title: 'SEO and sharing', position: 'below', group: 'content', fields: ['seo'], collapsed: true },
      ],
    },
    preview: { select: { title: 'title', subtitle: 'category', media: 'image' } },
    orderings: [{ name: 'nrc', title: 'Absorption (NRC)', by: [{ field: 'nrc', direction: 'desc' }] }],
    fields: [
      { name: 'title', type: 'string', group: 'content', validation: { required: true } },
      { name: 'slug', type: 'slug', group: 'content', options: { source: 'title' }, validation: { required: true } },
      { name: 'category', type: 'string', group: 'content', validation: { required: true }, options: { list: ['Wall panels', 'Ceiling baffles', 'Ceiling rafts', 'Desk screens'] } },
      { name: 'nrc', type: 'number', title: 'NRC', group: 'content', fieldset: 'specs', description: 'Noise reduction coefficient, from 0 to 1.', validation: { min: 0, max: 1 } },
      { name: 'fireClass', type: 'string', title: 'Fire class', group: 'content', fieldset: 'specs', options: { list: ['A2-s1,d0', 'B-s1,d0', 'B-s2,d0'] } },
      { name: 'leadTimeDays', type: 'number', title: 'Lead time (working days)', group: 'content', fieldset: 'specs', validation: { min: 1, integer: true } },
      { name: 'summary', type: 'text', group: 'content', options: { rows: 3 }, validation: { max: 240 } },
      { name: 'image', type: 'image', group: 'content', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string', validation: { required: true, message: 'Describe the photo for people who cannot see it' } }] },
      { name: 'body', type: 'array', group: 'content', of: [{ type: 'block' }] },
      { name: 'datasheet', type: 'file', group: 'content', options: { accept: 'application/pdf' } },
      { name: 'seo', type: 'seo', title: 'SEO', group: 'seo' },
    ] },
  { name: 'caseStudy', type: 'document', title: 'Case study', icon: 'award', featuredImage: 'image',
    description: 'A finished project: the client, the room and the reverberation time before and after.',
    groups: CONTENT_SEO,
    fieldsets: [{ name: 'result', title: 'Measured result', description: 'Reverberation time (RT60) in seconds, measured before and after the installation.', columns: 2 }],
    preview: { select: { title: 'title', subtitle: 'client', media: 'image' } },
    orderings: [{ name: 'year', title: 'Newest', by: [{ field: 'year', direction: 'desc' }] }],
    fields: [
      { name: 'title', type: 'string', group: 'content', validation: { required: true } },
      { name: 'slug', type: 'slug', group: 'content', options: { source: 'title' }, validation: { required: true } },
      { name: 'client', type: 'string', group: 'content', validation: { required: true } },
      { name: 'sector', type: 'string', group: 'content', options: { list: ['Office', 'Education', 'Hospitality', 'Healthcare', 'Culture', 'Media'] } },
      { name: 'year', type: 'number', group: 'content', validation: { min: 2000, max: 2100, integer: true } },
      { name: 'reverbBefore', type: 'number', title: 'Reverberation before (s)', group: 'content', fieldset: 'result', validation: { min: 0 } },
      { name: 'reverbAfter', type: 'number', title: 'Reverberation after (s)', group: 'content', fieldset: 'result', validation: { min: 0 } },
      { name: 'products', type: 'array', group: 'content', of: [{ type: 'reference', to: [{ type: 'product' }] }] },
      { name: 'summary', type: 'text', group: 'content', options: { rows: 3 } },
      { name: 'image', type: 'image', group: 'content', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string' }] },
      { name: 'seo', type: 'seo', title: 'SEO', group: 'seo' },
    ] },
  { name: 'siteSettings', type: 'document', title: 'Site settings', icon: 'settings', singleton: true, options: { comments: false },
    description: 'The site name, the main navigation and the SEO defaults: the organization search engines see and the default share image.',
    fields: [
      { name: 'siteName', type: 'string', validation: { required: true } },
      { name: 'navigation', type: 'array', description: 'The pages of the main menu, in order.', of: [{ type: 'reference', to: [{ type: 'page' }] }] },
      { name: 'seo', type: 'seoSite', title: 'SEO' },
    ] },
  CONTACT_REQUEST,
] as TypeDef[] }

// ------------------------------------------------------------------ drawn pictures (flat interiors)
const W = 1600
const room = (wall: string, floor: string) => `<rect width="${W}" height="1067" fill="${wall}"/><rect y="820" width="${W}" height="247" fill="${floor}"/>`
const desk = (x: number, y: number, w = 260) => `<rect x="${x}" y="${y}" width="${w}" height="16" fill="#e9e3d8"/><rect x="${x + 14}" y="${y + 16}" width="10" height="110" fill="#6b655c"/><rect x="${x + w - 24}" y="${y + 16}" width="10" height="110" fill="#6b655c"/>`
const chair = (x: number, y: number, c = '#3d5a6c') => `<rect x="${x}" y="${y}" width="70" height="60" rx="12" fill="${c}"/><rect x="${x + 30}" y="${y + 60}" width="10" height="60" fill="#4a4540"/>`
const slats = (x: number, y: number, n: number, w: number, h: number, gap: number, c: string) => Array.from({ length: n }, (_, i) => `<rect x="${x + i * (w + gap)}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`).join('')
const baffles = (x: number, y: number, n: number, gap: number, h: number, c: string) => Array.from({ length: n }, (_, i) => `<line x1="${x + i * gap}" y1="0" x2="${x + i * gap}" y2="${y}" stroke="#8a857c" stroke-width="3"/><rect x="${x + i * gap - 14}" y="${y}" width="28" height="${h}" rx="6" fill="${c}"/>`).join('')
const windowAt = (x: number, y: number, w: number, h: number) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#cfe0ec" stroke="#f7f5f1" stroke-width="18"/><line x1="${x + w / 2}" y1="${y}" x2="${x + w / 2}" y2="${y + h}" stroke="#f7f5f1" stroke-width="12"/>`
const plant = (x: number, y: number) => `<rect x="${x - 30}" y="${y}" width="60" height="70" rx="8" fill="#b8a48c"/><circle cx="${x}" cy="${y - 30}" r="48" fill="#6f8f6a"/><circle cx="${x - 36}" cy="${y - 4}" r="30" fill="#7d9a72"/><circle cx="${x + 38}" cy="${y - 8}" r="32" fill="#6a8a64"/>`

const PICTURES = {
  fjord: { title: 'Fjord ceiling baffles', alt: 'An open-plan office with rows of grey felt baffles hanging over the desks',
    svg: `${room('#efebe4', '#c9b79f')}${windowAt(1080, 220, 380, 420)}${baffles(160, 150, 16, 80, 190, '#7d8a91')}${desk(180, 640)}${desk(520, 640)}${desk(860, 640)}${chair(260, 580)}${chair(600, 580, '#a35d3d')}${chair(940, 580)}${plant(1480, 760)}` },
  linden: { title: 'Linden wall panel', alt: 'A meeting room wall covered in vertical oak slats on a dark felt backing',
    svg: `${room('#f1ede6', '#b9a68e')}<rect x="300" y="120" width="1000" height="700" fill="#33373b"/>${slats(320, 120, 31, 20, 700, 12, '#c9a26e')}<rect x="420" y="600" width="760" height="22" fill="#e9e3d8"/>${chair(480, 640, '#5b6d5d')}${chair(760, 640, '#5b6d5d')}${chair(1040, 640, '#5b6d5d')}` },
  strata: { title: 'Strata ceiling raft', alt: 'Three large white rafts suspended below a concrete ceiling over a reception desk',
    svg: `${room('#ece9e3', '#a9a39a')}<rect width="${W}" height="90" fill="#bdb8b0"/>${[220, 640, 1060].map((x) => `<line x1="${x + 40}" y1="90" x2="${x + 40}" y2="230" stroke="#8a857c" stroke-width="3"/><line x1="${x + 280}" y1="90" x2="${x + 280}" y2="230" stroke="#8a857c" stroke-width="3"/><rect x="${x}" y="230" width="320" height="34" rx="6" fill="#f8f7f4" stroke="#d8d3ca" stroke-width="4"/>`).join('')}<rect x="560" y="600" width="480" height="220" rx="10" fill="#d9cdb9"/><rect x="540" y="580" width="520" height="30" fill="#efe8dc"/>${plant(1340, 760)}` },
  screen: { title: 'Arc desk screen', alt: 'Two facing desks divided by a curved blue felt screen',
    svg: `${room('#f0ece5', '#c4b39d')}${windowAt(150, 200, 360, 400)}<rect x="560" y="640" width="640" height="18" fill="#e9e3d8"/><rect x="580" y="658" width="12" height="160" fill="#6b655c"/><rect x="1170" y="658" width="12" height="160" fill="#6b655c"/><path d="M600 640 Q880 470 1160 640 Z" fill="#3e5f86"/>${chair(640, 700, '#8a8f95')}${chair(1050, 700, '#8a8f95')}<rect x="700" y="600" width="90" height="40" fill="#2f3337"/><rect x="980" y="600" width="90" height="40" fill="#2f3337"/>` },
  tile: { title: 'Hex felt tiles', alt: 'A corridor wall with hexagonal felt tiles in three shades of green',
    svg: `${room('#f2efe9', '#b3a28b')}${Array.from({ length: 30 }, (_, i) => { const c = i % 6, r = Math.floor(i / 6); const x = 360 + c * 150 + (r % 2) * 75, y = 180 + r * 128; const fill = ['#7d9a72', '#5c7a58', '#a9bf98'][(i * 7) % 3]; return `<polygon points="${x},${y - 70} ${x + 61},${y - 35} ${x + 61},${y + 35} ${x},${y + 70} ${x - 61},${y + 35} ${x - 61},${y - 35}" fill="${fill}"/>` }).join('')}` },
  office: { title: 'Brightline Architects studio', alt: 'An architecture studio with long desks, felt baffles above and tall windows',
    svg: `${room('#eeeae3', '#bfae96')}${windowAt(140, 200, 300, 460)}${windowAt(1160, 200, 300, 460)}${baffles(520, 170, 8, 80, 170, '#4f6470')}${desk(480, 650, 640)}${chair(560, 590)}${chair(760, 590, '#a35d3d')}${chair(960, 590)}` },
  classroom: { title: 'Northgate Primary classroom', alt: 'A classroom with small desks, a whiteboard and coloured wall panels above it',
    svg: `${room('#f4f0e8', '#c7b18f')}<rect x="420" y="250" width="760" height="300" fill="#fbfbfa" stroke="#9aa3a8" stroke-width="10"/>${slats(300, 110, 6, 150, 100, 20, '#e0b45a')}${[300, 620, 940, 1260].map((x) => `${desk(x - 60, 720, 180)}${chair(x - 20, 670, '#d9734e')}`).join('')}` },
  cafe: { title: 'Cafe Vinter', alt: 'A cafe with round tables, pendant lamps and dark acoustic panels on the back wall',
    svg: `${room('#e9e2d6', '#8f7a63')}<rect x="200" y="160" width="1200" height="380" fill="#3b3f43"/>${slats(230, 190, 9, 110, 320, 22, '#55606a')}${[380, 800, 1220].map((x) => `<line x1="${x}" y1="0" x2="${x}" y2="300" stroke="#4a4540" stroke-width="3"/><path d="M${x - 50} 340 L${x + 50} 340 L${x + 30} 300 L${x - 30} 300 Z" fill="#d6a24a"/><ellipse cx="${x}" cy="700" rx="120" ry="20" fill="#e9e3d8"/><rect x="${x - 6}" y="700" width="12" height="120" fill="#4a4540"/>`).join('')}` },
  studio: { title: 'Pulse Podcast Studios', alt: 'A small recording room with two microphones on a table and felt panels on every wall',
    svg: `${room('#3f4448', '#6d6259')}${slats(120, 120, 6, 200, 300, 40, '#2c6e7f')}<rect x="420" y="600" width="760" height="20" fill="#d9cdb9"/>${[620, 980].map((x) => `<rect x="${x - 4}" y="470" width="8" height="130" fill="#b9b4ab"/><rect x="${x - 26}" y="420" width="52" height="80" rx="26" fill="#d9d4cb"/>`).join('')}` },
  library: { title: 'Fernhill Library reading room', alt: 'A library reading room with bookshelves, a long table and ceiling rafts above',
    svg: `${room('#efe9df', '#b49f84')}${[120, 1180].map((x) => `<rect x="${x}" y="200" width="300" height="620" fill="#8b6a4e"/>${Array.from({ length: 5 }, (_, r) => `<rect x="${x + 20}" y="${230 + r * 115}" width="260" height="80" fill="#c99b6d"/>`).join('')}`).join('')}${[520, 830].map((x) => `<rect x="${x}" y="200" width="250" height="26" rx="5" fill="#f8f7f4" stroke="#d8d3ca" stroke-width="4"/>`).join('')}<rect x="520" y="660" width="560" height="20" fill="#d9cdb9"/>` },
  clinic: { title: 'Okafor and Reyes Dental waiting room', alt: 'A waiting room with a row of chairs and round felt panels on the wall',
    svg: `${room('#f3f1ec', '#c9c0b2')}${[380, 700, 1020].map((x, i) => `<circle cx="${x}" cy="320" r="120" fill="${['#9cb6c4', '#d7b08a', '#9cb6c4'][i]}"/>`).join('')}${[300, 450, 600, 900, 1050, 1200].map((x) => chair(x, 660, '#5a7684')).join('')}${plant(1440, 760)}` },
}

// ------------------------------------------------------------------ the content (invented)
const slug = (current: string) => ({ _type: 'slug', current })
/** A page's place in the page tree: its parent page and its order among the parent's children (the path follows). */
const under = (parent: string, order: number) => ({ parent: { _type: 'reference', _ref: parent }, order })

/** [id, title, category, NRC, fire class, lead time, picture, summary] */
const PRODUCTS: [string, string, string, number, string, number, keyof typeof PICTURES, string][] = [
  ['product-fjord', 'Fjord ceiling baffle', 'Ceiling baffles', 0.95, 'B-s1,d0', 15, 'fjord', 'Vertical felt baffles that hang in rows over open-plan desks. 40 mm thick, in 12 colours, cut to lengths up to 2.4 m.'],
  ['product-linden', 'Linden wall panel', 'Wall panels', 0.85, 'B-s2,d0', 20, 'linden', 'Oak slats on a black felt backing, for meeting rooms and receptions. Panels of 600 × 2400 mm that join without a visible seam.'],
  ['product-arc', 'Arc desk screen', 'Desk screens', 0.6, 'B-s2,d0', 10, 'screen', 'A curved felt screen that clamps to the desk edge and stops sound between facing workstations.'],
  ['product-hex', 'Hex felt tile', 'Wall panels', 0.7, 'B-s1,d0', 8, 'tile', 'Hexagonal tiles of recycled PET felt that stick to a wall in any pattern. Sold in boxes of 24.'],
]

/** [id, title, client, sector, year, before, after, picture, products, summary] */
const CASES: [string, string, string, string, number, number, number, keyof typeof PICTURES, string[], string][] = [
  ['case-brightline', 'A quieter studio for 60 architects', 'Brightline Architects', 'Office', 2026, 1.3, 0.55, 'office', ['product-fjord', 'product-arc'], 'Fjord baffles over three rows of desks and Arc screens between them cut the reverberation of an open studio by more than half.'],
  ['case-northgate', 'Classrooms where every pupil hears the teacher', 'Northgate Primary School', 'Education', 2026, 1.1, 0.5, 'classroom', ['product-linden', 'product-hex'], 'Twelve classrooms treated over the summer holidays, with panels above the whiteboards and tiles on the back walls.'],
  ['case-vinter', 'Conversation at every table in Cafe Vinter', 'Cafe Vinter', 'Hospitality', 2025, 1.6, 0.7, 'cafe', ['product-linden'], 'Dark Linden panels on the back wall of a busy cafe, installed in one night.'],
  ['case-pulse', 'Two recording rooms in a former office', 'Pulse Podcast Studios', 'Media', 2025, 0.9, 0.3, 'studio', ['product-hex'], 'Felt on every wall of two 12 m² rooms turned spare offices into recording booths.'],
  ['case-fernhill', 'A reading room you can read in', 'Fernhill Library', 'Culture', 2024, 1.8, 0.8, 'library', ['product-fjord'], 'Ceiling rafts and baffles above the long tables of a 1960s reading room.'],
  ['case-okafor', 'A calmer waiting room', 'Okafor & Reyes Dental', 'Healthcare', 2024, 1.2, 0.6, 'clinic', ['product-hex'], 'Round felt panels in the clinic colours, above a row of chairs.'],
]

function fjordBody(k: UseCaseKit) {
  return [
    k.block('Why baffles work in open-plan offices', 'h2'),
    k.block('A flat ceiling reflects speech from one end of the floor to the other. Fjord ceiling baffles hang vertically, so both faces of each baffle absorb sound, and a row of them breaks the path that reflections take across the room.'),
    k.block('In a typical open-plan office with a 3 m ceiling, one baffle per 2 m² of floor brings the reverberation time from around 1.2 seconds to under 0.6 seconds. That is the range where a conversation at the next desk becomes background instead of something you follow.'),
    k.block('Sizes and colours', 'h2'),
    k.block('Every baffle is 40 mm thick and 300 mm deep. We cut lengths from 600 mm to 2.4 m in our workshop, so a run fits the room exactly. The felt comes in 12 colours, from chalk to charcoal, and you can mix them in one run.'),
    k.block('Installation', 'h2'),
    k.block('Baffles hang from steel cables on a ceiling track. Our team installs a floor of 600 m² in two days, outside working hours if you need it. The track takes lights and sprinkler heads between the rows.'),
  ]
}

function pages(k: UseCaseKit, pic: Record<string, ImageValue>): Doc[] {
  const refs = (ids: string[]) => ids.map((id) => k.ref(id))
  return [
    { _id: 'home', _type: 'page', title: 'Home', slug: slug('home'), order: 10, featuredImage: pic.fjord,
      seo: { metaDescription: 'Acoustic panels, ceiling baffles and desk screens for offices, schools and restaurants, measured, made and installed by one team.' },
      sections: [
        { _type: 'hero', _key: 'hero', variant: 'split', eyebrow: 'Made in our own workshop', heading: 'Rooms where people can hear each other',
          subheading: 'Acoustic panels, baffles and screens for offices, schools and restaurants, measured, made and installed by one team.',
          image: pic.fjord, buttonLabel: 'Request samples', buttonHref: CONTACT },
        { _type: 'stats', _key: 'stats', variant: 'band', heading: 'What we did in 2026',
          items: [{ _type: 'stat', _key: 's1', value: '1,240', label: 'rooms treated' }, { _type: 'stat', _key: 's2', value: '0.95', label: 'NRC of the Fjord baffle' }, { _type: 'stat', _key: 's3', value: '15 days', label: 'from order to installation' }] },
        { _type: 'productGrid', _key: 'products', heading: 'Panels for walls, ceilings and desks', products: refs(['product-fjord', 'product-linden', 'product-arc', 'product-hex']) },
        { _type: 'caseStudies', _key: 'cases', heading: 'Recent projects', items: refs(['case-brightline', 'case-northgate', 'case-vinter']) },
        { _type: 'testimonial', _key: 'quote', quote: 'We measured before and after. Our studio went from 1.3 to 0.55 seconds, and people stopped booking meeting rooms just to make a phone call.',
          name: 'Martina Holub', role: 'Partner, Brightline Architects' },
        // Hidden: the FAQ is being rewritten. It stays in the page and the website does not show it.
        { _type: 'faq', _key: 'faq', _hidden: true, heading: 'Questions we hear often',
          items: [{ _type: 'question', _key: 'q1', question: 'Do you measure the room first?', answer: 'Yes. We measure the reverberation time before we quote, and again after installation.' }] },
        // Scheduled: the trade fair card shows from eight weeks before the fair to its last day.
        { _type: 'callToAction', _key: 'expo', variant: 'card', heading: 'Meet us at Workplace Expo', text: 'Stand B14. Bring a floor plan and we will tell you what the room needs.',
          buttonLabel: 'Book a slot', buttonHref: CONTACT, _visibleFrom: k.at(57, 8), _visibleUntil: k.at(73, 0) },
        { _type: 'contactForm', _key: 'contact', heading: 'Tell us about your room', intro: 'Send the size and what it is used for. We answer within one working day.' },
      ] },
    { _id: 'page-products', _type: 'page', title: 'Products', slug: slug('products'), order: 30, featuredImage: pic.linden,
      seo: { metaDescription: 'Ceiling baffles, wall panels, felt tiles and desk screens, each with its absorption rating, fire class and lead time.' },
      sections: [
        { _type: 'hero', _key: 'hero', variant: 'centered', heading: 'Panels for every surface of a room', subheading: 'Four product lines, each with its absorption rating and fire class on the product page.' },
        { _type: 'productGrid', _key: 'grid', heading: 'All products', products: refs(PRODUCTS.map(([id]) => id)) },
        { _type: 'callToAction', _key: 'samples', variant: 'banner', heading: 'Feel the felt before you order', text: 'We send up to five samples for free.', buttonLabel: 'Request samples', buttonHref: CONTACT },
      ] },
    { _id: 'page-projects', _type: 'page', title: 'Projects', slug: slug('projects'), order: 40, featuredImage: pic.office, sections: [
      { _type: 'hero', _key: 'hero', variant: 'centered', heading: 'Rooms we have treated', subheading: 'Each project lists the reverberation time before and after.' },
      { _type: 'caseStudies', _key: 'cases', heading: 'Selected projects', items: refs(['case-brightline', 'case-northgate', 'case-pulse']) },
    ] },
    { _id: 'page-schools', _type: 'page', title: 'Acoustics for schools', slug: slug('schools'), ...under('page-solutions', 20), featuredImage: pic.classroom,
      seo: { focusKeyphrase: 'classroom acoustics', metaDescription: 'Classroom acoustics measured in term time and installed in the holidays: panels above the whiteboard, tiles on the back wall, a report for every room.' },
      sections: [
        { _type: 'hero', _key: 'hero', variant: 'background', heading: 'Classrooms where every pupil hears the teacher', image: pic.classroom, buttonLabel: 'Book a measurement', buttonHref: CONTACT },
        { _type: 'features', _key: 'how', variant: 'list', heading: 'How a school project runs', items: [
          { _type: 'feature', _key: 'f1', title: 'We measure in term time', text: 'One visit, about an hour per classroom.' },
          { _type: 'feature', _key: 'f2', title: 'We install in the holidays', text: 'A classroom takes half a day.' },
          { _type: 'feature', _key: 'f3', title: 'We measure again', text: 'You get a report for every room.' },
        ] },
        { _type: 'caseStudies', _key: 'cases', heading: 'Schools we have worked with', items: refs(['case-northgate']) },
      ] },
    { _id: 'page-about', _type: 'page', title: 'About us', slug: slug('about'), ...under('page-company', 10), featuredImage: pic.studio, sections: [
      { _type: 'hero', _key: 'hero', variant: 'centered', heading: 'A workshop of 24 people', subheading: 'We cut, sew and install every panel ourselves, in Brno and on site.' },
      { _type: 'features', _key: 'values', variant: 'grid', heading: 'What we care about', items: [
        { _type: 'feature', _key: 'v1', title: 'Measured results', text: 'Every project ends with a measurement.' },
        { _type: 'feature', _key: 'v2', title: 'Recycled felt', text: 'Our felt is 60 % recycled PET.' },
        { _type: 'feature', _key: 'v3', title: 'Repairs for ten years', text: 'We replace damaged panels at cost.' },
      ] },
      { _type: 'stats', _key: 'team', variant: 'row', heading: 'The team', items: [
        { _type: 'stat', _key: 't1', value: '24', label: 'people in the workshop and on site' },
        { _type: 'stat', _key: 't2', value: '3', label: 'acoustic engineers' },
        { _type: 'stat', _key: 't3', value: '2009', label: 'the year we cut the first panel' },
      ] },
    ] },
    { _id: 'page-contact', _type: 'page', title: 'Contact', slug: slug('contact'), ...under('page-company', 30), sections: [
      { _type: 'contactForm', _key: 'form', heading: 'Write to us', intro: 'Quotes, samples and installation dates. We answer within one working day.' },
    ] },
    ...treePages(k, pic),
  ]
}

/** The parent pages of the tree (Solutions, Company) and the short pages under them and under Products. */
function treePages(k: UseCaseKit, pic: Record<string, ImageValue>): Doc[] {
  const refs = (ids: string[]) => ids.map((id) => k.ref(id))
  const hero = (heading: string, subheading: string, image?: ImageValue) => ({ _type: 'hero', _key: 'hero', variant: image ? 'split' : 'centered', heading, subheading, ...(image ? { image } : {}), buttonLabel: 'Book a measurement', buttonHref: CONTACT })
  return [
    { _id: 'page-solutions', _type: 'page', title: 'Solutions', slug: slug('solutions'), order: 20, featuredImage: pic.office,
      seo: { metaDescription: 'Acoustic treatment for offices, schools, restaurants and studios: measured first, installed by our own team, measured again.' },
      sections: [
        { _type: 'hero', _key: 'hero', variant: 'centered', heading: 'Every room has its own problem', subheading: 'An office needs privacy, a classroom needs clear speech, a restaurant needs conversation at every table. We start with a measurement.' },
        { _type: 'features', _key: 'rooms', variant: 'grid', heading: 'Rooms we treat', items: [
          { _type: 'feature', _key: 'r1', title: 'Offices', text: 'Baffles over open-plan desks and screens between them.' },
          { _type: 'feature', _key: 'r2', title: 'Schools', text: 'Panels above the whiteboard, installed in the holidays.' },
          { _type: 'feature', _key: 'r3', title: 'Restaurants', text: 'Wall panels that keep the noise of a full room down.' },
          { _type: 'feature', _key: 'r4', title: 'Studios', text: 'Felt on every wall for rooms that record speech.' },
        ] },
      ] },
    { _id: 'page-restaurants', _type: 'page', title: 'Acoustics for restaurants', slug: slug('restaurants'), ...under('page-solutions', 30), featuredImage: pic.cafe, sections: [
      hero('Conversation at every table', 'Dark wall panels and ceiling rafts that take the edge off a full room, installed overnight between two services.', pic.cafe),
      { _type: 'caseStudies', _key: 'cases', heading: 'Restaurants and cafes', items: refs(['case-vinter']) },
    ] },
    { _id: 'page-studios', _type: 'page', title: 'Studios and broadcast', slug: slug('studios'), ...under('page-solutions', 40), featuredImage: pic.studio, sections: [
      hero('Rooms that record clean speech', 'Podcast booths, voice-over rooms and small broadcast studios, built from spare offices with felt on every wall.', pic.studio),
      { _type: 'caseStudies', _key: 'cases', heading: 'Studios we have built', items: refs(['case-pulse']) },
    ] },
    { _id: 'page-ceiling', _type: 'page', title: 'Ceiling products', slug: slug('ceiling'), ...under('page-products', 10), featuredImage: pic.fjord, sections: [
      { _type: 'hero', _key: 'hero', variant: 'centered', heading: 'Baffles and rafts for the ceiling', subheading: 'For rooms where the walls are full of windows, shelves or whiteboards.' },
      { _type: 'productGrid', _key: 'grid', heading: 'Ceiling products', products: refs(['product-fjord']) },
    ] },
    { _id: 'page-walls', _type: 'page', title: 'Wall panels', slug: slug('wall-panels'), ...under('page-products', 20), featuredImage: pic.linden, sections: [
      { _type: 'hero', _key: 'hero', variant: 'centered', heading: 'Panels and tiles for the walls', subheading: 'Oak slats for meeting rooms, felt tiles for corridors and classrooms.' },
      { _type: 'productGrid', _key: 'grid', heading: 'Wall products', products: refs(['product-linden', 'product-hex']) },
    ] },
    { _id: 'page-company', _type: 'page', title: 'Company', slug: slug('company'), order: 50, featuredImage: pic.studio, sections: [
      { _type: 'hero', _key: 'hero', variant: 'centered', heading: 'Halvard Acoustics', subheading: 'A workshop in Brno that has measured, made and installed acoustic panels since 2009.' },
    ] },
    { _id: 'page-careers', _type: 'page', title: 'Careers', slug: slug('careers'), ...under('page-company', 20), sections: [
      { _type: 'hero', _key: 'hero', variant: 'centered', heading: 'Work in our workshop', subheading: 'We hire installers and upholsterers every spring. No acoustics needed, we teach that.' },
      { _type: 'callToAction', _key: 'apply', variant: 'card', heading: 'Send us a few lines', text: 'Tell us what you have built or sewn before.', buttonLabel: 'Write to us', buttonHref: CONTACT },
    ] },
  ]
}

/** Contact requests as the website's visitors sent them, then triaged by sales. */
const REQUESTS = [
  { status: 'in_progress', hoursAgo: 20, assignee: 'mira' as const, followUp: 1, note: 'Called back. Measurement booked for Thursday at 9, she sends the floor plan today.', page: '/products/fjord-ceiling-baffle',
    fields: { name: 'Martina Holub', email: 'martina.holub@example.com', company: 'Brightline Architects', topic: 'Quote', product: 'product-fjord', message: 'Open-plan floor of 640 m² with a 3.2 m ceiling. We need a quote for baffles over the desks and panels on the two end walls.' } },
  { status: 'in_progress', hoursAgo: 44, assignee: 'amara' as const, followUp: 2, page: '/products/linden-wall-panel',
    fields: { name: 'Oliver Grant', email: 'o.grant@example.com', company: 'Northgate Primary School', topic: 'Samples', product: 'product-linden', message: 'Can you send samples of the oak and the grey felt? The governors meet on the 14th and would like to see them.' } },
  { status: 'new', hoursAgo: 3, page: CONTACT,
    fields: { name: 'Sara Lindqvist', email: 'sara@example.com', company: 'Cafe Vinter', topic: 'Installation', message: 'We open a second cafe in February. Could your team install the same panels before 20 January, at night?' } },
  { status: 'in_progress', hoursAgo: 70, assignee: 'mira' as const, followUp: -1, page: '/products/hex-felt-tile',
    fields: { name: 'Tomasz Wierzbicki', email: 'tomasz.w@example.com', company: 'Pulse Podcast Studios', topic: 'Quote', product: 'product-hex', message: 'Two more rooms of about 12 m² each, same as last year. Twelve boxes of tiles in dark green, please.' } },
  { status: 'resolved', hoursAgo: 150, page: '/projects',
    fields: { name: 'Helena Brandt', email: 'helena.brandt@example.com', company: 'Morava Credit Union', topic: 'Something else', message: 'Our fire officer asks for A2-s1,d0 in the branch. Which of your products meet it?' } },
  { status: 'new', hoursAgo: 9, page: '/products/arc-desk-screen',
    fields: { name: 'Daniel Okafor', email: 'daniel@example.com', company: 'Okafor & Reyes Dental', topic: 'Quote', product: 'product-arc', message: 'Four screens for the reception desks of our new clinic. Can they match the blue of our existing panels?' } },
  { status: 'in_progress', hoursAgo: 96, assignee: 'amara' as const, followUp: 5, page: '/products/fjord-ceiling-baffle',
    fields: { name: 'Priya Raman', email: 'priya.raman@example.com', company: 'Fernhill Library', topic: 'Samples', product: 'product-fjord', message: 'We would like to extend the baffles into the children’s area. Please send three colour samples.' } },
]

export const company: UseCase = {
  key: 'company', case: 'company', name: 'Company website',
  summary: 'Halvard Acoustics, a maker of acoustic panels: pages built from nine kinds of sections, products, case studies, a contact form with triaged requests, a scheduled product launch and SEO checks.',
  private: false,
  modules: ['forms', 'workspace.comments', 'ai', 'workspace.discussions', 'workspace.notes'],
  plugins: ['og'],
  pins: ['discussions', 'seo/seo'],
  members: { mira: 'editor', amara: 'editor', leo: 'contributor', sam: 'developer', priya: 'admin' },
  settings: {
    timeZone: 'Europe/Prague',
    sites: [{ id: 'main', name: SITE, url: 'https://www.example.com' }],
    i18n: {
      languages: [{ id: 'en', tag: 'en-GB', title: 'English', nativeName: 'English', enabled: true }],
      defaultLanguage: 'en',
      routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
      permalinks: { page: { pattern: '/{path}', parentField: 'parent' }, product: { pattern: '/products/{slug}' }, caseStudy: { pattern: '/projects/{slug}' } },
      frontPage: 'home',
    },
  },
  async seed(k) {
    k.schema(COMPANY_SCHEMA)
    k.formSettings('contactRequest', { retentionDays: 365, notify: { emails: ['sales@example.com'] },
      statuses: [{ value: 'new', title: { en: 'New' }, color: 'blue' }, { value: 'in_progress', title: { en: 'In progress' }, color: 'amber' }, { value: 'resolved', title: { en: 'Resolved' }, color: 'green' }, { value: 'spam', title: { en: 'Spam' }, color: 'gray' }] })
    const pic = await k.pictures(PICTURES)
    const datasheet = await k.pdfFile('Fjord ceiling baffle: datasheet', 'fjord-ceiling-baffle-datasheet.pdf')

    k.publish([
      ...PRODUCTS.map(([id, title, category, nrc, fireClass, leadTimeDays, p, summary]): Doc => ({ _id: id, _type: 'product', title, slug: slug(title.toLowerCase().replace(/ /g, '-')),
        category, nrc, fireClass, leadTimeDays, summary, image: pic[p],
        ...(id === 'product-fjord' ? { body: fjordBody(k), datasheet, seo: { focusKeyphrase: 'ceiling baffles', metaDescription: 'Fjord ceiling baffles hang in rows over open-plan desks and halve the reverberation time. 40 mm felt in 12 colours, cut to length and installed by our team.' } } : {}) })),
      ...CASES.map(([id, title, client, sector, year, reverbBefore, reverbAfter, p, products, summary]): Doc => ({ _id: id, _type: 'caseStudy', title, slug: slug(id.replace('case-', '')),
        client, sector, year, reverbBefore, reverbAfter, products: products.map((r) => k.ref(r)), summary, image: pic[p] })),
    ], 'mira')
    k.publish([...pages(k, pic), { _id: 'siteSettings', _type: 'siteSettings', siteName: SITE,
      navigation: ['page-solutions', 'page-products', 'page-projects', 'page-company', 'page-contact'].map((id) => k.ref(id)),
      seo: { siteName: SITE, tagline: 'Acoustic panels made and installed by one team', kind: 'organization',
        description: 'Acoustic panels, ceiling baffles and desk screens for offices, schools and restaurants, measured, made and installed by one team.', image: pic.fjord } }], 'mira')

    // A launch held in a scheduled release: the new product, the home page and the products page go live together.
    const rel = releases(k.app)
    const ctx = k.as('mira')
    const launch = rel.create(ctx, { title: 'Strata ceiling raft launch', description: 'The new raft goes live with the home page and the products page.' })
    rel.putVersion(ctx, launch.id, 'product-strata', { type: 'product', document: { title: 'Strata ceiling raft', slug: slug('strata-ceiling-raft'), category: 'Ceiling rafts', nrc: 0.9, fireClass: 'A2-s1,d0', leadTimeDays: 15,
      summary: 'Large horizontal rafts that hang below a concrete ceiling, for rooms where baffles would block the light.', image: pic.strata } })
    const doc = (id: string) => k.app.store.load(k.ctx.ds).get(id) as unknown as { sections: Record<string, unknown>[] }
    const withRaft = (sections: Record<string, unknown>[], grid: string, set: (s: Record<string, unknown>) => Record<string, unknown>) => sections.map((s) => {
      if (s._key === grid) return { ...s, products: [...(s.products as unknown[]), k.ref('product-strata')] }
      return s._key === 'hero' ? set(s) : s
    })
    rel.putVersion(ctx, launch.id, 'home', { patch: { set: { sections: withRaft(doc('home').sections, 'products', (s) => ({ ...s, eyebrow: 'New: the Strata ceiling raft', heading: 'Ceilings that stay quiet and let the light in' })) } } })
    rel.putVersion(ctx, launch.id, 'page-products', { patch: { set: { sections: withRaft(doc('page-products').sections, 'grid', (s) => ({ ...s, subheading: 'Five product lines, each with its absorption rating and fire class on the product page.' })) } } })
    rel.update(ctx, launch.id, { summary: 'Adds the product Strata ceiling raft, puts it in the product grids of Home and Products, and gives the home page a launch hero. Nothing is taken offline.' })
    rel.schedule(ctx, launch.id, { publishAt: k.at(9, 8), timezone: 'Europe/Prague' })

    // Work in progress: a landing page Leo is writing, and a product page with a newer draft.
    k.draft([{ _id: 'page-offices', _type: 'page', title: 'Acoustics for offices', slug: slug('offices'), ...under('page-solutions', 10), featuredImage: pic.office, sections: [
      { _type: 'hero', _key: 'hero', variant: 'split', heading: 'An open-plan office that sounds like a library', subheading: 'Baffles over the desks, screens between them and a meeting room you can call from.', image: pic.office, buttonLabel: 'Book a measurement', buttonHref: CONTACT },
      { _type: 'caseStudies', _key: 'cases', heading: 'Offices we have treated', items: [k.ref('case-brightline')] },
    ] }], 'leo')
    k.actions([{ actionType: 'edit', id: 'product-hex', patch: { set: { summary: 'Hexagonal tiles of recycled PET felt that stick to a wall in any pattern. Sold in boxes of 24, in nine colours.' } } }], 'amara')

    await k.submissions('contactRequest', REQUESTS.map((r) => ({ ...r, formTitle: 'Tell us about your room' })))

    k.structure({ title: 'Content', items: [
      { kind: 'document', type: 'siteSettings', title: 'Site settings', icon: 'settings' },
      { kind: 'type', type: 'page', title: 'Pages', icon: 'file-text' },
      { kind: 'divider', title: 'Catalogue' },
      { kind: 'type', type: 'product', title: 'Products', icon: 'package', ordering: [{ field: 'title', direction: 'asc' }] },
      { kind: 'type', type: 'caseStudy', title: 'Case studies', icon: 'award', ordering: [{ field: 'year', direction: 'desc' }] },
      { kind: 'divider' },
      { kind: 'link', title: 'Website', url: 'https://www.example.com', icon: 'globe' },
    ] })
    k.views({
      'product-specs': { type: 'product', name: 'Specifications', kind: 'table', columns: ['category', 'nrc', 'fireClass', 'leadTimeDays'], sort: [{ field: 'nrc', dir: 'desc' }] },
      'case-gallery': { type: 'caseStudy', name: 'Gallery', kind: 'gallery', cover: 'image', cardSize: 'medium', columns: ['client', 'sector', 'year'], sort: [{ field: 'year', dir: 'desc' }] },
      'case-by-sector': { type: 'caseStudy', name: 'By sector', kind: 'board', groupBy: 'sector', columns: ['client', 'reverbBefore', 'reverbAfter'] },
    }, { caseStudy: { description: 'Finished projects with the reverberation time before and after. Pages show up to three in a Case studies section.' } })

    k.comment('product-fjord', [
      { by: 'mira', body: 'The SEO analysis wants 300 words for “ceiling baffles”. @admin could you add a short section on sizes and colours for schools?', field: 'body' },
      { by: 'leo', body: 'I can draft it tomorrow from the Northgate project notes.' },
    ])
    k.askReview('leo', { id: 'page-offices', type: 'page', title: 'Acoustics for offices' }, 'A first draft of the offices landing page. Is the hero too long?')
    k.instruction({ slug: 'brand-voice', title: 'Brand voice', body: 'Write like an acoustic engineer who talks to facility managers: plain words, numbers with units (0.55 s, 640 m²), no superlatives. Every claim about a product names the measurement behind it.' })

    // The team's talk and notes: the Strata launch, a customer question, a photo for a new page.
    k.discussions({
      categories: [
        { key: 'website', name: 'Website', description: 'Pages, launches and the page tree.', color: 'blue' },
        { key: 'sales', name: 'Sales and requests', description: 'Quotes, samples and what customers ask for.', color: 'green' },
      ],
      threads: [
        { by: 'amara', title: 'Which of our panels meet A2-s1,d0?', category: 'sales', days: -7,
          body: 'A credit union asks which products meet fire class A2-s1,d0 for a bank branch. The product pages list B classes only. @sam do you know?',
          replies: [['sam', 'Only the Strata raft, and it is not launched yet. Everything we sell today is B-s1,d0 or B-s2,d0.', -7], ['amara', 'Thanks. I answered them and set the request to Resolved.', -6]], answer: 0 },
        { by: 'mira', title: 'Strata launch: what goes live on launch day', category: 'website', days: -3, pinned: true, react: ['amara', '👍'],
          body: 'The Strata release is scheduled. It adds the product, puts it in the product grids of Home and Products and gives the home page a launch hero. @leo can the offices page go out the same week?',
          replies: [['leo', 'The draft is ready apart from the hero text. I asked @admin for a review.', -3], ['priya', 'Keep it out of the release. We publish it after the review; it does not depend on Strata.', -2]] },
        { by: 'leo', title: 'A photo for the restaurants page', category: 'website', days: -1,
          body: 'May we use the Cafe Vinter photo on the new Acoustics for restaurants page? @mira',
          replies: [['mira', 'Yes, Sara agreed when we published the case study. Name the cafe in the alt text.', -1]] },
      ],
    })
    k.notes({
      notebook: { id: 'notebook-website', title: 'Website', icon: '🌐', description: 'Plans and checklists for the Halvard Acoustics website.', by: 'mira' },
      notes: [
        { id: 'note-strata-launch', by: 'mira', title: 'Strata launch checklist', icon: '🚀', days: -4, pinned: true, links: ['home', 'page-products'],
          body: '- Product page with the datasheet (Sam uploads the PDF)\n- Home hero and product grids: in the release\n- Share image checked in the SEO panel\n- Sales briefed on the lead time: 15 working days' },
        { id: 'note-site-ideas', by: 'admin', visibility: 'personal', title: 'Ideas for next quarter', icon: '📝', days: -2,
          body: '- A reverberation calculator on the product pages\n- A case study for Okafor & Reyes with a photo of the waiting room\n- Ask Priya about a German version of the site' },
      ],
    })

    k.dashboard({
      intro: {
        eyebrow: SITE, title: 'The company website', layout: 'image-right', image: pic.fjord.asset._ref,
        body: 'Halvard Acoustics makes and installs acoustic panels. Its website is built here: pages from sections in a page tree, products with their specifications, case studies, and a contact form whose requests sales triages.\n\nOpen a product to see the writing canvas, then the page tree under **Pages**. The team talks in **Discussions** and keeps checklists in **Notes**.',
        ctas: [{ label: 'Open a product page', url: 'content/product/product-fjord' }, { label: 'See the page tree', url: 'content/page' }],
      },
      sections: [
        { key: 'website', title: 'The website', widgets: [
          { key: 'requests', widget: 'submissions', width: 6, title: 'Contact requests' },
          { key: 'recent', widget: 'recently-edited', width: 6, settings: { types: ['page', 'product', 'caseStudy'], limit: 6 } },
          { key: 'stats', widget: 'content-stats', width: 12, settings: { types: ['page', 'product', 'caseStudy'] } },
        ] },
        { key: 'work', title: 'Your work', widgets: [
          { key: 'tasks', widget: 'tasks', width: 6 },
          { key: 'comments', widget: 'comments-for-you', width: 6 },
          { key: 'specs', widget: 'query', width: 12, title: 'Products by absorption', settings: { view: 'product-specs', display: 'table', limit: 5 } },
        ] },
      ],
    })
  },
}
