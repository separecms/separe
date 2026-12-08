---
updated: 2026-12-08
---

# SEO: structured data (JSON-LD)

The JSON-LD the SEO plugin writes for each page: WebSite and Organization, the presets, breadcrumbs, authors, corrections, news articles, paywalled content and products.

The guide, with the site defaults, the `seo` field and the content analysis, is [SEO](../seo.md).

## Structured data (JSON-LD)

**Automatic on the homepage**, from the [site defaults](../seo.md#site-defaults-and-the-homepage):

- `WebSite`: the site name for Google, with `@id` `<origin>/#website`;
- the site identity, `Organization` or `Person`: `@id` `<origin>/#organization`, logo and `sameAs`.

The sitelinks search box is retired, so there is no `SearchAction`.

For a page, add items to `seo.jsonLd`. The preset says which schema.org type to emit. Values come from the document by convention (title, excerpt, `_updatedAt`, the share image) and from the site defaults (the site name). A field set on the item wins. The Studio shows only the fields of the chosen preset.

The presets:

- **`WebPage`**: name, description, url, language, `dateModified`, `isPartOf` the WebSite.
- **`Product`**: name, description, image, `sku`, `brand`, an offer (`price`, `priceCurrency`, `availability`), and the [rating and reviews](#product-variants-and-ratings) when the document has them.
- **`ProductGroup`**: a product sold in variants (sizes, colors): `productGroupID`, `variesBy`, each variant as a `Product` in `hasVariant`, the rating and reviews ([Product variants and ratings](#product-variants-and-ratings)).
- **`LocalBusiness`**: name (or the site name), `url`, `telephone`, image, and the address from `address`, `locality`, `postalCode` and `country`.
- **`Event`**: name, `startDate`, `endDate`, `location`.
- **`BreadcrumbList`**: home › the primary category › the page when the type has a [primary category](#breadcrumbs-and-the-article-section) with a URL. Else one item per path segment of the canonical URL.
- **`NewsArticle`**: a news story. It replaces the GEO plugin's `Article` on the page ([News articles and live blogs](#news-articles-and-live-blogs)).
- **`LiveBlogPosting`**: live coverage of an event: the article properties, `coverageStartTime`, `coverageEndTime` and the updates as `liveBlogUpdate` ([News articles and live blogs](#news-articles-and-live-blogs)).
- **`JobPosting`**: title, the full description, `datePosted`, `validThrough`, `employmentType`, the site identity as `hiringOrganization`, the job location (or `TELECOMMUTE` and the country for a remote job), `baseSalary`, `identifier`, `directApply`. It reads the fields of the [Careers](../careers.md#structured-data-jobposting) model.
- **`RealEstateListing`**: name, description, url, image, `datePosted`, an offer (price, currency, sale or rent, availability from the status) and the property as `about`: its type, address, coordinates, floor size in m², rooms. It reads the fields of the [Real estate](../real-estate.md#listing-and-office-json-ld) model.
- **`RealEstateAgent`**: name, url, image, `telephone`, `email`, address, coordinates, `areaServed`, `priceRange`. It reads an office or agent document.
- **`Custom`**: the `json` field as written. The validator `seo.jsonLd` checks that it parses.

Where the vertical presets look on the document when the item's field is empty:

```text
JobPosting         title, description (Portable Text) or atsContent, datePosted or publishedAt, validThrough,
                   employmentType, remote, locality or city, country, salaryMin, salaryMax, salaryCurrency,
                   salaryUnit, externalId, hiringOrganization
RealEstateListing  title, price (not with priceOnRequest), currency, offer, status, propertyType, areaM2, rooms,
                   bedrooms, bathrooms, address, location, reference, datePosted or publishedAt
RealEstateAgent    name or title, address, phone or telephone, email, location
NewsArticle        title, excerpt, the share image, options.dates.published or publishedAt, options.dates.updated
                   or _updatedAt, the byline's authors, isAccessibleForFree
LiveBlogPosting    the same, plus coverageStartTime, coverageEndTime, liveUpdates (or the item's updatesField)
Product            ratingValue, ratingCount, reviewCount, bestRating, worstRating (or an aggregateRating
                   object), reviews
ProductGroup       the same, plus productGroupID, brand, currency or priceCurrency, variants
```

`address` is a text (the street) or an object with `street`, `city`, `postalCode` and `country`.

**The audit checks them.** `seo_audit`, the SEO tab and the site audit report:

- a structured data item whose `Custom` JSON does not parse (a problem);
- a `JobPosting` without `datePosted`, a hiring organization or a location, or without a country when it is remote (a problem). Without `validThrough`, `employmentType`, a salary or an identifier it is an improvement;
- a `JobPosting` past its `validThrough` (a problem). Google asks for expired postings to be removed;
- a `RealEstateListing` without a price and currency (unless the price is on request) or without an address or map point (a problem). Without `datePosted` it is an improvement;
- a `RealEstateAgent` without a name, an address or a telephone (a problem);
- a `NewsArticle` or `LiveBlogPosting` without a headline, an image, a published date or an author (an improvement: Google's Article markup has no required properties). A type with a byline leaves the author to the [author check](../seo.md#who-wrote-it);
- a `LiveBlogPosting` without `coverageStartTime` or updates, or with updates without a time (an improvement);
- a `Product` without an offer, a rating or a review (a problem: Google needs one of them);
- a `ProductGroup` without `productGroupID` or variants (a problem), or without `variesBy` or a brand (an improvement);
- a variant without a SKU or GTIN, or two variants with the same one (a problem). A variant without a price is an improvement;
- a rating without a number of ratings or reviews, or outside its scale (a problem);
- a review without an author, with an author name of 100 characters or more, or without a rating (a problem).

Each check has `id: "jsonld"`, the `missing` properties and the `path` of the item's field to set. `seo_audit` without `id` lists the documents under the issue `structured_data`.

Two more checks belong to the same features:

- **`paywall`** (an improvement): the page is not free to read (`isAccessibleForFree: false`), but no [paywalled section class](#paywalled-content) is set.
- **`news-sitemap`** (an improvement): the page's type is in the [Google News sitemap](sitemaps.md#google-news-sitemap), but the page has no published date, so it never enters it.

**Article, FAQPage, HowTo and author Person** come from the GEO plugin (`geoFaq`, `geoHowTo`, `geoEntity`; `GET /plugins/geo/:pid/jsonld`).

- The Article's `publisher` is the site identity: `{ "@type": "Organization", "@id": "<origin>/#organization", "name": … }`.
- When GEO is on, `meta.jsonLd` already holds them, because SEO calls GEO's route on the server. So `seo.jsonLd(meta)` renders both in one script.

### Breadcrumbs and the article section

A type whose categories have a [primary item](../../reference/schema/field-types.md#primary-item) gets its section from it, like the primary category of Yoast and Rank Math:

```ts
defineField({ name: 'categories', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }], options: { primary: true } })
```

The primary category (or the first category, before one is stored) is used for:

- **`article:section`**: `openGraph.section` on article pages. `toNextMetadata` passes it to Next.
- **`articleSection`**: added to the GEO plugin's Article when it has none.
- **The `BreadcrumbList` preset**: home › the category › the page. The category needs a URL (a permalink for the category type). Without one, the trail follows the path segments.
- **The meta route**: `section: { id, title, url? }` in `GET /plugins/seo/:pid/meta`.

The title is the category's `title` (or `name`) in the page's language.

### Authors

A page's authors come from its type's [byline](../content-modeling/fields.md#authors-and-bylines) (the people with the role `author`, lead author first), else from its `author` reference.

- **The meta route**: `authors: [{ id, name, url? }]` in `GET /plugins/seo/:pid/meta`. `url` is the author's page, when they have one.
- **`article:author`**: `openGraph.authors` on article pages, each author's page URL, else the name.
- **`toNextMetadata`** passes them to Next as `authors` (a `<meta name="author">` and a `<link rel="author">` per person) and `openGraph.authors`.
- **The Article's `author`** lists every author too. It comes from the GEO plugin ([Authors and bylines](../geo.md#authors-and-bylines)).

### Corrections in the Article

A type with a [corrections log](../drafts-and-publishing.md#corrections-and-updates) (`options.corrections`) adds it to the GEO plugin's Article:

- **`correction`**: each note of kind *correction*, newest first, as a schema.org `CorrectionComment` with `text` and `datePublished`. Updates and clarifications are not listed.
- **`dateModified`**: the date of the latest correction or update, when the type keeps no updated date of its own (`options.dates.updated`). A type with one keeps its `dateModified`.

```json
{
  "@type": "Article",
  "headline": "Hello world",
  "datePublished": "2026-11-01T09:00:00.000Z",
  "correction": [
    {
      "@type": "CorrectionComment",
      "text": "An earlier version of this post said that Separe stores content as HTML. It stores Portable Text.",
      "datePublished": "2026-11-02T14:30:00.000Z"
    }
  ]
}
```

The type's date fields date the GEO plugin's Article too: `datePublished` from `options.dates.published` and `dateModified` from `options.dates.updated`, when the page has them.

### News articles and live blogs

A news site marks its stories as `NewsArticle`, and live coverage as `LiveBlogPosting`. Opt in per type: give the type's `seo` field an initial `jsonLd` item, so every new story gets it.

```ts
defineField({
  name: 'seo', type: 'seo',
  initialValue: { jsonLd: [{ _type: 'seoJsonLd', preset: 'NewsArticle' }] },
})
```

An editor can also add the item on one page in **SEO › Structured data**.

What the node holds:

- `headline`, `description`, `url`, `image`, `inLanguage` and the `publisher` (the site identity), like the GEO plugin's Article.
- `datePublished` from the type's published date (`options.dates.published`, else `publishedAt`).
- `dateModified` from the type's updated date (`options.dates.updated`), else the last save.
- `author`: every author of the byline, each in its own entry, as Google asks.
- `articleSection` from the [primary category](#breadcrumbs-and-the-article-section), and the [corrections](#corrections-in-the-article).
- `isAccessibleForFree` and the paywalled section, when the page says so ([Paywalled content](#paywalled-content)).

The page carries one article node. With GEO on, the preset's node replaces GEO's `Article` and takes over its authors, editors and contributors.

A `LiveBlogPosting` adds:

- `coverageStartTime` and `coverageEndTime`: the item's fields, else the document's fields of the same name.
- `liveBlogUpdate`: one `BlogPosting` per entry of the document's `liveUpdates` array (another field: the item's `updatesField`). Each entry gives `headline` (or `title`), `articleBody` (`text` or `body`, plain text or Portable Text) and `datePublished` (`time`, `datePublished`, `publishedAt` or `date`). Newest first, at most 100.

```json
{
  "@type": "LiveBlogPosting",
  "headline": "Live: Content Summit 2026",
  "coverageStartTime": "2026-12-03T08:00:00Z",
  "liveBlogUpdate": [
    {
      "@type": "BlogPosting",
      "headline": "Doors open",
      "articleBody": "The hall is full.",
      "datePublished": "2026-12-03T08:05:00Z"
    }
  ]
}
```

This is the markup only. The website shows the updates; how editors post them is up to the content model.

### Paywalled content

Google needs to know which part of a page is behind a paywall. Otherwise showing crawlers the full text can look like cloaking.

1. Give the type a boolean field `isAccessibleForFree`. Leave it empty on pages where the question does not arise.
2. On the website, wrap the paywalled part of the page in an element with a class, such as `<div class="paywall">`.
3. Set that class in **Settings › Modules & plugins › SEO › Configure › Structured data › Paywalled section class**, or as an agent:

   ```json
   {
     "name": "update_plugin_settings",
     "arguments": {
       "plugin": "seo", "section": "structured",
       "values": { "paywallSelector": ".paywall" },
       "dryRun": true, "confirm": true
     }
   }
   ```

What the article node then holds:

- `isAccessibleForFree: true` when the field is on.
- `isAccessibleForFree: false` and a `hasPart` per class when it is off:

  ```json
  {
    "isAccessibleForFree": false,
    "hasPart": { "@type": "WebPageElement", "isAccessibleForFree": false, "cssSelector": ".paywall" }
  }
  ```

- Nothing when the field is empty. The plugin never guesses.

It applies to the preset's `NewsArticle` and `LiveBlogPosting` and to the GEO plugin's `Article`.

Only class selectors count: Google reads no other kind. Several sections: separate the classes with commas (`.paywall, .members-only`). A value that is not a class selector is refused when it is saved.

### Product variants and ratings

**Variants.** A product sold in sizes or colors is a `ProductGroup`. Each variant needs its own SKU or GTIN.

The variants come from the item's **Variants** (`seoProductVariant`: name, SKU, GTIN, color, size, material, pattern, price, currency, availability, URL), else from the document's `variants` array with the same field names. Each becomes a `Product` in `hasVariant`, with its own offer.

- `productGroupID`: the item's field, else the document's.
- `variesBy`: the item's list (`color`, `size`, `material`, `pattern`, `suggestedGender`), else the properties the variants set. They are written as schema.org URLs, such as `https://schema.org/size`.
- `brand`: the item's field, else the document's `brand`.
- A variant's currency: its own, else the item's, else the document's `currency`.

```json
{
  "@type": "ProductGroup",
  "name": "Field T-shirt",
  "productGroupID": "TEE-1",
  "variesBy": ["https://schema.org/size"],
  "hasVariant": [
    {
      "@type": "Product", "name": "Field T-shirt, M", "sku": "TEE-1-M", "size": "M",
      "offers": {
        "@type": "Offer", "price": "25", "priceCurrency": "EUR",
        "availability": "https://schema.org/InStock"
      }
    }
  ]
}
```

**Ratings and reviews.** `Product` and `ProductGroup` add them when the content has them:

- `aggregateRating`: the item's `ratingValue`, `ratingCount`, `reviewCount` and `bestRating`, else the document's `aggregateRating` object or top-level fields of the same names. Only with a `ratingValue`; the plugin never computes one.
- `review`: one `Review` per entry of the document's `reviews` array: `author` (a name or `{ name }`), `rating`, `text`, `date` and `title`. At most 50.

Mark up only the ratings and reviews the page shows to readers: Google's guidelines ask for it.
