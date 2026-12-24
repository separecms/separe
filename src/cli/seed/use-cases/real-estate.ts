// The use case "Real estate listings" (separe.dev/use-cases/real-estate): the website of Linden & Vale Estates, an
// invented agency with two offices. Listings carry a status, a price (or price on request), the energy certificate, a
// point on the map and a photo gallery; districts are areas drawn on the map; a new-build development counts its units
// with rollups; a viewing-request form names the listing it asks about, and the requests are triaged the way the
// "Assign viewing requests" automation does it. The guide's six automations are on, saved after the content so nothing
// runs at seed time. The model and the content follow the use-case page (separe-web, cases/real-estate.ts) and its
// screenshot script (scripts/use-case-shots/real-estate.mjs).
import { defineForm } from '../../../../sdk/forms.js'
import type { OgLayout } from '../../../../sdk/og.js'
import type { FieldDef, SchemaDefinition, TypeDef } from '../../../schema/types.ts'
import type { Permission } from '../../../store/types.ts'
import { automations } from '../../../automations/service.ts'
import type { Doc, ImageValue, PersonKey, Picture, UseCase, UseCaseKit } from './kit.ts'

const SITE = 'Linden & Vale Estates'
const TZ = 'Europe/Bratislava'

// ------------------------------------------------------------------ the schema (the guide's model, plus the copy an agency writes)
const STATUS = [
  { value: 'available', title: 'Available' },
  { value: 'reserved', title: 'Reserved' },
  { value: 'underOffer', title: 'Under offer' },
  { value: 'sold', title: 'Sold' },
  { value: 'let', title: 'Let' },
]
const onRequest = { field: 'priceOnRequest', op: '==', value: true }
const priceFields = (fieldset?: string): FieldDef[] => [
  { name: 'priceOnRequest', type: 'boolean', title: 'Price on request', initialValue: false, ...(fieldset ? { fieldset } : {}),
    description: 'Hides the price on the website. The price stays stored for the agency.' },
  { name: 'price', type: 'number', hidden: onRequest, validation: { required: true, min: 0 }, ...(fieldset ? { fieldset } : {}),
    description: 'The asking price, or the monthly rent of a rental.' },
  { name: 'currency', type: 'string', initialValue: 'EUR', hidden: onRequest, ...(fieldset ? { fieldset } : {}),
    options: { list: ['EUR', 'CZK', 'PLN', 'HUF', 'GBP', 'CHF'] }, validation: { required: true } },
] as FieldDef[]

const ENERGY_CERTIFICATE = {
  name: 'energyCertificate', type: 'object', title: 'Energy certificate',
  description: 'The EU energy performance rules ask for the class and the indicator in every sale or rental advert.',
  fields: [
    { name: 'exempt', type: 'boolean', title: 'Exempt from a certificate', description: 'Only for buildings the law exempts, such as listed buildings.' },
    { name: 'class', type: 'string', title: 'Energy class',
      options: { list: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], layout: 'radio', direction: 'horizontal' },
      validation: { required: { field: 'exempt', op: '!=', value: true } } },
    { name: 'indicator', type: 'number', title: 'Energy use (kWh/m² per year)',
      validation: { required: { field: 'exempt', op: '!=', value: true }, min: 0 } },
    { name: 'document', type: 'file', title: 'Certificate (PDF)', options: { accept: 'application/pdf' } },
    { name: 'validUntil', type: 'date' },
  ],
}

const OFFICE = {
  name: 'office', type: 'document', title: 'Office', icon: 'building',
  description: 'A branch of the agency. Its manager answers viewing requests for agents who have no Studio account.',
  preview: { select: { title: 'name', subtitle: 'phone' } },
  fields: [
    { name: 'name', type: 'string', validation: { required: true } },
    { name: 'address', type: 'text', options: { rows: 3 } },
    { name: 'location', type: 'geopoint', options: { search: true } },
    { name: 'phone', type: 'string' },
    { name: 'email', type: 'email' },
    { name: 'openingHours', type: 'text', title: 'Opening hours', options: { rows: 3 } },
    { name: 'manager', type: 'user', title: 'Office manager', description: 'Gets the viewing requests of agents without a Studio account.' },
  ],
}

const AGENT = {
  name: 'agent', type: 'document', title: 'Agent', icon: 'user',
  description: 'A broker of the agency. Listings name their agent, and viewing requests go to the agent\'s Studio account.',
  preview: { select: { title: 'name', subtitle: 'email', media: 'photo' } },
  fields: [
    { name: 'name', type: 'string', validation: { required: true } },
    { name: 'photo', type: 'image', fields: [{ name: 'alt', type: 'string' }] },
    { name: 'office', type: 'reference', to: [{ type: 'office' }], inverse: { name: 'agents', title: 'Agents' } },
    { name: 'email', type: 'email', description: 'Viewing requests for this agent\'s listings go here.' },
    { name: 'phone', type: 'string' },
    { name: 'languages', type: 'array', of: [{ type: 'string' }], options: { list: ['English', 'Slovak', 'Czech', 'German', 'Hungarian', 'Swedish'] } },
    { name: 'user', type: 'user', description: 'The agent\'s Studio account, if they edit their own listings.' },
  ],
}

const DISTRICT = {
  name: 'district', type: 'document', title: 'District', icon: 'map',
  description: 'A neighbourhood with its boundary drawn on the map. District pages list the listings inside the area.',
  fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
    { name: 'area', type: 'geopoint', options: { geometry: 'polygon', defaultCenter: { lat: 48.1430, lng: 17.1150 }, defaultZoom: 13 },
      description: 'The district boundary. Listings inside it belong to the district.' },
    { name: 'intro', type: 'array', of: [{ type: 'block' }] },
  ],
}

const AMENITIES = ['Balcony', 'Terrace', 'Garden', 'Lift', 'Parking', 'Cellar', 'Furnished', 'Pets allowed', 'River view', 'Air conditioning']

