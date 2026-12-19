// GROQ-lite queries. URLs are never built by hand: separe::url(id, $lang, $site) returns a document's URL path in a
// language (from the CMS's permalink settings), so translated slugs and the /de prefix just work.
// Document queries get $id (from the route resolver), $lang (the page language), $contentLang (the language of the
// content, which differs on fallback pages) and $site. separe::locale(field, $lang) reads a field-level translation and
// follows the language fallbacks; separe::imageAlt(image, $lang) is an image's alt text (the field's own, else the
// media library's in that language).
// defineQuery() marks a query for `npm run typegen`, which writes its result type to lib/separe.types.ts, so
// fetchContent({ query: SETTINGS }) is typed. Fragments are plain string constants interpolated with ${...}.
import { defineQuery } from 'separe'

// ---------------------------------------------------------------- the site (layout)
// One siteSettings document per site (a singleton per site): name, tagline, logo, social links. The header and footer
// menus come from the Menus plugin (lib/menus.ts).
export const SETTINGS = defineQuery(`*[_type == "siteSettings" && $site in _sites][0]{
  "siteName": separe::locale(siteName, $lang),
  "tagline": separe::locale(tagline, $lang),
  logo, contactEmail,
  "social": social[]{ _key, network, url }
}`)

// An image with what the renderers need: crop and hotspot (in `...`), alt text, size and the blur placeholder.
const IMAGE = `{..., "alt": separe::imageAlt(@, $lang), "lqip": asset->metadata.lqip, "dimensions": asset->metadata.dimensions}`

// ---------------------------------------------------------------- pages (page builder, page tree)
// separe::visible() drops hidden sections and those outside their schedule window (the home page's "Holiday offer"
// shows in December only). One projection serves every section type (separe.sections.ts): a key a type does not have
// is null, and typegen gives each `_type` its own shape. Lists share `items` (features, stats, steps, quotes, FAQ).
const LINK = `{ "label": separe::locale(label, $lang), href }`
const SECTIONS = `separe::visible(sections)[]{
    _type, _key, variant, display, reverse,
    "eyebrow": separe::locale(eyebrow, $lang), "heading": separe::locale(heading, $lang), "subheading": separe::locale(subheading, $lang), "intro": separe::locale(intro, $lang), "text": separe::locale(text, $lang), "points": separe::locale(points, $lang), "hours": separe::locale(hours, $lang), "note": separe::locale(note, $lang),
    // The media-and-text image's points (a lookbook): each with its label and a link, from the point's own URL or the
    // URL of the page or post it references. The position is relative to the whole image; imagePoints() places it.
    "image": image{..., "alt": separe::imageAlt(@, $lang), "lqip": asset->metadata.lqip, "dimensions": asset->metadata.dimensions,
      "points": points[]{ _key, x, y, "label": coalesce(separe::locale(label, $lang), separe::locale(ref->title, $lang)), "href": coalesce(href, separe::url(ref, $lang, $site)) } },
    "cta": cta${LINK}, "primary": primary${LINK}, "secondary": secondary${LINK},
    "items": items[]{ _key, "title": separe::locale(title, $lang), "text": separe::locale(text, $lang), icon, value, "label": separe::locale(label, $lang), "question": separe::locale(question, $lang), "answer": separe::locale(answer, $lang), name, "role": separe::locale(role, $lang), "avatar": avatar${IMAGE} },
    "plans": plans[]{ _key, "name": separe::locale(name, $lang), price, "unit": separe::locale(unit, $lang), "text": separe::locale(text, $lang), "features": separe::locale(features, $lang), featured, "cta": cta${LINK} },
    "logos": logos[]{ _key, name, url, "image": image${IMAGE} },
    "people": people[]->{ _id, name, role, "avatar": avatar${IMAGE}, "bio": separe::locale(bio, $lang), "country": country->{ "title": separe::locale(title, $lang), flag } },
    "content": separe::locale(content, $lang),
    "images": images[]${IMAGE},
    "download": download.asset->{ _id, url, originalFilename, size },
    // The video section's upload; the hero's and media-and-text's clip (a video field) and the audio section's episode.
    "video": file.asset->{ url, mimeType }, url, caption, clip, episode, address, venue,
    // The embed section (the built-in embed type): its URL is url above.
    provider, "embedTitle": title,
    // The Blocks kit pricing table, a plugin's section type (examples/plugins/blocks-kit): the plugin's component reads
    // its own fields, so it gets them as stored (plain strings, no languages).
    _type == "kitPricingTable" => { currency, plans }
  }`

