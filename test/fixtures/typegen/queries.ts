// TES-019: query shapes for the typegen golden file (test/fixtures/typegen/queries.generated.ts), against the demo
// schema of `separe seed`. test/query-typegen.test.ts scans this file; `npm run typecheck` compiles both.
import { defineQuery } from 'separe'

const POST_CARD = `_id, title, "slug": slug.current`

/** A `_type` filter without a projection: whole documents. */
export const ALL_POSTS = defineQuery(`*[_type == "post"]`)
/** Projection, slice, order, a fragment and `->` with an attribute. */
export const POST_CARDS = defineQuery(`*[_type == "post"] | order(publishedAt desc)[0...10]{ ${POST_CARD}, "author": author[0].person->name }`)
/** Element access: one document or null. */
export const POST_BY_SLUG = defineQuery(`*[_type == "post" && slug.current == $slug][0]{ title, "authors": author[role == "author"].person->{ name, role }, "image": mainImage.asset->url }`)
/** Arrays of references with `[]->` and a nested projection. */
export const POST_CATEGORIES = defineQuery(`*[_type == "post"][0].categories[]->{ "title": separe::locale(title, $lang), color }`)
/** Two types: a union, narrowed per member. */
export const POSTS_AND_PAGES = defineQuery(`*[_type in ["post", "page"]]{ _type, _id, slug }`)
/** Conditional projections and select() decided per section type; coalesce() drops null when a branch is required. */
export const SECTIONS = defineQuery(`*[_type == "page"][0].sections[]{
  _type, _key,
  _type == "hero" => { "heading": separe::locale(heading, $lang) },
  _type == "gallery" => { "count": count(images) },
  "kind": select(_type == "hero" => "big", _type == "video" => "media", "plain"),
  "label": coalesce(separe::locale(heading, $lang), _type)
}`)
/** Scalars and counts in an object, $identity, math and strings. */
export const STATS = defineQuery(`{
  "posts": count(*[_type == "post"]),
  "authors": *[_type == "author"].name,
  "me": $identity,
  "latest": *[_type == "post"] | order(publishedAt desc)[0].publishedAt,
  "avgViews": math::avg(*[_type == "post"].views),
  "titles": array::join(*[_type == "post"].title, ", ")
}`)
/** Spread of the document plus overrides, `^` in a subquery. */
export const AUTHOR_WITH_POSTS = defineQuery(`*[_type == "author"][0]{ ..., "posts": *[_type == "post" && ^._id in author[].person._ref]{ title } }`)
/** score() adds _score. */
export const SEARCH = defineQuery(`*[_type == "post"] | score(title match $q, boost(excerpt match $q, 2)) | order(_score desc)[0...5]{ _id, title, _score }`)
/** Geo and unknown parameters: unknown stays unknown. */
export const PARAMS = defineQuery(`{ "raw": $anything, "near": geo::distance($a, $b) < 1000, "fn": unknownFn() }`)
/** Taxonomy helpers and translations keep the document type. */
export const TOPIC_TREE = defineQuery(`*[_type == "topic"][0]{ "crumbs": separe::ancestors(_id){ _id }, "below": separe::descendants(_id) }`)