const LISTING = {
  name: 'listing', type: 'document', title: 'Listing', icon: 'house',
  description: 'A property for sale or rent. The status, the price and the energy certificate show in every advert; the listing goes offline when its mandate ends.',
  featuredImage: { title: 'Cover photo' },
  groups: [
    { name: 'listing', title: 'Listing', default: true },
    { name: 'property', title: 'Property' },
    { name: 'photos', title: 'Photos' },
    { name: 'mandate', title: 'Mandate' },
  ],
  fieldsets: [
    { name: 'price', title: 'Price', columns: 3 },
    { name: 'size', title: 'Size and building', columns: 3 },
  ],
  preview: { select: { title: 'title', subtitle: 'reference', media: 'featuredImage' } },
  // The article layout: the summary and the description on the writing canvas, the cover photo, the status, the price
  // and the agent in the sidebar. The Mandate tab keeps the agent and the dates in its form.
  editor: {
    mode: 'article', title: 'title', lead: 'summary', body: 'description',
    panels: [
      { name: 'status', title: 'Status and price', fields: ['status', 'offer', 'propertyType', 'priceOnRequest', 'price', 'currency', 'serviceCharge', 'pricePerM2'] },
      { name: 'agent', title: 'Agent and mandate', group: 'listing', fields: ['agent', 'listedUntil'] },
      { name: 'listing', title: 'Reference and address', fields: ['reference', 'slug'], collapsed: true },
    ],
  },
  orderings: [{ name: 'priceAsc', title: 'Price, lowest first', by: [{ field: 'price', direction: 'asc' }] }],
  fields: [
    { name: 'title', type: 'string', group: 'listing', validation: { required: true, max: 90 } },
    { name: 'slug', type: 'slug', group: 'listing', options: { source: 'title' }, validation: { required: true } },
    { name: 'reference', type: 'string', title: 'Reference number', group: 'listing', description: 'The id in your CRM. Imports match on it.', validation: { unique: true } },
    { name: 'offer', type: 'string', group: 'listing', validation: { required: true },
      options: { list: [{ value: 'sale', title: 'For sale' }, { value: 'rent', title: 'For rent' }], layout: 'radio' } },
    { name: 'propertyType', type: 'string', group: 'listing', options: { list: ['apartment', 'house', 'land', 'commercial'] }, validation: { required: true } },
    { name: 'status', type: 'string', group: 'listing', initialValue: 'available', options: { list: STATUS }, validation: { required: true } },
    ...priceFields('price').map((f) => ({ ...f, group: 'listing' })),
    { name: 'serviceCharge', type: 'number', title: 'Service charge (EUR per month)', group: 'listing', fieldset: 'price', hidden: { field: 'propertyType', op: '==', value: 'land' }, validation: { min: 0 } },
    { name: 'summary', type: 'text', group: 'listing', options: { rows: 3 }, description: 'Two sentences for the listing card and search results.', validation: { max: 240 } },
    { name: 'description', type: 'array', group: 'listing', of: [{ type: 'block' }] },
    { name: 'areaM2', type: 'number', title: 'Area', append: 'm²', group: 'property', fieldset: 'size', validation: { min: 1 } },
    { name: 'plotM2', type: 'number', title: 'Plot', append: 'm²', group: 'property', fieldset: 'size', validation: { min: 1 }, hidden: { field: 'propertyType', op: '==', value: 'apartment' } },
    { name: 'rooms', type: 'number', group: 'property', fieldset: 'size', validation: { min: 0, integer: true } },
    { name: 'floor', type: 'number', group: 'property', fieldset: 'size', description: '0 is the ground floor.', validation: { integer: true }, hidden: { field: 'propertyType', op: '==', value: 'land' } },
    { name: 'yearBuilt', type: 'number', title: 'Year built', group: 'property', fieldset: 'size', validation: { min: 1700, max: 2100, integer: true }, hidden: { field: 'propertyType', op: '==', value: 'land' } },
    { name: 'heating', type: 'string', group: 'property', fieldset: 'size', options: { list: ['Heat pump', 'District heating', 'Gas boiler', 'Electric'] }, hidden: { field: 'propertyType', op: '==', value: 'land' } },
    { name: 'amenities', type: 'array', group: 'property', of: [{ type: 'string' }], options: { list: AMENITIES } },
    { name: 'transport', type: 'text', group: 'property', options: { rows: 2 }, description: 'Stops and walking times, as the website shows them.' },
    { name: 'location', type: 'geopoint', group: 'property', options: { search: true } },
    { name: 'district', type: 'reference', group: 'property', to: [{ type: 'district' }], description: 'Set by the automation "Put each listing in its district" from the point on the map.' },
    { name: 'energy', type: 'energyCertificate', group: 'property', hidden: { field: 'propertyType', op: '==', value: 'land' }, validation: { required: true } },
    { name: 'gallery', type: 'array', group: 'photos', options: { layout: 'grid' },
      of: [{ type: 'image', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string' }, { name: 'caption', type: 'string' }] }] },
    { name: 'agent', type: 'reference', group: 'mandate', to: [{ type: 'agent' }], inverse: { name: 'listings', title: 'Listings' } },
    // TES-583: the role Broker may change the listings that name its person here.
    { name: 'owner', type: 'user', title: 'Broker', group: 'mandate', description: 'The person who keeps this listing up to date. Brokers change only the listings that name them here.' },
    { name: 'listedUntil', type: 'date', group: 'mandate', description: 'The end of the mandate. The listing goes offline that day.' },
    { name: 'mandateFile', type: 'file', title: 'Signed mandate', group: 'mandate', visibility: 'private', options: { accept: 'application/pdf' }, description: 'For the agency only: the website never gets this field, and the file is in the private folder Mandates.' }, // TES-982
    { name: 'soldAt', type: 'date', group: 'mandate', readOnly: true, description: 'Set when the status becomes Sold or Let.' },
    { name: 'priceHistory', type: 'array', group: 'mandate', readOnly: true,
      of: [{ type: 'object', name: 'priceChange', fields: [
        { name: 'price', type: 'number' },
        { name: 'currency', type: 'string' },
        { name: 'until', type: 'datetime' },
      ] }] },
    { name: 'pricePerM2', type: 'formula', title: 'Price per m²', group: 'listing',
      options: { returns: 'number', expression: 'select(priceOnRequest != true && areaM2 > 0 => round(price / areaM2), null)' } },
  ],
}

const DEVELOPMENT = {
  name: 'development', type: 'document', title: 'Development', icon: 'building-2',
  description: 'A new-build project. Its units are their own documents; the counts and the lowest price are computed from them.',
  featuredImage: { title: 'Cover image' },
  fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
    { name: 'developer', type: 'string', description: 'The company that builds it.' },
    { name: 'district', type: 'reference', to: [{ type: 'district' }] },
    { name: 'location', type: 'geopoint', options: { search: true } },
    { name: 'completion', type: 'date', title: 'Expected completion' },
    { name: 'summary', type: 'text', options: { rows: 3 }, validation: { max: 240 } },
    { name: 'description', type: 'array', of: [{ type: 'block' }] },
    { name: 'gallery', type: 'array', options: { layout: 'grid' }, of: [{ type: 'image', fields: [{ name: 'alt', type: 'string' }] }] },
    { name: 'totalUnits', type: 'rollup', options: { relation: 'units', calc: 'count' } },
    { name: 'availableUnits', type: 'rollup', options: { relation: 'units', calc: 'count', where: 'status == "available"' } },
    { name: 'priceFrom', type: 'rollup', title: 'Price from', options: { relation: 'units', property: 'price', calc: 'min', where: 'status == "available" && priceOnRequest != true' } },
  ],
}

const UNIT = {
  name: 'unit', type: 'document', title: 'Unit', icon: 'door-open',
  description: 'A flat in a development, as on its price list. Select several in the list to reserve them at once.',
  preview: { select: { title: 'label', subtitle: 'status' } },
  fieldsets: [{ name: 'size', title: 'Size', columns: 4 }],
  fields: [
    { name: 'development', type: 'reference', to: [{ type: 'development' }], inverse: { name: 'units', title: 'Units' }, validation: { required: true } },
    { name: 'label', type: 'string', description: 'As on the price list, e.g. "B-204".', validation: { required: true } },
    { name: 'building', type: 'string', fieldset: 'size' },
    { name: 'floor', type: 'number', fieldset: 'size', validation: { integer: true } },
    { name: 'rooms', type: 'number', fieldset: 'size', validation: { min: 1, integer: true } },
    { name: 'areaM2', type: 'number', title: 'Area', append: 'm²', fieldset: 'size', validation: { min: 1 } },
    { name: 'status', type: 'string', initialValue: 'available', options: { list: STATUS.filter((s) => s.value !== 'let') }, validation: { required: true } },
    ...priceFields(),
    { name: 'floorPlan', type: 'file', options: { accept: 'application/pdf,image/*' } },
    { name: 'energy', type: 'energyCertificate', validation: { required: true } },
  ],
}

export const VIEWING_REQUEST = defineForm({
  name: 'viewingRequest', title: 'Viewing requests', icon: 'calendar-check',
  description: 'Requests to view a listing, sent from its page. The page sends the listing\'s id in a hidden input.',
  fields: [
    { name: 'listing', type: 'reference', title: 'Listing', to: 'listing', required: true },
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'phone', type: 'phone', title: 'Phone' },
    { name: 'preferredDate', type: 'date', title: 'Preferred day' },
    { name: 'message', type: 'text', title: 'Message', max: 2000 },
    { name: 'consent', type: 'boolean', consent: true, title: 'I agree that my details are kept for six months to arrange the viewing.' },
  ],
}) as unknown as TypeDef

export const REAL_ESTATE_SCHEMA: SchemaDefinition = { types: [ENERGY_CERTIFICATE, OFFICE, AGENT, DISTRICT, LISTING, DEVELOPMENT, UNIT, VIEWING_REQUEST] as TypeDef[] }

// ------------------------------------------------------------------ the guide's automations
// As in docs/guides/real-estate.md#automations. One addition: a viewing request for an agent without a Studio account
// goes to the manager of the agent's office (the guide's version fails the step for such an agent).
const AUTOMATIONS = [
  { id: 'listing-mandate-end', title: 'Take a listing offline when its mandate ends',
    description: 'On the day in listedUntil, the listing is unpublished. It stays in the Studio as a draft, so publishing it again relists it.',
    trigger: { type: 'date.relative', types: ['listing'], field: 'listedUntil', offset: 'P0D', timezone: TZ },
    steps: [{ id: 'offline', type: 'content.unpublish', with: { id: { expr: '$trigger.documentId' } } }] },
  { id: 'listing-sold-date', title: 'Note the day a listing is sold or let',
    description: 'When a published listing becomes Sold or Let, the date goes into soldAt.',
    trigger: { type: 'content.changed', events: ['published'], types: ['listing'], filter: 'delta::changedAny(status) && after().status in ["sold", "let"]' },
    steps: [{ id: 'mark', type: 'content.patch', with: { id: { expr: '$trigger.documentId' }, set: { expr: '{ "soldAt": string::split($trigger.at, "T")[0] }' }, publish: true } }] },
  { id: 'listing-offline-after-sale', title: 'Take sold listings offline after 30 days',
    description: 'Thirty days after soldAt, a listing that is still Sold or Let is unpublished.',
    trigger: { type: 'date.relative', types: ['listing'], field: 'soldAt', offset: 'P30D', condition: 'status in ["sold", "let"]', timezone: TZ },
    steps: [{ id: 'offline', type: 'content.unpublish', with: { id: { expr: '$trigger.documentId' } } }] },
  { id: 'listing-price-history', title: 'Keep the price history of listings',
    description: 'When a published price changes, the old price and its currency are added to priceHistory with the date.',
    trigger: { type: 'content.changed', events: ['published'], types: ['listing'], filter: 'delta::changedAny(price) && defined(before().price)' },
    steps: [{ id: 'history', type: 'content.patch', with: { id: { expr: '$trigger.documentId' },
      append: { expr: '{ "priceHistory": [{ "price": $trigger.before.price, "currency": $trigger.before.currency, "until": $trigger.at }] }' }, publish: true } }] },
  { id: 'listing-district', title: 'Put each listing in its district',
    description: 'When a listing\'s point moves, the district whose area contains it becomes the listing\'s district.',
    trigger: { type: 'content.changed', events: ['published'], types: ['listing'], filter: 'delta::changedAny(location)' },
    steps: [
      { id: 'find', type: 'query', with: { query: '*[_type == "district" && geo::contains(area, $location)][0]._id', params: { location: { expr: '$trigger.document.location' } } } },
      { id: 'found', type: 'if', then: ['assign'], with: { condition: { expr: 'defined($steps.find.result) && $steps.find.result != $trigger.document.district._ref' } } },
      { id: 'assign', type: 'content.patch', with: { id: { expr: '$trigger.documentId' }, set: { expr: '{ "district": { "_type": "reference", "_ref": $steps.find.result } }' }, publish: true } },
    ] },
  { id: 'viewing-to-agent', title: 'Assign viewing requests to the listing agent',
    description: 'A new viewing request goes to the listing\'s agent, or to the office manager when the agent has no Studio account, with a follow-up for tomorrow.',
    trigger: { type: 'form.submitted', form: 'viewingRequest' },
    steps: [
      { id: 'listing', type: 'query', with: {
        query: '*[_type == "listing" && _id == $id][0]{ title, "agentUser": agent->user.id, "officeManager": agent->office->manager.id }',
        params: { id: { expr: '$trigger.submission.listing._ref' } } } },
      { id: 'hasAgent', type: 'if', then: ['route'], else: ['toOffice'], with: { condition: { expr: 'defined($steps.listing.result.agentUser) || defined($steps.listing.result.officeManager)' } } },
      { id: 'route', type: 'submission.update', with: { id: { expr: '$trigger.documentId' }, status: 'in_progress',
        assignee: { expr: 'coalesce($steps.listing.result.agentUser, $steps.listing.result.officeManager)' }, followUp: 'P1D',
        note: { expr: '"Viewing request for " + $steps.listing.result.title' } } },
      { id: 'toOffice', type: 'email.send', with: { to: ['office@example.com'], subject: 'Viewing request without an agent', text: 'Open Submissions to answer.' } },
    ] },
]

// ------------------------------------------------------------------ drawn photos (the screenshot script's drawings)
const W = 1600, H = 1067
const sky = (a: string, b: string) => `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#s)"/>`
const grid = (x: number, y: number, cols: number, rows: number, w: number, h: number, gx: number, gy: number, fill: string, extra = '') => {
  let s = ''
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) s += `<rect x="${x + c * (w + gx)}" y="${y + r * (h + gy)}" width="${w}" height="${h}" fill="${fill}" ${extra}/>`
  return s
}
const tree = (x: number, y: number, r: number, c = '#6f8f6a') => `<rect x="${x - 7}" y="${y}" width="14" height="${r * 1.2}" fill="#6b5a4a"/><circle cx="${x}" cy="${y - r * 0.2}" r="${r}" fill="${c}"/><circle cx="${x - r * 0.6}" cy="${y + r * 0.2}" r="${r * 0.7}" fill="${c}"/><circle cx="${x + r * 0.6}" cy="${y + r * 0.25}" r="${r * 0.65}" fill="${c}"/>`

