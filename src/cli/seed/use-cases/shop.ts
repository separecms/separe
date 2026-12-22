// The use case "Shops" (separe.dev/use-cases/shop): the content of Harrow & Peak, an invented outdoor clothing brand
// from Kendal that sells through a shop of its own and three storefronts (UK, Germany and Austria, France). The shop
// keeps price, stock and checkout; this project keeps what sits around a product: the story, the pictures with alt
// text, size guides, collections, lookbooks, filter landing pages and the companies the EU's product safety rules
// (GPSR) ask a shop to name. Products are keyed to the shop by their handle and carry the shop's variants (SKU, GTIN,
// colour, size; never a price) for the SEO plugin's ProductGroup markup. Texts are English, German and French, field
// by field; each storefront is a site with its own language, so a product needs the languages of the storefronts it is
// listed on. The autumn campaign waits in a scheduled release, and the AI product enrichment recipe is set up without a
// model call: instructions, a glossary, a saved AI action, the enrichment automation with a test run, and the
// automation that takes the shop's product notifications. The model and the content follow the use-case page
// (separe-web, cases/shop.ts) and its screenshot script (scripts/use-case-shots/shop.mjs).
import type { SchemaDefinition, TypeDef } from '../../../schema/types.ts'
import type { AutomationDefinition } from '../../../automations/definition/types.ts'
import { releases } from '../../../releases/service.ts'
import { automations } from '../../../automations/service.ts'
import { saveAction } from '../../../ai/saved-actions.ts'
import { defaultAiSettings } from '../../../ai/settings.ts'
import { translation } from '../../../i18n/translation/index.ts'
import { seedAssistantStructure, type StructureTalk } from '../assistant-structure.ts' // TES-945
import type { Doc, Picture, UseCase } from './kit.ts'

const BRAND = 'Harrow & Peak'

// ------------------------------------------------------------------ the schema (the commerce guide's model)
/** The 27 EU member states: a product sold in one of them needs a manufacturer and safety information. */
const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE',
  'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']
const inEU = { field: 'markets', op: 'in', value: EU }

const CONTENT_SEO = [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }]

