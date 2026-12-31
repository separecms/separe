// Schema types the SEO plugin adds to every project where it is enabled. 0.44 (TES-421): the texts of `seo` (meta title
// and description, focus keyphrase and synonyms, canonical, social title, description and image alt) are localized, so
// a field-level type has them per language; the flags (noindex, nofollow, sitemap, robots) stay shared. A
// document-level type (one document per language) holds one value each (the core ignores `localized` there).
// Users add the fields to their own types, the Sanity way:
//   defineField({ name: 'seo', type: 'seo', group: 'seo' })          on every type with pages
//   defineField({ name: 'seo', type: 'seoSite', group: 'seo' })      on the site settings singleton (TES-354)
// Only Sanity-style field types (string, text, url, boolean, number, image, object, array).
import { JSONLD_PRESETS } from '../studio/lib/settings.js'
import { DEFAULT_TEMPLATE, IMAGE_PREVIEWS, LOGO_MIN, OG_TYPES, SEPARATORS, SHARE_IMAGE } from '../studio/lib/site.js'
import { AVAILABILITY, EMPLOYMENT_TYPES, PROPERTY_TYPES, VARIES_BY } from '../studio/lib/meta.js'

const warn = (plugin) => [{ plugin, level: 'warning' }]
/** A `seoJsonLd` field shown only for these presets (hidden, and not validated, for the others). */
const only = (...presets) => ({ hidden: { field: 'preset', op: 'notIn', value: presets } })
const ADDRESS_PRESETS = ['LocalBusiness', 'RealEstateAgent', 'RealEstateListing', 'JobPosting']
/** The alt text of a share image, per language (empty: the media library's alt text in that language). */
const shareAlt = { name: 'alt', type: 'string', localized: true, title: 'Alt text', description: 'Describe the image for people who cannot see it. Empty: the media library\'s alt text.' }