const PHOTOS = {
  loft: { title: 'Riverside loft building', alt: 'A four-storey brick warehouse with tall arched windows above a river path',
    svg: `${sky('#cfdcea', '#f4efe6')}<rect y="780" width="${W}" height="287" fill="#7f9db5"/><rect y="760" width="${W}" height="40" fill="#b9b2a6"/>
      <rect x="260" y="250" width="1080" height="510" fill="#a65e46"/><rect x="250" y="235" width="1100" height="24" fill="#7e4535"/>
      ${grid(310, 300, 8, 3, 90, 120, 42, 40, '#e9eef2', 'rx="44"')}${grid(310, 300, 8, 3, 90, 120, 42, 40, 'none', 'rx="44" stroke="#5b3428" stroke-width="6"')}
      <rect x="745" y="650" width="110" height="110" fill="#4b3a33"/>${tree(150, 640, 70)}${tree(1460, 650, 64, '#7d9a72')}` },
  flat: { title: 'Apartment block', alt: 'A white five-storey apartment block with balconies and trees in front',
    svg: `${sky('#d7e5ef', '#f6f2ea')}<rect y="840" width="${W}" height="227" fill="#a7b79a"/>
      <rect x="380" y="200" width="840" height="640" fill="#f2f0ec"/><rect x="370" y="186" width="860" height="22" fill="#cfc9bf"/>
      ${grid(430, 250, 5, 5, 110, 80, 50, 38, '#8fa7bd')}${grid(415, 318, 5, 5, 140, 14, 20, 104, '#b8b1a6')}
      <rect x="745" y="740" width="110" height="100" fill="#6d6259"/>${tree(250, 760, 90)}${tree(1360, 770, 80, '#7a9670')}${tree(1500, 800, 60)}` },
  house: { title: 'Family house with garden', alt: 'A two-storey family house with a pitched red roof, a hedge and a garden',
    svg: `${sky('#cde0ee', '#f5f1e8')}<rect y="800" width="${W}" height="267" fill="#9fbb8c"/>
      <polygon points="430,430 800,200 1170,430" fill="#b2533f"/><rect x="470" y="430" width="660" height="370" fill="#efe6d6"/>
      ${grid(530, 480, 4, 2, 100, 110, 52, 50, '#9ab3c7')}<rect x="760" y="650" width="90" height="150" fill="#5f4b3e"/>
      <rect x="300" y="760" width="1000" height="60" rx="30" fill="#6e8d5f"/>${tree(250, 700, 110)}${tree(1360, 690, 100, '#7a9a6c')}` },
  townhouse: { title: 'Row of townhouses', alt: 'Four narrow townhouses in soft colours along a cobbled street',
    svg: `${sky('#d3e2ec', '#f7f2e9')}<rect y="830" width="${W}" height="237" fill="#bdb6aa"/>
      ${([['#d9c3a5', 200], ['#b9c7c1', 500], ['#e3d2c4', 800], ['#c7b8a8', 1100]] as const).map(([c, x]) => `<polygon points="${x},330 ${x + 150},220 ${x + 300},330" fill="#6f5a52"/><rect x="${x}" y="330" width="300" height="500" fill="${c}"/>${grid(x + 40, 380, 3, 3, 56, 90, 36, 40, '#eef2f4')}<rect x="${x + 115}" y="720" width="70" height="110" fill="#5a4a40"/>`).join('')}` },
  penthouse: { title: 'Penthouse terrace', alt: 'A glass penthouse on top of a city building with planters on the roof terrace',
    svg: `${sky('#bcd2e6', '#f1ece2')}<rect x="240" y="520" width="1120" height="547" fill="#d9d4cb"/>${grid(290, 580, 9, 4, 80, 90, 40, 30, '#9fb2c2')}
      <rect x="420" y="330" width="760" height="190" fill="#a9c3d6" stroke="#5e6b75" stroke-width="8"/>${grid(420, 330, 6, 1, 126, 190, 1, 0, 'none', 'stroke="#5e6b75" stroke-width="4"')}
      <rect x="380" y="505" width="840" height="20" fill="#8c867c"/>${[300, 1240, 1320].map((x) => `<rect x="${x}" y="470" width="60" height="40" fill="#8a7563"/><circle cx="${x + 30}" cy="455" r="38" fill="#6f8f6a"/>`).join('')}` },
  plot: { title: 'Building plot', alt: 'An empty grassy plot with fence posts, trees and hills behind',
    svg: `${sky('#cfe1ee', '#f6f1e6')}<ellipse cx="500" cy="760" rx="700" ry="220" fill="#9db48e"/><ellipse cx="1250" cy="780" rx="650" ry="200" fill="#8fa982"/>
      <rect y="700" width="${W}" height="367" fill="#b7c99a"/>${Array.from({ length: 12 }, (_, i) => `<rect x="${120 + i * 125}" y="760" width="14" height="90" fill="#7b6650"/>`).join('')}
      <rect x="120" y="785" width="1390" height="8" fill="#7b6650"/>${tree(1380, 640, 90)}${tree(220, 630, 80, '#7d9a72')}` },
  shop: { title: 'Corner shop unit', alt: 'A corner shop with a striped awning and large windows on the ground floor',
    svg: `${sky('#d6e3ec', '#f6f1e8')}<rect y="860" width="${W}" height="207" fill="#bdb6aa"/><rect x="300" y="200" width="1000" height="660" fill="#e6dccb"/>
      ${grid(360, 250, 6, 2, 100, 110, 52, 50, '#a3b6c4')}<rect x="340" y="560" width="920" height="300" fill="#4e5a63"/>
      ${grid(380, 620, 3, 1, 250, 200, 40, 0, '#c9d6de')}${Array.from({ length: 10 }, (_, i) => `<rect x="${320 + i * 96}" y="520" width="48" height="60" fill="${i % 2 ? '#e8e2d6' : '#2b3fd8'}"/>`).join('')}` },
  courtyard: { title: 'Courtyard garden', alt: 'A ground-floor flat opening onto a courtyard garden with a tree and a bench',
    svg: `${sky('#d8e6ef', '#f5f0e7')}<rect x="0" y="180" width="${W}" height="620" fill="#e9e1d3"/>${grid(120, 240, 7, 2, 120, 130, 90, 60, '#a6b8c6')}
      <rect y="800" width="${W}" height="267" fill="#a9c08f"/><rect x="560" y="610" width="200" height="190" fill="#8ea4b4" stroke="#5e5a52" stroke-width="8"/>
      ${tree(1150, 700, 120)}<rect x="300" y="860" width="220" height="20" fill="#7b6650"/><rect x="310" y="880" width="12" height="40" fill="#7b6650"/><rect x="498" y="880" width="12" height="40" fill="#7b6650"/>` },
  interior: { title: 'Living room', alt: 'A bright living room with a tall window, a grey sofa, a rug and a floor lamp',
    svg: `<rect width="${W}" height="${H}" fill="#efe9df"/><rect y="760" width="${W}" height="307" fill="#c9a57f"/>
      <rect x="900" y="150" width="440" height="560" fill="#cfe0ec" stroke="#f8f6f2" stroke-width="22"/><rect x="1110" y="150" width="20" height="560" fill="#f8f6f2"/>
      <ellipse cx="640" cy="900" rx="430" ry="80" fill="#d9cbb5"/><rect x="330" y="600" width="620" height="200" rx="40" fill="#8e9399"/><rect x="300" y="650" width="90" height="170" rx="30" fill="#7d8288"/><rect x="890" y="650" width="90" height="170" rx="30" fill="#7d8288"/>
      <rect x="1420" y="380" width="10" height="420" fill="#4a4540"/><polygon points="1370,380 1480,380 1450,300 1400,300" fill="#e8d7b8"/><rect x="120" y="260" width="300" height="200" fill="#b9c4b0" stroke="#4a4540" stroke-width="10"/>` },
  plan: { title: 'Floor plan', alt: 'A floor plan with a living room, a kitchen, two bedrooms and a bathroom',
    svg: `<rect width="${W}" height="${H}" fill="#fbfaf7"/><g fill="none" stroke="#2f3337" stroke-width="12">
      <rect x="200" y="150" width="1200" height="760"/><line x1="760" y1="150" x2="760" y2="560"/><line x1="200" y1="560" x2="1400" y2="560"/>
      <line x1="1060" y1="560" x2="1060" y2="910"/><line x1="560" y1="560" x2="560" y2="910"/></g>
      <g fill="#fbfaf7"><rect x="700" y="545" width="80" height="30"/><rect x="900" y="545" width="80" height="30"/><rect x="545" y="700" width="30" height="80"/></g>
      <g font-family="Helvetica, Arial, sans-serif" font-size="40" fill="#5d646b">
      <text x="380" y="370">Living room</text><text x="950" y="370">Kitchen</text><text x="290" y="750">Bedroom</text><text x="720" y="750">Bedroom</text><text x="1150" y="750">Bath</text></g>` },
} satisfies Record<string, Picture>
type Photo = keyof typeof PHOTOS

