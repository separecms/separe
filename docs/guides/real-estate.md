---
updated: 2026-12-24
---

# Real estate websites

Build the website of an agency, a developer's new-build project or a listings portal. This page is a recipe: the content model, the queries the website needs and the automations that keep listings current.

- Listings with a status, price on request and an energy certificate.
- Developments with units, and "3 of 24 available, from €189,000" computed from the units.
- Agents and offices.
- Districts drawn as areas on a map, and listings found inside them.
- Automations for listing expiry, the sale date, price history and viewing requests.

The model is plain `defineType` code for your site's `separe.config.ts` ([Content modeling](content-modeling.md)). Coding agents get the same patterns from the client skill `separe-content-modeling` (its `real-estate` reference).

**On this page**

- [The model](#the-model)
- [Agents and offices](#agents-and-offices)
- [Districts](#districts)
- [Listings](#listings)
- [Developments and units](#developments-and-units)
- [Queries for the website](#queries-for-the-website)
- [Automations](#automations)
- [SEO](#seo)
- [Importing listings](#importing-listings)
- [What is not built in](#what-is-not-built-in)

## The model

Six document types and one shared object:

- **`listing`**: a property for sale or rent.
- **`development`**: a new-build project.
- **`unit`**: a flat, house or plot in a development. It points at its development.
- **`agent`**: a broker, in an office.
- **`office`**: a branch with an address.
- **`district`**: a neighbourhood with its boundary as a map area.
- **`energyCertificate`** (object): the energy class, the indicator and the PDF, on listings and units.

Units are documents, not an array inside the development. Each has its own status, price and history, and editors change many at once in table views and with bulk actions.

## Agents and offices

```ts
// schema/agents.ts
import { defineType, defineField } from 'separe/schema'

export const office = defineType({
  name: 'office', type: 'document', title: 'Office', icon: 'building',
  fields: [
    defineField({ name: 'name', type: 'string', validation: { required: true } }),
    defineField({ name: 'address', type: 'text', options: { rows: 3 } }),
    defineField({ name: 'location', type: 'geopoint', options: { search: true } }),
    defineField({ name: 'phone', type: 'string' }),
    defineField({ name: 'email', type: 'email' }),
  ],
})

export const agent = defineType({
  name: 'agent', type: 'document', title: 'Agent', icon: 'user',
  fields: [
    defineField({ name: 'name', type: 'string', validation: { required: true } }),
    defineField({ name: 'photo', type: 'image', fields: [defineField({ name: 'alt', type: 'string' })] }),
    defineField({
      name: 'office', type: 'reference', to: [{ type: 'office' }],
      inverse: { name: 'agents', title: 'Agents' },
    }),
    defineField({
      name: 'email', type: 'email',
      description: 'Viewing requests for this agent\'s listings go here.',
    }),
    defineField({ name: 'phone', type: 'string' }),
    defineField({
      name: 'user', type: 'user',
      description: 'The agent\'s Studio account, if they edit their own listings.',
    }),
  ],
})
```

- `inverse` gives each office an **Agents** field that lists its agents. Nothing is stored on the office ([Inverse](../reference/schema/field-types.md#inverse)).
- For public agent pages built from Studio accounts, read [User profiles and author pages](profiles.md).

### Let brokers change only their own listings

Give a listing a field for the person in Separe who looks after it:

```ts
defineField({ name: 'owner', type: 'user', title: 'Broker' }),
```

Then create a role under **Settings › Members › Roles** with **Limit on changes › Only own documents** and the field **Broker**. Each broker edits and publishes their own listings and reads the others. A new listing names them already.

An office manager's role uses **More › Only documents that match › A field has a value** with the office. Details: [Limit a role to some documents, fields or languages](access-control/members.md#limit-a-role-to-some-documents-fields-or-languages).

## Districts

A district stores its boundary in a map field with `options.geometry: 'polygon'`. Editors draw it in the Studio ([Maps](maps.md)).

```ts
// schema/district.ts
import { defineType, defineField } from 'separe/schema'

export const district = defineType({
  name: 'district', type: 'document', title: 'District', icon: 'map',
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }),
    defineField({
      name: 'area', type: 'geopoint', options: { geometry: 'polygon' },
      description: 'The district boundary. Listings inside it belong to the district.',
    }),
    defineField({ name: 'intro', type: 'array', of: [{ type: 'block' }] }),
  ],
})
```

A district page lists the listings inside the area with `geo::contains`. See [Queries for the website](#queries-for-the-website).

## Listings

```ts
// schema/listing.ts
import { defineType, defineField, defineArrayMember } from 'separe/schema'

const STATUS = [
  { value: 'available', title: 'Available' },
  { value: 'reserved', title: 'Reserved' },
  { value: 'underOffer', title: 'Under offer' },
  { value: 'sold', title: 'Sold' },
  { value: 'let', title: 'Let' },
]

// Shared by listings and units.
export const priceFields = [
  defineField({ name: 'priceOnRequest', type: 'boolean', title: 'Price on request', initialValue: false }),
  defineField({
    name: 'price', type: 'number',
    hidden: { field: 'priceOnRequest', op: '==', value: true },
    validation: { required: true, min: 0 },
  }),
  defineField({
    name: 'currency', type: 'string', initialValue: 'EUR',
    options: { list: ['EUR', 'CZK', 'PLN', 'HUF', 'GBP', 'CHF'] },
    hidden: { field: 'priceOnRequest', op: '==', value: true },
    validation: { required: true },
  }),
]

export const energyCertificate = defineType({
  name: 'energyCertificate', type: 'object', title: 'Energy certificate',
  fields: [
    defineField({
      name: 'exempt', type: 'boolean', title: 'Exempt from a certificate',
      description: 'Only for buildings the law exempts, such as listed buildings.',
    }),
    defineField({
      name: 'class', type: 'string', title: 'Energy class',
      options: { list: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], layout: 'radio', direction: 'horizontal' },
      validation: { required: { field: 'exempt', op: '!=', value: true } },
    }),
    defineField({
      name: 'indicator', type: 'number', title: 'Energy use (kWh/m² per year)',
      validation: { required: { field: 'exempt', op: '!=', value: true }, min: 0 },
    }),
    defineField({
      name: 'document', type: 'file', title: 'Certificate (PDF)',
      options: { accept: 'application/pdf' },
    }),
    defineField({ name: 'validUntil', type: 'date' }),
  ],
})

export const listing = defineType({
  name: 'listing', type: 'document', title: 'Listing', icon: 'house',
  groups: [
    { name: 'main', title: 'Listing', default: true },
    { name: 'energy', title: 'Energy' },
    { name: 'media', title: 'Media' },
  ],
  fields: [
    defineField({ name: 'title', type: 'string', group: 'main', validation: { required: true, max: 90 } }),
    defineField({
      name: 'slug', type: 'slug', group: 'main',
      options: { source: 'title' }, validation: { required: true },
    }),
    defineField({
      name: 'reference', type: 'string', title: 'Reference number', group: 'main',
      description: 'The id in your CRM. Imports match on it.',
      validation: { unique: true },
    }),
    defineField({
      name: 'offer', type: 'string', group: 'main',
      options: { list: [{ value: 'sale', title: 'For sale' }, { value: 'rent', title: 'For rent' }], layout: 'radio' },
      validation: { required: true },
    }),
    defineField({
      name: 'propertyType', type: 'string', group: 'main',
      options: { list: ['apartment', 'house', 'land', 'commercial'] },
      validation: { required: true },
    }),
    defineField({
      name: 'status', type: 'string', group: 'main', initialValue: 'available',
      options: { list: STATUS }, validation: { required: true },
    }),
    ...priceFields.map((f) => ({ ...f, group: 'main' })),
    defineField({
      name: 'rentPeriod', type: 'string', group: 'main',
      options: { list: ['month', 'week'] },
      hidden: { field: 'offer', op: '!=', value: 'rent' },
    }),
    defineField({ name: 'areaM2', type: 'number', title: 'Area (m²)', group: 'main', validation: { min: 1 } }),
    defineField({ name: 'rooms', type: 'number', group: 'main', validation: { min: 0, integer: true } }),
    defineField({ name: 'location', type: 'geopoint', group: 'main', options: { search: true } }),
    defineField({ name: 'district', type: 'reference', to: [{ type: 'district' }], group: 'main' }),
    defineField({
      name: 'agent', type: 'reference', to: [{ type: 'agent' }], group: 'main',
      inverse: { name: 'listings', title: 'Listings' },
    }),
    defineField({
      name: 'listedUntil', type: 'date', group: 'main',
      description: 'The end of the mandate. The listing goes offline that day.',
    }),
    defineField({
      name: 'soldAt', type: 'date', group: 'main', readOnly: true,
      description: 'Set when the status becomes Sold or Let.',
    }),
    defineField({
      name: 'energy', type: 'energyCertificate', group: 'energy',
      hidden: { field: 'propertyType', op: '==', value: 'land' },
      validation: { required: true },
    }),
    defineField({
      name: 'gallery', type: 'array', group: 'media', options: { layout: 'grid' },
      of: [{ type: 'image', fields: [defineField({ name: 'alt', type: 'string' })] }],
    }),
    defineField({
      name: 'floorPlans', type: 'array', group: 'media',
      of: [{ type: 'file', options: { accept: 'application/pdf,image/*' } }],
    }),
    defineField({
      name: 'priceHistory', type: 'array', group: 'main', readOnly: true,
      of: [defineArrayMember({
        type: 'object', name: 'priceChange',
        fields: [
          defineField({ name: 'price', type: 'number' }),
          defineField({ name: 'currency', type: 'string' }),
          defineField({ name: 'until', type: 'datetime' }),
        ],
      })],
    }),
    defineField({
      name: 'pricePerM2', type: 'formula', title: 'Price per m²',
      options: {
        expression: 'select(priceOnRequest != true && areaM2 > 0 => round(price / areaM2), null)',
        returns: 'number',
      },
    }),
  ],
})
```

### Price on request

- **In the Studio.** Turning on **Price on request** hides the price and the currency.
- **Validation.** A field hidden by its condition is not validated, so the price is required only while it is shown ([Conditional fields](../reference/schema/fields.md#conditional-fields)).
- **The value stays stored.** A hidden price is still in the document, and the API returns it. The website must not show it:

  ```groq
  "price": select(priceOnRequest == true => null, price)
  ```

- **Keep it private.** When the price must not be readable at all, clear the field instead of hiding it.

### Energy certificate

The EU's energy performance rules (EPBD) ask for the energy class and indicator in every sale or rental advert. The model enforces that:

- `energy` is required on every listing except land, which hides it.
- Its class and indicator are required unless **Exempt from a certificate** is on.
- Publishing fails until they are filled. Drafts save anyway, so editors work step by step.

Check the exact rules of your country with your legal team. Change the conditions to match.

### Areas, units and currencies

- Store areas in m² and prices as numbers, with a `currency` code beside the price.
- Convert on the website. Square feet: `round(areaM2 * 10.7639)`.
- Format the price with the visitor's locale (`Intl.NumberFormat`).
- `pricePerM2` is a [formula](../reference/schema/field-types.md#formula): computed when read, never stored.

## Developments and units

```ts
// schema/development.ts
import { defineType, defineField } from 'separe/schema'
import { priceFields } from './listing.ts'

export const development = defineType({
  name: 'development', type: 'document', title: 'Development', icon: 'building-2',
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }),
    defineField({ name: 'district', type: 'reference', to: [{ type: 'district' }] }),
    defineField({ name: 'location', type: 'geopoint', options: { search: true } }),
    defineField({ name: 'completion', type: 'date', title: 'Expected completion' }),
    defineField({
      name: 'gallery', type: 'array', options: { layout: 'grid' },
      of: [{ type: 'image', fields: [defineField({ name: 'alt', type: 'string' })] }],
    }),
    defineField({ name: 'totalUnits', type: 'rollup', options: { relation: 'units', calc: 'count' } }),
    defineField({
      name: 'availableUnits', type: 'rollup',
      options: { relation: 'units', calc: 'count', where: 'status == "available"' },
    }),
    defineField({
      name: 'priceFrom', type: 'rollup', title: 'Price from',
      options: {
        relation: 'units', property: 'price', calc: 'min',
        where: 'status == "available" && priceOnRequest != true',
      },
    }),
  ],
})

export const unit = defineType({
  name: 'unit', type: 'document', title: 'Unit', icon: 'door-open',
  preview: { select: { title: 'label', subtitle: 'status' } },
  fields: [
    defineField({
      name: 'development', type: 'reference', to: [{ type: 'development' }],
      inverse: { name: 'units', title: 'Units' },
      validation: { required: true },
    }),
    defineField({
      name: 'label', type: 'string',
      description: 'As on the price list, e.g. "B-204".',
      validation: { required: true },
    }),
    defineField({ name: 'building', type: 'string' }),
    defineField({ name: 'floor', type: 'number', validation: { integer: true } }),
    defineField({ name: 'rooms', type: 'number', validation: { min: 1, integer: true } }),
    defineField({ name: 'areaM2', type: 'number', title: 'Area (m²)', validation: { min: 1 } }),
    defineField({
      name: 'status', type: 'string', initialValue: 'available',
      options: { list: [
        { value: 'available', title: 'Available' },
        { value: 'reserved', title: 'Reserved' },
        { value: 'underOffer', title: 'Under offer' },
        { value: 'sold', title: 'Sold' },
      ] },
      validation: { required: true },
    }),
    ...priceFields,
    defineField({ name: 'floorPlan', type: 'file', options: { accept: 'application/pdf,image/*' } }),
    defineField({ name: 'energy', type: 'energyCertificate', validation: { required: true } }),
  ],
})
```

How it works:

- The unit's `development` reference has `inverse: { name: 'units' }`. Each development gets a computed **Units** field.
- The three [rollups](../reference/schema/field-types.md#rollup) count and compare over those units. Nothing is stored, so the numbers are never out of date.
- `priceFrom` leaves out units with the price on request.
- A rollup counts only what the reader may read. Draft units and private documents never count on the website.

Editing many units:

- **Table and board views.** Every type's document list has them. A board grouped by `status` moves units between columns, and table cells edit in place ([Database views](notion-style-pages/database-views.md#database-views)).
- **Bulk actions.** Select units, then **Actions › Set a field…** marks twelve units reserved at once, as drafts. **Publish** publishes them ([Bulk actions](studio/lists-and-views.md#bulk-actions)).
- **Live availability.** A website that listens to [live content](live-content.md) shows a reservation within seconds of publishing.

## Queries for the website

**A development with its availability.** The query writes the counts itself, because a query never adds computed fields on its own:

```groq
*[_type == "development" && slug.current == $slug][0]{
  title, completion,
  "totalUnits": count(*[_type == "unit" && development._ref == ^._id]),
  "availableUnits": count(*[_type == "unit" && development._ref == ^._id && status == "available"]),
  "priceFrom": math::min(*[
    _type == "unit" && development._ref == ^._id && status == "available" && priceOnRequest != true
  ].price),
  "units": *[_type == "unit" && development._ref == ^._id] | order(label asc){
    label, floor, rooms, areaM2, status, currency,
    "price": select(priceOnRequest == true => null, price)
  }
}
```

The page renders "3 of 24 available, from €189,000" from `availableUnits`, `totalUnits` and `priceFrom`. The resolved schema also has each rollup's `groq`, which a website can project instead ([Read them on a website](notion-style-pages/connected-pages.md#read-them-on-a-website)).

**Listings in a district** (`$district` is the district's slug):

```groq
*[_type == "listing" && status == "available"
  && geo::contains(*[_type == "district" && slug.current == $district][0].area, location)]
  | order(_updatedAt desc){
    title, "slug": slug.current, rooms, areaM2, currency,
    "price": select(priceOnRequest == true => null, price)
  }
```

**Listings within 2 km of a point**, nearest first (`$here` is `{ "lat": 48.15, "lng": 17.11 }`):

```groq
*[_type == "listing" && geo::distance(location, $here) < 2000]
  | order(geo::distance(location, $here) asc){ title, "metres": round(geo::distance(location, $here)) }
```

**Price and area ranges** are plain filters:

```groq
*[_type == "listing" && offer == $offer && price >= $min && price <= $max && areaM2 >= $minArea]
```

What to know:

- `geo::contains` and `geo::distance` are in [Geo functions](../reference/groq-lite.md#geo-functions).
- Geo filters read every listing of the type: there is no spatial index. That is fine for an agency. For a portal with tens of thousands of listings, filter on the stored `district` reference instead, which the automation below sets.

## Automations

[Automations](automations.md) is an optional module that an instance admin turns on. Each definition below is JSON: paste it into the Studio's automation builder, keep it as `automations/<id>.json` in the site repository, or let an agent save it over MCP.

Check every definition before you enable it:

1. Validate it (`upsert_automation` with `dryRun: true`, or **Test** in the builder).
2. Dry-run it on a real listing (`test_automation`). Content writes are simulated, and emails are not sent ([Dry runs](automations/runs-and-security.md#dry-runs)).
3. Save and enable it (`upsert_automation`, then `set_automation_enabled`).

### Listing expiry

When the mandate ends, take the listing offline:

```json
{
  "id": "listing-mandate-end",
  "title": "Take a listing offline when its mandate ends",
  "trigger": { "type": "date.relative", "types": ["listing"], "field": "listedUntil",
    "offset": "P0D", "timezone": "Europe/Bratislava" },
  "steps": [
    { "id": "offline", "type": "content.unpublish", "with": { "id": { "expr": "$trigger.documentId" } } }
  ]
}
```

- `date.relative` fires on the day of `listedUntil`, in the time zone given. Changing the date moves the run.
- `content.unpublish` keeps the content as a draft. Publish it again to relist.

### Sold and let listings

Two automations. The first notes the day the status changes:

```json
{
  "id": "listing-sold-date",
  "title": "Note the day a listing is sold or let",
  "trigger": { "type": "content.changed", "events": ["published"], "types": ["listing"],
    "filter": "delta::changedAny(status) && after().status in [\"sold\", \"let\"]" },
  "steps": [
    { "id": "mark", "type": "content.patch", "with": {
      "id": { "expr": "$trigger.documentId" },
      "set": { "expr": "{ \"soldAt\": string::split($trigger.at, \"T\")[0] }" },
      "publish": true } }
  ]
}
```

The second takes the listing offline 30 days later:

```json
{
  "id": "listing-offline-after-sale",
  "title": "Take sold listings offline after 30 days",
  "trigger": { "type": "date.relative", "types": ["listing"], "field": "soldAt", "offset": "P30D",
    "condition": "status in [\"sold\", \"let\"]", "timezone": "Europe/Bratislava" },
  "steps": [
    { "id": "offline", "type": "content.unpublish", "with": { "id": { "expr": "$trigger.documentId" } } }
  ]
}
```

- `soldAt` is `readOnly` in the Studio. Automations and the API can still write it.
- A listing that goes back to available keeps its `soldAt`, but `condition` stops the second automation.
- To send visitors of an offline listing somewhere useful, add a redirect to its district page ([Unique URLs and redirects](urls-and-routing.md#4-unique-urls-and-redirects)).

### Price history

When a published price changes, append the old one to `priceHistory`:

```json
{
  "id": "listing-price-history",
  "title": "Keep the price history of listings",
  "trigger": { "type": "content.changed", "events": ["published"], "types": ["listing"],
    "filter": "delta::changedAny(price) && defined(before().price)" },
  "steps": [
    { "id": "history", "type": "content.patch", "with": {
      "id": { "expr": "$trigger.documentId" },
      "append": { "expr":
        "{ \"priceHistory\": [{ \"price\": $trigger.before.price, \"currency\": $trigger.before.currency, \"until\": $trigger.at }] }" },
      "publish": true } }
  ]
}
```

- The website shows "Reduced from €210,000" from the last entry.
- An automation ignores its own writes, so its publish does not start it again.
- [Document history](drafts-and-publishing.md#history-and-restore) keeps every revision anyway, with who changed the price.

### Put each listing in its district

Set the `district` reference from the listing's point, so the website filters on the reference:

```json
{
  "id": "listing-district",
  "title": "Put each listing in its district",
  "trigger": { "type": "content.changed", "events": ["published"], "types": ["listing"],
    "filter": "delta::changedAny(location)" },
  "steps": [
    { "id": "find", "type": "query", "with": {
      "query": "*[_type == \"district\" && geo::contains(area, $location)][0]._id",
      "params": { "location": { "expr": "$trigger.document.location" } } } },
    { "id": "found", "type": "if", "then": ["assign"], "with": { "condition": { "expr":
      "defined($steps.find.result) && $steps.find.result != $trigger.document.district._ref" } } },
    { "id": "assign", "type": "content.patch", "with": {
      "id": { "expr": "$trigger.documentId" },
      "set": { "expr": "{ \"district\": $steps.find.result }" },
      "publish": true } }
  ]
}
```

### Viewing requests to the agent

A viewing form on the listing page sends the listing's id in a hidden input:

```tsx
<input type="hidden" name="listing" value={listing._id} />
```

Define the form with the rest of the schema, with `listing` as a reference field ([Link the document the page shows](forms.md#link-the-document-the-page-shows)):

```ts
// lib/forms.ts
import { defineForm } from 'separe/forms'

export const viewingRequest = defineForm({
  name: 'viewingRequest', title: 'Viewing requests',
  fields: [
    { name: 'listing', type: 'reference', title: 'Listing', to: 'listing', required: true },
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'phone', type: 'phone', title: 'Phone' },
    { name: 'message', type: 'text', title: 'Message', max: 2000 },
    {
      name: 'consent', type: 'boolean', consent: true,
      title: 'I agree that my details are kept for six months to arrange the viewing.',
    },
  ],
})
```

Separe checks the id on submit: it must name a published listing. A draft, a deleted listing or any other id is refused with `validation_failed` (`reference_missing`). A request never blocks deleting or taking the listing offline.

Set the form's retention to match the consent text: `"retentionDays": 180` in the [form settings](forms.md#form-settings). Then the automation assigns each request to the listing's agent in Submissions:

```json
{
  "id": "viewing-to-agent",
  "title": "Assign viewing requests to the listing agent",
  "trigger": { "type": "form.submitted", "form": "viewingRequest" },
  "steps": [
    { "id": "listing", "type": "query", "with": {
      "query":
        "*[_type == \"listing\" && _id == $id][0]{ title, \"agentUser\": agent->user.id, \"agentEmail\": agent->email }",
      "params": { "id": { "expr": "$trigger.submission.listing._ref" } } } },
    { "id": "hasAgent", "type": "if", "then": ["route"], "else": ["toOffice"], "with": { "condition": { "expr":
      "defined($steps.listing.result.agentUser) || defined($steps.listing.result.agentEmail)" } } },
    { "id": "route", "type": "submission.update", "with": {
      "id": { "expr": "$trigger.documentId" },
      "status": "in_progress",
      "assignee": { "expr": "coalesce($steps.listing.result.agentUser, $steps.listing.result.agentEmail)" },
      "followUp": "P1D",
      "note": { "expr": "\"Viewing request for \" + $steps.listing.result.title" } } },
    { "id": "toOffice", "type": "email.send", "with": {
      "to": ["office@example.com"],
      "subject": "Viewing request without an agent",
      "text": "Open Submissions to answer." } }
  ]
}
```

- **The assignee.** `submission.update` assigns the agent's Studio account (`user`), else the member with the agent's email ([Triage a submission](automations/flows.md#triage-a-submission)). The agent gets the assignment email, with a link and no request data.
- **A follow-up for tomorrow** puts the request in the agent's **Due** list if nobody answers.
- **An agent without a Studio account** cannot be assigned: the step fails with `invalid_assignee`, and the run shows it. Give the agent profile a `user`, or invite the agent to the project with a role that reads the form.
- **The reference.** `$trigger.submission.listing` is `{ _type: "reference", _ref }`, so the query takes `._ref`. An expression can also follow it directly: `$trigger.submission.listing->agent->email`.
- **No agent.** A listing without an agent finds none, and the office gets the email.
- **The run-as credential** needs `content:publish` and the `viewingRequest` type, like a person in Submissions. Enabling the automation as an editor or admin gives it both.

## SEO

- **URLs.** Give `listing`, `development`, `office` and `district` permalinks, such as `/listings/{slug}` ([Permalinks](urls-and-routing.md#3-permalinks)).
- **Structured data.** The SEO plugin's `RealEstateListing` and `RealEstateAgent` presets build the JSON-LD from the fields on this page ([Structured data](seo/structured-data.md#structured-data-json-ld)). See below.
- **District pages.** Write a real intro per district. A district with two listings is a thin page: set `seo.noIndex` until it has more.

### Listing and office JSON-LD

Give `listing` and `office` the `seo` field, with the preset as its initial value:

```ts
// schema/listing.ts, in fields
defineField({
  name: 'seo', type: 'seo',
  initialValue: { jsonLd: [{ _key: 'listing', _type: 'seoJsonLd', preset: 'RealEstateListing' }] },
}),

// schema/agents.ts, in the office's fields
defineField({
  name: 'seo', type: 'seo',
  initialValue: { jsonLd: [{ _key: 'office', _type: 'seoJsonLd', preset: 'RealEstateAgent' }] },
}),
```

New documents start with the item, imported ones too. Add it once to listings and offices that exist, in **SEO › Structured data** or with an agent.

What `RealEstateListing` reads from a listing:

- **The listing**: the title, the meta description, the page URL, the share image, `reference` as `identifier`, `publishedAt` as `datePosted`.
- **`offers`**: `price` and `currency`, `offer` (sale or rent), and `status` as availability: available is `InStock`, reserved and under offer are `LimitedAvailability`, sold and let are `SoldOut`. With **Price on request** on, the offer has no price.
- **`about`**: the property. `propertyType` picks its type: apartment is `Apartment`, house is `SingleFamilyResidence`, land and commercial are `Place`. It has the address, `location` as coordinates, `areaM2` as `floorSize` in m², and `rooms`.

What `RealEstateAgent` reads from an office: the name, the page URL, `address`, `phone`, `email` and `location`. Set the office's country, the area it serves and a price range on the item.

The SEO audit reports a listing without a price and currency (unless the price is on request) or without an address or map point, and an office without a name, an address or a phone. Set a field on the item to fill a gap or to override the document, such as `numberOfBedrooms`, which the model above does not have.

The website renders `meta.jsonLd` with `seo.jsonLd(meta)`, as on any page ([Set up the helpers](seo/nextjs.md#set-up-the-helpers)).

## Importing listings

Most agencies keep listings in a CRM. Separe has no feed importer for CRMs, MLS or portals yet. Two paths work today:

- **CSV.** Export from the CRM, then import with upsert by `reference`: rows that exist update, new rows create listings ([CSV import](csv.md#update-rows-that-exist-upsert)).
- **An automation.** A `schedule` trigger, an `http.request` to the CRM's API, then `forEach` with `content.upsert` and `"matchBy": "reference"`. [Careers](careers.md#import-from-an-ats) shows the pattern with a job board, including taking withdrawn items offline. Put the CRM's API key in an [automation secret](automations/runs-and-security.md#secrets) with its allowed host.

An automation run cannot import images. Import them by URL first, with **Import from URL** in Media, `POST …/assets/import/<dataset>` or an agent's `upload_asset`, then write the asset ids ([Uploading](images-and-media/library.md#uploading)).

## What is not built in

- **A listing feed importer** (XML feeds, field mapping, images by URL). Use CSV or an automation, above.
- **Outbound portal feeds.** The website can render a feed route from a GROQ query.
- **Search facets on fields.** The search API counts facets for type, language, site and taxonomy terms, not price bands or rooms ([Search](search.md#filters-and-facets)). Filter ranges with GROQ.
- **"Only my listings" for brokers.** Roles scope datasets and types, not documents.

## See also

- [Maps](maps.md): map fields, drawing areas, geo queries and rendering
- [Notion-style pages: rollups and formulas](notion-style-pages/connected-pages.md#rollups-and-formulas)
- [Forms](forms.md): viewing requests, consent and retention
- [Automations](automations.md) and the [Automation reference](../reference/automations.md)
- [Compliance](compliance.md): GDPR in forms, accessibility and AI disclosure