export const seoType = {
  name: 'seo',
  type: 'object',
  palette: { description: 'Meta title and description, sharing and indexing, on their own SEO tab', keywords: 'search google meta description title keyphrase social share sitemap noindex', tab: 'SEO' },
  title: 'SEO',
  description: 'Search and social metadata. Empty fields fall back to the document (title, excerpt, main image) and the site defaults in the site settings; the placeholders show what the page gets. The texts are per language; the indexing and sitemap settings are shared.',
  fieldsets: [
    { name: 'search', title: 'Search result' },
    { name: 'keyphrase', title: 'Focus keyphrase', collapsible: true },
    { name: 'indexing', title: 'Indexing and sitemap', collapsible: true, collapsed: true },
    { name: 'social', title: 'Social sharing', collapsible: true, collapsed: true },
    { name: 'structured', title: 'Structured data (JSON-LD)', collapsible: true, collapsed: true },
  ],
  validation: [{ plugin: 'seo.score', level: 'warning' }],
  fields: [
    { name: 'metaTitle', type: 'string', localized: true, title: 'Meta title', fieldset: 'search', description: 'Shown as the search result title, exactly as written. Aim for 50–60 characters (about 580 px). Empty: the document title through the title template (on the homepage: the site name and tagline).', validation: warn('seo.metaTitle') },
    { name: 'metaDescription', type: 'text', localized: true, title: 'Meta description', fieldset: 'search', rows: 3, description: 'The snippet under the title. Aim for 120–156 characters. Empty: the excerpt or the first paragraph (on the homepage: the site description).', validation: warn('seo.metaDescription') },
    { name: 'focusKeyphrase', type: 'string', localized: true, title: 'Focus keyphrase', fieldset: 'keyphrase', description: 'The search phrase this page should rank for. The SEO panel checks where it appears.' },
    { name: 'synonyms', type: 'array', localized: true, title: 'Synonyms', fieldset: 'keyphrase', of: [{ type: 'string' }], options: { layout: 'tags' }, description: 'Other phrasings that count as the keyphrase.' },
    { name: 'canonical', type: 'url', localized: true, title: 'Canonical URL', fieldset: 'indexing', description: 'Only when this page duplicates another one: the absolute URL of the original, per language. The page then leaves the sitemap.', validation: warn('seo.canonical') },
    { name: 'noIndex', type: 'boolean', title: 'Hide from search engines (noindex)', fieldset: 'indexing', description: 'Adds robots noindex and removes the page from the sitemap.' },
    { name: 'noFollow', type: 'boolean', title: 'Do not follow links (nofollow)', fieldset: 'indexing' },
    { name: 'excludeFromSitemap', type: 'boolean', title: 'Leave out of the sitemap', fieldset: 'indexing', description: 'The page stays indexable but is not listed in sitemap.xml.' },
    {
      name: 'robots', type: 'object', title: 'Advanced robots', fieldset: 'indexing',
      fields: [
        { name: 'noArchive', type: 'boolean', title: 'noarchive (no cached copy)' },
        { name: 'noImageIndex', type: 'boolean', title: 'noimageindex (images not indexed, not in the image sitemap)' },
        { name: 'maxSnippet', type: 'number', title: 'max-snippet (characters, -1 no limit)', validation: { min: -1, integer: true } },
        { name: 'maxImagePreview', type: 'string', title: 'max-image-preview', options: { list: ['none', 'standard', 'large'] } },
      ],
    },
    { name: 'ogTitle', type: 'string', localized: true, title: 'Social title', fieldset: 'social', description: 'Empty: the meta title.' },
    { name: 'ogDescription', type: 'text', localized: true, title: 'Social description', fieldset: 'social', rows: 2, description: 'Empty: the meta description.' },
    { name: 'ogImage', type: 'image', title: 'Social image', fieldset: 'social', description: '1200 × 630 px for Facebook, LinkedIn and X. Empty: the main image, then the share image in the site settings.', fields: [shareAlt] },
    { name: 'twitterCard', type: 'string', title: 'X card', fieldset: 'social', options: { list: [{ value: 'summary_large_image', title: 'Large image' }, { value: 'summary', title: 'Summary' }] } },
    { name: 'twitterImage', type: 'image', title: 'X image', fieldset: 'social', description: 'Empty: the social image.', fields: [shareAlt] },
    { name: 'jsonLd', type: 'array', title: 'Structured data', fieldset: 'structured', of: [{ type: 'seoJsonLd' }], description: 'schema.org markup. Most values come from the document; the preset says which type to emit.' },
  ],
}

/**
 * TES-558: one variant of a ProductGroup preset, typed in the SEO fields (a shop's variants usually come from the
 * document's own variants field). An inline object of the `variants` array, not a type of its own.
 */
const seoProductVariant = {
  name: 'seoProductVariant',
  type: 'object',
  title: 'Product variant',
  preview: { select: { title: 'name', subtitle: 'sku' } },
  fields: [
    { name: 'name', type: 'string', title: 'Name', description: 'e.g. Organic cotton T-shirt, navy, M' },
    { name: 'sku', type: 'string', title: 'SKU', description: 'Unique per variant (or set the GTIN).' },
    { name: 'gtin', type: 'string', title: 'GTIN', description: 'The barcode number (8, 12, 13 or 14 digits).' },
    { name: 'color', type: 'string', title: 'Color' },
    { name: 'size', type: 'string', title: 'Size' },
    { name: 'material', type: 'string', title: 'Material' },
    { name: 'pattern', type: 'string', title: 'Pattern' },
    { name: 'price', type: 'number', title: 'Price' },
    { name: 'priceCurrency', type: 'string', title: 'Currency, e.g. EUR', description: 'Empty: the group\'s currency.' },
    { name: 'availability', type: 'string', title: 'Availability', options: { list: AVAILABILITY } },
    { name: 'url', type: 'url', title: 'URL', description: 'The page that preselects this variant, if the website has one.' },
  ],
}

