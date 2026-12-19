// The content model of the Separe demo project (`npm run demo`), as code.
// Deploy it with `npm run schema:diff` / `npm run schema:deploy` (separe.config.ts holds the target).
// Generated once with `separe schema pull --out separe.schema.ts`, then split into one export per type.
// Guide: docs/guides/content-modeling/deploying.md#deploying-the-schema in the Separe repository.
import { defineField, defineSchema, defineType, type MemberDef } from 'separe/schema'
import { DEMO_OG_TEMPLATE } from './lib/og.ts'
import { PAGE_SECTIONS, withPreviews } from './separe.sections.ts'

export const siteSettings = defineType({
  name: 'siteSettings',
  type: 'document',
  singleton: 'perSite',
  title: 'Site settings',
  icon: 'settings',
  description: 'Global settings: site name, tagline, contact and social links. The navigation is in Menus.',
  // Comments are on for every type while the comments module is on; the site settings have none.
  options: { comments: false },
  fields: [
    defineField({ name: 'siteName', type: 'string', localized: true, validation: { required: true, max: 60 } }),
    defineField({ name: 'tagline', type: 'string', localized: true }),
    defineField({ name: 'logo', type: 'image' }),
    defineField({ name: 'contactEmail', type: 'email' }),
    defineField({
      name: 'social',
      type: 'array',
      of: [
        {
          type: 'object',
          name: 'socialLink',
          fields: [
            {
              name: 'network',
              type: 'string',
              options: { list: ['instagram', 'linkedin', 'x', 'youtube', 'github'] },
              validation: { required: true },
            },
            { name: 'url', type: 'url', validation: { required: true } },
          ],
        },
      ],
    }),
    // TES-354: SEO site defaults (the SEO plugin's seoSite type). The site name and tagline above double as the SEO
    // ones; app/[site]/[lang]/layout.tsx reads them through seo.siteMetadata().
    defineField({ name: 'seo', type: 'seoSite', title: 'SEO' }),
  ],
})

export const author = defineType({
  name: 'author',
  type: 'document',
  title: 'Author',
  icon: 'user',
  description: 'People who write posts.',
  preview: { select: { title: 'name', subtitle: 'role', media: 'avatar' } },
  options: { schedule: false },
  fields: [
    defineField({ name: 'name', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'name' } }),
    defineField({ name: 'role', type: 'string' }),
    defineField({ name: 'avatar', type: 'image', options: { hotspot: true } }),
    defineField({ name: 'bio', type: 'text', localized: true, options: { rows: 3 } }),
    defineField({ name: 'country', type: 'reference', to: [{ type: 'country' }], description: 'Where the author is based.' }),
    defineField({
      name: 'profile',
      type: 'user',
      title: 'Studio user',
      description: 'The account of this author. The website shows their public profile on the author page; guest authors have none.',
    }),
    defineField({ name: 'seo', type: 'seo', title: 'SEO' }),
  ],
})

// The custom profile fields of the team (the profiles module): people fill them in on their profile in the Studio,
// and `audience` says who reads each one. The author pages read the public ones with `profile->` (lib/queries.ts).
export const teamProfile = defineType({
  name: 'teamProfile',
  type: 'object',
  profile: true,
  title: 'Team profile',
  description:
    'Custom profile fields of the people who work on the Demo site. Each field says who sees it: the website, the team, or only the person and administrators.',
  fields: [
    defineField({
      name: 'tagline',
      type: 'string',
      title: 'Tagline',
      localized: true,
      audience: 'public',
      description: 'One line under the name on the author page.',
      validation: { max: 80 },
    }),
    defineField({
      name: 'expertise',
      type: 'array',
      title: 'Writes about',
      of: [{ type: 'string' }],
      options: { layout: 'tags' },
      audience: 'public',
      validation: { max: 6 },
    }),
    defineField({ name: 'workingHours', type: 'string', title: 'Working hours', audience: 'members', description: 'When the team can reach you.' }),
    defineField({
      name: 'emergencyContact',
      type: 'string',
      title: 'Emergency contact',
      audience: 'private',
      description: 'Who to call if something happens to you. Only you and administrators see it.',
    }),
  ],
})

export const topic = defineType({
  name: 'topic',
  type: 'document',
  title: 'Topic',
  taxonomy: { hierarchical: true, maxDepth: 3 },
  description: 'What a post is about. Hierarchical: a post tagged "Next.js" also shows up under "Web development" and "Technology".',
  fields: [
    defineField({ name: 'color', type: 'color', description: 'Accent used for topic pills on the website.' }),
    // A topic page has a URL (/topics/{slug}), so it gets the SEO plugin's fields like posts and pages.
    defineField({ name: 'seo', type: 'seo', title: 'SEO' }),
  ],
})

export const country = defineType({
  name: 'country',
  type: 'document',
  title: 'Country',
  taxonomy: {},
  icon: 'globe',
  description: 'Code list of countries; code is the ISO 3166-1 alpha-2 code (SK, CZ, …).',
  fields: [
    defineField({ name: 'flag', type: 'string', description: 'Flag emoji' }),
  ],
})