export const SHOP_SCHEMA: SchemaDefinition = { types: [
  { name: 'product', type: 'document', title: 'Product content', icon: 'shopping-bag', siteScoped: true,
    description: 'The content of one product in the shop: its story, pictures, size guide and safety texts. Price and stock stay in the shop; the storefront fetches them by the handle.',
    groups: [
      { name: 'content', title: 'Content', default: true },
      { name: 'variants', title: 'Variants' },
      { name: 'safety', title: 'Markets and safety' },
      { name: 'seo', title: 'SEO' },
    ],
    preview: { select: { title: 'title', subtitle: 'handle', media: 'images[0]' } },
    orderings: [{ name: 'handle', title: 'Shop handle', by: [{ field: 'handle', direction: 'asc' }] }],
    fields: [
      { name: 'title', type: 'string', localized: true, group: 'content', validation: { required: true } },
      { name: 'handle', type: 'string', title: 'Shop handle', group: 'content',
        description: 'The product handle in the shop. The storefront fetches price and stock by it.',
        validation: { required: true, unique: true } },
      { name: 'story', type: 'array', localized: true, group: 'content', of: [{ type: 'block' }],
        description: 'What the product does for the buyer, its materials, weight, fit and care.' },
      { name: 'images', type: 'array', group: 'content', options: { layout: 'grid' },
        of: [{ type: 'image', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string', validation: { required: true, message: 'Describe the picture for people who cannot see it' } }] }] },
      { name: 'sizeGuide', type: 'reference', group: 'content', to: [{ type: 'sizeGuide' }] },
      { name: 'variants', type: 'array', group: 'variants', readOnly: true,
        description: 'The variants as the shop has them, copied by the shop sync. The SEO plugin\'s ProductGroup markup and the safety label read them. Prices stay in the shop.',
        of: [{ type: 'object', name: 'variant', preview: { select: { title: 'sku', subtitle: 'color' } }, fields: [
          { name: 'sku', type: 'string', title: 'SKU', validation: { required: true } },
          { name: 'gtin', type: 'string', title: 'GTIN', description: 'The barcode number (EAN-13).', validation: { regex: '^[0-9]{13}$' } },
          { name: 'color', type: 'string' },
          { name: 'size', type: 'string' },
        ] }] },
      { name: 'markets', type: 'array', group: 'safety', of: [{ type: 'country' }],
        description: 'Countries the product is sold in. A country of the EU makes the manufacturer and the safety text required.' },
      { name: 'manufacturer', type: 'reference', group: 'safety', to: [{ type: 'economicOperator' }],
        validation: { required: inEU } },
      { name: 'responsiblePerson', type: 'reference', title: 'EU responsible person', group: 'safety', to: [{ type: 'economicOperator' }],
        description: 'Needed when the manufacturer is outside the EU and the product is sold in the EU.' },
      { name: 'safetyInformation', type: 'text', localized: true, title: 'Warnings and safety information', group: 'safety', options: { rows: 3 },
        validation: { required: inEU } },
      { name: 'seo', type: 'seo', title: 'SEO', group: 'seo' },
    ] },
  { name: 'collection', type: 'document', title: 'Collection', icon: 'layout-grid',
    description: 'The page of a collection in the shop: its title, intro and the products it leads with. The shop decides which products the collection holds.',
    preview: { select: { title: 'title', subtitle: 'handle', media: 'image' } },
    fields: [
      { name: 'title', type: 'string', localized: true, validation: { required: true } },
      { name: 'handle', type: 'string', title: 'Shop collection', description: 'The collection handle in the shop.', validation: { required: true, unique: true } },
      { name: 'intro', type: 'text', localized: true, options: { rows: 2 }, validation: { max: 240 } },
      { name: 'image', type: 'image', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string' }] },
      { name: 'featured', type: 'array', title: 'Featured products', description: 'Shown first, in this order. The rest follow in the shop\'s order.',
        validation: { max: 4 }, of: [{ type: 'reference', to: [{ type: 'product' }] }] },
    ] },
  { name: 'sizeGuide', type: 'document', title: 'Size guide', icon: 'ruler',
    description: 'A size table with notes on how to measure. Products pick one; a change shows on every product that uses it.',
    fields: [
      { name: 'title', type: 'string', localized: true, validation: { required: true } },
      { name: 'table', type: 'table' },
      { name: 'notes', type: 'array', localized: true, of: [{ type: 'block' }] },
    ] },
  { name: 'economicOperator', type: 'document', title: 'Manufacturer or EU responsible person', icon: 'factory',
    description: 'A company that product safety rules ask the shop to name: the manufacturer, or the EU responsible person when the manufacturer is outside the EU.',
    preview: { select: { title: 'name', subtitle: 'country' } },
    fields: [
      { name: 'name', type: 'string', validation: { required: true } },
      { name: 'postalAddress', type: 'text', options: { rows: 3 }, validation: { required: true } },
      { name: 'country', type: 'country' },
      { name: 'email', type: 'email', title: 'Electronic contact' },
      { name: 'website', type: 'url' },
    ] },
  { name: 'lookbook', type: 'document', title: 'Lookbook', icon: 'book-image', siteScoped: true,
    description: 'A campaign story in pictures. Each look names the products in it.',
    groups: CONTENT_SEO,
    preview: { select: { title: 'title', subtitle: 'slug.current' } },
    fields: [
      { name: 'title', type: 'string', localized: true, group: 'content', validation: { required: true } },
      { name: 'slug', type: 'slug', group: 'content', options: { source: 'title' }, validation: { required: true } },
      { name: 'intro', type: 'text', localized: true, group: 'content', options: { rows: 3 } },
      { name: 'looks', type: 'array', group: 'content', of: [{ type: 'object', name: 'look', preview: { select: { title: 'caption', media: 'image' } }, fields: [
        { name: 'image', type: 'image', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string' }] },
        { name: 'caption', type: 'string', localized: true },
        { name: 'products', type: 'array', of: [{ type: 'reference', to: [{ type: 'product' }] }] },
      ] }] },
      { name: 'seo', type: 'seo', title: 'SEO', group: 'seo' },
    ] },
  { name: 'filterPage', type: 'document', title: 'Filter landing page', icon: 'filter', siteScoped: true,
    description: 'A landing page for a collection with a filter, such as merino base layers: its own intro, FAQ and SEO. One per storefront, in its language.',
    groups: CONTENT_SEO,
    preview: { select: { title: 'title', subtitle: 'collection' } },
    fields: [
      { name: 'title', type: 'string', group: 'content', validation: { required: true } },
      { name: 'slug', type: 'slug', group: 'content', options: { source: 'title' }, validation: { required: true } },
      { name: 'collection', type: 'string', title: 'Shop collection', group: 'content', description: 'The collection handle in the shop.', validation: { required: true } },
      { name: 'filters', type: 'array', group: 'content', description: 'The shop filters this page stands for, e.g. color = blue.',
        of: [{ type: 'object', name: 'facet', preview: { select: { title: 'key', subtitle: 'value' } }, fields: [
          { name: 'key', type: 'string', validation: { required: true } },
          { name: 'value', type: 'string', validation: { required: true } },
        ] }] },
      { name: 'intro', type: 'array', group: 'content', of: [{ type: 'block' }] },
      { name: 'faq', type: 'array', title: 'FAQ', group: 'content', of: [{ type: 'object', name: 'faqItem', preview: { select: { title: 'question' } }, fields: [
        { name: 'question', type: 'string' },
        { name: 'answer', type: 'text' },
      ] }] },
      { name: 'seo', type: 'seo', title: 'SEO', group: 'seo' },
    ] },
] as TypeDef[] }

// ------------------------------------------------------------------ the storefronts and their languages
/** Each storefront is a site with one language: a document listed on a storefront needs that language. */
const SITES = { uk: 'en', de: 'de', fr: 'fr' } as const
type Site = keyof typeof SITES
type Lang = 'en' | 'de' | 'fr'
type Text = Partial<Record<Lang, string>>

/** The values of a localized map for the languages of these storefronts (English always: it is the default). */
const served = <T>(map: Partial<Record<Lang, T>>, sites: readonly Site[]): Partial<Record<Lang, T>> => {
  const langs = new Set<Lang>(['en', ...sites.map((s) => SITES[s])])
  return Object.fromEntries(Object.entries(map).filter(([l]) => langs.has(l as Lang))) as Partial<Record<Lang, T>>
}

// ------------------------------------------------------------------ drawn pictures (flat product drawings)
const PW = 1200, PH = 1200
function drawing(kind: string, color: string): string {
  const bg = `<rect width="${PW}" height="${PH}" fill="#f1ede6"/>`
  const top = (sleeves = true, hood = false, extra = '') => `${hood ? `<path d="M480 250 Q600 150 720 250 L700 330 L500 330 Z" fill="${color}"/>` : ''}
    <path d="M420 300 L520 260 Q600 300 680 260 L780 300 L800 900 L400 900 Z" fill="${color}"/>
    ${sleeves ? `<path d="M420 300 L300 520 L320 820 L400 820 L420 520 Z" fill="${color}"/><path d="M780 300 L900 520 L880 820 L800 820 L780 520 Z" fill="${color}"/>` : ''}
    <line x1="600" y1="300" x2="600" y2="900" stroke="#00000033" stroke-width="8"/>${extra}`
  const shapes: Record<string, string> = {
    jacket: top(true, true, '<rect x="440" y="560" width="110" height="18" fill="#00000033"/><rect x="650" y="560" width="110" height="18" fill="#00000033"/>'),
    vest: top(false, false, [0, 1, 2, 3, 4].map((i) => `<line x1="400" y1="${400 + i * 110}" x2="800" y2="${400 + i * 110}" stroke="#00000033" stroke-width="6"/>`).join('')),
    baselayer: top(true, false, '<rect x="585" y="270" width="30" height="180" fill="#00000022"/>'),
    trousers: `<path d="M440 240 L760 240 L800 980 L640 980 L600 520 L560 980 L400 980 Z" fill="${color}"/><rect x="440" y="240" width="320" height="40" fill="#00000033"/><rect x="455" y="600" width="90" height="120" rx="20" fill="#00000022"/><rect x="655" y="600" width="90" height="120" rx="20" fill="#00000022"/>`,
    hoodie: top(true, true, '<path d="M500 640 L700 640 L720 760 L480 760 Z" fill="#00000022"/>'),
    socks: ['#7a4e7e', '#4f5d6b', '#9a8f7e'].map((c, i) => `<path d="M${330 + i * 190} 260 L${450 + i * 190} 260 L${450 + i * 190} 760 Q${450 + i * 190} 860 ${360 + i * 190} 860 L${300 + i * 190} 860 Q${260 + i * 190} 860 ${260 + i * 190} 810 L${330 + i * 190} 700 Z" fill="${c}"/>`).join(''),
    parka: top(true, true, `<rect x="440" y="420" width="120" height="90" fill="#00000033"/><rect x="640" y="420" width="120" height="90" fill="#00000033"/><rect x="400" y="860" width="400" height="80" fill="${color}"/>`),
    cap: `<path d="M360 640 Q600 300 840 640 Z" fill="${color}"/><path d="M340 640 L900 640 Q880 700 600 700 L360 700 Z" fill="#3e3222"/>`,
    gloves: `<path d="M360 360 L520 360 L540 860 L340 860 Z" fill="${color}"/><path d="M660 360 L820 360 L840 860 L640 860 Z" fill="${color}"/><path d="M370 600 L530 600 L540 860 L360 860 Z" fill="#6b6b6b"/><path d="M670 600 L830 600 L840 860 L660 860 Z" fill="#6b6b6b"/>`,
    windshell: top(true, true, '<rect x="840" y="760" width="140" height="140" rx="30" fill="#a8861f"/>'),
    campaign: `<rect width="${PW}" height="${PH}" fill="#e9dcc8"/><path d="M0 760 L300 520 L520 700 L800 420 L1200 760 L1200 1200 L0 1200 Z" fill="#9a6b45"/><path d="M0 900 L400 700 L800 880 L1200 720 L1200 1200 L0 1200 Z" fill="#6d4c3d"/><circle cx="930" cy="250" r="90" fill="#f2c14e"/><rect x="520" y="560" width="40" height="120" fill="#2f5d50"/><rect x="580" y="575" width="40" height="105" fill="#b5651d"/>`,
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${PW}" height="${PH}" viewBox="0 0 ${PW} ${PH}">${kind === 'campaign' ? '' : bg}${shapes[kind]}</svg>`
}

/** A fell in the long light of a summer evening, for the summer lookbook (1600 × 1067). */
const FELLS = `<rect width="1600" height="1067" fill="#f4dfb8"/><circle cx="1220" cy="300" r="110" fill="#f6b85a"/>
  <path d="M0 640 L360 380 L620 560 L980 300 L1600 700 L1600 1067 L0 1067 Z" fill="#7f9a6a"/>
  <path d="M0 820 L500 620 L900 780 L1600 640 L1600 1067 L0 1067 Z" fill="#5d7a4f"/>
  <path d="M700 1067 Q760 900 900 800 Q980 760 1060 790" stroke="#d9c79c" stroke-width="18" fill="none"/>
  <rect x="930" y="700" width="34" height="96" fill="#c9a227"/><rect x="980" y="712" width="34" height="84" fill="#6b7b8c"/>`

const PIC: Record<string, [string, string]> = {
  jacket: ['#2f5d50', 'Ridgeline rain jacket in forest green, front view with the hood up'],
  vest: ['#b5651d', 'Cairn down vest in rust orange, quilted in horizontal baffles'],
  baselayer: ['#6b7b8c', 'Tarn merino base layer in slate grey, long sleeves and a half zip'],
  trousers: ['#3d3f45', 'Scree softshell trousers in charcoal with reinforced knees'],
  hoodie: ['#8a9a5b', 'Bothy fleece hoodie in moss green with a kangaroo pocket'],
  socks: ['#7a4e7e', 'Three pairs of Fellside hiking socks in heather, plum and grey'],
  parka: ['#1f3a5f', 'Corrie insulated parka in navy, hip length with two chest pockets'],
  cap: ['#5c4a32', 'Moorland waxed cap in tobacco brown'],
  gloves: ['#2b2b2b', 'Summit trail gloves in black with grey palms'],
  windshell: ['#c9a227', 'Beck packable windshell in mustard yellow with its stuff pocket'],
  campaign: ['#6d4c3d', 'Two walkers in layered jackets on a ridge above a valley in autumn colours'],
}

const PICTURES: Record<string, Picture> = {
  ...Object.fromEntries(Object.entries(PIC).map(([k, [color, alt]]) => [k, { svg: drawing(k, color), alt, title: alt.split(',')[0], width: PW, height: PH }])),
  fells: { svg: FELLS, alt: 'Two walkers in a yellow windshell and a grey base layer on a fell path in evening light', title: 'Summer evening on the fells' },
}

// ------------------------------------------------------------------ the content (invented)
const slug = (current: string) => ({ _type: 'slug', current })

const OPERATORS: Doc[] = [
  { _id: 'operator-harrow-peak-ltd', _type: 'economicOperator', name: 'Harrow & Peak Ltd', postalAddress: 'Unit 4, Tannery Yard\nKendal LA9 4XX\nUnited Kingdom', country: 'GB', email: 'safety@example.com', website: 'https://www.example.com' },
  { _id: 'operator-harrow-peak-europe', _type: 'economicOperator', name: 'Harrow & Peak Europe GmbH', postalAddress: 'Lagerstraße 12\n20457 Hamburg\nGermany', country: 'DE', email: 'eu-safety@example.com', website: 'https://de.example.com' },
  { _id: 'operator-lindqvist-textil', _type: 'economicOperator', name: 'Lindqvist Textil AB', postalAddress: 'Vävaregatan 3\n503 30 Borås\nSweden', country: 'SE', email: 'compliance@example.com', website: 'https://lindqvist.example.com' },
]

const SIZE_GUIDES: { id: string; title: Text; rows: string[][]; notes: Text }[] = [
  { id: 'size-guide-jackets', title: { en: 'Jackets and tops', de: 'Jacken und Oberteile', fr: 'Vestes et hauts' },
    rows: [['Size', 'Chest (cm)', 'Back length (cm)'], ['S', '92–97', '72'], ['M', '98–103', '74'], ['L', '104–109', '76'], ['XL', '110–116', '78']],
    notes: {
      en: 'Measure around the fullest part of your chest, under the arms, with a T-shirt on. Between two sizes, take the larger one if you wear a fleece underneath.',
      de: 'Messen Sie den Brustumfang an der breitesten Stelle unter den Armen, mit einem T-Shirt. Liegen Sie zwischen zwei Größen, nehmen Sie die größere, wenn Sie eine Fleecejacke darunter tragen.',
      fr: 'Mesurez le tour de poitrine à l\'endroit le plus large, sous les bras, en portant un t-shirt. Entre deux tailles, prenez la plus grande si vous portez une polaire en dessous.',
    } },
  { id: 'size-guide-trousers', title: { en: 'Trousers', de: 'Hosen', fr: 'Pantalons' },
    rows: [['Size', 'Waist (cm)', 'Inside leg (cm)'], ['30', '76', '79'], ['32', '81', '81'], ['34', '86', '81'], ['36', '91', '83']],
    notes: {
      en: 'Measure your waist where you wear the waistband, and the inside leg from the crotch to the floor without shoes. The legs are cut to sit over walking boots.',
      de: 'Messen Sie die Taille dort, wo Sie den Bund tragen, und die Schrittlänge vom Schritt bis zum Boden, ohne Schuhe. Die Beine sind so geschnitten, dass sie über Wanderschuhen sitzen.',
      fr: 'Mesurez la taille à l\'endroit où vous portez la ceinture, et l\'entrejambe jusqu\'au sol, sans chaussures. Les jambes sont coupées pour tomber sur des chaussures de randonnée.',
    } },
  { id: 'size-guide-hands-feet', title: { en: 'Gloves and socks', de: 'Handschuhe und Socken', fr: 'Gants et chaussettes' },
    rows: [['Size', 'Hand (cm)', 'EU shoe'], ['S', '17–19', '36–38'], ['M', '19–21', '39–42'], ['L', '21–23', '43–46']],
    notes: {
      en: 'Measure around your hand at the knuckles, without the thumb. For socks, take the range that holds your usual shoe size.',
      de: 'Messen Sie den Handumfang über den Knöcheln, ohne den Daumen. Bei Socken wählen Sie den Bereich mit Ihrer üblichen Schuhgröße.',
      fr: 'Mesurez le tour de main au niveau des jointures, sans le pouce. Pour les chaussettes, choisissez la plage qui contient votre pointure habituelle.',
    } },
]

/** Safety texts by kind of product: what the product safety team signed off, per language. */
const SAFETY: Record<string, Text> = {
  shell: {
    en: 'Keep away from open flames and heat sources. This jacket is not a flotation aid. Check that the hood fits over your helmet before you climb.',
    de: 'Von offenem Feuer und Hitzequellen fernhalten. Diese Jacke ist keine Schwimmhilfe. Vor dem Klettern prüfen, ob die Kapuze über den Helm passt.',
    fr: 'Tenir à l\'écart des flammes et des sources de chaleur. Cette veste n\'est pas une aide à la flottaison. Vérifiez que la capuche passe sur votre casque avant de grimper.',
  },
  insulated: {
    en: 'Keep away from open flames and heat sources. Do not dry it on a radiator or near a stove: the shell can melt.',
    de: 'Von offenem Feuer und Hitzequellen fernhalten. Nicht auf der Heizung oder in der Nähe eines Ofens trocknen: Die Hülle kann schmelzen.',
    fr: 'Tenir à l\'écart des flammes et des sources de chaleur. Ne pas sécher sur un radiateur ni près d\'un poêle : l\'enveloppe peut fondre.',
  },
  wool: {
    en: 'Keep away from open flames and heat sources. Wool can irritate the skin of people allergic to lanolin.',
    de: 'Von offenem Feuer und Hitzequellen fernhalten. Wolle kann bei einer Lanolinallergie die Haut reizen.',
    fr: 'Tenir à l\'écart des flammes et des sources de chaleur. La laine peut irriter la peau des personnes allergiques à la lanoline.',
  },
  trousers: {
    en: 'Keep away from open flames and heat sources. Do not iron the reinforced panels.',
    de: 'Von offenem Feuer und Hitzequellen fernhalten. Die verstärkten Partien nicht bügeln.',
    fr: 'Tenir à l\'écart des flammes et des sources de chaleur. Ne pas repasser les renforts.',
  },
  gloves: {
    en: 'Keep away from open flames and heat sources. These are not protective gloves: do not use them for climbing, rope work or sharp tools.',
    de: 'Von offenem Feuer und Hitzequellen fernhalten. Dies sind keine Schutzhandschuhe: nicht zum Klettern, für Seilarbeit oder mit scharfem Werkzeug verwenden.',
    fr: 'Tenir à l\'écart des flammes et des sources de chaleur. Ce ne sont pas des gants de protection : ne les utilisez pas pour l\'escalade, le travail sur corde ou avec des outils tranchants.',
  },
}

/** The EAN-13 of an invented GS1 company prefix: 12 digits and the check digit. */
function ean13(n: number): string {
  const base = `5060123${String(n).padStart(5, '0')}`
  const sum = [...base].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0)
  return base + ((10 - (sum % 10)) % 10)
}
let gtinSeq = 100
/** The shop's variants of a product: every colour in every size, with a SKU and a GTIN each. */
const variants = (code: string, colors: [string, string][], sizes: string[]) =>
  colors.flatMap(([color, c]) => sizes.map((size) => ({ _type: 'variant', _key: `${c}-${size}`.toLowerCase().replace(/[^a-z0-9-]/g, ''), sku: `HP-${code}-${c}-${size.replace('/', '')}`, gtin: ean13(++gtinSeq), color, size })))

interface Product {
  id: string; handle: string; title: Text; sites: Site[]; markets: string[]; pic: string
  sizeGuide?: string; manufacturer: string; responsiblePerson?: string; safety?: string
  story?: Partial<Record<Lang, string[]>>; variants: ReturnType<typeof variants>
}

const PRODUCTS: Product[] = [
  { id: 'product-ridgeline-rain-jacket', handle: 'ridgeline-rain-jacket', pic: 'jacket', sites: ['uk', 'de', 'fr'], markets: ['GB', 'IE', 'DE', 'AT', 'FR'],
    title: { en: 'Ridgeline rain jacket', de: 'Ridgeline Regenjacke', fr: 'Veste de pluie Ridgeline' },
    sizeGuide: 'size-guide-jackets', manufacturer: 'operator-harrow-peak-ltd', responsiblePerson: 'operator-harrow-peak-europe', safety: 'shell',
    variants: variants('RDG', [['Forest green', 'FOR'], ['Slate', 'SLA']], ['S', 'M', 'L', 'XL']),
    story: {
      en: ['A three-layer shell for long days on the fells. The face fabric is 40-denier recycled nylon over a PFC-free membrane rated to 20,000 mm. The hood takes a helmet and turns with your head, so you keep your view in sideways rain.',
        'Pit zips open from the shoulder to the waist for the climb. The jacket weighs 410 g in size M and has a regular fit with room for a fleece. Wash it at 30 °C with a technical cleaner, then tumble dry on low to restore the water repellency.'],
      de: ['Eine Dreilagen-Jacke für lange Tage in den Bergen. Der Oberstoff ist recyceltes 40-Denier-Nylon über einer PFC-freien Membran mit 20.000 mm Wassersäule. Die Kapuze passt über einen Helm und dreht sich mit dem Kopf, damit die Sicht bei Seitenregen frei bleibt.',
        'Unterarmreißverschlüsse öffnen von der Schulter bis zur Taille für den Aufstieg. Die Jacke wiegt 410 g in Größe M und hat eine normale Passform mit Platz für eine Fleecejacke. Bei 30 °C mit einem Spezialwaschmittel waschen und danach bei niedriger Temperatur im Trockner trocknen, damit die Imprägnierung wieder wirkt.'],
      fr: ['Une veste trois couches pour les longues journées en montagne. Le tissu extérieur est en nylon recyclé 40 deniers, sur une membrane sans PFC de 20 000 mm. La capuche passe sur un casque et suit les mouvements de la tête, pour garder la vue dégagée sous la pluie de travers.',
        'Les zips d\'aération s\'ouvrent de l\'épaule à la taille pour la montée. La veste pèse 410 g en taille M, avec une coupe classique qui laisse la place pour une polaire. Lavez-la à 30 °C avec un nettoyant technique, puis séchez-la au sèche-linge à basse température pour réactiver la déperlance.'],
    } },
  { id: 'product-cairn-down-vest', handle: 'cairn-down-vest', pic: 'vest', sites: ['uk', 'de'], markets: ['GB', 'DE', 'AT'],
    title: { en: 'Cairn down vest', de: 'Cairn Daunenweste' },
    sizeGuide: 'size-guide-jackets', manufacturer: 'operator-harrow-peak-ltd', responsiblePerson: 'operator-harrow-peak-europe', safety: 'insulated',
    variants: variants('CRN', [['Rust', 'RUS'], ['Black', 'BLK']], ['S', 'M', 'L']),
    story: {
      en: ['A vest of 650 fill power down in a 20-denier ripstop shell, for cold starts and evenings at camp. The down is certified to the Responsible Down Standard. It weighs 230 g in size M and packs into its own chest pocket.',
        'The cut is close, so it sits under a shell without bunching. Wash it at 30 °C with a down cleaner and tumble dry on low with two clean tennis balls to bring back the loft.'],
      de: ['Eine Weste mit Daune der Füllkraft 650 in einer Hülle aus 20-Denier-Ripstop, für kalte Morgen und Abende am Lager. Die Daune ist nach dem Responsible Down Standard zertifiziert. Die Weste wiegt 230 g in Größe M und passt in ihre eigene Brusttasche.',
        'Der Schnitt ist körpernah, damit sie unter einer Jacke nicht aufträgt. Bei 30 °C mit Daunenwaschmittel waschen und bei niedriger Temperatur mit zwei sauberen Tennisbällen im Trockner trocknen, damit die Daune wieder aufbauscht.'],
    } },
  { id: 'product-tarn-merino-base-layer', handle: 'tarn-merino-base-layer', pic: 'baselayer', sites: ['uk', 'de', 'fr'], markets: ['GB', 'DE', 'AT', 'FR'],
    title: { en: 'Tarn merino base layer', de: 'Tarn Merino-Funktionsshirt', fr: 'Sous-couche mérinos Tarn' },
    sizeGuide: 'size-guide-jackets', manufacturer: 'operator-lindqvist-textil', safety: 'wool',
    variants: variants('TRN', [['Slate grey', 'SLG'], ['Black', 'BLK']], ['S', 'M', 'L']),
    story: {
      en: ['A half-zip base layer of 190 g/m² merino wool, knitted in Borås, Sweden. Merino stays warm when damp and does not hold smells after a weekend in the hut. Flat seams sit under a rucksack strap without rubbing.',
        'The fit is close, with a long back that stays tucked in. Wash it at 30 °C on a wool cycle and dry it flat. Do not use fabric softener.'],
      de: ['Ein Funktionsshirt mit kurzem Reißverschluss aus Merinowolle mit 190 g/m², gestrickt im schwedischen Borås. Merino wärmt auch feucht und nimmt nach einem Wochenende auf der Hütte keine Gerüche an. Flache Nähte scheuern nicht unter den Trägern des Rucksacks.',
        'Die Passform ist körpernah, mit einem langen Rücken, der in der Hose bleibt. Bei 30 °C im Wollprogramm waschen und liegend trocknen. Keinen Weichspüler verwenden.'],
      fr: ['Une sous-couche demi-zip en laine mérinos de 190 g/m², tricotée à Borås, en Suède. Le mérinos reste chaud même humide et ne garde pas les odeurs après un week-end en refuge. Les coutures plates ne frottent pas sous les bretelles du sac à dos.',
        'La coupe est près du corps, avec un dos allongé qui reste dans le pantalon. Lavez-la à 30 °C en programme laine et séchez-la à plat. N\'utilisez pas d\'adoucissant.'],
    } },
  { id: 'product-scree-softshell-trousers', handle: 'scree-softshell-trousers', pic: 'trousers', sites: ['uk', 'de'], markets: ['GB', 'DE', 'AT'],
    title: { en: 'Scree softshell trousers', de: 'Scree Softshellhose' },
    sizeGuide: 'size-guide-trousers', manufacturer: 'operator-harrow-peak-ltd', responsiblePerson: 'operator-harrow-peak-europe', safety: 'trousers',
    variants: variants('SCR', [['Charcoal', 'CHA']], ['30', '32', '34', '36']),
    story: {
      en: ['Stretch softshell of 88% recycled polyamide and 12% elastane, with reinforced knees and seat. A gaiter hook sits at each hem, and the waist adjusts with a webbing belt that lies flat under a hip belt.',
        'They weigh 420 g in size 32. They shed showers and wind, but they are not waterproof. Wash them at 30 °C and hang them to dry.'],
      de: ['Stretch-Softshell aus 88 % recyceltem Polyamid und 12 % Elasthan, mit verstärkten Knien und verstärktem Gesäß. An jedem Saum sitzt ein Gamaschenhaken, und der Bund lässt sich mit einem Gurtband einstellen, das unter einem Hüftgurt nicht drückt.',
        'Die Hose wiegt 420 g in Größe 32. Sie hält Schauer und Wind ab, ist aber nicht wasserdicht. Bei 30 °C waschen und hängend trocknen.'],
    } },
  // From the shop with a title only: the enrichment automation drafts its story.
  { id: 'product-bothy-fleece-hoodie', handle: 'bothy-fleece-hoodie', pic: 'hoodie', sites: ['uk'], markets: ['GB'],
    title: { en: 'Bothy fleece hoodie' }, sizeGuide: 'size-guide-jackets', manufacturer: 'operator-harrow-peak-ltd',
    variants: variants('BTH', [['Moss green', 'MOS']], ['S', 'M', 'L', 'XL']) },
  { id: 'product-fellside-hiking-socks', handle: 'fellside-hiking-socks-3-pack', pic: 'socks', sites: ['uk', 'de', 'fr'], markets: ['GB', 'DE', 'AT', 'FR'],
    title: { en: 'Fellside hiking socks, 3 pairs', de: 'Fellside Wandersocken, 3 Paar', fr: 'Chaussettes de randonnée Fellside, 3 paires' },
    sizeGuide: 'size-guide-hands-feet', manufacturer: 'operator-lindqvist-textil', safety: 'wool',
    variants: variants('FEL', [['Heather mix', 'HEA']], ['S', 'M', 'L']),
    story: {
      en: ['Three pairs of walking socks in 64% merino wool, 34% nylon and 2% elastane. They are cushioned under the heel and the ball of the foot and thin over the toes, so your boots do not pinch. The blend dries overnight on a radiator.',
        'Wash them inside out at 40 °C. The heel and the toe are reinforced with extra nylon.'],
      de: ['Drei Paar Wandersocken aus 64 % Merinowolle, 34 % Nylon und 2 % Elasthan. Sie sind unter Ferse und Ballen gepolstert und über den Zehen dünn, damit der Schuh nicht drückt. Die Mischung trocknet über Nacht auf der Heizung.',
        'Auf links bei 40 °C waschen. Ferse und Spitze sind mit zusätzlichem Nylon verstärkt.'],
      fr: ['Trois paires de chaussettes de randonnée en 64 % laine mérinos, 34 % nylon et 2 % élasthanne. Elles sont rembourrées sous le talon et l\'avant du pied, et fines sur les orteils, pour que la chaussure ne serre pas. Le mélange sèche en une nuit sur un radiateur.',
        'Lavez-les sur l\'envers à 40 °C. Le talon et la pointe sont renforcés avec du nylon supplémentaire.'],
    } },
  // On the UK storefront only; the autumn release takes it to Germany, Austria and France (with its translations).
  { id: 'product-corrie-insulated-parka', handle: 'corrie-insulated-parka', pic: 'parka', sites: ['uk'], markets: ['GB'],
    title: { en: 'Corrie insulated parka', de: 'Corrie Isolationsparka' },
    sizeGuide: 'size-guide-jackets', manufacturer: 'operator-harrow-peak-ltd', safety: 'insulated',
    variants: variants('COR', [['Navy', 'NAV']], ['S', 'M', 'L', 'XL']),
    story: {
      en: ['Synthetic insulation of 133 g/m² that keeps its loft in wet snow, under a shell of recycled polyester with a PFC-free water-repellent finish. The hip length covers a climbing harness, and two chest pockets keep a phone and a map away from the cold.',
        'It weighs 780 g in size M. Take a size up if you wear it over a fleece. Wash it at 30 °C and tumble dry on low.'],
    } },
  // From the shop with a title only, like the hoodie.
  { id: 'product-moorland-waxed-cap', handle: 'moorland-waxed-cap', pic: 'cap', sites: ['uk'], markets: ['GB'],
    title: { en: 'Moorland waxed cap' }, manufacturer: 'operator-harrow-peak-ltd',
    variants: variants('MOR', [['Tobacco', 'TOB']], ['S/M', 'L/XL']) },
  { id: 'product-summit-trail-gloves', handle: 'summit-trail-gloves', pic: 'gloves', sites: ['uk', 'de'], markets: ['GB', 'DE', 'AT'],
    title: { en: 'Summit trail gloves', de: 'Summit Trailhandschuhe' },
    sizeGuide: 'size-guide-hands-feet', manufacturer: 'operator-lindqvist-textil', safety: 'gloves',
    variants: variants('SUM', [['Black', 'BLK']], ['S', 'M', 'L']),
    story: {
      en: ['Light gloves of stretch polyamide with touchscreen fingertips and a silicone grip on the palm, for poles, rock and gates. A pair weighs 60 g.',
        'Wear them on their own on mild days, or under mittens in winter. Wash them at 30 °C and dry them flat.'],
      de: ['Leichte Handschuhe aus Stretch-Polyamid mit touchscreenfähigen Fingerspitzen und einem Silikongriff auf der Handfläche, für Stöcke, Fels und Gatter. Ein Paar wiegt 60 g.',
        'An milden Tagen allein tragen, im Winter unter Fäustlingen. Bei 30 °C waschen und liegend trocknen.'],
    } },
  { id: 'product-beck-packable-windshell', handle: 'beck-packable-windshell', pic: 'windshell', sites: ['uk', 'de', 'fr'], markets: ['GB', 'DE', 'AT', 'FR'],
    title: { en: 'Beck packable windshell', de: 'Beck Windjacke', fr: 'Coupe-vent Beck' },
    sizeGuide: 'size-guide-jackets', manufacturer: 'operator-harrow-peak-ltd', responsiblePerson: 'operator-harrow-peak-europe', safety: 'shell',
    variants: variants('BCK', [['Mustard', 'MUS']], ['S', 'M', 'L', 'XL']),
    story: {
      en: ['A windshell of 20-denier nylon that weighs 96 g and packs into its chest pocket, a bundle the size of an apple. It blocks the wind on a ridge and breathes on the way up.',
        'It is showerproof, not waterproof: carry a rain jacket when rain is forecast. Wash it at 30 °C and hang it to dry.'],
      de: ['Eine Windjacke aus 20-Denier-Nylon, die 96 g wiegt und in ihre Brusttasche passt, ein Päckchen so groß wie ein Apfel. Sie hält auf dem Grat den Wind ab und atmet beim Aufstieg.',
        'Sie hält Schauer ab, ist aber nicht wasserdicht: Ist Regen angesagt, gehört eine Regenjacke in den Rucksack. Bei 30 °C waschen und hängend trocknen.'],
      fr: ['Un coupe-vent en nylon 20 deniers qui pèse 96 g et se range dans sa poche poitrine, un paquet de la taille d\'une pomme. Il arrête le vent sur l\'arête et respire pendant la montée.',
        'Il résiste aux averses mais n\'est pas imperméable : prenez une veste de pluie quand la pluie est annoncée. Lavez-le à 30 °C et séchez-le suspendu.'],
    } },
]

/** The Ridgeline jacket's SEO texts and its ProductGroup markup (the variants come from the document, the offer from the shop). */
const RIDGELINE_SEO = {
  metaTitle: { en: 'Ridgeline rain jacket: three-layer shell, 410 g', de: 'Ridgeline Regenjacke: Dreilagen-Jacke, 410 g', fr: 'Veste de pluie Ridgeline : trois couches, 410 g' },
  metaDescription: {
    en: 'A three-layer rain jacket of recycled nylon with a helmet hood and pit zips. 20,000 mm, PFC-free, 410 g. Free returns within 60 days.',
    de: 'Dreilagen-Regenjacke aus recyceltem Nylon mit helmtauglicher Kapuze und Unterarmreißverschlüssen. 20.000 mm, PFC-frei, 410 g.',
    fr: 'Veste de pluie trois couches en nylon recyclé, capuche compatible casque et zips d\'aération. 20 000 mm, sans PFC, 410 g.',
  },
  focusKeyphrase: { en: 'rain jacket', de: 'Regenjacke', fr: 'veste de pluie' },
  jsonLd: [{ _key: 'product-group', _type: 'seoJsonLd', preset: 'ProductGroup', productGroupID: 'HP-RDG', brand: BRAND, variesBy: ['color', 'size'], ratingValue: 4.6, ratingCount: 184, bestRating: 5 }],
}

const COLLECTIONS: { id: string; handle: string; title: Text; intro: Text; pic: string; featured: string[] }[] = [
  { id: 'collection-jackets', handle: 'jackets', pic: 'jacket', title: { en: 'Jackets', de: 'Jacken', fr: 'Vestes' },
    intro: { en: 'Shells for rain, wind and cold, from a 96 g windshell to an insulated parka.', de: 'Jacken für Regen, Wind und Kälte, von der 96 g leichten Windjacke bis zum isolierten Parka.', fr: 'Des vestes pour la pluie, le vent et le froid, du coupe-vent de 96 g à la parka isolée.' },
    featured: ['product-ridgeline-rain-jacket', 'product-beck-packable-windshell', 'product-corrie-insulated-parka', 'product-cairn-down-vest'] },
  { id: 'collection-base-layers', handle: 'base-layers', pic: 'baselayer', title: { en: 'Base layers', de: 'Funktionswäsche', fr: 'Sous-couches' },
    intro: { en: 'Merino next to the skin: warm when damp, and fresh after days on the trail.', de: 'Merino direkt auf der Haut: warm, auch wenn es feucht ist, und frisch nach Tagen unterwegs.', fr: 'Du mérinos contre la peau : chaud même humide, et frais après plusieurs jours de marche.' },
    featured: ['product-tarn-merino-base-layer'] },
  { id: 'collection-trousers', handle: 'trousers', pic: 'trousers', title: { en: 'Trousers', de: 'Hosen', fr: 'Pantalons' },
    intro: { en: 'Softshell trousers cut for walking boots, with reinforced knees and gaiter hooks.', de: 'Softshellhosen, geschnitten für Wanderschuhe, mit verstärkten Knien und Gamaschenhaken.', fr: 'Des pantalons softshell coupés pour les chaussures de randonnée, avec genoux renforcés et crochets de guêtres.' },
    featured: ['product-scree-softshell-trousers'] },
  { id: 'collection-accessories', handle: 'accessories', pic: 'socks', title: { en: 'Socks, gloves and caps', de: 'Socken, Handschuhe und Kappen', fr: 'Chaussettes, gants et casquettes' },
    intro: { en: 'The small things that decide a long day: socks that do not rub, gloves that grip, a cap for the drizzle.', de: 'Die kleinen Dinge, die über einen langen Tag entscheiden: Socken, die nicht scheuern, Handschuhe mit Griff und eine Kappe für den Nieselregen.', fr: 'Les petites choses qui font une longue journée : des chaussettes qui ne frottent pas, des gants qui accrochent et une casquette pour la bruine.' },
    featured: ['product-fellside-hiking-socks', 'product-summit-trail-gloves', 'product-moorland-waxed-cap'] },
]

// ------------------------------------------------------------------ the AI recipe (no model is called)
const STORY_PROMPT = `Write the product story for {{field:title}} from the facts in {{document}}.
Follow {{instruction:brand-voice}} and {{instruction:product-copy}}.
Two short paragraphs, 120 to 180 words, in {{locale}}.`

const enrichAutomation = (actionId: string): AutomationDefinition => ({
  id: 'enrich-products', title: 'Enrich products with AI',
  description: 'Drafts the story, the SEO title and description and the first picture\'s alt text of up to 100 products, after an admin approves the batch with its estimated cost. Every draft waits in Tasks for a person.',
  trigger: {
    type: 'manual', on: ['selection', 'automation'], types: ['product'],
    input: { type: 'object', properties: { costPerProductUsd: { type: 'number', description: 'What one product cost in the pilot run (Settings › AI › Usage).' } } },
  },
  steps: [
    { id: 'pick', type: 'query', title: 'Products to enrich', with: {
      query: '*[_type == "product" && select(count($ids) > 0 => _id in $ids, !defined(story))][0...100]._id',
      params: { ids: { expr: 'coalesce($trigger.documentIds, [])' } } } },
    { id: 'confirm', type: 'approval', title: 'An admin approves the cost', with: {
      title: { expr: '"Enrich " + string(count($steps.pick.result)) + " products with AI?"' },
      description: { expr: '"Story, SEO title and description. Estimated cost: " + string(round(count($steps.pick.result) * coalesce($trigger.input.costPerProductUsd, 0), 2)) + " USD."' },
      assignees: { roles: ['admin'] }, timeout: 'P2D' } },
    { id: 'approved', type: 'if', title: 'Approved?', with: { condition: { expr: '$steps.confirm.decision == "approved"' } }, then: ['each'] },
    { id: 'each', type: 'forEach', title: 'Three products at a time', with: { items: { expr: '$steps.pick.result' }, concurrency: 3 }, body: ['story', 'seo', 'alt'] },
    { id: 'story', type: 'ai.saved_action', title: 'Write the product story', with: { actionId, documentId: { expr: '$item' } } },
    { id: 'seo', type: 'ai.action', title: 'SEO title and description', with: { action: 'seo', documentId: { expr: '$item' } } },
    { id: 'alt', type: 'ai.action', title: 'Alt text of the first picture', with: { action: 'altText', documentId: { expr: '$item' }, path: 'images[0]' } },
  ],
}) as unknown as AutomationDefinition

/** The shop calls this automation's hook URL when a product is created or changed, signed with its own key. */
const SYNC_AUTOMATION = {
  id: 'shop-product-sync', title: 'Keep product content in step with the shop',
  description: 'Takes the shop\'s product notifications, checks the shop\'s signature and creates or updates the product by its handle. Off until a developer pastes the shop\'s webhook signing key.',
  trigger: { type: 'incoming', signature: { scheme: 'shopify' } },
  steps: [
    { id: 'upsert', type: 'content.upsert', title: 'Create or update the product', with: {
      type: 'product', matchBy: 'handle',
      document: { expr: '{ "handle": $trigger.input.handle, "title": { "en": $trigger.input.title } }' } } },
  ],
} as unknown as AutomationDefinition

// ------------------------------------------------------------------ the assistant's work on the model
/** TES-945: the demo admin's conversation with the assistant, which made the taxonomy Activities and connected it to products. */
export const SHOP_STRUCTURE_TALK: StructureTalk = {
  ask: 'Make a taxonomy of activities and let products pick from it',
  summary: 'Shoppers look for clothes by what they plan to do',
  changes: [
    { op: 'add_taxonomy', type: 'activity', title: 'Activities', description: 'What a product is made for', hierarchical: true,
      terms: [{ title: 'Hiking', children: [{ title: 'Day walks' }, { title: 'Multi-day treks' }] }, { title: 'Climbing' }, { title: 'Trail running' }] },
    { op: 'add_field', type: 'product', field: { title: 'Activities', name: 'activities', kind: 'taxonomy', description: 'What the product is made for', required: false, options: [], to: ['activity'] } },
  ],
  answer: 'Products can now be sorted by activity:\n\n- The taxonomy **Activities** has five terms. *Day walks* and *Multi-day treks* sit below *Hiking*.\n- **Product content** has a new field, **Activities**. It is empty in every product.\n\nNext, pick the activities of each product. I can propose them from the product stories.',
}

// ------------------------------------------------------------------ the project
export const shop: UseCase = {
  key: 'shop', case: 'shop', name: 'Shop content',
  summary: 'Harrow & Peak, an outdoor clothing brand: product content keyed to the shop\'s handles with its variants, collections, size guides, lookbooks, filter landing pages and GPSR companies, in English, German and French on three storefronts, an autumn campaign in a scheduled release, AI product enrichment set up for review, and the team\'s discussions and notes.',
  private: false,
  modules: ['ai', 'translation', 'workspace.comments', 'workspace.discussions', 'workspace.notes', 'automations'],
  pins: ['translations', 'automations'],
  members: { mira: 'editor', amara: 'editor', lena: 'contributor', sofia: 'contributor', sam: 'developer', priya: 'admin' },
  settings: {
    timeZone: 'Europe/London',
    sites: [
      { id: 'uk', name: 'Harrow & Peak UK', url: 'https://www.example.com', i18n: { languages: ['en'], defaultLanguage: 'en' } },
      { id: 'de', name: 'Harrow & Peak Deutschland und Österreich', url: 'https://de.example.com', i18n: { languages: ['de'], defaultLanguage: 'de' } },
      { id: 'fr', name: 'Harrow & Peak France', url: 'https://fr.example.com', i18n: { languages: ['fr'], defaultLanguage: 'fr' } },
    ],
    i18n: {
      languages: [
        { id: 'en', tag: 'en-GB', title: 'English', nativeName: 'English', flag: 'gb', enabled: true },
        { id: 'de', tag: 'de-DE', title: 'German', nativeName: 'Deutsch', flag: 'de', enabled: true },
        { id: 'fr', tag: 'fr-FR', title: 'French', nativeName: 'Français', flag: 'fr', enabled: true },
      ],
      defaultLanguage: 'en',
      routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
      permalinks: {
        product: { pattern: '/products/{slug}', slugField: 'handle', localized: { de: '/produkte/{slug}', fr: '/produits/{slug}' } },
        collection: { pattern: '/collections/{slug}', slugField: 'handle', localized: { de: '/kollektionen/{slug}' } },
        lookbook: { pattern: '/lookbooks/{slug}' },
        filterPage: { pattern: '/shop/{slug}' },
      },
    },
    // AI on, with a monthly budget: the enrichment recipe runs once an instance admin sets up a model (no key is seeded).
    ai: { ...defaultAiSettings(), enabled: true, roles: ['owner', 'admin', 'editor'], budget: { limitUsd: 40, period: 'month' } },
  },
  async seed(k) {
    k.schema(SHOP_SCHEMA)
    const pic = await k.pictures(PICTURES)
    const img = (p: string, key = 'i0') => ({ ...pic[p], _key: key })
    const blocks = (paras: string[]) => paras.map((t) => k.block(t))
    const blocksBy = (m: Partial<Record<Lang, string[]>>) => Object.fromEntries(Object.entries(m).map(([l, ps]) => [l, blocks(ps!)]))

    // The companies product safety asks for, and the size guides products share: written once, picked on each product.
    k.publish(OPERATORS, 'mira')
    k.publish(SIZE_GUIDES.map((g): Doc => ({ _id: g.id, _type: 'sizeGuide', title: g.title,
      table: { _type: 'table', headerRow: true, rows: g.rows.map((cells, i) => ({ _type: 'tableRow', _key: `r${i}`, cells })) },
      notes: Object.fromEntries(Object.entries(g.notes).map(([l, t]) => [l, [k.block(t!)]])) })), 'mira')

    // The products: what the shop sync created (handle, title, variants), with the team's stories, pictures and safety texts.
    const product = (p: Product): Doc => ({
      _id: p.id, _type: 'product', _sites: p.sites, handle: p.handle, title: served(p.title, p.sites),
      ...(p.story ? { story: blocksBy(served(p.story, p.sites)) } : {}),
      images: [img(p.pic)],
      ...(p.sizeGuide ? { sizeGuide: { _type: 'reference', _ref: p.sizeGuide } } : {}),
      variants: p.variants, markets: p.markets,
      manufacturer: { _type: 'reference', _ref: p.manufacturer },
      ...(p.responsiblePerson ? { responsiblePerson: { _type: 'reference', _ref: p.responsiblePerson } } : {}),
      ...(p.safety ? { safetyInformation: served(SAFETY[p.safety], p.sites) } : {}),
      ...(p.id === 'product-ridgeline-rain-jacket' ? { seo: RIDGELINE_SEO } : {}),
    })
    const titleOnly = new Set(['product-bothy-fleece-hoodie', 'product-moorland-waxed-cap'])
    k.publish(PRODUCTS.filter((p) => !titleOnly.has(p.id)).map(product), 'mira')
    k.publish(PRODUCTS.filter((p) => titleOnly.has(p.id)).map(product), 'sam')

    k.publish(COLLECTIONS.map((c): Doc => ({ _id: c.id, _type: 'collection', title: c.title, handle: c.handle, intro: c.intro,
      image: pic[c.pic], featured: c.featured.map((id) => k.ref(id)) })), 'amara')

    // The summer lookbook (UK and German storefronts) and two filter landing pages, one per storefront language.
    k.publish([
      { _id: 'lookbook-summer-trails', _type: 'lookbook', _sites: ['uk', 'de'], title: { en: 'Summer trails', de: 'Sommerpfade' }, slug: slug('summer-trails'),
        intro: { en: 'Light layers for long evenings above the tree line.', de: 'Leichte Lagen für lange Abende oberhalb der Baumgrenze.' },
        looks: [
          { _type: 'look', _key: 'l1', image: pic.fells, caption: { en: 'Beck windshell over the Tarn base layer', de: 'Beck Windjacke über dem Tarn Merino-Funktionsshirt' },
            products: [k.ref('product-beck-packable-windshell', 'p1'), k.ref('product-tarn-merino-base-layer', 'p2')] },
          { _type: 'look', _key: 'l2', image: pic.gloves, caption: { en: 'Summit gloves for the scramble to the top', de: 'Summit Handschuhe für die Kraxelei zum Gipfel' },
            products: [k.ref('product-summit-trail-gloves', 'p1'), k.ref('product-scree-softshell-trousers', 'p2')] },
        ],
        seo: { metaDescription: { en: 'Light layers for summer evenings on the fells: the Beck windshell, the Tarn merino base layer and the Summit trail gloves, all in one small rucksack.',
          de: 'Leichte Lagen für Sommerabende in den Bergen: die Beck Windjacke, das Tarn Merino-Funktionsshirt und die Summit Handschuhe.' } } },
      { _id: 'filter-merino-base-layers', _type: 'filterPage', _sites: ['uk'], title: 'Merino base layers', slug: slug('merino-base-layers'), collection: 'base-layers',
        filters: [{ _type: 'facet', _key: 'f1', key: 'material', value: 'merino' }],
        intro: [k.block('Merino keeps you warm when it is damp and does not hold smells. Our base layers are knitted from 190 g/m² merino and cut long in the back, so they stay tucked in under a rucksack.')],
        faq: [
          { _type: 'faqItem', _key: 'q1', question: 'How do I wash merino?', answer: 'At 30 °C on a wool cycle, then dry it flat. Skip the fabric softener: it coats the fibres and they stop wicking.' },
          { _type: 'faqItem', _key: 'q2', question: 'Does merino itch?', answer: 'Fine merino feels soft on most skin. The Tarn base layer is knitted from 17.5 micron wool, finer than most jumpers.' },
        ],
        seo: { metaDescription: { en: 'Merino base layers that stay warm when damp and fresh after days on the trail. 190 g/m², knitted in Sweden, free UK delivery.' } } },
      { _id: 'filter-merino-funktionswaesche', _type: 'filterPage', _sites: ['de'], title: 'Merino-Funktionswäsche', slug: slug('merino-funktionswaesche'), collection: 'base-layers',
        filters: [{ _type: 'facet', _key: 'f1', key: 'material', value: 'merino' }],
        intro: [k.block('Merino wärmt auch feucht und nimmt keine Gerüche an. Unsere Funktionswäsche wird aus Merinowolle mit 190 g/m² gestrickt und ist am Rücken lang geschnitten, damit sie unter dem Rucksack in der Hose bleibt.')],
        faq: [
          { _type: 'faqItem', _key: 'q1', question: 'Wie wasche ich Merino?', answer: 'Bei 30 °C im Wollprogramm, danach liegend trocknen. Verzichten Sie auf Weichspüler: Er legt sich um die Fasern und sie transportieren keine Feuchtigkeit mehr.' },
        ],
        seo: { metaDescription: { de: 'Merino-Funktionswäsche, die auch feucht wärmt und nach Tagen unterwegs frisch bleibt. 190 g/m², in Schweden gestrickt.' } } },
    ], 'amara')

    // ---------------------------------------------------------------- the autumn campaign as a scheduled release
    // A new lookbook and a new filter page, the parka going on sale in Germany, Austria and France with its German and
    // French texts, and the summer lookbook taken offline: published together at one time.
    const rel = releases(k.app)
    const amara = k.as('amara')
    const autumn = rel.create(amara, { id: 'autumn-layers', title: 'Autumn layers',
      description: 'The autumn campaign: the lookbook, the landing page for rain jackets and the parka for the German and French storefronts. The summer lookbook goes offline.' })
    rel.putVersion(amara, autumn.id, 'lookbook-autumn-layers', { type: 'lookbook', document: { _sites: ['uk', 'de', 'fr'],
      title: { en: 'Autumn layers', de: 'Herbstlagen', fr: 'Couches d\'automne' }, slug: slug('autumn-layers'),
      intro: { en: 'Three layers for wet ridges and short days: a merino base, an insulated mid layer and a shell.',
        de: 'Drei Lagen für nasse Grate und kurze Tage: eine Basis aus Merino, eine isolierende Mittelschicht und eine Jacke.',
        fr: 'Trois couches pour les crêtes mouillées et les jours courts : une base en mérinos, une couche isolante et une veste.' },
      looks: [
        { _type: 'look', _key: 'l1', image: pic.campaign, caption: { en: 'Corrie parka over the Tarn base layer', de: 'Corrie Isolationsparka über dem Tarn Merino-Funktionsshirt', fr: 'Parka isolée Corrie sur la sous-couche mérinos Tarn' },
          products: [k.ref('product-corrie-insulated-parka', 'p1'), k.ref('product-tarn-merino-base-layer', 'p2')] },
        { _type: 'look', _key: 'l2', image: pic.jacket, caption: { en: 'Ridgeline rain jacket and Fellside socks for a wet day on the hill', de: 'Ridgeline Regenjacke und Fellside Wandersocken für einen nassen Tag am Berg', fr: 'Veste de pluie Ridgeline et chaussettes Fellside pour une journée humide en montagne' },
          products: [k.ref('product-ridgeline-rain-jacket', 'p1'), k.ref('product-fellside-hiking-socks', 'p2')] },
      ],
      seo: { metaDescription: {
        en: 'Three layers for wet ridges and short days: the Corrie insulated parka, the Tarn merino base layer and the Ridgeline rain jacket.',
        de: 'Drei Lagen für nasse Grate und kurze Tage: der Corrie Isolationsparka, das Tarn Merino-Funktionsshirt und die Ridgeline Regenjacke.',
        fr: 'Trois couches pour les crêtes mouillées et les jours courts : la parka isolée Corrie, la sous-couche mérinos Tarn et la veste de pluie Ridgeline.' } } } })
    rel.putVersion(amara, autumn.id, 'filter-waterproof-jackets-under-200', { type: 'filterPage', document: { _sites: ['uk'],
      title: 'Waterproof jackets under £200', slug: slug('waterproof-jackets-under-200'), collection: 'jackets',
      filters: [{ _type: 'facet', _key: 'f1', key: 'waterproof', value: 'yes' }, { _type: 'facet', _key: 'f2', key: 'price_max', value: '200' }],
      intro: [k.block('Shells that keep the rain out for a full day on the hill, all under £200. Each one has taped seams, a hood that takes a helmet and a membrane rated to at least 20,000 mm.')],
      faq: [
        { _type: 'faqItem', _key: 'q1', question: 'How do I reproof a rain jacket?', answer: 'Wash it with a technical cleaner, then tumble dry on low heat to reactivate the water-repellent finish. Spray on a reproofer once water stops beading.' },
        { _type: 'faqItem', _key: 'q2', question: 'What does 20,000 mm mean?', answer: 'The height of a column of water the fabric holds back before it leaks. Above 10,000 mm a jacket is waterproof in heavy rain; 20,000 mm also holds under rucksack straps.' },
      ],
      seo: { metaDescription: { en: 'Waterproof three-layer jackets under £200 for long days on the hill: taped seams, hoods that take a helmet and PFC-free membranes.' } } } })
    // The parka: Lena's German and Sofía's French, and Amara's markets and storefronts.
    const parka = PRODUCTS.find((p) => p.id === 'product-corrie-insulated-parka')!
    rel.putVersion(k.as('lena'), autumn.id, parka.id, { patch: { set: {
      'title.de': parka.title.de,
      'story.de': blocks(['Synthetische Isolation mit 133 g/m², die auch in nassem Schnee ihr Volumen behält, unter einer Hülle aus recyceltem Polyester mit PFC-freier Imprägnierung. Die Hüftlänge bedeckt einen Klettergurt, und zwei Brusttaschen halten Handy und Karte von der Kälte fern.',
        'Der Parka wiegt 780 g in Größe M. Wählen Sie eine Größe größer, wenn Sie ihn über einer Fleecejacke tragen. Bei 30 °C waschen und bei niedriger Temperatur im Trockner trocknen.']),
      'safetyInformation.de': SAFETY.insulated.de } } })
    rel.putVersion(k.as('sofia'), autumn.id, parka.id, { patch: { set: {
      'title.fr': 'Parka isolée Corrie',
      'story.fr': blocks(['Une isolation synthétique de 133 g/m² qui garde son gonflant dans la neige mouillée, sous une enveloppe en polyester recyclé avec un traitement déperlant sans PFC. La longueur aux hanches couvre un baudrier, et deux poches poitrine gardent le téléphone et la carte à l\'abri du froid.',
        'La parka pèse 780 g en taille M. Prenez une taille au-dessus si vous la portez sur une polaire. Lavez-la à 30 °C et séchez-la au sèche-linge à basse température.']),
      'safetyInformation.fr': SAFETY.insulated.fr } } })
    rel.putVersion(amara, autumn.id, parka.id, { patch: { set: { _sites: ['uk', 'de', 'fr'], markets: ['GB', 'DE', 'AT', 'FR'],
      responsiblePerson: { _type: 'reference', _ref: 'operator-harrow-peak-europe' } } } })
    rel.putVersion(amara, autumn.id, 'lookbook-summer-trails', { action: 'unpublish' })
    rel.update(amara, autumn.id, { summary: 'Adds the lookbook "Autumn layers" on all three storefronts and the landing page "Waterproof jackets under £200" on the UK storefront. Puts the Corrie insulated parka on sale in Germany, Austria and France, with its German and French texts and the EU responsible person. Takes the lookbook "Summer trails" offline.' })
    rel.schedule(amara, autumn.id, { publishAt: k.at(12, 7), timezone: 'Europe/Berlin' })

    // ---------------------------------------------------------------- work in progress
    // Mira's newer draft of the jacket: the fabric changed and the jacket is lighter. German and French follow on approval.
    const ridgeline = PRODUCTS[0]
    k.actions([{ actionType: 'edit', id: ridgeline.id, patch: { set: { 'story.en': blocks([ridgeline.story!.en![0],
      'Pit zips open from the shoulder to the waist for the climb. The jacket weighs 395 g in size M and has a regular fit with room for a fleece. Wash it at 30 °C with a technical cleaner, then tumble dry on low to restore the water repellency.']) } } }], 'mira')
    // Lena's German landing page for rain jackets, waiting for a review.
    k.draft([{ _id: 'filter-regenjacken', _type: 'filterPage', _sites: ['de'], title: 'Regenjacken für Bergtouren', slug: slug('regenjacken-fuer-bergtouren'), collection: 'jackets',
      filters: [{ _type: 'facet', _key: 'f1', key: 'waterproof', value: 'yes' }],
      intro: [k.block('Wasserdichte Jacken für lange Tage in den Bergen: mit verklebten Nähten, helmtauglicher Kapuze und einer Membran mit mindestens 20.000 mm Wassersäule.')],
      faq: [{ _type: 'faqItem', _key: 'q1', question: 'Wie imprägniere ich eine Regenjacke neu?', answer: 'Mit einem Spezialwaschmittel waschen und bei niedriger Temperatur im Trockner trocknen. Perlt das Wasser nicht mehr ab, ein Imprägnierspray verwenden.' }] }], 'lena')

    k.comment('product-bothy-fleece-hoodie', [
      { by: 'mira', body: 'Bothy and the Moorland cap came from the shop with a title only. The test run of "Enrich products with AI" picks both. @admin can we start the real run? An admin approves it with the estimate.', field: 'story' },
      { by: 'priya', body: 'The test run shows three AI steps per product. I approve it once we have the pilot cost per product from Settings › AI › Usage.' },
    ])
    k.comment(ridgeline.id, [
      { by: 'lena', body: 'The English draft says 395 g now. I will change the German and French weight when it is approved, so the storefronts never disagree.', field: 'story' },
      { by: 'mira', body: 'Thanks. @admin can you confirm 395 g with the product team before I publish?' },
    ])
    k.comment('size-guide-trousers', [
      { by: 'amara', body: 'German customers ask for the length in short and long fits. Can the shop send the inside leg per fit, or do we add two tables here?', field: 'table' },
    ])
    k.askReview('lena', { id: 'filter-regenjacken', type: 'filterPage', title: 'Regenjacken für Bergtouren' }, 'The German landing page for rain jackets. Is one FAQ question enough for the first version?')

    // ---------------------------------------------------------------- the AI product enrichment recipe
    k.instruction({ slug: 'brand-voice', title: 'Brand voice',
      body: 'Warm and plain. Short sentences. No superlatives ("best", "revolutionary"). British spelling. Weights in grams, fabrics in g/m² or denier, temperatures in °C.' })
    k.instruction({ slug: 'product-copy', title: 'Product copy', activation: 'auto', appliesTo: { types: ['product'] },
      description: 'How product stories are written.',
      body: 'Lead with what the product does for the buyer. Name materials, weight, fit and care. Never invent specifications, prices or certifications: use only the facts in the document.' })
    k.instruction({ slug: 'safety-texts', title: 'Safety texts', activation: 'auto', appliesTo: { types: ['product'] },
      description: 'Keeps AI away from the GPSR safety information.',
      body: 'Never write or change safetyInformation, manufacturer or responsiblePerson. The product safety team writes them; translate them only in a translation job that a person reviews.' })
    if (k.enabled('translation')) {
      const tr = translation(k.app)
      for (const g of [
        { term: BRAND, doNotTranslate: true, caseSensitive: true, note: 'The brand' },
        ...['Ridgeline', 'Cairn', 'Tarn', 'Scree', 'Bothy', 'Fellside', 'Corrie', 'Moorland', 'Summit', 'Beck'].map((term) => ({ term, doNotTranslate: true, caseSensitive: true, note: 'A product line' })),
        { term: 'waterproof', translations: { de: 'wasserdicht', fr: 'imperméable' } },
        { term: 'base layer', translations: { de: 'Funktionsshirt', fr: 'sous-couche' } },
        { term: 'pit zips', translations: { de: 'Unterarmreißverschlüsse', fr: 'zips d\'aération' } },
      ]) tr.glossaryUpsert(k.project, g)
    }

    const story = k.enabled('ai') ? saveAction(k.app, k.as('mira'), { type: 'product', path: 'story', target: 'field', title: 'Write the product story', prompt: STORY_PROMPT, visibility: 'shared', icon: 'Sparkles' }, null) as { id: string } : null
    if (k.enabled('automations')) {
      const auto = automations(k.app)
      const sam = k.as('sam')
      auto.save(sam, SYNC_AUTOMATION)
      if (story) {
        auto.save(sam, enrichAutomation(story.id))
        // A test run from the automation page: it picks the two products without a story, simulates the approval and
        // mocks the AI steps, so it costs nothing.
        await auto.dryRun(sam, 'enrich-products', { input: { costPerProductUsd: 0.02 } })
      }
    }

    // ---------------------------------------------------------------- the assistant changed the model (TES-945)
    await seedAssistantStructure(k, SHOP_STRUCTURE_TALK)

    // ---------------------------------------------------------------- the desk and saved views
    k.structure({ title: 'Content', items: [
      { kind: 'type', type: 'product', title: 'Product content', icon: 'shopping-bag', ordering: [{ field: 'handle', direction: 'asc' }] },
      { kind: 'type', type: 'collection', title: 'Collections', icon: 'layout-grid' },
      { kind: 'divider', title: 'Campaigns' },
      { kind: 'type', type: 'lookbook', title: 'Lookbooks', icon: 'book-image' },
      { kind: 'type', type: 'filterPage', title: 'Filter landing pages', icon: 'filter' },
      { kind: 'divider', title: 'Shared' },
      { kind: 'type', type: 'sizeGuide', title: 'Size guides', icon: 'ruler' },
      ...(k.enabled('ai') ? [{ kind: 'type' as const, type: 'activity', title: 'Activities', icon: 'tag' }] : []),
      { kind: 'type', type: 'economicOperator', title: 'Manufacturers and EU responsible persons', icon: 'factory' },
      { kind: 'divider' },
      { kind: 'link', title: 'UK storefront', url: 'https://www.example.com', icon: 'globe' },
    ] })
    k.views({
      'all-products': { type: 'product', name: 'All products', kind: 'table', position: 0,
        columns: ['handle', 'sizeGuide', 'manufacturer', 'responsiblePerson', 'markets'], sort: [{ field: 'handle', dir: 'asc' }] },
      'products-without-story': { type: 'product', name: 'Needs a story', kind: 'table', columns: ['handle', 'markets'],
        filter: [{ field: 'story', op: '!defined' }], sort: [{ field: 'handle', dir: 'asc' }] },
      'collections-gallery': { type: 'collection', name: 'Gallery', kind: 'gallery', cover: 'image', cardSize: 'medium', columns: ['handle'] },
    }, { product: { description: 'One entry per shop product, keyed by its handle. The shop owns price and stock; the storefront reads both.' } })

    // The content team's forum and notebook.
    k.discussions({
      categories: [
        { key: 'campaigns', name: 'Campaigns', description: 'Lookbooks, landing pages and what goes live when.', color: 'blue' },
        { key: 'products', name: 'Product content', description: 'Stories, pictures, translations and safety texts.', color: 'green' },
      ],
      threads: [
        { by: 'amara', title: 'Autumn layers is scheduled', category: 'campaigns', days: -2, pinned: true, react: ['mira', '🍂'],
          body: 'The release is scheduled: the lookbook, the rain jacket landing page and the parka for Germany, Austria and France, all going live at the same moment. If you change anything in it from now on, say so here.',
          replies: [['lena', 'The German parka texts are in the release. I will read them once more on the storefront preview.', -2], ['sofia', 'The French ones too.', -1]] },
        { by: 'lena', title: 'Which weight do we show for the Ridgeline jacket?', category: 'products', days: -1, answer: 0,
          body: 'The English draft says 395 g, the German and French texts still say 410 g. Which one is right? @mira',
          replies: [['mira', '395 g from the new fabric batch. Wait for the product team to confirm, then change all three on the same day.', -1], ['lena', 'Will do.', 0]] },
        { by: 'sam', title: 'Products that come from the shop with a title only', category: 'products', days: -5,
          body: 'The shop sync creates a product with its handle, title and variants. The two without a story are in the view Needs a story; the enrichment automation drafts them after an admin approves the cost.',
          replies: [['priya', 'Good. I approve the run once we have the pilot cost per product.', -4]] },
      ],
    })
    k.notes({
      notebook: { id: 'notebook-shop-content', title: 'Product content', icon: '🧵', description: 'Shoot lists, translation notes and plans of the content team.', by: 'amara' },
      notes: [
        { id: 'note-shop-autumn-shoot', by: 'amara', title: 'Autumn shoot: what we still need', icon: '📸', days: -4, pinned: true, links: ['product-corrie-insulated-parka'],
          body: '## Corrie parka\n\n- Front and back on a model, navy, size M\n- A close-up of the chest pockets\n- One picture in wet snow, for the lookbook\n\n## Alt text\n\nWrite the alt text when the pictures come in, in English first. Lena and Sofía translate it with the story.' },
        { id: 'note-shop-review-points', by: 'admin', title: 'Before the autumn release', icon: '📝', days: -1, visibility: 'personal',
          body: '- Check the parka\'s EU responsible person on the French storefront\n- Confirm the Ridgeline weight with the product team\n- Ask Sam when the shop sync key is in' },
      ],
    })

    // The dashboard: what the project is, then the catalogue at a glance.
    k.dashboard({
      intro: {
        eyebrow: BRAND, title: 'Product content for an outdoor clothing shop', image: pic.fells.asset._ref, layout: 'image-right',
        body: 'Harrow & Peak makes outdoor clothing in Kendal and sells it on three storefronts. The shop keeps price and stock; this project keeps what sits around a product: the story, the pictures, size guides, lookbooks and safety texts, in English, German and French.\n\n- **Open a product** to see its texts per language and the variants the shop sent.\n- **Releases** holds the autumn campaign, scheduled to go live in one go.\n- **Discussions** and **Notes** are where the team plans the next drop.',
        ctas: [{ label: 'Open the products', url: 'content/product' }, { label: 'See the autumn release', url: 'releases/autumn-layers' }],
      },
      sections: [
        { key: 'catalogue', title: 'Catalogue', widgets: [
          { key: 'stats', widget: 'content-stats', width: 12, settings: { types: ['product', 'collection', 'lookbook', 'filterPage', 'sizeGuide'] } },
          { key: 'needs-story', widget: 'query', width: 6, title: 'Products that need a story', settings: { view: 'products-without-story', display: 'list', limit: 5 } },
          { key: 'recent', widget: 'recently-edited', width: 6, settings: { limit: 6 } },
        ] },
        { key: 'you', title: 'For you', widgets: [
          { key: 'tasks', widget: 'tasks', width: 6 },
          { key: 'comments', widget: 'comments-for-you', width: 6 },
        ] },
      ],
    })
  },
}