export const seoJsonLdType = {
  name: 'seoJsonLd',
  type: 'object',
  palette: false,
  title: 'Structured data',
  preview: { select: { title: 'preset', subtitle: 'name' } },
  fields: [
    { name: 'preset', type: 'string', title: 'Type', description: 'The schema.org type to emit; the fields below change with it. JobPosting, RealEstateListing, RealEstateAgent, NewsArticle, LiveBlogPosting and ProductGroup read the document\'s own fields (see the SEO guide). NewsArticle and LiveBlogPosting replace the generated Article on this page. Article, FAQ and how-to markup come from AI visibility (geoFaq, geoHowTo, geoEntity); WebSite and Organization come with the homepage from the site settings.', options: { list: JSONLD_PRESETS }, initialValue: 'WebPage', validation: { required: true } },
    { name: 'name', type: 'string', title: 'Name', description: 'Empty: the document title.' },
    { name: 'description', type: 'text', title: 'Description', rows: 2, description: 'Empty: the meta description.' },
    { name: 'sku', type: 'string', title: 'SKU (Product)', ...only('Product') },
    { name: 'brand', type: 'string', title: 'Brand (Product, ProductGroup)', description: 'ProductGroup: empty: the document\'s brand.', ...only('Product', 'ProductGroup') },
    { name: 'price', type: 'number', title: 'Price (Product, RealEstateListing)', description: 'RealEstateListing: empty: the document\'s price (none while its priceOnRequest is on).', ...only('Product', 'RealEstateListing') },
    { name: 'priceCurrency', type: 'string', title: 'Currency (Product, ProductGroup, RealEstateListing, JobPosting salary), e.g. EUR', description: 'Empty: the document\'s currency (salaryCurrency for a job). ProductGroup: the currency of variants without their own.', ...only('Product', 'ProductGroup', 'RealEstateListing', 'JobPosting') },
    { name: 'productGroupID', type: 'string', title: 'Product group ID (ProductGroup)', description: 'The parent SKU that groups the variants. Required by Google. Empty: the document\'s productGroupID.', ...only('ProductGroup') },
    { name: 'variesBy', type: 'array', title: 'Variants differ in (ProductGroup)', of: [{ type: 'string' }], options: { list: VARIES_BY }, description: 'Empty: every property a variant sets (color, size, material, pattern, suggestedGender).', ...only('ProductGroup') },
    { name: 'variants', type: 'array', title: 'Variants (ProductGroup)', of: [seoProductVariant], description: 'Empty: the document\'s variants field. Each variant needs its own SKU or GTIN.', ...only('ProductGroup') },
    { name: 'ratingValue', type: 'number', title: 'Average rating (Product, ProductGroup)', description: 'From your reviews provider, e.g. 4.6. Empty: the document\'s aggregateRating. Google needs a rating count or a review count with it.', ...only('Product', 'ProductGroup') },
    { name: 'ratingCount', type: 'number', title: 'Number of ratings (Product, ProductGroup)', validation: { min: 0, integer: true }, ...only('Product', 'ProductGroup') },
    { name: 'reviewCount', type: 'number', title: 'Number of reviews (Product, ProductGroup)', validation: { min: 0, integer: true }, ...only('Product', 'ProductGroup') },
    { name: 'bestRating', type: 'number', title: 'Best possible rating (Product, ProductGroup)', description: 'Empty: 5 (Google\'s default scale is 1 to 5).', ...only('Product', 'ProductGroup') },
    { name: 'coverageStartTime', type: 'string', title: 'Coverage starts (LiveBlogPosting), ISO date and time', description: 'When the live coverage begins. Empty: the document\'s coverageStartTime.', ...only('LiveBlogPosting') },
    { name: 'coverageEndTime', type: 'string', title: 'Coverage ends (LiveBlogPosting), ISO date and time', description: 'When the live coverage ends. Empty: the document\'s coverageEndTime; leave empty while it runs.', ...only('LiveBlogPosting') },
    { name: 'updatesField', type: 'string', title: 'Updates field (LiveBlogPosting)', description: 'The document\'s array of live updates (each with headline, text and time). Empty: liveUpdates.', ...only('LiveBlogPosting') },
    { name: 'availability', type: 'string', title: 'Availability (Product, RealEstateListing)', description: 'RealEstateListing: empty: from the document\'s status (available, reserved, under offer, sold, let).', options: { list: AVAILABILITY }, ...only('Product', 'RealEstateListing') },
    { name: 'startDate', type: 'string', title: 'Start (Event), ISO date and time', ...only('Event') },
    { name: 'endDate', type: 'string', title: 'End (Event)', ...only('Event') },
    { name: 'location', type: 'string', title: 'Location (Event)', ...only('Event') },
    { name: 'url', type: 'url', title: 'Website (LocalBusiness, RealEstateAgent)', description: 'Empty: the site URL (RealEstateAgent: the page URL).', ...only('LocalBusiness', 'RealEstateAgent') },
    { name: 'telephone', type: 'string', title: 'Telephone (LocalBusiness, RealEstateAgent)', description: 'RealEstateAgent: empty: the document\'s telephone or phone.', ...only('LocalBusiness', 'RealEstateAgent') },
    { name: 'email', type: 'string', title: 'Email (RealEstateAgent)', description: 'Empty: the document\'s email.', ...only('RealEstateAgent') },
    { name: 'address', type: 'string', title: 'Street address (LocalBusiness, RealEstateAgent, RealEstateListing, JobPosting)', description: 'Empty: the document\'s address (a text, or an object with street, city, postalCode and country).', ...only(...ADDRESS_PRESETS) },
    { name: 'locality', type: 'string', title: 'City (LocalBusiness, RealEstateAgent, RealEstateListing, JobPosting)', description: 'Empty: the document\'s city or locality.', ...only(...ADDRESS_PRESETS) },
    { name: 'postalCode', type: 'string', title: 'Postal code (LocalBusiness, RealEstateAgent, RealEstateListing, JobPosting)', ...only(...ADDRESS_PRESETS) },
    { name: 'country', type: 'string', title: 'Country (LocalBusiness, RealEstateAgent, RealEstateListing, JobPosting), e.g. SK', description: 'A two-letter ISO code. For a remote job: the country applicants must live in. Empty: the document\'s country.', ...only(...ADDRESS_PRESETS) },
    { name: 'areaServed', type: 'string', title: 'Area served (RealEstateAgent)', description: 'A city or region, e.g. Bratislava.', ...only('RealEstateAgent') },
    { name: 'priceRange', type: 'string', title: 'Price range (RealEstateAgent), e.g. €€', ...only('RealEstateAgent') },
    { name: 'datePosted', type: 'string', title: 'Date posted (JobPosting, RealEstateListing), ISO date', description: 'Empty: the document\'s datePosted, else publishedAt.', ...only('JobPosting', 'RealEstateListing') },
    { name: 'validThrough', type: 'string', title: 'Valid through (JobPosting), ISO date', description: 'The last day to apply. Empty: the document\'s validThrough. The SEO audit reports expired postings.', ...only('JobPosting') },
    { name: 'employmentType', type: 'array', title: 'Employment type (JobPosting)', of: [{ type: 'string' }], options: { list: EMPLOYMENT_TYPES }, description: 'Empty: the document\'s employmentType.', ...only('JobPosting') },
    { name: 'organization', type: 'string', title: 'Hiring organization (JobPosting)', description: 'Empty: the document\'s hiringOrganization, else the site identity (name and logo) from the site settings.', ...only('JobPosting') },
    { name: 'remote', type: 'boolean', title: 'Fully remote (JobPosting)', description: 'Emits jobLocationType TELECOMMUTE instead of the job location; set the country applicants must live in. Empty: the document\'s remote.', ...only('JobPosting') },
    { name: 'salaryMin', type: 'number', title: 'Salary from (JobPosting)', description: 'Empty: the document\'s salaryMin.', ...only('JobPosting') },
    { name: 'salaryMax', type: 'number', title: 'Salary up to (JobPosting)', description: 'Empty: the document\'s salaryMax.', ...only('JobPosting') },
    { name: 'salaryUnit', type: 'string', title: 'Salary per (JobPosting)', options: { list: ['HOUR', 'DAY', 'WEEK', 'MONTH', 'YEAR'] }, description: 'Empty: the document\'s salaryUnit.', ...only('JobPosting') },
    { name: 'directApply', type: 'boolean', title: 'Apply on this page (JobPosting)', description: 'On when people apply on your site, not on another job board.', ...only('JobPosting') },
    { name: 'identifier', type: 'string', title: 'Reference (JobPosting, RealEstateListing)', description: 'Your own id of the posting or listing. Empty: the document\'s externalId or reference.', ...only('JobPosting', 'RealEstateListing') },
    { name: 'offerType', type: 'string', title: 'Offer (RealEstateListing)', options: { list: [{ value: 'sale', title: 'For sale' }, { value: 'rent', title: 'For rent' }] }, description: 'Empty: the document\'s offer.', ...only('RealEstateListing') },
    { name: 'propertyType', type: 'string', title: 'Property type (RealEstateListing)', options: { list: PROPERTY_TYPES }, description: 'The schema.org type of the property. Empty: from the document\'s propertyType (apartment, house, land, commercial).', ...only('RealEstateListing') },
    { name: 'floorSize', type: 'number', title: 'Floor area in m² (RealEstateListing)', description: 'Empty: the document\'s areaM2.', ...only('RealEstateListing') },
    { name: 'numberOfRooms', type: 'number', title: 'Rooms (RealEstateListing)', description: 'Empty: the document\'s rooms.', ...only('RealEstateListing') },
    { name: 'numberOfBedrooms', type: 'number', title: 'Bedrooms (RealEstateListing)', description: 'Empty: the document\'s bedrooms.', ...only('RealEstateListing') },
    { name: 'numberOfBathrooms', type: 'number', title: 'Bathrooms (RealEstateListing)', description: 'Empty: the document\'s bathrooms.', ...only('RealEstateListing') },
    { name: 'json', type: 'text', title: 'JSON-LD (Custom)', rows: 8, description: 'A schema.org object or array, for the Custom preset.', validation: warn('seo.jsonLd'), ...only('Custom') },
  ],
}