export const category = defineType({
  name: 'category',
  type: 'document',
  title: 'Category',
  icon: 'tag',
  description: 'The section a post belongs to (News, Guides, Podcast). Every category has a page that lists its posts (/categories/{slug}).',
  // A category page has a URL (/categories/{slug}), so it has Content and SEO tabs like posts and pages.
  groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
  fields: [
    defineField({ name: 'title', type: 'string', localized: true, group: 'content', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, group: 'content', validation: { required: true } }),
    defineField({ name: 'color', type: 'color', group: 'content' }),
    // The lead of the category page; the SEO plugin falls back to it for the meta description.
    defineField({
      name: 'description', type: 'text', localized: true, group: ['content', 'seo'], options: { rows: 2 }, validation: { max: 300 },
      description: 'The lead of the category page, one or two sentences.',
    }),
    defineField({ name: 'seo', type: 'seo', title: 'SEO', group: 'seo', options: { search: false } }),
  ],
})

// What the text of posts and guide pages may mention (`@`) and link: other pages of the websites. A mention stores
// the document id, never its title; the queries in lib/queries.ts read the live title and the URL.
const linkedTypes = [{ type: 'post' }, { type: 'page' }, { type: 'guide' }, { type: 'author' }]
const linkedBlock: MemberDef = { type: 'block', of: [{ type: 'mention', to: linkedTypes }], options: { links: { internal: { to: linkedTypes } } } }

// Article blocks of long texts (post bodies and handbook pages): text, an inline image, the built-in gallery, embed,
// code, table, video, audio and file types, a callout and a divider.
const articleBlocks: MemberDef[] = [
  { type: 'block' },
  {
    type: 'image',
    name: 'inlineImage',
    fields: [{ name: 'caption', type: 'string' }, { name: 'alt', type: 'string' }],
  },
  { type: 'gallery', options: { hotspot: true } }, // a focal point and crop per image
  { type: 'embed' },
  { type: 'code' },
  { type: 'table' },
  { type: 'video', options: { external: true } },
  { type: 'audio' },
  { type: 'file' },
  {
    type: 'object',
    name: 'callout',
    description: 'A highlighted note: info, warning or success',
    fields: [
      {
        name: 'tone',
        type: 'string',
        options: { list: ['info', 'warning', 'success'] },
        validation: { required: true },
      },
      { name: 'text', type: 'text', validation: { required: true } },
    ],
  },
  {
    type: 'object',
    name: 'divider',
    description: 'A break between sections',
    fields: [
      {
        name: 'style',
        type: 'string',
        initialValue: 'line',
        options: {
          list: [
            { value: 'line', title: 'Line' },
            { value: 'dots', title: 'Dots' },
            { value: 'space', title: 'Space' },
          ],
          layout: 'radio',
        },
      },
    ],
  },
]