// ------------------------------------------------------------------ the content (invented)
const slug = (current: string) => ({ _type: 'slug', current })
const ref = (id: string) => ({ _type: 'reference', _ref: id })
const point = (lat: number, lng: number) => ({ _type: 'geopoint', lat, lng })

/** The districts as areas on the map; every listing's point lies inside one of them. [lng, lat] rings, as GeoJSON. */
const DISTRICTS: { id: string; title: string; ring: [number, number][]; intro: string[] }[] = [
  { id: 'district-old-town', title: 'Old Town', ring: [[17.100, 48.1395], [17.1155, 48.1395], [17.1165, 48.1470], [17.1050, 48.1500], [17.0985, 48.1455]],
    intro: ['Pedestrian streets, cafes and the market hall. Most flats are in buildings from before 1930, many with courtyards and vaulted cellars.',
      'Trams stop at Market Square and on the embankment. Parking is by resident permit; most buildings have no garage.'] },
  { id: 'district-castle-hill', title: 'Castle Hill', ring: [[17.0820, 48.1430], [17.0980, 48.1440], [17.0990, 48.1560], [17.0850, 48.1610], [17.0760, 48.1520]],
    intro: ['Villas and family houses on the slopes above the river, ten minutes on foot from the centre.',
      'Plots are large and steep. Building permits follow the hill\'s zoning plan: two storeys at most, pitched roofs.'] },
  { id: 'district-riverside', title: 'Riverside', ring: [[17.1050, 48.1250], [17.1320, 48.1260], [17.1350, 48.1350], [17.1080, 48.1370], [17.0990, 48.1320]],
    intro: ['Converted warehouses and new blocks along the south bank, with the river path at the door.',
      'Most buildings are from after 2015, with lifts, underground parking and heat pumps.'] },
  { id: 'district-eastgate', title: 'Eastgate', ring: [[17.1300, 48.1440], [17.1560, 48.1420], [17.1600, 48.1560], [17.1350, 48.1590], [17.1260, 48.1510]],
    intro: ['Quiet residential streets around the park, with good tram links and two schools.',
      'Panel blocks from the 1970s and 1980s, most of them insulated and renovated since 2010.'] },
]

const OFFICES = [
  { id: 'office-old-town', name: 'Old Town office', address: 'Linden Row 4\n811 01 Old Town', location: point(48.1440, 17.1080), phone: '+421 2 555 0140', email: 'oldtown@example.com',
    openingHours: 'Monday to Friday 9:00 to 18:00\nSaturday 10:00 to 13:00', manager: 'priya' as PersonKey },
  { id: 'office-riverside', name: 'Riverside office', address: 'Quay Street 21\n811 09 Riverside', location: point(48.1320, 17.1150), phone: '+421 2 555 0177', email: 'riverside@example.com',
    openingHours: 'Monday to Friday 9:00 to 18:00', manager: 'mira' as PersonKey },
]

/** The agents: the three of the website have no Studio account (their office manager answers); two edit their own listings. */
const AGENTS: { id: string; name: string; office: string; email: string; phone: string; languages: string[]; user?: PersonKey }[] = [
  { id: 'agent-elena-varga', name: 'Elena Varga', office: 'office-old-town', email: 'elena.varga@example.com', phone: '+421 905 555 210', languages: ['Slovak', 'Hungarian', 'English'] },
  { id: 'agent-tomas-lind', name: 'Tomas Lind', office: 'office-riverside', email: 'tomas.lind@example.com', phone: '+421 905 555 318', languages: ['English', 'Swedish', 'Slovak'] },
  { id: 'agent-petra-novotna', name: 'Petra Novotná', office: 'office-old-town', email: 'petra.novotna@example.com', phone: '+421 905 555 427', languages: ['Slovak', 'Czech', 'German'] },
  { id: 'agent-henrik-lindqvist', name: 'Henrik Lindqvist', office: 'office-riverside', email: 'henrik@example.com', phone: '+421 905 555 536', languages: ['English', 'Swedish', 'German'], user: 'henrik' },
  { id: 'agent-amara-mensah', name: 'Amara Mensah', office: 'office-old-town', email: 'amara@example.com', phone: '+421 905 555 645', languages: ['English', 'German'], user: 'amara' },
]

interface Listing {
  id: string; title: string; reference: string; offer: 'sale' | 'rent'; propertyType: 'apartment' | 'house' | 'land' | 'commercial'; status: string
  /** null: price on request (the price stays stored in `hiddenPrice`). */
  price: number | null; hiddenPrice?: number; serviceCharge?: number
  areaM2: number; plotM2?: number; rooms?: number; floor?: number; yearBuilt?: number; heating?: string
  lat: number; lng: number; district: string; agent: string; listedUntil: number; soldAt?: number
  /** [class, kWh/m² per year], 'exempt' or null (land). */
  energy: [string, number] | 'exempt' | null
  photos: Photo[]; amenities: string[]; transport: string; summary: string; body: string[]
}

