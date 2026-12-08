# Real estate models

An agency's site, a developer's new-build project or a listings portal. The things are listings, developments with their units, agents, offices and districts; the pages come from them. Guide with the full code, queries and automations: [Real estate websites](../../../docs/guides/real-estate.md).

## Which types

| Thing | Model |
|---|---|
| A property for sale or rent | `listing` document |
| A new-build project | `development` document; its units point at it |
| A flat, a house or a plot in a development | `unit` document with a `development` reference and `inverse: { name: 'units' }` |
| A broker | `agent` document, `office` reference, optional `user` field for their Studio account |
| A branch | `office` document with an address and a map point |
| A neighbourhood | `district` document with a `geopoint` field, `options: { geometry: 'polygon' }` |
| Status, offer, property type | `string` with `options.list`, never free text |
| The energy certificate | a named object type (`energyCertificate`) used by listings and units |

- Units are documents, not an array inside the development: they have their own status, price and history, editors change them in table and board views, and bulk **Set a field** marks twelve of them reserved at once.
- A listing references its agent with `inverse: { name: 'listings' }`, so the agent shows their listings without a second field.
- Keep areas in m² and prices as numbers with a `currency` code beside them. The website converts to sq ft (`round(areaM2 * 10.7639)`) and formats the price.

## Price on request

```ts
export const priceFields = [
  defineField({ name: 'priceOnRequest', type: 'boolean', title: 'Price on request', initialValue: false }),
  defineField({ name: 'price', type: 'number', hidden: { field: 'priceOnRequest', op: '==', value: true }, validation: { required: true, min: 0 } }),
  defineField({ name: 'currency', type: 'string', options: { list: ['EUR', 'CZK', 'PLN', 'GBP'] }, initialValue: 'EUR', hidden: { field: 'priceOnRequest', op: '==', value: true }, validation: { required: true } }),
]
```

- A field hidden by its condition is not validated, so `required` applies only while the price is shown.
- A hidden value is still stored and readable by the API. The website reads `"price": select(priceOnRequest == true => null, price)`; clear the field when the price must not be public at all.

## Energy certificate

The EU's energy performance rules (EPBD) want the energy class and indicator in every sale or rental advert. Require them unless the building is exempt, and hide the whole object for land:

```ts
export const energyCertificate = defineType({
  name: 'energyCertificate', type: 'object', title: 'Energy certificate',
  fields: [
    defineField({ name: 'exempt', type: 'boolean', title: 'Exempt from a certificate' }),
    defineField({ name: 'class', type: 'string', options: { list: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], layout: 'radio', direction: 'horizontal' },
      validation: { required: { field: 'exempt', op: '!=', value: true } } }),
    defineField({ name: 'indicator', type: 'number', title: 'Energy use (kWh/m² per year)',
      validation: { required: { field: 'exempt', op: '!=', value: true }, min: 0 } }),
    defineField({ name: 'document', type: 'file', title: 'Certificate (PDF)', options: { accept: 'application/pdf' } }),
  ],
})
// on listing:
defineField({ name: 'energy', type: 'energyCertificate', hidden: { field: 'propertyType', op: '==', value: 'land' }, validation: { required: true } })
```

- Conditions are JSON (`{ field, op, value }`, `all`, `any`, `not`), never callbacks.
- `required: true` on the object makes a missing certificate an error; the conditions inside check its fields.

## Rollups on a development

"3 of 24 available, from €189,000" is computed, never typed in:

```ts
defineField({ name: 'totalUnits', type: 'rollup', options: { relation: 'units', calc: 'count' } }),
defineField({ name: 'availableUnits', type: 'rollup', options: { relation: 'units', calc: 'count', where: 'status == "available"' } }),
defineField({ name: 'priceFrom', type: 'rollup', title: 'Price from', options: { relation: 'units', property: 'price', calc: 'min', where: 'status == "available" && priceOnRequest != true' } }),
```

- `units` is the inverse field the unit's `development` reference adds. Nothing is stored; the Studio and views show the values read-only.
- A query never adds computed fields by itself. The website writes `count(*[_type == "unit" && development._ref == ^._id && status == "available"])` and `math::min(*[…].price)` in its projection, or projects the field's `groq` from the resolved schema.
- A formula works on the document's own fields: price per m² is `{ type: 'formula', options: { expression: 'select(priceOnRequest != true && areaM2 > 0 => round(price / areaM2), null)', returns: 'number' } }`.

## Districts and geo queries

- `geo::contains(area, location)` is true when a listing's point lies inside a district's polygon; `geo::distance(location, $here)` gives metres for radius search.
- Listings of a district: `*[_type == "listing" && geo::contains(*[_type == "district" && slug.current == $district][0].area, location)]`.
- Geo filters scan the type (no spatial index). Fine for an agency; for a portal with tens of thousands of listings, store a `district` reference on each listing (an automation can set it) and filter on that.

## Lifecycle fields for automations

Model the dates the automations need; the guide has the definitions:

- `listedUntil` (date): the mandate ends, the listing goes offline (`date.relative` → `content.unpublish`).
- `soldAt` (date, `readOnly`): set by an automation when the status becomes sold or let; 30 days later the listing goes offline.
- `priceHistory` (array of `{ price, currency, until }`, `readOnly`): an automation appends the old price when a published price changes. Document history keeps every revision too.

Automations are built with the server skill `separe-automations`.

## Structured data

The SEO plugin's `RealEstateListing` and `RealEstateAgent` presets read the fields above (price, currency, `priceOnRequest`, `offer`, `status`, `propertyType`, `areaM2`, `rooms`, `location`, `reference`; an office's `address`, `phone`, `email`). Give `listing` and `office` the `seo` field with the preset as its initial value:

```ts
defineField({ name: 'seo', type: 'seo', initialValue: { jsonLd: [{ _key: 'listing', _type: 'seoJsonLd', preset: 'RealEstateListing' }] } }),
```

Use `preset: 'RealEstateAgent'` (and `_key: 'office'`) on the office.

## Not built in

Say so instead of inventing it:

- No feed importer from a CRM, MLS or portal: use the CSV import with upsert by a unique `reference` field, or an automation that fetches and upserts.
- Search facets count only type, language, site and taxonomy terms, not price bands or rooms. Filter ranges with GROQ instead.
- Roles scope datasets and types, not "only my listings".