/** Per-type defaults in `seoSite.types[]`: titles of a type's pages and archive, its share image and indexing. */
export const seoSiteTypeType = {
  name: 'seoSiteType',
  type: 'object',
  palette: false,
  title: 'Content type defaults',
  preview: { select: { title: 'type', subtitle: 'titleTemplate' } },
  fields: [
    { name: 'type', type: 'string', title: 'Document type', description: 'The type name, e.g. post. Only types with a permalink have pages.', validation: { required: true } },
    { name: 'titleTemplate', type: 'string', title: 'Title template', description: 'For this type\'s pages, e.g. "{title} {sep} Blog {sep} {siteName}". Empty: the site template.', validation: [{ plugin: 'seo.titleTemplate', level: 'error' }] },
    { name: 'archiveTitle', type: 'string', localized: true, title: 'Archive title', description: 'The list page (e.g. /blog) through the site template. Empty: the type\'s title.' },
    { name: 'archiveDescription', type: 'text', localized: true, rows: 2, title: 'Archive description' },
    { name: 'image', type: 'image', title: 'Share image', description: `Pages of this type without their own image. ${SHARE_IMAGE.width} × ${SHARE_IMAGE.height} px.`, validation: [{ plugin: 'seo.shareImage', level: 'warning' }] },
    { name: 'ogType', type: 'string', title: 'Open Graph type', description: 'Empty: article for post, article, news and blog types, else website.', options: { list: OG_TYPES } },
    { name: 'noIndex', type: 'boolean', title: 'Hide this type\'s pages from search engines (noindex)', description: 'For tag or thank-you pages. They leave the sitemap and llms.txt too, whatever a page\'s own setting says.' },
    { name: 'noIndexArchive', type: 'boolean', title: 'Hide the archive from search engines (noindex)' },
  ],
}