export const post = defineType({
  name: 'post',
  type: 'document',
  title: 'Blog post',
  icon: 'edit',
  description: 'A news or blog article. Friendly, concise tone; 400-1200 words.',
  i18n: 'document',
  siteScoped: true,
  translationSync: true,
  // A post can be private (the demo's "Internal roadmap"): the website gets 404 for it. Posts are public by default.
  perDocumentVisibility: true,
  // An AI-written version goes live only after a person reviewed it; the post page shows the disclosure line (_ai).
  ai: { requireHumanReview: true },
  groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
  // The post's featured image: lists and references show it, and the SEO plugin uses it as the share image.
  featuredImage: 'mainImage',
  preview: { select: { title: "separe::locale(title, 'en')", subtitle: 'author', media: 'mainImage' } },
  // The Studio's article layout: a writing canvas with the other fields in a sidebar and below. Editing only; the
  // website reads the same fields.
  editor: {
    mode: 'article', title: 'title', lead: 'excerpt', body: 'body', image: 'mainImage',
    panels: [
      { name: 'post', title: 'Post', fields: ['slug', 'plannedFor', 'updatedAt', 'isAccessibleForFree'] },
      { name: 'byline', title: 'Byline', fields: ['author'] },
      { name: 'organize', title: 'Categories and tags', fields: ['categories', 'topics', 'tags'] },
      { name: 'listen', title: 'Audio and live coverage', position: 'below', fields: ['audio', 'liveUpdates'], collapsed: true },
      { name: 'readers', title: 'Notes for readers', position: 'below', fields: ['corrections'] },
      { name: 'seo', title: 'SEO and sharing', position: 'below', group: 'content', fields: ['seo'], collapsed: true },
    ],
  },
  orderings: [{ name: 'newest', title: 'Newest', by: [{ field: 'publishedAt', direction: 'desc' }] }],
  options: {
    // A corrections and updates log (the built-in field `corrections`): the post page lists it under the article.
    corrections: true,
    // The planned date of a draft: the publishing calendar shows the draft on that day.
    dates: { published: 'publishedAt', updated: 'updatedAt', planned: 'plannedFor' },
    // The generated share card (Share images plugin): the demo template, the first category as the eyebrow.
    og: { template: DEMO_OG_TEMPLATE, eyebrow: 'categories[0]->title' },
  },
  fields: [
    defineField({
      name: 'title',
      type: 'string',
      group: 'content',
      validation: [
        { required: true, max: 120 },
        { max: 70, level: 'warning', message: 'Titles over 70 characters get truncated in search results' },
      ],
    }),
    defineField({
      name: 'slug',
      type: 'slug',
      options: { source: 'title' },
      group: 'content',
      validation: { required: true },
    }),
    defineField({
      name: 'publishedAt',
      type: 'datetime',
      group: 'content',
      validation: { required: true },
      description: 'Set on the first publish when empty. A future date schedules the publish; a past date back-dates it.',
    }),
    defineField({
      name: 'updatedAt',
      type: 'datetime',
      group: 'content',
      options: { translate: 'ignore' },
      description: 'Last significant update. Set on every publish unless it is a minor change.',
    }),
    defineField({
      name: 'plannedFor',
      type: 'date',
      title: 'Planned for',
      group: 'content',
      options: { translate: 'ignore' },
      description: 'When the draft is due. The publishing calendar shows the draft on this day; publishing leaves it alone.',
    }),
    defineField({
      name: 'author',
      type: 'byline',
      title: 'Byline',
      // The byline: authors (the first is the lead author), then photos and editing credits.
      to: [{ type: 'author' }],
      group: 'content',
      validation: { required: true },
      // A two-way relation: the author's document shows its posts as the computed property "Posts" (nothing is stored there).
      inverse: { name: 'posts', title: 'Posts' },
      description: 'Who wrote it, in the order to show them, and who took the photos or edited it.',
    }),
    defineField({
      name: 'categories',
      type: 'array',
      description: 'Star the main one: it is the primary category for breadcrumbs, the article section and {category} URLs.',
      group: 'content',
      of: [{ type: 'reference', to: [{ type: 'category' }] }],
      options: { primary: true },
      validation: { max: 3 },
    }),
    defineField({
      name: 'topics',
      type: 'array',
      of: [{ type: 'reference', to: [{ type: 'topic' }], options: { allowCreate: true } }],
      validation: { max: 5 },
      group: 'content',
      description: 'Pick the most specific topics; parents are implied.',
    }),
    defineField({
      name: 'tags',
      type: 'array',
      group: 'content',
      of: [{ type: 'string' }],
      // Search (TES-432): tags weigh more than body text.
      options: { layout: 'tags', translate: 'translate', search: { weight: 4 } },
      validation: { unique: true },
    }),
    defineField({
      name: 'mainImage',
      type: 'image',
      group: 'content',
      options: { hotspot: true },
      fields: [
        {
          name: 'alt',
          type: 'string',
          validation: { required: true, message: 'Alt text is required for accessibility' },
        },
      ],
    }),
    // Search: the excerpt ranks right after the title (the title weighs 10 by default).
    // On the Content and SEO tabs (one value): the meta description falls back to it.
    defineField({ name: 'excerpt', type: 'text', group: ['content', 'seo'], options: { rows: 3, search: { weight: 6 } }, validation: { max: 300 } }),
    defineField({ name: 'audio', type: 'audio', title: 'Listen', group: 'content', description: 'An audio version of the post or a podcast episode.' }), // audio-field
    // A members-only story (off) is marked as paywalled for search engines (the SEO plugin; the post wraps that part in .paywall).
    defineField({ name: 'isAccessibleForFree', type: 'boolean', title: 'Free to read', group: 'content', options: { translate: 'ignore' },
      description: 'Off: the story is for members, and search engines learn which part is paywalled. Leave it empty on ordinary posts.' }),
    // Live coverage: the updates of a live blog (the SEO plugin's LiveBlogPosting reads them; the post lists them).
    defineField({
      name: 'liveUpdates', type: 'array', title: 'Live updates', group: 'content', description: 'For live coverage: one entry per update, with its time.',
      of: [{ type: 'object', name: 'liveUpdate', title: 'Update', fields: [
        { name: 'time', type: 'datetime', validation: { required: true } },
        { name: 'headline', type: 'string', validation: { required: true, max: 120 } },
        { name: 'text', type: 'text', options: { rows: 3 } },
      ] }],
    }),
    defineField({
      name: 'body',
      type: 'array',
      group: 'content',
      // The article blocks, with mentions and links to documents in the text, and the call to action of the Blocks kit
      // plugin (examples/plugins/blocks-kit): a plugin type, listed like any other (components/Body.tsx renders it).
      of: [linkedBlock, ...articleBlocks.slice(1), { type: 'kitCallToAction' }],
    }),
    // Meta titles and descriptions repeat the title and the excerpt: not searched.
    defineField({ name: 'seo', type: 'seo', title: 'SEO', group: 'seo', options: { search: false } }),
  ],
})

export const page = defineType({
  name: 'page',
  type: 'document',
  title: 'Page',
  icon: 'file',
  description: 'Landing and static pages assembled from sections (page builder).',
  siteScoped: true,
  // A page can be made private from its menu: the website gets 404 for it and for the pages below it. Pages are public by default.
  perDocumentVisibility: true,
  // A page tree: pages get a built-in parent (their URL becomes /parent/child) and order.
  tree: { maxDepth: 4 },
  // A built-in featuredImage field (hotspot, alt) shown at the top of the editor.
  featuredImage: true,
  // Editor tabs: Content (the default, with the featured image) and SEO.
  groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
  options: { og: { template: DEMO_OG_TEMPLATE } },
  preview: { select: { title: "separe::locale(title, 'en')", subtitle: 'slug.current' } },
  fields: [
    defineField({ name: 'title', type: 'string', localized: true, group: 'content', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, group: 'content', validation: { required: true } }),
    defineField({
      name: 'sections',
      type: 'array',
      group: 'content',
      description: 'Page sections, top to bottom. Hide a section to take it off the site without deleting it.',
      // The page builder (separe.sections.ts): sixteen section types, each with a preview, variants and presets, and the
      // Blocks kit pricing table, a plugin's section type (its thumbnail, layouts and presets come with the type).
      of: withPreviews([...PAGE_SECTIONS, { type: 'kitPricingTable' }]),
      // Search: section headings and text count, below the title.
      options: { search: { weight: 2 } },
    }),
    defineField({ name: 'seo', type: 'seo', title: 'SEO', group: 'seo', options: { search: false } }),
  ],
})