const LISTINGS: Listing[] = [
  { id: 'listing-riverside-loft', title: 'Riverside loft with river views', reference: 'LV-2041', offer: 'sale', propertyType: 'apartment', status: 'available', price: 420000, serviceCharge: 210,
    areaM2: 96, rooms: 3, floor: 4, yearBuilt: 1912, heating: 'Heat pump', lat: 48.1305, lng: 17.1130, district: 'district-riverside', agent: 'agent-tomas-lind', listedUntil: 101,
    energy: ['B', 68], photos: ['loft', 'interior', 'plan'], amenities: ['Lift', 'Cellar', 'River view'],
    transport: 'Tram 1 and 3 at Quay Street, 4 minutes on foot. Old Town is 15 minutes on foot along the river path.',
    summary: 'A 96 m² loft on the fourth floor of a converted 1912 warehouse, with three arched windows to the river.',
    body: [
      'The loft takes up the river side of the fourth floor. The living room and the open kitchen share 48 m² under a 3.6 m ceiling, with the original steel beams and three arched windows facing the water.',
      'Two bedrooms face the quiet courtyard. The bathroom has a walk-in shower and a window; a second toilet is by the entrance. Oak floors throughout, underfloor heating from the building\'s heat pump.',
      'The warehouse was converted in 2019 and has a lift, a bicycle room and a 6 m² cellar for each flat. Parking spaces in the garage next door rent for 95 EUR a month.',
    ] },
  { id: 'listing-market-square-flat', title: 'Two-room flat off Market Square', reference: 'LV-2038', offer: 'sale', propertyType: 'apartment', status: 'reserved', price: 265000, serviceCharge: 140,
    areaM2: 58, rooms: 2, floor: 2, yearBuilt: 1928, heating: 'Gas boiler', lat: 48.1440, lng: 17.1090, district: 'district-old-town', agent: 'agent-elena-varga', listedUntil: 42,
    energy: ['C', 96], photos: ['flat', 'interior'], amenities: ['Cellar'],
    transport: 'Market Square tram stop, 2 minutes on foot. The main station is 12 minutes by tram 9.',
    summary: 'A two-room flat on the second floor of a 1928 town house, one street from Market Square. Reserved until the mortgage is approved.',
    body: [
      'A living room of 22 m² with two tall windows to the street, a separate kitchen and a bedroom facing the courtyard. The ceilings are 3.2 m high and the parquet is original.',
      'The flat was rewired in 2021. A gas boiler in the kitchen heats it and the water. The house has no lift; the cellar has a storage room for each flat.',
    ] },
  { id: 'listing-castle-hill-house', title: 'Family house with garden on Castle Hill', reference: 'LV-2033', offer: 'sale', propertyType: 'house', status: 'underOffer', price: 890000,
    areaM2: 182, plotM2: 640, rooms: 5, floor: 0, yearBuilt: 2016, heating: 'Heat pump', lat: 48.1510, lng: 17.0870, district: 'district-castle-hill', agent: 'agent-petra-novotna', listedUntil: 70,
    energy: ['A', 41], photos: ['house', 'interior', 'plan'], amenities: ['Garden', 'Terrace', 'Parking'],
    transport: 'Bus 207 at Hill Road, 3 minutes on foot. The centre is 10 minutes on foot down the castle steps.',
    summary: 'A 182 m² family house from 2016 on a 640 m² plot, with a south-facing garden and a double garage.',
    body: [
      'Ground floor: an open living room and kitchen of 56 m² with sliding doors to the terrace, a study and a guest toilet. First floor: three bedrooms, two bathrooms and a dressing room.',
      'The house is heated and cooled by an air-to-water heat pump, with 8 kWp of solar panels on the roof. The garden is fenced, with an irrigation system and a tool shed.',
    ] },
  { id: 'listing-eastgate-studio', title: 'Studio flat by Eastgate park', reference: 'LV-2047', offer: 'rent', propertyType: 'apartment', status: 'available', price: 690, serviceCharge: 120,
    areaM2: 34, rooms: 1, floor: 3, yearBuilt: 1974, heating: 'District heating', lat: 48.1500, lng: 17.1420, district: 'district-eastgate', agent: 'agent-tomas-lind', listedUntil: 26,
    energy: ['C', 102], photos: ['flat', 'interior'], amenities: ['Lift', 'Balcony', 'Furnished'],
    transport: 'Tram 4 at Park Gate, 2 minutes on foot. The centre is 12 minutes by tram.',
    summary: 'A furnished 34 m² studio with a balcony over Eastgate park. 690 EUR a month plus 120 EUR for services, available from the 1st of next month.',
    body: [
      'One room with a sleeping alcove, a kitchenette with a dishwasher and a bathroom with a shower. The balcony faces west, over the park.',
      'The building was insulated in 2015 and has new lifts. Deposit of two months\' rent; minimum lease of one year.',
    ] },
  { id: 'listing-old-town-penthouse', title: 'Penthouse with roof terrace', reference: 'LV-2029', offer: 'sale', propertyType: 'apartment', status: 'available', price: null, hiddenPrice: 1150000, serviceCharge: 380,
    areaM2: 148, rooms: 4, floor: 6, yearBuilt: 2021, heating: 'Heat pump', lat: 48.1460, lng: 17.1040, district: 'district-old-town', agent: 'agent-elena-varga', listedUntil: 192,
    energy: ['A', 38], photos: ['penthouse', 'interior', 'plan'], amenities: ['Terrace', 'Lift', 'Parking', 'Cellar', 'Air conditioning'],
    transport: 'Castle Gate tram stop, 3 minutes on foot. Two parking spaces in the building\'s garage are included.',
    summary: 'A 148 m² penthouse on the sixth floor with a 70 m² roof terrace over the Old Town roofs. Price on request.',
    body: [
      'The lift opens into the flat. A living room of 64 m² with glass walls on two sides leads to the terrace, which wraps around the south and west corners.',
      'Three bedrooms, each with its own bathroom. Heat pump with ceiling cooling, triple glazing and a home ventilation system with heat recovery.',
      'Viewings by appointment only. We send the price and the service charge after a short call.',
    ] },
  { id: 'listing-castle-hill-plot', title: 'Building plot with a view, 820 m²', reference: 'LV-2044', offer: 'sale', propertyType: 'land', status: 'available', price: 310000,
    areaM2: 820, plotM2: 820, lat: 48.1560, lng: 17.0830, district: 'district-castle-hill', agent: 'agent-petra-novotna', listedUntil: 131,
    energy: null, photos: ['plot'], amenities: ['River view'],
    transport: 'Bus 207 at Vineyard Lane, 5 minutes on foot.',
    summary: 'An 820 m² plot on the upper slope of Castle Hill, zoned for a family house, with water, power and sewer at the boundary.',
    body: [
      'The plot slopes gently to the south-east and looks over the river. Zoning allows a house of two storeys with a footprint of up to 30 % of the plot.',
      'A geological survey from last spring and a draft design for a 190 m² house come with the sale.',
    ] },
  { id: 'listing-market-street-shop', title: 'Corner shop unit on Market Street', reference: 'LV-2019', offer: 'rent', propertyType: 'commercial', status: 'let', price: 1850, serviceCharge: 260,
    areaM2: 75, rooms: 2, floor: 0, yearBuilt: 1936, heating: 'Gas boiler', lat: 48.1420, lng: 17.1120, district: 'district-old-town', agent: 'agent-elena-varga', listedUntil: 11, soldAt: -20,
    energy: ['D', 131], photos: ['shop'], amenities: ['Air conditioning'],
    transport: 'Market Square tram stop, 1 minute on foot. About 9,000 people pass the corner on a weekday.',
    summary: 'A 75 m² corner shop with 14 m of shop windows on Market Street. Let to a bakery from next month.',
    body: [
      'A sales floor of 58 m², a back room with a kitchenette and a toilet. Three-phase power and a grease trap are in place.',
    ] },
  { id: 'listing-eastgate-balcony-flat', title: 'Three-room flat with balcony', reference: 'LV-2026', offer: 'sale', propertyType: 'apartment', status: 'sold', price: 239000, serviceCharge: 150,
    areaM2: 74, rooms: 3, floor: 5, yearBuilt: 1981, heating: 'District heating', lat: 48.1520, lng: 17.1480, district: 'district-eastgate', agent: 'agent-tomas-lind', listedUntil: 40, soldAt: -12,
    energy: ['C', 88], photos: ['flat', 'plan'], amenities: ['Balcony', 'Lift', 'Cellar'],
    transport: 'Tram 4 at Eastgate School, 3 minutes on foot. Two primary schools within 600 m.',
    summary: 'A renovated 74 m² flat on the fifth floor with a 6 m² balcony. Sold after three weeks on the market.',
    body: [
      'Renovated in 2023: new kitchen, bathroom, windows and wiring. A living room with the balcony, two bedrooms and a separate toilet.',
    ] },
  { id: 'listing-linden-row-townhouse', title: 'Townhouse on Linden Row', reference: 'LV-2050', offer: 'sale', propertyType: 'house', status: 'available', price: 545000,
    areaM2: 136, plotM2: 210, rooms: 4, floor: 0, yearBuilt: 2009, heating: 'Gas boiler', lat: 48.1310, lng: 17.1240, district: 'district-riverside', agent: 'agent-petra-novotna', listedUntil: 162,
    energy: ['B', 64], photos: ['townhouse', 'interior'], amenities: ['Garden', 'Parking', 'Terrace'],
    transport: 'Tram 1 at Linden Row, 2 minutes on foot. The river path is at the end of the street.',
    summary: 'A 136 m² end-of-terrace townhouse on three floors, with a 60 m² back garden and a parking space in front.',
    body: [
      'Ground floor: kitchen and dining room opening to the garden. First floor: a living room across the full width and a study. Top floor: two bedrooms and a bathroom under the roof.',
      'A condensing gas boiler from 2022 and new roof insulation. The parking space in front is part of the plot.',
    ] },
  { id: 'listing-courtyard-garden-flat', title: 'Garden flat in a quiet courtyard', reference: 'LV-2052', offer: 'rent', propertyType: 'apartment', status: 'available', price: 1150, serviceCharge: 160,
    areaM2: 61, rooms: 2, floor: 0, yearBuilt: 1930, heating: 'Gas boiler', lat: 48.1415, lng: 17.1020, district: 'district-old-town', agent: 'agent-elena-varga', listedUntil: 57,
    energy: ['B', 72], photos: ['courtyard', 'interior'], amenities: ['Garden', 'Pets allowed', 'Cellar'],
    transport: 'Embankment tram stop, 4 minutes on foot.',
    summary: 'A 61 m² ground-floor flat with its own 40 m² garden in the courtyard of a 1930 house. 1,150 EUR a month plus 160 EUR for services.',
    body: [
      'A living room with French doors to the garden, a bedroom, a kitchen with a dining table for four and a bathroom with a bath. The flat was renovated in 2022.',
      'Pets are welcome. Minimum lease of one year, deposit of two months\' rent.',
    ] },
  { id: 'listing-quay-street-loggia-flat', title: 'Three-room flat with loggia on Quay Street', reference: 'LV-2055', offer: 'sale', propertyType: 'apartment', status: 'available', price: 312000, serviceCharge: 170,
    areaM2: 68, rooms: 3, floor: 3, yearBuilt: 2020, heating: 'Heat pump', lat: 48.1325, lng: 17.1275, district: 'district-riverside', agent: 'agent-henrik-lindqvist', listedUntil: 118,
    energy: ['A', 49], photos: ['flat', 'interior', 'plan'], amenities: ['Balcony', 'Lift', 'Parking', 'Cellar'],
    transport: 'Tram 1 and 3 at Quay Street, 2 minutes on foot. A parking space in the garage costs 22,000 EUR.',
    summary: 'A 68 m² flat from 2020 on the third floor, with a 9 m² loggia facing south over the river path.',
    body: [
      'A living room with the kitchen, two bedrooms and a bathroom with a window. The loggia is glazed on the sides and open to the south.',
      'Heat pump with underfloor heating, ventilation with heat recovery and external blinds on every window.',
    ] },
  { id: 'listing-warehouse-office-floor', title: 'Office floor in a converted warehouse', reference: 'LV-2048', offer: 'rent', propertyType: 'commercial', status: 'available', price: 2400, serviceCharge: 420,
    areaM2: 140, rooms: 4, floor: 2, yearBuilt: 1908, heating: 'Heat pump', lat: 48.1285, lng: 17.1100, district: 'district-riverside', agent: 'agent-henrik-lindqvist', listedUntil: 88,
    energy: ['B', 70], photos: ['loft'], amenities: ['Lift', 'Parking', 'Air conditioning'],
    transport: 'Tram 1 at Warehouse Quay, 3 minutes on foot. Eight bicycle spaces and two showers on the ground floor.',
    summary: 'A 140 m² office floor with an open studio, two meeting rooms and a kitchen, in a 1908 warehouse converted in 2018.',
    body: [
      'An open studio of 96 m² for up to 16 desks, two glazed meeting rooms and a kitchen. Raised floors carry the cabling; the ceilings are 3.8 m high.',
    ] },
  { id: 'listing-old-town-attic-flat', title: 'Attic flat in a listed Old Town house', reference: 'LV-2053', offer: 'rent', propertyType: 'apartment', status: 'reserved', price: 980, serviceCharge: 140,
    areaM2: 52, rooms: 2, floor: 4, yearBuilt: 1898, heating: 'Gas boiler', lat: 48.1475, lng: 17.1060, district: 'district-old-town', agent: 'agent-amara-mensah', listedUntil: 35,
    energy: 'exempt', photos: ['interior', 'plan'], amenities: ['Furnished'],
    transport: 'Castle Gate tram stop, 4 minutes on foot.',
    summary: 'A 52 m² attic flat under the exposed beams of an 1898 listed house. Reserved; the lease starts on the 1st.',
    body: [
      'A living room with roof windows on both sides, a bedroom and a bathroom with a shower. The house is a listed building, so it is exempt from an energy certificate.',
    ] },
  { id: 'listing-castle-hill-villa', title: 'Villa with pool on Castle Hill', reference: 'LV-2051', offer: 'sale', propertyType: 'house', status: 'available', price: 1240000,
    areaM2: 240, plotM2: 1100, rooms: 6, floor: 0, yearBuilt: 1936, heating: 'Heat pump', lat: 48.1480, lng: 17.0880, district: 'district-castle-hill', agent: 'agent-amara-mensah', listedUntil: 223,
    energy: ['B', 59], photos: ['house', 'interior'], amenities: ['Garden', 'Terrace', 'Parking', 'Cellar', 'River view'],
    transport: 'Bus 207 at Hill Road, 4 minutes on foot. The centre is 12 minutes on foot.',
    summary: 'A 240 m² functionalist villa from 1936 on a 1,100 m² plot, renovated in 2023, with a heated pool and a view over the river.',
    body: [
      'Three floors: a living room and dining room with a terrace on the garden level, four bedrooms and two bathrooms above, and a studio with its own entrance below.',
      'The 2023 renovation kept the original staircase and windows and added a heat pump, floor heating and new wiring. The pool is 9 × 4 m, heated by the heat pump.',
    ] },
]

