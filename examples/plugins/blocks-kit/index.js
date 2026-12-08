// blocks-kit: a call-to-action block for rich text and a pricing table section for page builders. The example plugin
// of docs/extending/custom-blocks-and-sections.md (Separe's answer to ACF Blocks: a block with fields, a preview in the
// editor and a component that renders it).
//
//   server (this file)   the TYPES: schemaTypes with the section picker's thumbnail, category, variants and presets
//   studio/index.js      the EDITOR: portableTextBlocks (the block's preview and Insert entry) and arrayItemPreviews
//                        (the section card's preview)
//   next.js              the WEBSITE: React components for both, `components` for blockComponents() / <Sections>
//
// A project decides where the types appear: it lists them in a field's `of` (Settings › Modules & plugins › Blocks kit ›
// Add to field, the MCP tool add_field_member, or defineArrayMember({ type: 'kitPricingTable' }) in code).
import { readFileSync } from 'node:fs'
import { definePlugin } from 'separe/schema'

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

/** Files of the Studio folder are served at /admin/plugins/<name>/<file>; the picker thumbnails live there. */
const asset = (file) => `/admin/plugins/${manifest.name}/${file}`

const TONES = [
  { value: 'brand', title: 'Brand', description: 'The brand colour behind white text.' },
  { value: 'subtle', title: 'Subtle', description: 'A light panel with a border.' },
  { value: 'dark', title: 'Dark', description: 'A dark panel for a strong ending.' },
]

/** A rich-text block (and a section): a heading, a line of text and one button. */
export const callToAction = {
  name: 'kitCallToAction',
  type: 'object',
  title: 'Call to action',
  description: 'A heading, a short text and one button, in a coloured panel.',
  icon: 'zap',
  fields: [
    { name: 'heading', type: 'string', title: 'Heading', validation: { required: true, max: 80 } },
    { name: 'text', type: 'text', title: 'Text', options: { rows: 2 }, validation: { max: 240 } },
    { name: 'buttonLabel', type: 'string', title: 'Button label', validation: { required: true, max: 32 } },
    { name: 'link', type: 'url', title: 'Link', description: 'Where the button goes: a full URL, or a path on this site such as /contact.', options: { allowRelative: true }, validation: { required: true } },
    { name: 'tone', type: 'string', title: 'Tone', initialValue: 'brand', options: { list: TONES, layout: 'radio' } },
  ],
  preview: {
    select: { title: 'heading', subtitle: 'buttonLabel' },
    image: asset('previews/call-to-action.svg'),
    description: 'A heading, a short text and one button.',
    category: 'Conversion',
  },
  presets: [
    { title: 'Book a demo', description: 'The brand panel with a demo button.', value: { heading: 'See it in action', text: 'A 20-minute walkthrough with our team, tailored to your site.', buttonLabel: 'Book a demo', link: '/contact', tone: 'brand' } },
  ],
}

/** One plan of a pricing table (an inline object of the `plans` list). */
const plan = {
  type: 'object',
  name: 'kitPlan',
  title: 'Plan',
  fields: [
    { name: 'name', type: 'string', title: 'Name', validation: { required: true, max: 40 } },
    { name: 'price', type: 'number', title: 'Price', description: 'Leave it empty for "Contact us".', validation: { min: 0 } },
    { name: 'period', type: 'string', title: 'Per', initialValue: 'month', options: { list: [{ value: 'month', title: 'Month' }, { value: 'year', title: 'Year' }, { value: 'once', title: 'One-off' }] } },
    { name: 'description', type: 'text', title: 'Description', options: { rows: 2 } },
    { name: 'features', type: 'array', title: 'Features', of: [{ type: 'string' }], options: { layout: 'tags' } },
    { name: 'featured', type: 'boolean', title: 'Highlight this plan', initialValue: false },
    { name: 'buttonLabel', type: 'string', title: 'Button label' },
    { name: 'link', type: 'url', title: 'Link', options: { allowRelative: true } },
  ],
  preview: { select: { title: 'name', subtitle: 'price' } },
}

/** A page-builder section: plans side by side (cards) or as a list (compact). */
export const pricingTable = {
  name: 'kitPricingTable',
  type: 'object',
  title: 'Pricing table',
  description: 'Two to four plans with a price, features and a button; one may be highlighted.',
  icon: 'grid',
  fields: [
    {
      name: 'variant', type: 'string', title: 'Layout', initialValue: 'cards',
      options: {
        layout: 'radio',
        list: [
          { value: 'cards', title: 'Cards', description: 'Plans side by side, the highlighted one raised.', image: asset('previews/pricing-cards.svg') },
          { value: 'compact', title: 'Compact', description: 'One row per plan: name, price and button.', image: asset('previews/pricing-compact.svg') },
        ],
      },
    },
    { name: 'heading', type: 'string', title: 'Heading', validation: { max: 80 } },
    { name: 'intro', type: 'text', title: 'Intro', options: { rows: 2 } },
    { name: 'currency', type: 'string', title: 'Currency', description: 'An ISO code such as EUR or USD.', initialValue: 'EUR', validation: { regex: '^[A-Z]{3}$', regexName: 'a three-letter currency code' } },
    { name: 'plans', type: 'array', title: 'Plans', of: [plan], validation: { required: true, min: 1, max: 4 } },
  ],
  preview: {
    select: { title: 'heading', subtitle: 'variant' },
    image: asset('previews/pricing-cards.svg'),
    description: 'Plans side by side or as a compact list, with one highlighted.',
    category: 'Conversion',
  },
  presets: [
    {
      title: 'Three plans', description: 'Starter, Team and Enterprise as cards; Team highlighted.',
      value: {
        variant: 'cards', heading: 'Simple pricing', intro: 'Start free, upgrade when you grow.', currency: 'EUR',
        plans: [
          { _type: 'kitPlan', name: 'Starter', price: 0, period: 'month', features: ['1 site', 'Community support'], buttonLabel: 'Start free', link: '/signup' },
          { _type: 'kitPlan', name: 'Team', price: 49, period: 'month', features: ['5 sites', 'Roles and reviews', 'Email support'], featured: true, buttonLabel: 'Try Team', link: '/signup?plan=team' },
          { _type: 'kitPlan', name: 'Enterprise', period: 'year', features: ['Unlimited sites', 'SSO', 'A named contact'], buttonLabel: 'Contact sales', link: '/contact' },
        ],
      },
    },
    {
      title: 'One offer', description: 'A single plan in the compact layout.',
      value: { variant: 'compact', heading: 'One price', currency: 'EUR', plans: [{ _type: 'kitPlan', name: 'Lifetime', price: 199, period: 'once', features: ['Every update'], buttonLabel: 'Buy now', link: '/buy' }] },
    },
  ],
}

export const schemaTypes = [callToAction, pricingTable]

export default definePlugin({
  name: manifest.name,
  version: manifest.version,
  title: manifest.title,
  description: manifest.description,
  manifest: new URL('./manifest.json', import.meta.url),
  icon: new URL('./icon.svg', import.meta.url),
  schemaTypes,
  skills: new URL('./skills/', import.meta.url),
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
})