// Website forms (0.15): one defineForm per form on the site, in lib/forms.ts so the browser can import them for
// validateForm() without the rest of the schema.
import { contact, consultation, metrologyOrder, newsletter, jobApplication, eventRegistration, quoteRequest } from './lib/forms.ts'
export { contact, consultation, metrologyOrder, newsletter, jobApplication, eventRegistration, quoteRequest }

export const cta = defineType({
  name: 'cta',
  type: 'object',
  title: 'Call to action',
  fields: [
    defineField({ name: 'label', type: 'string', localized: true }),
    defineField({ name: 'href', type: 'url', options: { allowRelative: true } }),
  ],
})

export const seo = defineType({
  name: 'seo',
  type: 'object',
  title: 'SEO',
  fields: [
    defineField({ name: 'metaTitle', type: 'string', localized: true, validation: { max: 60, level: 'warning' } }),
    defineField({ name: 'metaDescription', type: 'text', localized: true, validation: { max: 160, level: 'warning' } }),
    defineField({ name: 'ogImage', type: 'image' }),
    defineField({ name: 'noIndex', type: 'boolean' }),
  ],
})

export const showcaseSeo = defineType({
  name: 'showcaseSeo',
  type: 'object',
  title: 'SEO fields',
  description: 'A named object type, reused wherever SEO fields are needed (in code, spread a shared fields array instead).',
  fields: [
    defineField({ name: 'title', type: 'string', title: 'Meta title', validation: { max: 60, level: 'warning' } }),
    defineField({ name: 'description', type: 'text', title: 'Meta description', options: { rows: 2 } }),
  ],
})