/** The listings whose signed mandate is on file, by reference number. */
const SIGNED_MANDATES = ['LV-2041', 'LV-2038']

/** Harbour Gardens, a new build in Riverside: [label, floor, rooms, m², status, price | null (on request)]. */
const UNITS: [string, number, number, number, string, number | null][] = [
  ['A-101', 1, 2, 54, 'sold', 192000], ['A-102', 1, 3, 71, 'reserved', 238000], ['A-201', 2, 2, 52, 'available', 189000], ['A-202', 2, 3, 74, 'available', 247000],
  ['B-101', 1, 2, 57, 'underOffer', 201000], ['B-201', 2, 3, 76, 'sold', 252000], ['B-301', 3, 4, 98, 'available', 335000], ['B-401', 4, 4, 121, 'available', null],
]

/** Viewing requests as the website's visitors sent them, triaged as the automation does (agent, else the office manager). */
const REQUESTS = [
  { status: 'in_progress', hoursAgo: 30, assignee: 'mira' as const, followUp: 1, note: 'Called Anna. Tomas shows the loft on Saturday at 10; she brings her partner and the dog.',
    fields: { listing: 'listing-riverside-loft', name: 'Anna Keller', email: 'anna.keller@example.com', phone: '+421 911 555 301', preferredDate: '+3', message: 'Could we see the loft on Saturday morning? We are two adults and a small dog.' } },
  { status: 'in_progress', hoursAgo: 22, assignee: 'priya' as const, followUp: 0, note: 'Price on request: Elena calls him today with the price and the service charge.',
    fields: { listing: 'listing-old-town-penthouse', name: 'Jakub Horák', email: 'jakub.horak@example.com', phone: '+421 902 555 118', message: 'Please send the price and the service charge. A viewing after 6 pm would suit us.' } },
  { status: 'in_progress', hoursAgo: 50, assignee: 'mira' as const, followUp: 2,
    fields: { listing: 'listing-eastgate-studio', name: 'Lena Fischer', email: 'lena.fischer@example.com', preferredDate: '+6', message: 'I start a new job in February. Is the studio available from 1 February?' } },
  { status: 'in_progress', hoursAgo: 75, assignee: 'priya' as const, followUp: -1, note: 'Two cars: one on the plot, one with a resident permit. Petra waits for the architect\'s dates.',
    fields: { listing: 'listing-linden-row-townhouse', name: 'Marco Bianchi', email: 'marco.bianchi@example.com', phone: '+421 948 555 760', message: 'Is there parking for two cars? We would like to come with our architect.' } },
  { status: 'resolved', hoursAgo: 120, assignee: 'priya' as const, note: 'The landlord accepts one cat. Viewing on Thursday at 17:30 with Elena.',
    fields: { listing: 'listing-courtyard-garden-flat', name: 'Eva Szabó', email: 'eva.szabo@example.com', message: 'Are pets allowed in the garden flat? I have one cat.' } },
  { status: 'in_progress', hoursAgo: 4, assignee: 'mira' as const, followUp: 1,
    fields: { listing: 'listing-riverside-loft', name: 'Daniel Moravec', email: 'daniel.moravec@example.com', phone: '+421 917 555 044', preferredDate: '+2', message: 'We have a mortgage offer. Can we view on a weekday this week?' } },
  { status: 'in_progress', hoursAgo: 18, assignee: 'henrik' as const, followUp: 1, note: 'Viewing on Wednesday at 12:30. She asks about the garage space too.',
    fields: { listing: 'listing-quay-street-loggia-flat', name: 'Sophie Laurent', email: 'sophie.laurent@example.com', phone: '+421 944 555 812', preferredDate: '+2', message: 'Is the parking space sold with the flat or separately? I could come at lunchtime.' } },
  { status: 'in_progress', hoursAgo: 40, assignee: 'amara' as const, followUp: 3,
    fields: { listing: 'listing-castle-hill-villa', name: 'Thomas Becker', email: 'thomas.becker@example.com', phone: '+49 151 555 0193', preferredDate: '+9', message: 'We are moving from Munich in the spring. Could we see the villa when we visit on the 2nd? We would like the plans and the renovation report first.' } },
  { status: 'resolved', hoursAgo: 160, assignee: 'henrik' as const, note: 'Shown to the team of four. They want a second viewing with their landlord\'s fit-out budget.',
    fields: { listing: 'listing-warehouse-office-floor', name: 'Ivana Kováčová', email: 'ivana@example.com', message: 'We are a design studio of 12. Can we see the second floor this week?' } },
]

const ownerOf = (k: UseCaseKit, l: Listing) => { const who = AGENTS.find((a) => a.id === l.agent)?.user; return who ? { owner: { _type: 'userRef', id: k.user(who).id } } : {} }

/** TES-583: brokers write their own listings: the ones whose Broker is them. A new listing starts with their name in it. */
const BROKER = {
  name: 'Broker', description: 'Writes and publishes their own listings, and reads everything else.',
  permissions: ['content:read', 'content:write', 'content:publish', 'assets:write', 'content:private-fields', 'discussions:read', 'discussions:write'] as Permission[],
  types: { read: null, write: ['listing'] }, writeScope: { filter: 'owner.id == identity()', fields: null, locales: null },
}

function listingDoc(k: UseCaseKit, l: Listing, pic: Record<Photo, ImageValue>, certificate: unknown, mandateFile?: unknown): Doc {
  const validUntil = k.day(365 * 7 + (l.reference.charCodeAt(5) % 7) * 41)
  const energy = l.energy === null ? {} : l.energy === 'exempt' ? { energy: { _type: 'energyCertificate', exempt: true } }
    : { energy: { _type: 'energyCertificate', class: l.energy[0], indicator: l.energy[1], validUntil, ...(l.id === 'listing-riverside-loft' ? { document: certificate } : {}) } }
  return {
    _id: l.id, _type: 'listing', title: l.title, slug: slug(l.id.replace('listing-', '')), reference: l.reference, offer: l.offer, propertyType: l.propertyType, status: l.status,
    priceOnRequest: l.price === null, price: l.price ?? l.hiddenPrice, currency: 'EUR', ...(l.serviceCharge ? { serviceCharge: l.serviceCharge } : {}),
    summary: l.summary, description: l.body.map((t) => k.block(t)),
    areaM2: l.areaM2, ...(l.plotM2 ? { plotM2: l.plotM2 } : {}), ...(l.rooms ? { rooms: l.rooms } : {}),
    ...(l.floor !== undefined ? { floor: l.floor } : {}), ...(l.yearBuilt ? { yearBuilt: l.yearBuilt } : {}), ...(l.heating ? { heating: l.heating } : {}),
    amenities: l.amenities, transport: l.transport, location: point(l.lat, l.lng), district: ref(l.district), ...energy,
    featuredImage: { ...pic[l.photos[0]], hotspot: { x: 0.5, y: 0.45, width: 0.5, height: 0.5 }, crop: { top: 0, bottom: 0, left: 0, right: 0 } },
    gallery: l.photos.map((p, i) => ({ ...pic[p], _key: `g${i}`, caption: PHOTOS[p].title, ...(i === 0 ? { hotspot: { x: 0.5, y: 0.45, width: 0.5, height: 0.5 }, crop: { top: 0, bottom: 0, left: 0, right: 0 } } : {}) })),
    agent: ref(l.agent), ...ownerOf(k, l), listedUntil: k.day(l.listedUntil), ...(mandateFile ? { mandateFile } : {}), ...(l.soldAt !== undefined ? { soldAt: k.day(l.soldAt) } : {}),
  }
}