// A page of the tree: its ancestors (breadcrumbs: About › Careers) and its children (a parent page lists them).
export const PAGE = defineQuery(`*[_id == $id && _type == "page"][0]{
  _id, "title": separe::locale(title, $lang),
  "featuredImage": featuredImage${IMAGE},
  "breadcrumbs": separe::ancestors(_id){ _id, "title": separe::locale(title, $lang), "href": separe::url(_id, $lang, $site) },
  "children": *[_type == "page" && parent._ref == ^._id && $site in _sites] | order(order asc){ _id, "title": separe::locale(title, $lang), "href": separe::url(_id, $lang, $site) },
  "sections": ${SECTIONS},
  // A product page (Field notebook): its variants and rating are kept once, in the ProductGroup item of the SEO plugin's
  // structured data (SEO › Structured data). The page shows the same values that search engines read.
  "product": seo.jsonLd[preset == "ProductGroup"][0]{ priceCurrency, ratingValue, ratingCount, bestRating,
    variants[]{ _key, name, sku, size, color, price, availability } }
}`)

// The footer: the top-level pages of the site, for the pages the menu leaves out (Field notebook, Legal).
export const TOP_PAGES = defineQuery(`*[_type == "page" && $site in _sites && !defined(parent)] | order(order asc){
  _id, "title": separe::locale(title, $lang), "href": separe::url(_id, $lang, $site)
}`)

// ---------------------------------------------------------------- rich text: mentions and links to documents
// A mention (`@` in the Studio) and a link to a document store the document id, never a title or a URL. The query
// reads both: the title follows renames, the URL follows the routing settings, and a document this reader may not see
// resolves to null (components/Body.tsx then shows the plain text, or nothing for a mention). Guide pages have no
// permalink in the CMS (app/[site]/[lang]/guide gives them URLs), so they come with their slug.
const RICH_TEXT = `markDefs[]{..., _type == "link" && kind == "internal" => {
      "href": separe::url(reference._ref, $lang, $site), "guideSlug": select(reference->_type == "guide" => reference->slug.current) }},
    children[]{..., _type == "mention" => {
      "title": coalesce(separe::locale(@->title, $lang), @->name), "href": separe::url(_ref, $lang, $site), "guideSlug": select(@->_type == "guide" => @->slug.current) }}`
// The same for the guide's own query, which has no $site: guide pages link and mention each other.
const GUIDE_RICH_TEXT = `markDefs[]{..., _type == "link" && kind == "internal" => {
      "href": separe::url(reference._ref, $lang), "guideSlug": select(reference->_type == "guide" => reference->slug.current) }},
    children[]{..., _type == "mention" => {
      "title": coalesce(separe::locale(@->title, $lang), @->name), "href": separe::url(_ref, $lang), "guideSlug": select(@->_type == "guide" => @->slug.current) }}`

// ---------------------------------------------------------------- posts (document-level translations)
// A subtopic takes its top-level topic's colour (only the four top-level topics have one in the demo).
const TOPIC_PILLS = `"topics": topics[]->{ _id, "title": separe::locale(title, $lang), "href": separe::url(_id, $lang, $site), "color": coalesce(color, parent->color, parent->parent->color) }`
// A category links to its page (/categories/{slug}), like a topic. A subcategory takes its parent's colour.
const CATEGORY = `{ _id, "title": separe::locale(title, $lang), "color": coalesce(color, parent->color), "href": separe::url(_id, $lang, $site) }`