export const fieldShowcase = defineType({
  name: 'fieldShowcase',
  type: 'document',
  title: 'Field showcase',
  icon: 'layers',
  description: 'Every field type in one place: a playground for editors and the fixture for the Studio field tests.',
  // The event page is on the main site only: its document's sites (`_sites`) say so.
  siteScoped: true,
  groups: [
    { name: 'basics', title: 'Basics', default: true },
    { name: 'choice', title: 'Choice' },
    { name: 'content', title: 'Content' },
    { name: 'relations', title: 'Relations' },
    { name: 'layout', title: 'Layout' },
    { name: 'logic', title: 'Logic' },
  ],
  fieldsets: [
    {
      name: 'contact',
      title: 'Contact',
      description: 'Grouped in a collapsible fieldset, two columns.',
      collapsible: true,
      columns: 2,
    },
    { name: 'when', title: 'Date and time', collapsible: true, collapsed: true, columns: 3 },
  ],
  preview: { select: { title: 'title', subtitle: 'summary' } },
  fields: [
    defineField({
      name: 'intro',
      type: 'message',
      title: 'About this type',
      group: 'basics',
      tone: 'info',
      description: 'Each tab shows one **category** of field types. Try the *Logic* tab for conditional fields.',
    }),
    defineField({
      name: 'title',
      type: 'string',
      title: 'Title',
      group: 'basics',
      placeholder: 'A short, clear title',
      validation: { required: true, max: 80 },
    }),
    defineField({ name: 'slug', type: 'slug', group: 'basics', options: { source: 'title' }, width: '1/2' }),
    defineField({
      name: 'accent',
      type: 'color',
      group: 'basics',
      palette: ['#4f46e5', '#0ea5e9', '#22c55e', '#f59e0b', '#ef4444'],
      width: '1/2',
    }),
    defineField({
      name: 'summary',
      type: 'text',
      group: 'basics',
      options: { rows: 3 },
      placeholder: 'One or two sentences',
    }),
    defineField({ name: 'price', type: 'number', group: 'basics', prepend: '€', step: 0.01, width: '1/3' }),
    defineField({
      name: 'rating',
      type: 'range',
      group: 'basics',
      min: 0,
      max: 10,
      step: 1,
      append: '/ 10',
      width: '2/3',
    }),
    defineField({ name: 'email', type: 'email', group: 'basics', fieldset: 'contact' }),
    defineField({ name: 'website', type: 'url', group: 'basics', fieldset: 'contact' }),
    defineField({ name: 'eventDate', type: 'date', title: 'Date', group: 'basics', fieldset: 'when', options: { displayFormat: 'EEE d MMM yyyy' } }),
    defineField({ name: 'startsAt', type: 'datetime', title: 'Starts at', group: 'basics', fieldset: 'when', options: { displayFormat: 'd. M. yyyy HH:mm' } }),
    defineField({ name: 'opensAt', type: 'time', title: 'Doors open', group: 'basics', fieldset: 'when' }),
    // Choices (Sanity): a string with options.list, an array of strings with options.list (checkboxes), or tags.
    defineField({
      name: 'size',
      type: 'string',
      group: 'choice',
      width: '1/2',
      options: { list: [{ value: 'sm', title: 'Small' }, { value: 'md', title: 'Medium' }, { value: 'lg', title: 'Large' }] },
    }),
    defineField({
      name: 'align',
      type: 'string',
      group: 'choice',
      width: '1/2',
      options: {
        layout: 'radio',
        direction: 'horizontal',
        list: [{ value: 'left', title: 'Left' }, { value: 'center', title: 'Center' }, { value: 'right', title: 'Right' }],
      },
    }),
    defineField({
      name: 'format',
      type: 'string',
      group: 'choice',
      options: {
        layout: 'radio',
        list: [{ value: 'online', title: 'Online' }, { value: 'venue', title: 'At the venue' }, { value: 'hybrid', title: 'Hybrid' }],
      },
    }),
    defineField({ name: 'features', type: 'array', group: 'choice', of: [{ type: 'string' }], options: { list: ['wifi', 'parking', 'catering', 'recording'] } }),
    defineField({ name: 'keywords', type: 'array', group: 'choice', of: [{ type: 'string' }], options: { layout: 'tags' } }),
    defineField({
      name: 'country',
      type: 'string',
      group: 'choice',
      width: '1/2',
      options: {
        list: [{ value: 'sk', title: 'Slovakia' }, { value: 'cz', title: 'Czechia' }, { value: 'at', title: 'Austria' }, { value: 'de', title: 'Germany' }],
      },
    }),
    defineField({ name: 'featured', type: 'boolean', group: 'choice', width: '1/2' }),
    defineField({
      name: 'agree',
      type: 'boolean',
      title: 'Terms',
      group: 'choice',
      options: { layout: 'checkbox' },
      onLabel: 'The speaker agreed to be recorded',
    }),
    defineField({ name: 'body', type: 'array', group: 'content', of: [{ type: 'block', options: { styles: ['normal', 'h2', 'h3', 'blockquote'] } }] }),
    defineField({ name: 'cover', type: 'image', group: 'content', options: { hotspot: true }, width: '1/2' }),
    defineField({ name: 'brochure', type: 'file', group: 'content', width: '1/2', options: { maxSize: 5 * 1048576 } }),
    defineField({
      name: 'photos',
      type: 'array',
      group: 'content',
      options: { layout: 'grid' },
      validation: { max: 12 },
      of: [{ type: 'image', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string', title: 'Alternative text' }, { name: 'caption', type: 'string' }] }],
    }),
    defineField({ name: 'video', type: 'embed', group: 'content' }),
    defineField({ name: 'clip', type: 'video', title: 'Clip', group: 'content', options: { external: true } }), // TES-386
    defineField({ name: 'episode', type: 'audio', title: 'Audio', group: 'content', options: { maxDuration: 3600 } }), // audio-field
    defineField({
      name: 'snippet', type: 'code', title: 'Code', group: 'content',
      options: { languages: [{ title: 'TypeScript', value: 'typescript' }, { title: 'Shell', value: 'sh' }, { title: 'GROQ', value: 'groq' }], language: 'typescript', withFilename: true },
    }),
    defineField({ name: 'posts', type: 'array', title: 'Social posts', group: 'content', of: [{ type: 'embed', options: { providers: ['social'] } }], validation: { max: 6 } }),
    defineField({ name: 'data', type: 'json', title: 'Raw data', group: 'content' }),
    defineField({ name: 'author', type: 'reference', group: 'relations', to: [{ type: 'author' }], width: '1/2' }),
    defineField({ name: 'owner', type: 'user', group: 'relations', width: '1/2' }),
    defineField({
      name: 'related',
      type: 'array',
      group: 'relations',
      of: [{ type: 'reference', to: [{ type: 'post' }, { type: 'page' }] }],
      validation: { max: 5 },
    }),
    defineField({ name: 'cta', type: 'link', title: 'Call to action', group: 'relations' }),
    defineField({ name: 'topics', type: 'array', group: 'relations', of: [{ type: 'reference', to: [{ type: 'topic' }] }] }),
    defineField({ name: 'venue', type: 'geopoint', group: 'relations' }),
    defineField({ name: 'area', type: 'geopoint', title: 'Area', group: 'relations', options: { geometry: 'polygon', defaultCenter: { lat: 48.1486, lng: 17.1077 }, defaultZoom: 13 } }),
    defineField({ name: 'hostCountry', type: 'country', title: 'Host country', group: 'relations', width: '1/2', options: { priority: ['SK', 'CZ', 'AT'] } }),
    defineField({ name: 'audience', type: 'array', title: 'Audience countries', group: 'relations', width: '1/2', of: [{ type: 'country', options: { priority: ['SK', 'CZ', 'AT'] } }] }),
    defineField({
      name: 'details',
      type: 'object',
      group: 'layout',
      options: { layout: 'row' },
      fields: [{ name: 'capacity', type: 'number' }, { name: 'room', type: 'string' }],
    }),
    defineField({
      name: 'ticket',
      type: 'object',
      group: 'layout',
      options: { layout: 'table' },
      fields: [{ name: 'tier', type: 'string' }, { name: 'price', type: 'number' }, { name: 'seats', type: 'number' }],
    }),
    // Rows (Sanity): an array of one named object type.
    defineField({
      name: 'speakers',
      type: 'array',
      group: 'layout',
      validation: { max: 4 },
      of: [
        {
          type: 'object',
          name: 'speaker',
          fields: [{ name: 'name', type: 'string', validation: { required: true } }, { name: 'role', type: 'string' }, { name: 'website', type: 'url' }],
        },
      ],
    }),
    defineField({
      name: 'faq',
      type: 'array',
      title: 'FAQ',
      group: 'layout',
      of: [{ type: 'object', name: 'faqItem', fields: [{ name: 'question', type: 'string' }, { name: 'answer', type: 'text' }] }],
    }),
    defineField({
      name: 'agenda',
      type: 'array',
      group: 'layout',
      of: [{ type: 'object', name: 'slot', fields: [{ name: 'time', type: 'time' }, { name: 'topic', type: 'string' }] }],
    }),
    // Sections (Sanity): an array of named object types.
    defineField({
      name: 'sections',
      type: 'array',
      group: 'layout',
      validation: { max: 6 },
      of: [
        { type: 'object', name: 'textBlock', title: 'Text', fields: [{ name: 'heading', type: 'string' }, { name: 'text', type: 'text' }] },
        { type: 'object', name: 'quoteBlock', title: 'Quote', fields: [{ name: 'quote', type: 'text' }, { name: 'by', type: 'string' }] },
        { type: 'object', name: 'imageBlock', title: 'Image', fields: [{ name: 'image', type: 'image' }, { name: 'caption', type: 'string' }] },
      ],
    }),
    // Reused fields (Sanity): a named object type. In code, spreading a shared fields array works too.
    defineField({ name: 'seo', type: 'showcaseSeo', title: 'SEO', group: 'layout' }),
    defineField({ name: 'hasCta', type: 'boolean', title: 'Show a call to action', group: 'logic' }),
    defineField({
      name: 'ctaKind',
      type: 'string',
      title: 'Kind',
      group: 'logic',
      width: '1/2',
      options: { layout: 'radio', direction: 'horizontal', list: [{ value: 'link', title: 'Link' }, { value: 'button', title: 'Button' }] },
      hidden: { field: 'hasCta', op: '!=', value: true },
    }),
    defineField({
      name: 'ctaLabel',
      type: 'string',
      title: 'Button label',
      group: 'logic',
      width: '1/2',
      hidden: { any: [{ field: 'hasCta', op: '!=', value: true }, { field: 'ctaKind', op: '!=', value: 'button' }] },
      validation: { required: { field: 'hasCta', op: '==', value: true } },
    }),
    defineField({ name: 'locked', type: 'boolean', title: 'Lock the notes', group: 'logic' }),
    defineField({ name: 'notes', type: 'text', group: 'logic', readOnly: { field: 'locked', op: '==', value: true } }),
  ],
})

// Handbook pages and task notes: the article blocks with Notion's toggles, a table of contents and the layout blocks.
const notionBlocks: MemberDef[] = [...articleBlocks, { type: 'toggle' }, { type: 'tableOfContents' }, { type: 'columns' }, { type: 'equation' }, { type: 'button' }]
// Handbook pages also have a breadcrumb and show linked views of other databases in the text (the Studio shows them;
// websites do not render them).
const handbookBlocks: MemberDef[] = [...notionBlocks, { type: 'breadcrumb' }, { type: 'databaseView' }, { type: 'syncedBlock', to: [{ type: 'snippet' }] }]

// The editorial handbook: a private knowledge base. A private type in production: the team reads it in the Studio, the
// website and public tokens never see it. The Studio's AI assistant searches it as its knowledge source.
export const handbook = defineType({
  name: 'handbook',
  type: 'document',
  title: 'Handbook page',
  icon: 'book-open',
  description: 'The editorial handbook: how the team writes, publishes and looks after the two sites. Private: the team reads it, the websites never do.',
  visibility: 'private',
  tree: { maxDepth: 4 },
  // 0.54: Notion-style pages (cover, emoji icon, properties, table and board views). Every property is a field.
  editor: {
    mode: 'document',
    properties: ['state', 'owner', 'team', 'audience', 'tags', 'reviewedAt', 'reviewDue', 'readingTime', 'confidential', 'related', 'relatedFrom', 'backlog', 'openItems', 'nextItemDue', 'overdue', 'sourceUrl', 'summary',
      'priority', 'meetingDate', 'meetingType', 'facilitator', 'decisions', 'actionItemsDone'],
    icon: true,
    cover: true,
    // The body mentions and links any document; `related` below shows on the other page as "Related from".
    mentions: true,
  },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'state', type: 'string', title: 'State', options: { list: [{ value: 'current', title: 'Current' }, { value: 'review', title: 'Needs review' }, { value: 'outdated', title: 'Outdated' }] } }),
    defineField({ name: 'owner', type: 'user', title: 'Owner', description: 'Who keeps this page up to date.' }),
    defineField({
      name: 'team',
      type: 'string',
      title: 'Team',
      options: {
        list: [
          { value: 'editorial', title: 'Editorial' },
          { value: 'seo', title: 'SEO' },
          { value: 'design', title: 'Design' },
          { value: 'development', title: 'Development' },
          { value: 'localization', title: 'Localization' },
          { value: 'operations', title: 'Operations' },
        ],
      },
    }),
    defineField({ name: 'audience', type: 'array', title: 'Audience', of: [{ type: 'string' }], options: { list: ['Editors', 'Authors', 'Translators', 'Developers', 'New starters'] } }),
    defineField({ name: 'tags', type: 'array', title: 'Tags', of: [{ type: 'string' }], options: { layout: 'tags' } }),
    defineField({ name: 'reviewedAt', type: 'date', title: 'Last reviewed' }),
    defineField({ name: 'reviewDue', type: 'date', title: 'Review due' }),
    defineField({ name: 'readingTime', type: 'number', title: 'Reading time', description: 'Minutes.' }),
    defineField({ name: 'confidential', type: 'boolean', title: 'Confidential', description: 'Core team only: not for freelancers or partners.' }),
    defineField({ name: 'related', type: 'array', title: 'Related pages', of: [{ type: 'reference', to: [{ type: 'handbook' }] }], validation: { max: 5 }, inverse: { name: 'relatedFrom', title: 'Related from' } }),
    defineField({ name: 'sourceUrl', type: 'url', title: 'Source' }),
    defineField({ name: 'summary', type: 'text', options: { rows: 2 }, description: 'One or two sentences: the question this page answers.' }),
    // What only some pages fill in: a priority (the Priorities board) and a meeting's facts (the Meeting notes view).
    defineField({ name: 'priority', type: 'string', title: 'Priority', options: { list: ['High', 'Medium', 'Low'] } }),
    defineField({ name: 'meetingDate', type: 'date', title: 'Meeting date' }),
    defineField({ name: 'meetingType', type: 'string', title: 'Meeting type', options: { list: ['Weekly', 'Monthly', 'Retro'] } }),
    defineField({ name: 'facilitator', type: 'user', title: 'Facilitator' }),
    defineField({ name: 'decisions', type: 'number', title: 'Decisions' }),
    defineField({ name: 'actionItemsDone', type: 'boolean', title: 'Action items done' }),
    // Computed properties over the page's backlog items (an item's `page` shows here as "Backlog"): nothing is stored.
    defineField({ name: 'openItems', type: 'rollup', title: 'Open items', description: 'Backlog items of this page that are not done.', options: { relation: 'backlog', calc: 'count', where: 'status != "done"' } }),
    defineField({ name: 'nextItemDue', type: 'rollup', title: 'Next item due', description: 'The earliest due date of the open backlog items.', options: { relation: 'backlog', property: 'due', calc: 'earliest', where: 'status != "done"' } }),
    defineField({ name: 'overdue', type: 'formula', title: 'Overdue', description: 'An open backlog item is past its due date.', options: { expression: 'defined(nextItemDue) && nextItemDue < string::split(now(), "T")[0]', returns: 'boolean' } }),
    defineField({ name: 'body', type: 'array', of: handbookBlocks }),
  ],
})