export const realEstate: UseCase = {
  key: 'real-estate', case: 'real-estate', name: 'Real estate',
  summary: 'Linden & Vale Estates, an agency with two offices: listings with prices, energy certificates and districts on a map, a new-build development counted from its units, viewing requests routed to the listing agent, the six listing automations, and the agents\' discussions and notes.',
  private: false,
  modules: ['forms', 'automations', 'workspace.comments', 'workspace.discussions', 'workspace.notes', 'ai'],
  plugins: ['seo.images'],
  // The share card of a listing has its price. A listing with "Price on request" hides the price field, so its card
  // leaves the line out.
  pluginOptions: { seo: {
    accent: '#166534',
    cardTemplates: [{ name: 'listing', title: 'Listing', description: 'The photo, the title and the price of a property.', layout: {
      image: { place: 'right', size: 'half' }, ground: 'accent',
      top: [{ block: 'siteName' }],
      middle: [{ block: 'field', field: 'offer' }, { block: 'title', size: 'm', lines: 3 }, { block: 'field', field: 'price', before: '€ ' }, { block: 'field', field: 'district' }],
      bottom: [{ block: 'siteAddress' }],
    } satisfies OgLayout }],
    typeTemplates: [{ type: 'listing', template: 'listing' }],
  } },
  pins: ['submissions', 'calendar'],
  members: { priya: 'admin', mira: 'editor', henrik: 'editor', amara: 'editor', leo: 'contributor', sam: 'developer' },
  settings: {
    timeZone: TZ,
    sites: [{ id: 'main', name: SITE, url: 'https://www.example.com' }],
    i18n: {
      languages: [{ id: 'en', tag: 'en-GB', title: 'English', nativeName: 'English', enabled: true }],
      defaultLanguage: 'en',
      routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
      permalinks: { listing: { pattern: '/listings/{slug}' }, development: { pattern: '/new-homes/{slug}' }, district: { pattern: '/districts/{slug}' } },
    },
  },
  async seed(k) {
    k.schema(REAL_ESTATE_SCHEMA)
    k.formSettings('viewingRequest', { retentionDays: 180, notify: { emails: ['office@example.com'] },
      statuses: [{ value: 'new', title: { en: 'New' }, color: 'blue' }, { value: 'in_progress', title: { en: 'In progress' }, color: 'amber' }, { value: 'resolved', title: { en: 'Resolved' }, color: 'green' }, { value: 'spam', title: { en: 'Spam' }, color: 'gray' }] })
    // TES-982: the sellers' signed mandates are next to the public photos, in a private folder: agents open them, the website does not.
    const mandates = k.folder('Mandates', { private: true })
    const mandate = async (ref: string) => [ref, await k.pdfFile(`Agency mandate, signed by the seller: ${ref}`, `${ref.toLowerCase()}-mandate.pdf`, { folder: mandates })] as const
    const signed = Object.fromEntries(await Promise.all(SIGNED_MANDATES.map(mandate)))
    const [pic, certificate, planB301, planB401] = await Promise.all([
      k.pictures(PHOTOS) as Promise<Record<Photo, ImageValue>>,
      k.pdfFile('Energy performance certificate: Riverside loft, LV-2041', 'lv-2041-energy-certificate.pdf'),
      k.pdfFile('Harbour Gardens: floor plan of unit B-301', 'harbour-gardens-b-301.pdf'),
      k.pdfFile('Harbour Gardens: floor plan of unit B-401', 'harbour-gardens-b-401.pdf'),
    ])

    // The agency: districts, offices and agents, set up by the office managers.
    k.publish([
      ...DISTRICTS.map((d): Doc => ({ _id: d.id, _type: 'district', title: d.title, slug: slug(d.id.replace('district-', '')),
        area: { type: 'Polygon', coordinates: [[...d.ring, d.ring[0]]] }, intro: d.intro.map((t) => k.block(t)) })),
      ...OFFICES.map(({ manager, location, ...o }): Doc => ({ _id: o.id, _type: 'office', name: o.name, address: o.address, location, phone: o.phone, email: o.email, openingHours: o.openingHours, manager: { id: k.user(manager).id } })),
      ...AGENTS.map((a): Doc => ({ _id: a.id, _type: 'agent', name: a.name, office: ref(a.office), email: a.email, phone: a.phone, languages: a.languages, ...(a.user ? { user: { id: k.user(a.user).id } } : {}) })),
    ], 'priya')

    // The listings, each published by the person who keeps it (the office manager for agents without an account).
    const by = (l: Listing): PersonKey => AGENTS.find((a) => a.id === l.agent)?.user ?? (OFFICES.find((o) => o.id === AGENTS.find((a) => a.id === l.agent)?.office)?.manager ?? 'priya')
    for (const who of ['priya', 'mira', 'henrik', 'amara'] as PersonKey[]) {
      k.publish(LISTINGS.filter((l) => by(l) === who).map((l) => listingDoc(k, l, pic, certificate, signed[l.reference])), who)
    }

    // Harbour Gardens and its eight units (the price list of the developer).
    k.publish([
      { _id: 'development-harbour-gardens', _type: 'development', title: 'Harbour Gardens', slug: slug('harbour-gardens'), developer: 'Quayside Development', district: ref('district-riverside'),
        location: point(48.1290, 17.1200), completion: k.day(283), featuredImage: pic.flat,
        summary: 'Two five-storey buildings with 8 flats on the south bank, 200 m from the river path. Completion next autumn.',
        description: [
          k.block('Harbour Gardens has two buildings around a shared garden. Every flat has a balcony or a terrace, a cellar and a parking space in the underground garage for 18,000 EUR.'),
          k.block('The buildings are heated and cooled by a ground-source heat pump. Energy class A, about 44 kWh/m² per year.'),
        ],
        gallery: [{ ...pic.flat, _key: 'g0' }, { ...pic.interior, _key: 'g1' }, { ...pic.plan, _key: 'g2' }] },
      ...UNITS.map(([label, floor, rooms, areaM2, status, price]): Doc => ({ _id: `unit-harbour-gardens-${label.toLowerCase()}`, _type: 'unit', development: ref('development-harbour-gardens'),
        label, building: label[0], floor, rooms, areaM2, status, priceOnRequest: price === null, ...(price === null ? { price: 498000 } : { price }), currency: 'EUR',
        ...(label === 'B-301' ? { floorPlan: planB301 } : label === 'B-401' ? { floorPlan: planB401 } : {}),
        energy: { _type: 'energyCertificate', class: 'A', indicator: 44, validUntil: k.day(365 * 10) } })),
    ], 'mira')

    // A day's changes: the loft's price drops (the history keeps 420,000, as the automation does), a reservation waits as a draft.
    k.actions([
      { actionType: 'edit', id: 'listing-riverside-loft', patch: { set: { price: 398000, priceHistory: [{ _type: 'priceChange', _key: 'p1', price: 420000, currency: 'EUR', until: k.at(-6, 9) }] } } },
      { actionType: 'publish', id: 'listing-riverside-loft' },
    ], 'mira')
    k.actions([{ actionType: 'edit', id: 'listing-quay-street-loggia-flat', patch: { set: { status: 'reserved' } } }], 'henrik')
    k.actions([{ actionType: 'edit', id: 'unit-harbour-gardens-a-202', patch: { set: { status: 'reserved' } } }], 'mira')
    // A new listing Leo is writing up from the agent's notes.
    k.draft([listingDoc(k, { id: 'listing-eastgate-park-flat', title: 'Family flat by Eastgate park', reference: 'LV-2057', offer: 'sale', propertyType: 'apartment', status: 'available', price: 279000, serviceCharge: 165,
      areaM2: 82, rooms: 4, floor: 2, yearBuilt: 1979, heating: 'District heating', lat: 48.1480, lng: 17.1380, district: 'district-eastgate', agent: 'agent-tomas-lind', listedUntil: 180,
      energy: ['C', 91], photos: ['flat'], amenities: ['Balcony', 'Lift', 'Cellar'], transport: 'Tram 4 at Park Gate, 3 minutes on foot. Eastgate Primary School is 400 m away.',
      summary: 'An 82 m² four-room flat on the second floor, with a balcony over the park and two primary schools within walking distance.',
      body: ['Three bedrooms, a living room with the balcony, a kitchen with a window and a bathroom with a bath. New windows and radiators in 2021.'] }, pic, certificate)], 'leo')

    await k.submissions('viewingRequest', REQUESTS.map((r) => ({ ...r, page: `/listings/${r.fields.listing.replace('listing-', '')}`, formTitle: 'Book a viewing' })))

    // The guide's automations, on. Saved after the content, so none of them ran at seed time; two test runs show the flow.
    if (k.enabled('automations')) {
      const auto = automations(k.app)
      for (const def of AUTOMATIONS) { auto.save(k.ctx, def as never); auto.enable(k.ctx, def.id) }
      const anna = [...k.app.store.load(k.ctx.ds).values()].find((d) => d._type === 'viewingRequest' && (d as { name?: string }).name === 'Anna Keller')
      if (anna) await auto.dryRun(k.ctx, 'viewing-to-agent', { documentId: anna._id })
      // A listing whose pin moved across the river: the test run finds Riverside for it (and writes nothing).
      const moved = { _id: 'listing-quay-street-loggia-flat', _type: 'listing', title: 'Three-room flat with loggia on Quay Street', location: point(48.1325, 17.1275), district: ref('district-old-town') }
      await auto.dryRun(k.ctx, 'listing-district', { sample: { documentId: moved._id, document: moved, before: { ...moved, location: point(48.1440, 17.1090) }, after: moved, operation: 'update', at: k.at(0) } })
    }

    // TES-583: Amara is a broker here (in the Demo site she is an editor).
    const store = k.app.identity.store
    const broker = store.roleByName(k.project.id, BROKER.name) ?? store.createRole(k.project.id, BROKER)
    if (k.user('amara').id !== k.user('admin').id) store.setMember(k.project.id, k.user('amara').id, 'viewer', broker.id)

    k.structure({ title: 'Content', items: [
      { kind: 'type', type: 'listing', title: 'Listings', icon: 'house' },
      { kind: 'divider', title: 'New homes' },
      { kind: 'type', type: 'development', title: 'Developments', icon: 'building-2' },
      { kind: 'type', type: 'unit', title: 'Units', icon: 'door-open', ordering: [{ field: 'label', direction: 'asc' }] },
      { kind: 'divider', title: 'Agency' },
      { kind: 'type', type: 'agent', title: 'Agents', icon: 'user', ordering: [{ field: 'name', direction: 'asc' }] },
      { kind: 'type', type: 'office', title: 'Offices', icon: 'building' },
      { kind: 'type', type: 'district', title: 'Districts', icon: 'map', ordering: [{ field: 'title', direction: 'asc' }] },
      { kind: 'divider' },
      { kind: 'link', title: 'Website', url: 'https://www.example.com', icon: 'globe' },
    ] })
    k.views({
      'all-listings': { type: 'listing', name: 'All listings', kind: 'table', columns: ['status', 'price', 'district', 'agent', 'areaM2', 'rooms', 'listedUntil'], sort: [{ field: 'reference', dir: 'desc' }], position: 0 },
      'listings-by-status': { type: 'listing', name: 'By status', kind: 'board', groupBy: 'status', columns: ['price', 'district'], position: 1 },
      'listings-map': { type: 'listing', name: 'Map', kind: 'map', geo: 'location', columns: ['status', 'price'], position: 2 },
      'listings-photos': { type: 'listing', name: 'Photos', kind: 'gallery', cover: 'featuredImage', cardSize: 'medium', columns: ['price', 'areaM2', 'rooms'], position: 3 },
      'listings-mandates': { type: 'listing', name: 'Mandates ending', kind: 'calendar', date: 'listedUntil', position: 4 },
      'units-price-list': { type: 'unit', name: 'Price list', kind: 'table', columns: ['development', 'floor', 'rooms', 'areaM2', 'status', 'price'], sort: [{ field: 'label', dir: 'asc' }], position: 0 },
      'units-by-status': { type: 'unit', name: 'By status', kind: 'board', groupBy: 'status', columns: ['areaM2', 'price'], position: 1 },
      'offices-map': { type: 'office', name: 'Map', kind: 'map', geo: 'location', columns: ['phone'], position: 0 },
    }, {
      listing: { description: 'Every property the agency markets. A listing goes offline the day its mandate ends, and 30 days after it is sold or let.' },
      unit: { description: 'The flats of our developments, as on the developer\'s price list. Select several to reserve them at once.' },
    })

    k.comment('listing-old-town-penthouse', [
      { by: 'priya', body: 'The sellers agreed to show the price from March. @admin should we keep Price on request until the terrace photos are retaken in spring?', field: 'priceOnRequest' },
      { by: 'amara', body: 'Two buyers asked for the price this week. I would show it now and retake the photos anyway.' },
    ])
    k.comment('listing-riverside-loft', [
      { by: 'mira', body: 'Lowered to 398,000 after three weeks without an offer. The price history keeps 420,000, so the website shows the reduction.', field: 'price' },
      { by: 'henrik', body: 'I will change the card in the Riverside office window tomorrow morning.' },
    ])
    k.comment('unit-harbour-gardens-b-401', [
      { by: 'sam', body: 'B-401 is on request, so Price from leaves it out. The website shows "from 189,000" for Harbour Gardens.', field: 'priceOnRequest' },
    ])
    k.askReview('leo', { id: 'listing-eastgate-park-flat', type: 'listing', title: 'Family flat by Eastgate park' }, 'Written from Tomas\'s notes. Is the energy class right? The certificate on file is from 2019.')
    k.instruction({ slug: 'listing-copy', title: 'Listing copy', appliesTo: { types: ['listing', 'development'] },
      body: 'Write like an agent who has been inside the property. Lead with the size in m², the floor and the outdoor space. Name the year built, the heating and the energy class. Prices in EUR with a comma for thousands (398,000 EUR); rents per month with the service charge. Transport as stops and minutes on foot. No superlatives, no exclamation marks, nothing the photos do not show.' })

    // The two offices' forum and notebook.
    k.discussions({
      categories: [
        { key: 'listings', name: 'Listings and viewings', description: 'Questions about a property, a price or a viewing.', color: 'blue' },
        { key: 'office', name: 'Office', description: 'Photos, signs, keys and the two offices.', color: 'amber' },
      ],
      threads: [
        { by: 'priya', title: 'Photographer booked for the spring retakes', category: 'office', days: -5, pinned: true, react: ['mira', '👍'],
          body: 'The photographer comes in the first dry week of March for the penthouse terrace and the Castle Hill villa. Reply with any other listing that needs new photos. @mira @henrik',
          replies: [['henrik', 'The office floor on Warehouse Quay, please: the photos still show the old tenant\'s desks.', -5], ['amara', 'And the villa\'s pool once it is filled.', -4]] },
        { by: 'henrik', title: 'Is the garage space at Quay Street sold separately?', category: 'listings', days: -1, answer: 0,
          body: 'Sophie Laurent asks whether the parking space comes with the loggia flat. The listing says 22,000 EUR. Is that still right?',
          replies: [['mira', 'Yes, separately, 22,000 EUR. The developer confirmed it last week.', -1], ['henrik', 'Thanks, I will tell her at the viewing on Wednesday.', 0]] },
        { by: 'mira', title: '"Pets allowed" only in writing', category: 'listings', days: -8,
          body: 'Two landlords changed their minds about pets after a viewing. Can we tick Pets allowed only when the landlord confirms it by email?',
          replies: [['priya', 'Yes. Keep the email with the mandate and tick it then.', -7]] },
      ],
    })
    k.notes({
      notebook: { id: 'notebook-real-estate-agency', title: 'Agency notes', icon: '🏠', description: 'Buyer notes and checklists of the two offices.', by: 'mira' },
      notes: [
        { id: 'note-real-estate-loft-buyers', by: 'mira', title: 'Riverside loft: buyers so far', icon: '🔑', days: -2, pinned: true, links: ['listing-riverside-loft'],
          body: '## Who is interested\n\n- **Anna Keller**: viewing on Saturday at 10, with her partner and a small dog.\n- **Daniel Moravec**: has a mortgage offer and wants a weekday.\n\n## Price\n\nLowered to 398,000 EUR after three weeks. The sellers would discuss an offer from 390,000 EUR for a quick sale: never say this to a buyer.' },
        { id: 'note-real-estate-monday', by: 'admin', title: 'For the Monday meeting', icon: '📝', days: -1, visibility: 'personal',
          body: '- Show the penthouse price from March?\n- The Harbour Gardens price list after the B-401 enquiry\n- One photographer for both offices' },
      ],
    })

    // The dashboard: what the project is, then the listings, the viewing requests and the week ahead.
    k.dashboard({
      intro: {
        eyebrow: SITE, title: 'The website of a property agency', image: pic.loft.asset._ref, layout: 'image-right',
        body: 'Linden & Vale Estates sells and lets homes from two offices. This project runs its website: listings with prices, energy certificates and a point on the map, districts drawn as areas, a new-build development and a viewing request form.\n\n- **Open a listing** to see the writing canvas, with the cover photo, the status, the price and the agent in the sidebar.\n- **Submissions** holds the viewing requests, each routed to the listing\'s agent.\n- **Discussions** and **Notes** are where the two offices share what they hear.',
        ctas: [{ label: 'Open the listings', url: 'content/listing' }, { label: 'See the viewing requests', url: 'submissions/viewingRequest' }],
      },
      sections: [
        { key: 'agency', title: 'Listings', widgets: [
          { key: 'map', widget: 'view', width: 8, title: 'Listings on the map', settings: { view: 'listings-map' } },
          { key: 'requests', widget: 'submissions', width: 4, title: 'Viewing requests' },
          { key: 'status', widget: 'query', width: 4, title: 'Listings by status', settings: { view: 'listings-by-status', display: 'chart' } },
          { key: 'mandates', widget: 'view', width: 8, title: 'Mandates ending', settings: { view: 'listings-mandates' } },
        ] },
        { key: 'you', title: 'For you', widgets: [
          { key: 'tasks', widget: 'tasks', width: 6 },
          { key: 'comments', widget: 'comments-for-you', width: 6 },
        ] },
      ],
    })
  },
}
