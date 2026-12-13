// The page builder of the demo's `page` type, sixteen section types with previews and presets.
// examples/next-site/separe.sections.ts has the same list (the example deploys the schema from code;
// test/skills.test.ts fails when the two drift apart) and components/sections/ renders each type.
// A layout variant is an ordinary string field named `variant` with a list; withSectionPreviews() in src/cli/seed.ts
// fills in the preview images from SECTION_PREVIEWS (wireframes from src/cli/seed-previews.ts).
import type { MemberDef } from '../../schema/types.ts'

// ---------------------------------------------------------------- shared fields
const variant = (initial: string, list: { value: string; title: string; description: string }[]) =>
  ({ name: 'variant', type: 'string', title: 'Variant', initialValue: initial, options: { layout: 'radio', list } })
const eyebrow = { name: 'eyebrow', type: 'string', localized: true, description: 'A short label above the heading.' }
const heading = (required = false) => ({ name: 'heading', type: 'string', localized: true, ...(required ? { validation: { required: true } } : {}) })
const intro = { name: 'intro', type: 'text', localized: true, options: { rows: 2 }, description: 'One or two sentences under the heading.' }
const image = (description?: string) => ({ name: 'image', type: 'image', options: { hotspot: true }, ...(description ? { description } : {}) })
const clip = (description: string) => ({ name: 'clip', type: 'video', title: 'Video', options: { external: true }, description })

/** The icons the website draws (components/sections/icons.tsx); a feature picks one by name. */
export const SECTION_ICONS = ['layers', 'bot', 'git', 'globe', 'languages', 'image', 'shield', 'zap', 'search', 'clock', 'users', 'chart',
  'mic', 'video', 'map-pin', 'code', 'mail', 'calendar', 'gauge', 'wrench', 'pen', 'heart', 'coffee', 'laptop', 'book', 'check']