// The handbook's backlog, a small project tracker. Each item belongs to a handbook page. Private, like the handbook.
export const backlogItem = defineType({
  name: 'backlogItem',
  type: 'document',
  title: 'Backlog item',
  icon: 'square-check',
  description: 'Work on the editorial handbook. Each backlog item belongs to a handbook page. Private: the team reads it, the websites never do.',
  visibility: 'private',
  editor: { mode: 'document', properties: ['status', 'assignee', 'due', 'points', 'page'] },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'status', type: 'string', title: 'Status', initialValue: 'todo', options: { list: [{ value: 'todo', title: 'To do' }, { value: 'doing', title: 'In progress' }, { value: 'done', title: 'Done' }] } }),
    defineField({ name: 'assignee', type: 'user', title: 'Assignee' }),
    defineField({ name: 'due', type: 'date', title: 'Due' }),
    defineField({ name: 'points', type: 'number', title: 'Points', description: 'The effort, from 1 to 5.', validation: { min: 1, max: 5 } }),
    defineField({ name: 'page', type: 'reference', title: 'Handbook page', to: [{ type: 'handbook' }], inverse: { name: 'backlog', title: 'Backlog' } }),
    // The article blocks: an image, a gallery, a video, an embed, code, a table and a callout in an item's notes.
    defineField({ name: 'notes', type: 'array', of: notionBlocks }),
  ],
})