/**
 * Metadata of an app route in `seoSite.pages[]` (TES-359): pages the app renders itself, with no document behind them
 * (`/contact`, `/search`). `route` is a `pathnames` key or a path; the resolver uses the entry for route kind `app`
 * (and for a path the route index does not know) before the route name through the title template.
 */
export const seoSitePageType = {
  name: 'seoSitePage',
  type: 'object',
  palette: false,
  title: 'App route',
  preview: { select: { title: 'route', subtitle: 'title' } },
  fields: [
    { name: 'route', type: 'string', title: 'Route', description: 'An app route from Settings › Languages & URLs › App routes (pathnames), e.g. /contact, or a path the app serves, e.g. /search. Without the language prefix.', validation: [{ required: true }, { plugin: 'seo.pageRoute', level: 'error' }] },
    { name: 'title', type: 'string', localized: true, title: 'Meta title', description: 'Shown as the search result title, exactly as written. Empty: the route name through the title template ("Contact – Acme").' },
    { name: 'description', type: 'text', localized: true, rows: 2, title: 'Meta description', description: 'Aim for 120–156 characters. Empty: the site description.' },
    { name: 'image', type: 'image', title: 'Share image', description: `${SHARE_IMAGE.width} × ${SHARE_IMAGE.height} px. Empty: the site share image.`, validation: [{ plugin: 'seo.shareImage', level: 'warning' }] },
    { name: 'noIndex', type: 'boolean', title: 'Hide from search engines (noindex)', description: 'Adds robots noindex and removes the page from the sitemap (a thank-you or search results page).' },
  ],
}