// $id is the translation in the page language, or the source when the post is not translated (a fallback page).
export const POST = defineQuery(`*[_id == $id && _type == "post"][0]{
  _id, _lang, title, excerpt, publishedAt, updatedAt, tags,
  // AI provenance (an AI agent wrote or changed the post): separe/ai-disclosure turns it into the line under the post.
  _ai,
  "mainImage": mainImage{..., "alt": separe::imageAlt(@, $contentLang), "lqip": asset->metadata.lqip},
  "body": body[]{...,
    _type == "block" => { ${RICH_TEXT} },
    _type == "inlineImage" => { "alt": separe::imageAlt(@, $contentLang), "dimensions": asset->metadata.dimensions },
    _type == "gallery" => { "images": images[]{..., "alt": separe::imageAlt(@, $contentLang)} },
    // An attachment: the file's URL, name, kind and size for its download link.
    _type == "file" => { "asset": asset->{ _id, url, originalFilename, mimeType, size } }
  },
  // The audio field (a post read aloud): resolveAudio() builds the file's URL from the asset reference.
  audio,
  // A members-only story (false: the post wraps its paywalled part in .paywall) and a live blog's updates, newest first.
  isAccessibleForFree,
  "liveUpdates": liveUpdates[]{ _key, time, headline, text } | order(time desc),
  // The corrections and updates log (options.corrections), newest first: listed under the article.
  "corrections": corrections[]{ _key, date, kind, text } | order(date desc),
  // The byline: authors first (the first is the lead author), then photos and editing credits, each with a role.
  "byline": author[]{ role, "person": person->{ _id, name, role, avatar, "bio": separe::locale(bio, $lang), "country": country->{ "title": separe::locale(title, $lang), flag }, "href": separe::url(_id, $lang, $site) } },
  "category": primaryCategory->${CATEGORY},
  "categories": categories[]->${CATEGORY},
  ${TOPIC_PILLS},
  "related": *[_type == "post" && $site in _sites && _lang == ^._lang && _id != ^._id && count(categories[@._ref in ^.^.categories[]._ref]) > 0] | order(publishedAt desc)[0...3]{ _id, title, "href": separe::url(_id, $lang, $site) }
}`)

// The archive (/blog, /de/blog), one page at a time: one entry per post on this site, in $lang when translated, else
// in its source language. $start and $end slice the list (end exclusive).
const ARCHIVE = `*[_type == "post" && $site in _sites && !defined(_translationOf)]`
// A post as a card (components/views/BlogArchive.tsx PostCard), in the archive and on a category page.
const POST_CARD = `{
    _id, _lang, title, publishedAt, excerpt, "href": separe::url(_id, $lang, $site),
    "mainImage": mainImage{..., "alt": separe::imageAlt(@, ^._lang), "lqip": asset->metadata.lqip},
    "authors": author[role == "author"].person->name, "category": primaryCategory->${CATEGORY}, ${TOPIC_PILLS},
    // Media tags on the cards: an audio version, a video or a gallery in the body.
    "listen": defined(audio), "video": count(body[_type == "video"]) > 0, "photos": count(body[_type == "gallery"]) > 0
  }`
export const POSTS = defineQuery(`{
  "total": count(${ARCHIVE}),
  "posts": (${ARCHIVE} | order(publishedAt desc))[$start...$end]{ "doc": separe::translation(_id, $lang) }.doc${POST_CARD}
}`)

// ---------------------------------------------------------------- categories (a two-level taxonomy)
// Categories have their own permalink (/categories/{slug}), subcategories too (/categories/writing). The page shows the
// description and the posts of this site in the category or any category below it (separe::descendants; any of a
// post's categories, not only the primary one), as the archive's cards. A parent lists its subcategories, a subcategory
// its breadcrumbs. The SEO plugin gives the page its title, description, canonical and hreflang from the SEO tab.
const POSTS_IN_CATEGORY = `*[_type == "post" && $site in _sites && !defined(_translationOf) && count(categories[@._ref in separe::descendants(^.^._id)]) > 0]`

export const CATEGORY_PAGE = defineQuery(`*[_id == $id && _type == "category"][0]{
  _id, "title": separe::locale(title, $lang), "description": separe::locale(description, $lang), "color": coalesce(color, parent->color),
  "breadcrumbs": separe::ancestors(_id){ _id, "title": separe::locale(title, $lang), "href": separe::url(_id, $lang, $site) },
  "children": (*[_type == "category" && parent._ref == ^._id && !defined(mergedInto)] | order(order asc)){
    _id, "title": separe::locale(title, $lang), "href": separe::url(_id, $lang, $site), "count": count(${POSTS_IN_CATEGORY})
  },
  "posts": (${POSTS_IN_CATEGORY} | order(publishedAt desc)){ "doc": separe::translation(_id, $lang) }.doc${POST_CARD}
}`)