// The originals of the handbook's synced blocks: edit one and every page that shows it changes. Private, like the handbook.
export const snippet = defineType({
  name: 'snippet',
  type: 'document',
  title: 'Synced block',
  icon: 'repeat',
  description: 'Content shared by several handbook pages as a synced block: edit it once and every page shows the change. Private: the websites never read it.',
  visibility: 'private',
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
  ],
})

// The user guide: a translatable page tree (one document per language, one tree per language). Its German pages are
// the demo's localization sample (one branch is left untranslated on purpose).
export const guide = defineType({
  name: 'guide',
  type: 'document',
  title: 'Guide page',
  icon: 'circle-help',
  description: 'The user guide of the Separe Demo, in English and German. Each language has its own page tree.',
  tree: { maxDepth: 3 },
  i18n: 'document',
  // The private section "Internal notes": its pages inherit from it, and the website answers 404 for them.
  perDocumentVisibility: true,
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' } }),
    defineField({ name: 'summary', type: 'text', options: { rows: 2 } }),
    // Guide pages link and mention each other; the layout blocks: columns, equations, buttons and a breadcrumb.
    defineField({ name: 'body', type: 'array', of: [linkedBlock, { type: 'columns' }, { type: 'equation' }, { type: 'button' }, { type: 'breadcrumb' }] }),
  ],
})