/**
 * Site-wide SEO defaults (TES-354). Not a plugin document: the project adds it to its own site settings singleton
 * (one per site with `singleton: "perSite"`), so it is localized, versioned and editable by editors:
 *   defineField({ name: 'seo', type: 'seoSite', group: 'seo' })
 */
export const seoSiteType = {
  name: 'seoSite',
  type: 'object',
  palette: { description: 'The website\'s title template, share image and organization, for the site settings', keywords: 'search google site settings defaults brand', tab: 'SEO', singleton: true },
  title: 'SEO site defaults',
  description: 'Defaults for every page of the site: brand, title template, homepage description, share image. A page\'s own SEO fields win; the homepage title is the front page\'s meta title, else the site name and tagline.',
  fieldsets: [
    { name: 'identity', title: 'Site identity' },
    { name: 'search', title: 'Search defaults' },
    { name: 'social', title: 'Social sharing', collapsible: true },
    { name: 'organization', title: 'Organization details', collapsible: true, collapsed: true },
    { name: 'types', title: 'Content types', collapsible: true, collapsed: true },
    { name: 'pages', title: 'App routes', collapsible: true, collapsed: true },
  ],
  fields: [
    { name: 'siteName', type: 'string', localized: true, title: 'Site name', fieldset: 'identity', description: 'The brand Google shows next to results, in titles and in the WebSite and Organization markup. Empty: the settings document\'s own site name.' },
    { name: 'alternateName', type: 'string', localized: true, title: 'Alternate name', fieldset: 'identity', description: 'An abbreviation or other name people use (WebSite alternateName).' },
    { name: 'tagline', type: 'string', localized: true, title: 'Tagline', fieldset: 'identity', description: 'The homepage title is "site name – tagline" unless the front page has its own meta title. Empty: the settings document\'s own tagline.' },
    { name: 'kind', type: 'string', title: 'The site represents', fieldset: 'identity', options: { list: [{ value: 'organization', title: 'An organization' }, { value: 'person', title: 'A person' }], layout: 'radio' }, initialValue: 'organization' },
    { name: 'logo', type: 'image', title: 'Logo', fieldset: 'identity', description: `Square, at least ${LOGO_MIN} × ${LOGO_MIN} px, readable on white (Organization logo). For a person: a photo.`, validation: [{ plugin: 'seo.logo', level: 'warning' }] },
    { name: 'sameAs', type: 'array', title: 'Profiles', fieldset: 'identity', description: 'Social and other profiles of the organization or person (LinkedIn, Wikipedia, GitHub…).', of: [{ type: 'url' }] },
    { name: 'titleTemplate', type: 'string', title: 'Title template', fieldset: 'search', description: `Builds the titles nobody wrote by hand: {title}, {sep}, {siteName}, {tagline}. Empty: "${DEFAULT_TEMPLATE}". A page's meta title is used as is.`, options: { placeholder: DEFAULT_TEMPLATE }, validation: [{ plugin: 'seo.titleTemplate', level: 'error' }] },
    { name: 'separator', type: 'string', title: 'Separator', fieldset: 'search', options: { list: SEPARATORS, layout: 'radio' }, initialValue: SEPARATORS[0] },
    { name: 'description', type: 'text', localized: true, rows: 3, title: 'Description', fieldset: 'search', description: 'What the site offers, in 120–156 characters. The homepage\'s meta description (unless the front page has one) and the social description of pages without one; ordinary pages never repeat it.' },
    {
      name: 'robots', type: 'object', title: 'Robots defaults', fieldset: 'search',
      fields: [
        { name: 'maxImagePreview', type: 'string', title: 'max-image-preview', description: 'large (the default) lets Google show big images in Discover.', options: { list: IMAGE_PREVIEWS } },
        { name: 'maxSnippet', type: 'number', title: 'max-snippet (characters, -1 no limit)', validation: { min: -1, integer: true } },
      ],
    },
    { name: 'image', type: 'image', title: 'Share image', fieldset: 'social', description: `${SHARE_IMAGE.width} × ${SHARE_IMAGE.height} px for pages without their own image (Facebook, LinkedIn, X).`, validation: [{ plugin: 'seo.shareImage', level: 'warning' }] },
    { name: 'xHandle', type: 'string', title: 'X handle', fieldset: 'social', description: 'e.g. @acme (twitter:site).', validation: [{ plugin: 'seo.xHandle', level: 'warning' }] },
    { name: 'legalName', type: 'string', title: 'Legal name', fieldset: 'organization' },
    { name: 'email', type: 'string', title: 'Email', fieldset: 'organization' },
    { name: 'telephone', type: 'string', title: 'Telephone', fieldset: 'organization' },
    {
      name: 'founder', type: 'object', title: 'Founder', fieldset: 'organization', description: 'The person who founded the organization (Organization founder). Not used when the site represents a person.',
      fields: [
        { name: 'name', type: 'string', title: 'Name' },
        { name: 'url', type: 'url', title: 'URL', description: 'A page about the founder, e.g. their profile or about page.' },
      ],
    },
    { name: 'types', type: 'array', title: 'Content type defaults', fieldset: 'types', description: 'Title template, archive title and share image per document type.', of: [{ type: 'seoSiteType' }] },
    { name: 'pages', type: 'array', title: 'App routes', fieldset: 'pages', description: 'Title, description, share image and indexing of pages the app renders without a document (/contact, /search). The first entry for a route wins.', of: [{ type: 'seoSitePage' }] },
  ],
}

export const schemaTypes = [seoType, seoJsonLdType, seoSiteType, seoSiteTypeType, seoSitePageType]
