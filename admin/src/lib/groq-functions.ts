// GROQ-lite functions for the query playground's function picker (TES-021). Keep in step with src/query/evaluate.ts:
// test/query-functions.test.ts fails when the evaluator gains a function this list does not name.
export interface GroqFunction {
  /** Inserted into the editor. */
  snippet: string
  description: string
  group: 'Core' | 'Search' | 'Text and arrays' | 'Math and time' | 'Geo' | 'Webhooks' | 'Separe'
  /** Only valid in a pipe (`| score(...)`) or in webhook filters; shown as a hint. */
  note?: string
}

export const GROQ_FUNCTIONS: GroqFunction[] = [
  { snippet: 'count()', group: 'Core', description: 'Number of items in an array' },
  { snippet: 'defined()', group: 'Core', description: 'true when the value is not null or missing' },
  { snippet: 'coalesce(a, b)', group: 'Core', description: 'The first argument that is not null' },
  { snippet: 'select(cond => value, fallback)', group: 'Core', description: 'The value of the first true condition' },
  { snippet: 'references($id)', group: 'Core', description: 'The document contains a reference to the id' },
  { snippet: 'length()', group: 'Core', description: 'Length of a string or array' },
  { snippet: 'string()', group: 'Core', description: 'A number or boolean as a string' },
  { snippet: '| order(_updatedAt desc)', group: 'Core', description: 'Sort an array', note: 'pipe' },
  { snippet: '| score(title match $q, boost(body match $q, 2))', group: 'Search', description: 'Adds _score to every item: match relevance, boost() weights, 1 per true predicate', note: 'pipe' },
  { snippet: 'boost(title match $q, 3)', group: 'Search', description: 'Weights a predicate inside score()', note: 'score() only' },
  { snippet: 'identity()', group: 'Core', description: 'Your user or token id (same as $identity); null without a token' },
  { snippet: 'lower()', group: 'Text and arrays', description: 'Lower case' },
  { snippet: 'upper()', group: 'Text and arrays', description: 'Upper case' },
  { snippet: 'pt::text(body)', group: 'Text and arrays', description: 'Plain text of Portable Text' },
  { snippet: 'string::split(s, ",")', group: 'Text and arrays', description: 'Split a string' },
  { snippet: 'string::startsWith(s, "prefix")', group: 'Text and arrays', description: 'Prefix test' },
  { snippet: 'path("drafts.**")', group: 'Text and arrays', description: 'Id glob for in: * one segment, ** any' },
  { snippet: 'array::join(tags, ", ")', group: 'Text and arrays', description: 'Join into a string' },
  { snippet: 'array::compact()', group: 'Text and arrays', description: 'Drop null items' },
  { snippet: 'array::unique()', group: 'Text and arrays', description: 'Drop duplicates' },
  { snippet: 'math::sum()', group: 'Math and time', description: 'Sum of the numbers' },
  { snippet: 'math::avg()', group: 'Math and time', description: 'Average of the numbers' },
  { snippet: 'math::min()', group: 'Math and time', description: 'Smallest number' },
  { snippet: 'math::max()', group: 'Math and time', description: 'Largest number' },
  { snippet: 'round(x, 2)', group: 'Math and time', description: 'Round to digits' },
  { snippet: 'now()', group: 'Math and time', description: 'Current time (ISO 8601, UTC)' },
  { snippet: 'separe::now()', group: 'Math and time', description: 'Current time in the project time zone (0.93)' },
  { snippet: 'dateTime()', group: 'Math and time', description: 'Normalize a date string to ISO 8601 UTC' },
  { snippet: 'geo::distance(location, geo::latLng(48.15, 17.11))', group: 'Geo', description: 'Distance between two points in metres' },
  { snippet: 'geo::contains($polygon, location)', group: 'Geo', description: 'The first shape contains the second' },
  { snippet: 'geo::intersects($area, location)', group: 'Geo', description: 'The shapes share a point' },
  { snippet: 'geo::latLng(lat, lng)', group: 'Geo', description: 'A point from coordinates' },
  { snippet: 'geo(location)', group: 'Geo', description: 'A geopoint or GeoJSON value as a geometry' },
  { snippet: 'delta::changedAny(title)', group: 'Webhooks', description: 'A selected value changed', note: 'webhook filters' },
  { snippet: 'delta::changedOnly((title, slug))', group: 'Webhooks', description: 'Only the selected values changed', note: 'webhook filters' },
  { snippet: 'delta::operation()', group: 'Webhooks', description: '"create", "update" or "delete"', note: 'webhook filters' },
  { snippet: 'before()', group: 'Webhooks', description: 'The document before the change', note: 'webhook filters' },
  { snippet: 'after()', group: 'Webhooks', description: 'The document after the change', note: 'webhook filters' },
  { snippet: 'separe::locale(title, $lang)', group: 'Separe', description: 'Localized value with language fallbacks' },
  { snippet: 'separe::translation(_id, $lang)', group: 'Separe', description: 'The translation of a document' },
  { snippet: 'separe::translations(_id)', group: 'Separe', description: 'All translations of a document' },
  { snippet: 'separe::url(_id, $lang)', group: 'Separe', description: 'URL path of a routed document' },
  { snippet: 'separe::href(link, $lang)', group: 'Separe', description: 'URL of a link field' },
  { snippet: 'separe::imageUrl(image, { "w": 800, "h": 600, "fm": "webp" })', group: 'Separe', description: 'Image URL with crop and hotspot applied' },
  { snippet: 'separe::imageAlt(image, $lang)', group: 'Separe', description: 'Alt text: the field\'s, else the media library\'s in the language' },
  { snippet: 'separe::videoSrc(video)', group: 'Separe', description: 'A video field\'s URL to play (YouTube and Vimeo: the player URL)' },
  { snippet: 'separe::videoPoster(video, { "w": 1280 })', group: 'Separe', description: 'A video\'s poster URL (the poster image, else the provider\'s thumbnail)' },
  { snippet: 'separe::videoTracks(video, $lang)', group: 'Separe', description: 'A video\'s <track> list: kind, srclang, label, src, default' },
  { snippet: 'separe::visible(sections)', group: 'Separe', description: 'Page builder items that are visible now' },
  { snippet: 'separe::descendants($termId)', group: 'Separe', description: 'A term and every term below it' },
  { snippet: 'separe::ancestors($termId)', group: 'Separe', description: 'The parents of a term, root first' },
  { snippet: 'separe::path(topic, $lang)', group: 'Separe', description: 'Readable path of a term' },
]

/** Function name of a snippet (`geo::distance(…)` → `geo::distance`, `| score(…)` → `score`). */
export const functionName = (f: GroqFunction) => f.snippet.replace(/^\|\s*/, '').replace(/\(.*$/s, '')