// Published legal texts, locked: a published version is final, and nobody edits it (409 document_type_locked for
// every write, admins and agents included). An admin unlocks the type in the Studio, for an hour or until locked again,
// to publish a new version. The website shows them under /legal/<slug>.
export const policy = defineType({
  name: 'policy',
  type: 'document',
  title: 'Policy',
  icon: 'scale',
  description: 'Published legal texts of the website: privacy policy, terms of use, cookie policy. The type is locked: a published version is final; an admin unlocks it for a while to publish a new version.',
  options: { locked: true },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }),
    defineField({ name: 'version', type: 'string', description: 'The version readers see, e.g. "2.1"' }),
    defineField({ name: 'effectiveFrom', type: 'date', title: 'In effect from' }),
    defineField({ name: 'summary', type: 'text', options: { rows: 3 } }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
    defineField({ name: 'seo', type: 'seo', title: 'SEO' }),
  ],
})

// Press releases with an embargo: one whose embargo time is ahead cannot be published before then (409 embargoed on
// every publish path); its publish is scheduled for that time instead. The website does not show press releases.
export const pressRelease = defineType({
  name: 'pressRelease',
  type: 'document',
  title: 'Press release',
  icon: 'megaphone',
  description: 'Announcements for journalists. A press release under embargo cannot be published before its embargo time: schedule the publish for then.',
  options: { embargo: 'embargoUntil', dates: { published: 'publishedAt' } },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' } }),
    defineField({ name: 'embargoUntil', type: 'datetime', title: 'Embargo until', description: 'Not published before this time, by anyone. Empty: no embargo.' }),
    defineField({ name: 'publishedAt', type: 'datetime', title: 'Published at' }),
    defineField({ name: 'summary', type: 'text', options: { rows: 3 } }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }] }),
    defineField({ name: 'contact', type: 'string', title: 'Press contact' }),
  ],
})

// Client projects: a public case study (the website lists them at /work) and a private "Internal" tab. The website's
// token never gets the private fields (budget, client contact, internal notes); editors and agents with their role do.
export const project = defineType({
  name: 'project',
  type: 'document',
  title: 'Client project',
  icon: 'briefcase',
  description: 'Work for a client: the case study on the website, and the team\'s internal record (budget, client contact, notes), which only people and agents allowed to read private fields see.',
  groups: [
    { name: 'caseStudy', title: 'Case study', default: true },
    { name: 'internal', title: 'Internal', visibility: 'private' },
  ],
  fieldsets: [{ name: 'contact', title: 'Client contact' }],
  fields: [
    defineField({ name: 'title', type: 'string', group: 'caseStudy', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', group: 'caseStudy', options: { source: 'title' }, validation: { required: true } }),
    defineField({ name: 'client', type: 'string', title: 'Client', group: 'caseStudy', description: 'The client\'s name as the case study shows it.' }),
    defineField({ name: 'year', type: 'number', group: 'caseStudy', validation: { integer: true, min: 2000, max: 2100 } }),
    defineField({ name: 'services', type: 'array', group: 'caseStudy', of: [{ type: 'string' }], options: { layout: 'tags' } }),
    defineField({ name: 'summary', type: 'text', group: 'caseStudy', options: { rows: 3 }, validation: { max: 300 } }),
    defineField({ name: 'budget', type: 'number', title: 'Budget (EUR)', group: 'internal', description: 'Agreed budget without VAT.' }),
    defineField({ name: 'health', type: 'string', title: 'Health', group: 'internal', options: { list: [{ value: 'onTrack', title: 'On track' }, { value: 'atRisk', title: 'At risk' }, { value: 'offTrack', title: 'Off track' }], layout: 'radio' } }),
    defineField({ name: 'contactName', type: 'string', title: 'Name', group: 'internal', fieldset: 'contact' }),
    defineField({ name: 'contactEmail', type: 'email', title: 'Email', group: 'internal', fieldset: 'contact' }),
    // On both tabs, one value; private because the Internal tab is private.
    defineField({ name: 'internalNotes', type: 'text', title: 'Internal notes', group: ['caseStudy', 'internal'], options: { rows: 4 }, description: 'For the team: what to watch, what was promised. Never on the website.' }),
  ],
})

export default defineSchema([
  siteSettings,
  author,
  teamProfile,
  topic,
  country,
  category,
  post,
  page,
  contact,
  consultation,
  metrologyOrder,
  newsletter,
  jobApplication,
  eventRegistration,
  quoteRequest,
  cta,
  seo,
  showcaseSeo,
  fieldShowcase,
  handbook,
  backlogItem,
  snippet,
  guide,
  policy,
  pressRelease,
  project,
])