export const PAGE_SECTIONS: MemberDef[] = [
  // ---------------------------------------------------------------- Hero
  { type: 'object', name: 'hero', title: 'Hero', fields: [
    variant('centered', [
      { value: 'centered', title: 'Centered', description: 'Headline and buttons centred on a calm background. No image needed.' },
      { value: 'split', title: 'Split', description: 'Text on the left, image on the right. Good for product shots.' },
      { value: 'background', title: 'Background image', description: 'Full-bleed image with the headline over it. Needs a strong photo.' },
      { value: 'video', title: 'Video background', description: 'A muted, looping clip behind the headline. The image is its poster, and what visitors who prefer less motion see.' },
    ]),
    eyebrow,
    heading(true),
    { name: 'subheading', type: 'text', localized: true },
    image(),
    clip('The clip behind the headline (Video background). Short, silent and calm.'),
    { name: 'cta', type: 'cta' },
    { name: 'secondary', type: 'cta', title: 'Secondary button' },
  ],
  preview: { category: 'Hero', description: 'The opening banner: a headline, a short pitch and a call to action.' },
  presets: [
    { title: 'Product launch', description: 'Split layout with a primary call to action.', value: { variant: 'split', heading: { en: 'Introducing something new' }, subheading: { en: 'One sentence on why it matters to your visitors.' }, cta: { label: { en: 'Get started' }, href: '/blog' } } },
    { title: 'Simple welcome', description: 'Centered greeting without an image.', value: { variant: 'centered', heading: { en: 'Welcome' }, subheading: { en: 'Tell visitors what this site is about.' } } },
    { title: 'Event opener', description: 'A video behind the headline, with two buttons.', value: { variant: 'video', eyebrow: { en: 'December 3, Bratislava' }, heading: { en: 'One day about content' }, cta: { label: { en: 'Register' }, href: '/events' }, secondary: { label: { en: 'See the programme' }, href: '/events' } } },
  ] },

  // ---------------------------------------------------------------- Content
  { type: 'object', name: 'features', title: 'Features', fields: [
    variant('grid', [
      { value: 'grid', title: 'Grid', description: 'Cards side by side; best for 3 or 6 short items.' },
      { value: 'list', title: 'List', description: 'Intro on the left, stacked rows on the right; best for steps.' },
    ]),
    eyebrow,
    { name: 'heading', type: 'string', localized: true },
    intro,
    { name: 'items', type: 'array', of: [{ type: 'object', name: 'feature', fields: [
      { name: 'title', type: 'string', localized: true, validation: { required: true } },
      { name: 'text', type: 'text', localized: true },
      { name: 'icon', type: 'string', options: { list: SECTION_ICONS }, description: 'An icon from the website\'s set.' },
    ] }] },
  ],
  preview: { category: 'Content', description: 'Highlight benefits or steps, each with a title, a short text and an icon.' },
  presets: [
    { title: 'Three benefits', value: { variant: 'grid', heading: { en: 'Why choose us' }, items: [
      { _type: 'feature', title: { en: 'Fast' }, text: { en: 'Explain the first benefit.' }, icon: 'zap' },
      { _type: 'feature', title: { en: 'Simple' }, text: { en: 'Explain the second benefit.' }, icon: 'check' },
      { _type: 'feature', title: { en: 'Reliable' }, text: { en: 'Explain the third benefit.' }, icon: 'shield' },
    ] } },
    { title: 'How it works', value: { variant: 'list', heading: { en: 'How it works' }, items: [
      { _type: 'feature', title: { en: '1. Sign up' } }, { _type: 'feature', title: { en: '2. Create' } }, { _type: 'feature', title: { en: '3. Publish' } },
    ] } },
  ] },
  { type: 'object', name: 'stats', title: 'Stats', fields: [
    variant('row', [
      { value: 'row', title: 'Row', description: 'Big numbers in a row on the page background.' },
      { value: 'band', title: 'Band', description: 'The numbers on a cobalt band, for the one figure set that matters most.' },
    ]),
    eyebrow, heading(), intro,
    { name: 'items', type: 'array', validation: { max: 4 }, of: [{ type: 'object', name: 'stat', fields: [
      { name: 'value', type: 'string', validation: { required: true }, description: 'The number as shown: 120, 2.4 s, 99.9 %.' },
      { name: 'label', type: 'string', localized: true, validation: { required: true } },
      { name: 'text', type: 'text', localized: true, options: { rows: 2 } },
    ] }] },
  ],
  preview: { category: 'Content', description: 'Two to four numbers with a label each.' },
  presets: [
    { title: 'Three numbers', value: { variant: 'row', heading: { en: 'In numbers' }, items: [
      { _type: 'stat', value: '120', label: { en: 'Websites launched' } }, { _type: 'stat', value: '9', label: { en: 'Languages' } }, { _type: 'stat', value: '14', label: { en: 'People' } },
    ] } },
  ] },
  { type: 'object', name: 'steps', title: 'Timeline', fields: [
    variant('timeline', [
      { value: 'timeline', title: 'Timeline', description: 'Milestones down a line, each with a date or a label.' },
      { value: 'steps', title: 'Steps', description: 'Numbered steps side by side, for a process.' },
    ]),
    eyebrow, heading(), intro,
    { name: 'items', type: 'array', of: [{ type: 'object', name: 'step', fields: [
      { name: 'label', type: 'string', localized: true, description: 'A date or a short label: 2019, Week 1.' },
      { name: 'title', type: 'string', localized: true, validation: { required: true } },
      { name: 'text', type: 'text', localized: true, options: { rows: 2 } },
    ] }] },
  ],
  preview: { category: 'Content', description: 'A story in milestones, or a process in numbered steps.' },
  presets: [
    { title: 'Our story', value: { variant: 'timeline', heading: { en: 'Our story' }, items: [
      { _type: 'step', label: { en: '2019' }, title: { en: 'The first project' } }, { _type: 'step', label: { en: '2023' }, title: { en: 'A second office' } }, { _type: 'step', label: { en: 'Today' }, title: { en: 'Where we are now' } },
    ] } },
    { title: 'How we work', value: { variant: 'steps', heading: { en: 'How we work' }, items: [
      { _type: 'step', title: { en: 'Listen' } }, { _type: 'step', title: { en: 'Plan' } }, { _type: 'step', title: { en: 'Build' } }, { _type: 'step', title: { en: 'Look after it' } },
    ] } },
  ] },
  { type: 'object', name: 'faq', title: 'FAQ', fields: [
    variant('split', [
      { value: 'split', title: 'Split', description: 'The heading on the left, the questions on the right.' },
      { value: 'stacked', title: 'Stacked', description: 'The heading above the questions, for narrow pages.' },
    ]),
    eyebrow, heading(), intro,
    { name: 'items', type: 'array', of: [{ type: 'object', name: 'question', fields: [
      { name: 'question', type: 'string', localized: true, validation: { required: true } },
      { name: 'answer', type: 'text', localized: true, validation: { required: true } },
    ] }] },
  ],
  preview: { category: 'Content', description: 'Questions that open to their answers. The website adds FAQ structured data.' },
  presets: [
    { title: 'Three questions', value: { variant: 'split', heading: { en: 'Questions' }, items: [
      { _type: 'question', question: { en: 'How long does it take?' }, answer: { en: 'Answer in one or two sentences.' } },
      { _type: 'question', question: { en: 'What does it cost?' }, answer: { en: 'Answer in one or two sentences.' } },
      { _type: 'question', question: { en: 'Can I change it later?' }, answer: { en: 'Answer in one or two sentences.' } },
    ] } },
  ] },
  { type: 'object', name: 'team', title: 'Team', fields: [
    variant('grid', [
      { value: 'grid', title: 'Grid', description: 'Portrait cards, three or four in a row.' },
      { value: 'list', title: 'List', description: 'Compact rows with each person\'s bio.' },
    ]),
    eyebrow, heading(), intro,
    { name: 'people', type: 'array', of: [{ type: 'reference', to: [{ type: 'author' }] }], description: 'Authors, in the order to show them.' },
  ],
  preview: { category: 'Content', description: 'The people behind the site, from their author profiles.' },
  presets: [{ title: 'Meet the team', value: { variant: 'grid', heading: { en: 'The people behind the work' } } }] },
  { type: 'object', name: 'location', title: 'Location', fields: [
    eyebrow, heading(true), intro,
    { name: 'address', type: 'text', options: { rows: 2 } },
    { name: 'venue', type: 'geopoint', title: 'Map point' },
    { name: 'hours', type: 'text', localized: true, options: { rows: 2 }, description: 'Opening hours, or how to get there.' },
    image('A photo of the place, shown next to the map.'),
    { name: 'cta', type: 'cta' },
  ],
  preview: { category: 'Content', description: 'An address with a map, opening hours and a photo.' },
  presets: [{ title: 'Our office', value: { heading: { en: 'Visit us' }, hours: { en: 'Monday to Friday, 9:00 to 17:00' } } }] },
  { type: 'object', name: 'richText', title: 'Rich text', preview: { category: 'Content', description: 'Free-form text with headings, lists and links.' },
    fields: [{ name: 'content', type: 'array', localized: true, of: [{ type: 'block' }] }] },

  // ---------------------------------------------------------------- Media
  { type: 'object', name: 'mediaText', title: 'Media and text', fields: [
    variant('image', [
      { value: 'image', title: 'Image', description: 'An image beside the text.' },
      { value: 'video', title: 'Video', description: 'A video beside the text, played with controls. The image is its poster.' },
    ]),
    { name: 'reverse', type: 'boolean', title: 'Media first', description: 'Put the image or video on the left on wide screens.' },
    eyebrow, heading(true),
    { name: 'text', type: 'text', localized: true, options: { rows: 4 } },
    { name: 'points', type: 'array', localized: true, of: [{ type: 'string' }], description: 'A short checklist under the text.' },
    // TES-573: image points: numbered markers on the picture that link to a page, a post or a URL (a lookbook).
    { name: 'image', type: 'image', options: { hotspot: true, points: { to: [{ type: 'page' }, { type: 'post' }], max: 6 } },
      description: 'Add points to the image to link parts of it to a page, a post or a URL.' },
    clip('The video of the Video variant: an upload or a link.'),
    { name: 'cta', type: 'cta' },
  ],
  preview: { category: 'Media', description: 'A heading, a short text and a checklist next to an image or a video.' },
  presets: [
    { title: 'Product shot', value: { variant: 'image', heading: { en: 'Show what it looks like' }, text: { en: 'Two or three sentences about the picture.' } } },
    { title: 'Video with a checklist', value: { variant: 'video', reverse: true, heading: { en: 'See it in action' }, points: { en: ['The first point', 'The second point', 'The third point'] } } },
  ] },
  // TES-351: the built-in gallery type as a section (images with alt and caption, grid or carousel).
  { type: 'gallery', title: 'Gallery', preview: { category: 'Media', description: 'A mosaic or a carousel of images, each with alt text and a caption.' } },
  { type: 'object', name: 'video', title: 'Video', preview: { category: 'Media', description: 'An uploaded video or a link to one.' },
    fields: [{ name: 'file', type: 'file', options: { accept: 'video/*' } }, { name: 'url', type: 'url' }, { name: 'caption', type: 'string' }] },
  { type: 'object', name: 'podcast', title: 'Audio', fields: [
    eyebrow, heading(true),
    { name: 'text', type: 'text', localized: true, options: { rows: 3 } },
    { name: 'episode', type: 'audio', validation: { required: true }, description: 'The audio file, with its cover and chapters.' },
    { name: 'cta', type: 'cta', description: 'A link to the show notes or the full episode.' },
  ],
  preview: { category: 'Media', description: 'An audio player with the cover and chapters: a podcast episode or a recording.' },
  presets: [{ title: 'Latest episode', value: { eyebrow: { en: 'Podcast' }, heading: { en: 'Listen to the latest episode' } } }] },
  { type: 'embed', title: 'Embed', preview: { category: 'Media', description: 'A link to a video, a social post or a page, shown as a card.' } },

  // ---------------------------------------------------------------- Social proof
  { type: 'object', name: 'logoStrip', title: 'Logo strip', fields: [
    variant('row', [
      { value: 'row', title: 'Row', description: 'One quiet row of logos under a short line.' },
      { value: 'grid', title: 'Grid', description: 'Logo tiles in a grid, for six or more.' },
    ]),
    heading(),
    { name: 'logos', type: 'array', of: [{ type: 'object', name: 'logo', fields: [
      { name: 'name', type: 'string', validation: { required: true } },
      { name: 'image', type: 'image', validation: { required: true }, description: 'An SVG in one colour works best.' },
      { name: 'url', type: 'url' },
    ] }] },
  ],
  preview: { category: 'Social proof', description: 'Logos of clients or partners.' },
  presets: [{ title: 'Client logos', value: { variant: 'row', heading: { en: 'Trusted by teams like these' } } }] },
  { type: 'object', name: 'quotes', title: 'Testimonials', fields: [
    variant('grid', [
      { value: 'single', title: 'Single', description: 'One large quote.' },
      { value: 'grid', title: 'Grid', description: 'Two or three quotes side by side.' },
    ]),
    eyebrow, heading(),
    { name: 'items', type: 'array', of: [{ type: 'object', name: 'quote', fields: [
      { name: 'text', type: 'text', localized: true, validation: { required: true } },
      { name: 'name', type: 'string', validation: { required: true } },
      { name: 'role', type: 'string', localized: true },
      { name: 'avatar', type: 'image', options: { hotspot: true } },
    ] }] },
  ],
  preview: { category: 'Social proof', description: 'What clients and readers say, with their name and role.' },
  presets: [{ title: 'One quote', value: { variant: 'single', items: [{ _type: 'quote', text: { en: 'What a client said, in their words.' }, name: 'A name' }] } }] },

  // ---------------------------------------------------------------- Conversion
  { type: 'object', name: 'pricing', title: 'Pricing', fields: [
    eyebrow, heading(), intro,
    { name: 'plans', type: 'array', validation: { max: 4 }, of: [{ type: 'object', name: 'plan', fields: [
      { name: 'name', type: 'string', localized: true, validation: { required: true } },
      { name: 'price', type: 'string', validation: { required: true }, description: 'As shown: €49, Free, From €900.' },
      { name: 'unit', type: 'string', localized: true, description: 'per month, per instrument, one-off' },
      { name: 'text', type: 'text', localized: true, options: { rows: 2 } },
      { name: 'features', type: 'array', localized: true, of: [{ type: 'string' }] },
      { name: 'featured', type: 'boolean', description: 'Highlight this plan.' },
      { name: 'cta', type: 'cta' },
    ] }] },
    { name: 'note', type: 'text', localized: true, options: { rows: 2 }, description: 'Small print under the cards.' },
    { name: 'download', type: 'file', description: 'A price list or terms as a PDF, linked under the cards.' },
  ],
  preview: { category: 'Conversion', description: 'Plans or packages side by side, one of them highlighted.' },
  presets: [{ title: 'Three plans', value: { heading: { en: 'Pricing' }, plans: [
    { _type: 'plan', name: { en: 'Small' }, price: '€490' }, { _type: 'plan', name: { en: 'Medium' }, price: '€990', featured: true }, { _type: 'plan', name: { en: 'Large' }, price: 'From €1,900' },
  ] } }] },
  { type: 'object', name: 'callToAction', title: 'Call to action', fields: [
    variant('banner', [
      { value: 'banner', title: 'Banner', description: 'Full-width coloured band. The strongest emphasis.' },
      { value: 'card', title: 'Card', description: 'A quieter, centred card on the page background.' },
    ]),
    { name: 'heading', type: 'string', localized: true, validation: { required: true } },
    { name: 'text', type: 'text', localized: true },
    { name: 'primary', type: 'cta', title: 'Primary button' },
    { name: 'secondary', type: 'cta', title: 'Secondary button' },
  ],
  preview: { category: 'Conversion', description: 'Ask visitors to act: sign up, get in touch, read more.' } },
]