// ---------------------------------------------------------------- topics (a hierarchical taxonomy)
// Topics have their own permalink (/topics/{slug}). separe::descendants(id) is the term plus all its child terms, so a
// topic page lists posts tagged with the topic or anything below it.
const POSTS_IN_TOPIC = `*[_type == "post" && $site in _sites && !defined(_translationOf) && count(topics[@._ref in separe::descendants(^.^._id)]) > 0]`

export const TOPIC = defineQuery(`*[_id == $id && _type == "topic"][0]{
  _id, "title": separe::locale(title, $lang), "description": separe::locale(description, $lang), color,
  "breadcrumbs": separe::ancestors(_id){ _id, "title": separe::locale(title, $lang), "href": separe::url(_id, $lang, $site) },
  "children": (*[_type == "topic" && parent._ref == ^._id && !defined(mergedInto)] | order(order asc)){
    _id, "title": separe::locale(title, $lang), "href": separe::url(_id, $lang, $site), "count": count(${POSTS_IN_TOPIC})
  },
  "posts": (${POSTS_IN_TOPIC} | order(publishedAt desc)){ "doc": separe::translation(_id, $lang) }.doc{
    _id, _lang, title, publishedAt, excerpt, "href": separe::url(_id, $lang, $site), ${TOPIC_PILLS}
  }
}`)

export const TOPICS = defineQuery(`*[_type == "topic" && !defined(mergedInto)] | order(order asc){
  _id, "title": separe::locale(title, $lang), "href": separe::url(_id, $lang, $site), "parent": parent._ref, color,
  "count": count(${POSTS_IN_TOPIC})
}`)

// ---------------------------------------------------------------- authors (author pages and user profiles)
// An author document links to its person with a `user` field (profile). `->` on it returns the person's public profile
// (the profiles module): what they made public in the Studio, never an email. It is null for guest authors and for
// people whose profile is not public, so the page falls back to the author document.
// A post is the author's when the byline credits them as an author (co-authored posts included; a photos or editing
// credit is not). references() narrows the posts with the reverse-reference index first.
const POSTS_BY_AUTHOR = `*[_type == "post" && $site in _sites && !defined(_translationOf) && references(^._id) && ^._id in author[role == "author"].person._ref]`

export const AUTHOR = defineQuery(`*[_id == $id && _type == "author"][0]{
  _id, name, role, avatar, "bio": separe::locale(bio, $lang),
  "country": country->{ "title": separe::locale(title, $lang), flag },
  "profile": profile->{ name, title, bio, pronouns, avatar, links, "tagline": separe::locale(fields.tagline, $lang), "expertise": fields.expertise },
  "posts": (${POSTS_BY_AUTHOR} | order(publishedAt desc)){ "doc": separe::translation(_id, $lang) }.doc{
    _id, _lang, title, publishedAt, excerpt, "href": separe::url(_id, $lang, $site), ${TOPIC_PILLS},
    // The other authors of a co-authored post ("with Lena Brandt").
    "authors": author[role == "author"].person->{ _id, name }
  }
}`)

export const AUTHORS = defineQuery(`*[_type == "author"] | order(name asc){
  _id, name, role, avatar, "href": separe::url(_id, $lang, $site),
  "profile": profile->{ avatar, "tagline": separe::locale(fields.tagline, $lang) },
  "count": count(${POSTS_BY_AUTHOR})
}`)

/** The document query per routed type, for resolveRoute(). */
export const ROUTE_QUERIES = { page: PAGE, post: POST, topic: TOPIC, author: AUTHOR, category: CATEGORY_PAGE }

