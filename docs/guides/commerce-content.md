---
updated: 2026-12-08
---

# Commerce content

Run a shop's content in Separe next to the commerce engine (Shopify, Shopware, Medusa, Saleor, commercetools and others). The shop sells. Separe holds the stories, guides, landing pages, SEO and translations around the products. The storefront reads both.

To write stories, SEO texts and translations for hundreds of products with AI, read [AI product enrichment](ai-product-enrichment.md).

**On this page**

- [Who owns what: the shop, a PIM and the CMS](#who-owns-what-the-shop-a-pim-and-the-cms)
- [Product content](#product-content)
- [Markets](#markets)
- [Filter landing pages and faceted URLs](#filter-landing-pages-and-faceted-urls)
- [Product safety information (GPSR)](#product-safety-information-gpsr)
- [Live price and stock in the storefront](#live-price-and-stock-in-the-storefront)
- [Keeping products in step with the shop](#keeping-products-in-step-with-the-shop)
- [What is not built in](#what-is-not-built-in)

## Who owns what: the shop, a PIM and the CMS

Give every value one system of record. Two systems that both edit a price drift apart.

**The shop** owns what is sold:

- price, currency, discounts and promotion rules;
- stock and availability;
- variants, SKUs and options;
- cart, checkout, orders, shipping and returns.

**A PIM** (Akeneo, Pimcore, inriver), when you have one, owns product facts:

- attributes and specifications, units and dimensions;
- completeness per channel, and feeds to marketplaces.

Without a PIM, the shop holds the facts.

**Separe** owns the content around the product:

- the product story, editorial images and their alt text;
- size guides, care guides, buying guides and lookbooks;
- campaign and filter landing pages, banners with dates;
- SEO texts, FAQs, translations of all of these;
- compliance texts that are not in the PIM, such as safety information.

The shop's product **handle** (or id) is the key between the systems. Separe stores it, and the storefront uses it to ask the shop for live data.

## Product content

One `product` document per shop product, holding only what Separe owns:

```ts
// schema/product.ts
import { defineType, defineField } from 'separe/schema'

export const sizeGuide = defineType({
  name: 'sizeGuide', type: 'document', title: 'Size guide', icon: 'ruler',
  fields: [
    defineField({ name: 'title', type: 'string', localized: true, validation: { required: true } }),
    defineField({ name: 'table', type: 'table' }),
    defineField({ name: 'notes', type: 'array', localized: true, of: [{ type: 'block' }] }),
  ],
})

export const product = defineType({
  name: 'product', type: 'document', title: 'Product content', icon: 'shopping-bag',
  fields: [
    defineField({ name: 'title', type: 'string', localized: true, validation: { required: true } }),
    defineField({
      name: 'handle', type: 'string', title: 'Shop handle',
      description: 'The product handle in the shop. The storefront fetches price and stock by it.',
      validation: { required: true, unique: true },
    }),
    defineField({ name: 'story', type: 'array', localized: true, of: [{ type: 'block' }] }),
    defineField({
      name: 'images', type: 'array',
      of: [{
        type: 'image',
        fields: [defineField({ name: 'alt', type: 'string', validation: { required: true } })],
      }],
    }),
    defineField({ name: 'sizeGuide', type: 'reference', to: [{ type: 'sizeGuide' }] }),
    defineField({ name: 'seo', type: 'seo' }),
  ],
})
```

- **No price or stock fields.** The storefront reads them from the shop at request time ([below](#live-price-and-stock-in-the-storefront)).
- **`handle` is unique**, so imports and automations update the right document by it.
- **Shared content is a reference.** One size guide serves many products and is edited once.
- **Field-level translation** (`localized: true`) keeps one document per product with its languages side by side ([Localization](localization.md#field-level-translation)).
- **`seo`** comes from the [SEO plugin](seo.md#the-seo-field).

## Markets

Content often differs by market, not only by language: a UK size guide, a returns policy per country, a legal footer, a promotion valid in two countries. Shopify Markets and similar features resolve the market in the storefront. Separe holds the content for each market. Pick the pattern by how much differs.

### Small differences: regional locales

Spelling, units and a sentence here and there. Add regional locales with a fallback to the main language:

```json
{
  "i18n": {
    "languages": [
      { "id": "en", "tag": "en", "title": "English", "enabled": true },
      { "id": "en_GB", "tag": "en-GB", "title": "English (UK)", "enabled": true },
      { "id": "de", "tag": "de", "title": "Deutsch", "enabled": true },
      { "id": "de_AT", "tag": "de-AT", "title": "Deutsch (Österreich)", "enabled": true }
    ],
    "defaultLanguage": "en",
    "fallbacks": { "en_GB": ["en"], "de_AT": ["de"] }
  }
}
```

- Editors fill only the values that differ. An empty `en_GB` value falls back to `en` in queries that use `separe::locale()`.
- The editor still flags each empty `en_GB` value with a `missing_translation` warning. Warnings never block publishing, but many of them are noise. When only a few texts differ, a `markets` field or a per-site singleton (below) is cleaner.
- `hreflang` uses the tags (`en-GB`), so search engines show the right page per country.
- Set it in **Settings › Languages & URLs**, or with `PATCH /v1/projects/:pid/i18n` ([Locales and fallbacks](localization.md#locales-and-fallbacks)).

### Separate storefronts: multisite

Each market has its own domain and its own set of pages, promotions and legal texts. Make it a [site](multisite.md) per market:

- `siteScoped: true` on types whose documents belong to some markets: campaigns, legal pages, banners.
- `singleton: 'perSite'` for each market's settings: the returns policy, the footer, the shipping note.
- `sites[].i18n.languages` gives each storefront its languages.
- Shared types, such as `product` and `sizeGuide`, serve every site.

### Eligibility: a list of countries

A promotion or a product story that applies in some countries only:

```ts
defineField({
  name: 'markets', type: 'array', of: [{ type: 'country' }],
  description: 'Countries this applies to. Empty: every market.',
})
```

The storefront passes the visitor's country:

```groq
*[_type == "promotion" && (!defined(markets) || count(markets) == 0 || $country in markets)]
```

How to choose:

- **Regional locales** when the texts are 90% the same.
- **Multisite** when each market is its own website with its own editors or pages.
- **A `markets` field** when the same website shows or hides some items per country.
- Combine them. A multisite setup can still use regional locales inside each site.

## Filter landing pages and faceted URLs

An SEO-led shop wants pages such as "Waterproof jackets under €100": a collection with a filter, plus its own intro, FAQ and SEO. Model them as documents:

```ts
// schema/filter-page.ts
import { defineType, defineField, defineArrayMember } from 'separe/schema'

export const filterPage = defineType({
  name: 'filterPage', type: 'document', title: 'Filter landing page', icon: 'filter',
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }),
    defineField({
      name: 'collection', type: 'string', title: 'Shop collection',
      description: 'The collection handle in the shop.',
      validation: { required: true },
    }),
    defineField({
      name: 'filters', type: 'array',
      description: 'The shop filters this page stands for, e.g. color = blue.',
      of: [defineArrayMember({ type: 'object', name: 'facet', fields: [
        defineField({ name: 'key', type: 'string', validation: { required: true } }),
        defineField({ name: 'value', type: 'string', validation: { required: true } }),
      ] })],
    }),
    defineField({ name: 'intro', type: 'array', of: [{ type: 'block' }] }),
    defineField({
      name: 'faq', type: 'array',
      of: [defineArrayMember({ type: 'object', name: 'faqItem', fields: [
        defineField({ name: 'question', type: 'string' }),
        defineField({ name: 'answer', type: 'text' }),
      ] })],
    }),
    defineField({ name: 'seo', type: 'seo' }),
  ],
})
```

1. Give the type a permalink, such as `/shop/{slug}` ([Permalinks](urls-and-routing.md#3-permalinks)). Its pages are in the sitemap like any document.
2. The storefront renders the page: the intro from Separe, the products of `collection` with `filters` from the shop.
3. The storefront's filter links point at a filter page when one exists for that combination:

   ```groq
   *[_type == "filterPage" && collection == $collection]{ title, filters, "url": separe::url(_id, $lang) }
   ```

   Match `filters` against the visitor's choice in your code.

Faceted URLs, the rest of the combinations (`?color=blue&size=m&sort=price`), belong to the storefront. Google's advice is to keep them out of the index:

- **Render `noindex`** on filter combinations that have no filter page.
- **Link one canonical URL** per combination that has one: the filter page's URL.
- **Keep them out of the sitemap.** The SEO plugin's sitemap lists documents and the app routes you configure, never query-string variants ([Sitemap](seo/sitemaps.md#sitemap)).
- **Block crawl traps** (sort orders, endless filter chains) with a `robots.txt` rule ([Hide a path from crawlers](seo.md#hide-a-path-from-crawlers)).

## Product safety information (GPSR)

Since 13 December 2024, the EU's General Product Safety Regulation (GPSR) asks online offers in the EU to show, in the buyer's language:

- the manufacturer's name, postal address and electronic contact;
- the EU responsible person, when the manufacturer is outside the EU;
- a product identifier (type, batch or serial number) and an image;
- warnings and safety information.

Identifiers and images usually come from the shop or the PIM. The companies and the safety texts are content. Model the companies once and reference them:

```ts
// schema/gpsr.ts
import { defineType, defineField } from 'separe/schema'

const EU = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE',
  'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
]

export const economicOperator = defineType({
  name: 'economicOperator', type: 'document', icon: 'factory',
  title: 'Manufacturer or EU responsible person',
  fields: [
    defineField({ name: 'name', type: 'string', validation: { required: true } }),
    defineField({ name: 'postalAddress', type: 'text', options: { rows: 3 }, validation: { required: true } }),
    defineField({ name: 'country', type: 'country' }),
    defineField({ name: 'email', type: 'email', title: 'Electronic contact' }),
    defineField({ name: 'website', type: 'url' }),
  ],
})

// Add to the product type:
export const gpsrFields = [
  defineField({
    name: 'markets', type: 'array', of: [{ type: 'country' }],
    description: 'Countries the product is sold in.',
  }),
  defineField({
    name: 'manufacturer', type: 'reference', to: [{ type: 'economicOperator' }],
    validation: { required: { field: 'markets', op: 'in', value: EU } },
  }),
  defineField({
    name: 'responsiblePerson', type: 'reference', to: [{ type: 'economicOperator' }],
    title: 'EU responsible person',
    description: 'Needed when the manufacturer is outside the EU.',
  }),
  defineField({
    name: 'safetyInformation', type: 'text', localized: true, options: { rows: 4 },
    title: 'Warnings and safety information',
    validation: { required: { field: 'markets', op: 'in', value: EU } },
  }),
]
```

- **The rule.** `in` on an array field holds when any item is in the list. A product sold in an EU country cannot be published without a manufacturer and safety information ([Require a field in some cases](../reference/schema/fields.md#require-a-field-in-some-cases)).
- **Per language.** `safetyInformation` is localized. `required` checks the default language. A language that is still missing gets a `missing_translation` warning, which does not block publishing, so watch the translation status before a market goes live ([Translation status](localization.md#translation-status)).
- **Edited once.** A manufacturer's new address updates every product page that references it.
- **Find the gaps** before a deadline:

  ```groq
  *[_type == "product" && count(markets[@ in $eu]) > 0
    && (!defined(manufacturer) || !defined(safetyInformation))]{ title, handle }
  ```

  `$eu` is the same list of country codes.

Check the exact duties for your products with your legal team.

## Live price and stock in the storefront

Price and stock change too often to copy. The storefront asks the shop for them on each request and asks Separe for the content, which is cached and refreshed on publish.

```ts
// app/products/[handle]/page.tsx (Next.js)
import { client } from '@/lib/separe'
import { shopProduct } from '@/lib/shop'   // your shop's API client: price, stock, variants

const PRODUCT_QUERY = `*[_type == "product" && handle == $handle][0]{
  "title": separe::locale(title, $lang),
  "story": separe::locale(story, $lang),
  "images": images[]{ ..., "alt": separe::imageAlt(@, $lang) },
  "sizeGuide": sizeGuide->{ "title": separe::locale(title, $lang) },
  "manufacturer": manufacturer->{ name, postalAddress, email },
  "safetyInformation": separe::locale(safetyInformation, $lang)
}`

export default async function ProductPage({ params }) {
  const { handle, lang } = await params
  const [content, live] = await Promise.all([
    client.fetch(PRODUCT_QUERY, { handle, lang }),  // cached; purged by cache tags on publish
    shopProduct(handle, { cache: 'no-store' }),     // price, availability, variants: always fresh
  ])
  // render content.story next to live.price and live.available
}
```

What to know:

- **Cache tags.** Separe's answers carry cache tags. A publish revalidates the pages that used them, through the webhook or live invalidation ([Caching and revalidation](frontend-integration.md#caching-and-revalidation)).
- **When the shop is down,** the page can still render its content, with "price unavailable".
- **Product JSON-LD.** Build `Product` and `Offer` in the storefront from the live price and availability. The SEO plugin's `Product` and `ProductGroup` presets take a price typed into the document, which goes stale ([Structured data](seo/structured-data.md#structured-data-json-ld)).
- **Preview.** Draft mode and visual editing run inside the storefront, so editors see the story next to the real price ([Visual editing](visual-editing.md)).

## Keeping products in step with the shop

Separe has no shop connector yet: no product picker in the Studio and no catalog sync. Create and update the `product` documents with what exists:

- **CSV.** Export products from the shop, then import with upsert by `handle`. New rows create documents, existing rows update ([CSV import](csv.md#update-rows-that-exist-upsert)).
- **An incoming webhook.** The shop calls an automation's hook URL when a product is created or changed. A `content.upsert` step with `"matchBy": "handle"` writes the document ([Automations: triggers](automations/flows.md#triggers)).
  - The hook URL carries a secret key, and the trigger checks the shop's own signature too. For Shopify, set `"signature": { "scheme": "shopify" }` on the trigger and paste the shop's webhook signing key as the signing secret. Unsigned, changed or replayed requests are refused ([Signed incoming hooks](automations/flows.md#signed-incoming-hooks)).
  - The hook takes JSON bodies of up to 64 KB. Send a small payload (handle, title) rather than the whole product.
- **A schedule.** An automation reads the shop's API every hour and upserts by `handle`, as [Careers](careers.md#import-from-an-ats) does with a job board. Keep the shop's API key in an [automation secret](automations/runs-and-security.md#secrets).

A product removed from the shop: unpublish its document, or let the storefront skip products the shop does not return.

## What is not built in

- **A shop connector:** a product picker field and catalog sync. Use the patterns above; shop webhooks are checked with the shop's signature. Connecting to an existing shop is on the [roadmap](../roadmap.md#e-commerce).
- **Prices, stock and checkout** in the CMS. The shop owns them.
- **Clickable points on images** that link to products (shoppable lookbooks). On the roadmap [by kind of website](../roadmap.md#by-kind-of-website).
- **Content checks for accessibility** beyond alt text. On the roadmap; see [Compliance](compliance.md#accessibility-eaa).

## See also

- [AI product enrichment](ai-product-enrichment.md)
- [Localization](localization.md) and [Multisite](multisite.md)
- [Page builder](page-builder.md): campaign pages and sections with visibility dates
- [Releases and scheduling](releases.md): publish a campaign at a set time
- [Compliance](compliance.md)