/**
 * The preview images of each section type and of its variants (wireframe names in src/cli/seed-previews.ts). The
 * member's own preview is its first variant's.
 */
export const SECTION_PREVIEWS: Record<string, { member: string; variants?: Record<string, string> }> = {
  hero: { member: 'hero-split', variants: { centered: 'hero-centered', split: 'hero-split', background: 'hero-background', video: 'hero-video' } },
  features: { member: 'features-grid', variants: { grid: 'features-grid', list: 'features-list' } },
  stats: { member: 'stats-row', variants: { row: 'stats-row', band: 'stats-band' } },
  steps: { member: 'steps-timeline', variants: { timeline: 'steps-timeline', steps: 'steps-steps' } },
  faq: { member: 'faq-split', variants: { split: 'faq-split', stacked: 'faq-stacked' } },
  team: { member: 'team-grid', variants: { grid: 'team-grid', list: 'team-list' } },
  location: { member: 'location' },
  richText: { member: 'rich-text' },
  mediaText: { member: 'media-image', variants: { image: 'media-image', video: 'media-video' } },
  gallery: { member: 'gallery' },
  video: { member: 'video' },
  podcast: { member: 'podcast' },
  embed: { member: 'embed' },
  logoStrip: { member: 'logos-row', variants: { row: 'logos-row', grid: 'logos-grid' } },
  quotes: { member: 'quotes-grid', variants: { single: 'quotes-single', grid: 'quotes-grid' } },
  pricing: { member: 'pricing' },
  callToAction: { member: 'cta-banner', variants: { banner: 'cta-banner', card: 'cta-card' } },
}