// ---------------------------------------------------------------- the user guide (a translatable page tree)
// Guide pages are translated per document: each language has its own tree (the German one leaves out Publishing).
// The guide has no permalink in the CMS; app/[site]/[lang]/guide renders it under /guide/<slug>.
export const GUIDE_TREE = defineQuery(`*[_type == "guide" && _lang == $lang] | order(order asc){
  _id, title, "slug": slug.current, "parent": parent._ref
}`)

// The layout blocks: a breadcrumb gets the page's trail (its ancestors in this language's tree) and a button its target
// (a guide page's slug, else the link's URL); columns carry their text, which is read with the same links and mentions.
export const GUIDE_PAGE = defineQuery(`*[_type == "guide" && _lang == $lang && slug.current == $slug][0]{
  _id, title, summary,
  "body": body[]{..., _type == "block" => { ${GUIDE_RICH_TEXT} },
    _type == "breadcrumb" => { "trail": separe::ancestors(^._id){ _id, title, "slug": slug.current }, "current": ^.title },
    _type == "button" => { "href": separe::href(link, $lang), "guideSlug": select(link.reference->_type == "guide" => link.reference->slug.current) },
    _type == "columns" => { columns[]{ _key, "body": body[]{..., _type == "block" => { ${GUIDE_RICH_TEXT} },
      _type == "button" => { "href": separe::href(link, $lang), "guideSlug": select(link.reference->_type == "guide" => link.reference->slug.current) } } } }
  },
  "translations": *[_type == "guide" && coalesce(_translationOf, _id) == coalesce(^._translationOf, ^._id)]{ _lang, "slug": slug.current }
}`)

// ---------------------------------------------------------------- the event (the field showcase document)
// The demo's "Content Summit 2026" (type fieldShowcase) uses every field type; app/[site]/[lang]/events/[slug] renders
// the ones a website shows. Social posts project the stored snapshot without the provider's html.
// The relations (the organiser, the call to action, related posts and pages, topics) resolve to this site's URLs.
export const EVENT = defineQuery(`*[_type == "fieldShowcase" && slug.current == $slug && $site in _sites][0]{
  _id, title, summary, accent, eventDate, startsAt, opensAt, price, body, format, features, website, email, hostCountry, audience,
  "seo": seo{ title, description },
  "ctaLabel": select(hasCta == true => ctaLabel),
  "why": sections[_type == "textBlock"]{ _key, heading, text },
  "sponsors": data.sponsors,
  "organiser": author->{ _id, name, "href": separe::url(_id, $lang, $site) },
  "cta": select(defined(cta) => { "label": cta.text, "href": separe::href(cta, $lang, $site) }),
  "related": related[]->{ _id, "title": coalesce(separe::locale(title, $lang), title), "href": separe::url(_id, $lang, $site) },
  ${TOPIC_PILLS},
  "cover": cover${IMAGE},
  "photos": photos[]${IMAGE},
  "brochure": brochure.asset->{ _id, url, originalFilename, size },
  clip, snippet, video, episode,
  "posts": posts[]{ _key, url, provider, title, text, authorName, authorHandle, authorUrl, publishedAt, thumbnailUrl, postId },
  venue, area, details, ticket,
  // A speaker who is also an author of the site gets the author's portrait.
  "speakers": speakers[]{ _key, name, role, "avatar": *[_type == "author" && name == ^.name][0].avatar },
  "quotes": sections[_type == "quoteBlock"]{ _key, quote, by },
  "agenda": agenda[]{ _key, time, topic },
  "faq": faq[]{ _key, question, answer }
}`)

// The demo's policies (type `policy`, locked in the schema): one by slug for /legal/<slug>, and the footer's links.
export const POLICY = defineQuery(`*[_type == "policy" && slug.current == $slug][0]{ _id, title, version, effectiveFrom, summary, body }`)
export const POLICY_LINKS = defineQuery(`*[_type == "policy" && defined(slug.current)] | order(title asc){ _id, title, "slug": slug.current }`)

// /work: the case studies of the client projects (type `project`). Its Internal tab is private (budget, client contact,
// internal notes): the website's token never gets those fields, so the query asks for the public ones only.
export const WORK = defineQuery(`*[_type == "project" && defined(slug.current)] | order(year desc, title asc){ _id, title, "slug": slug.current, client, year, services, summary }`)
