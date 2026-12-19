// TES-863: a Content list's fields as first-level Filter entries (admin/src/screens/pages/fieldFilters.ts): which view
// fields become entries and in which order, how an entry's "is any of" / "is none of" maps to the view's own filter rows
// and back, what Advanced still counts, and a chart group as an entry's value. The rows themselves run on the server
// (test/views.test.ts); the e2e spec content-screens.spec.ts filters the demo's posts in a browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { advancedRows, entryOf, fieldEntries, groupValue, readEntry, writeEntry, NOT_SET, type EntryField, type FilterItem } from '../admin/src/screens/pages/fieldFilters.ts'
import { filterCondition, filterOpsFor } from '../src/query/filter-ops.ts'

const f = (id: string, kind: string, extra: Partial<EntryField> & { list?: { value: string; title: string }[] } = {}): EntryField => ({
  id, label: id[0].toUpperCase() + id.slice(1), ops: extra.ops ?? filterOpsFor({ kind: kind as never, list: extra.list }), builder: { kind, ...(extra.list ? { list: extra.list } : {}), refTypes: ['category'] }, ...extra,
})
const FIELDS: EntryField[] = [
  f('title', 'string'),
  f('author', 'byline'),
  f('categories', 'references'),
  f('tags', 'strings'),
  f('publishedAt', 'datetime'),
  f('free', 'boolean'),
  f('kind', 'string', { list: [{ value: 'news', title: 'News' }, { value: 'guide', title: 'Guide' }] }),
  f('_lang', 'string', { ops: ['==', '!='] }),
  f('_sites', 'strings', { ops: ['in', '!in', 'defined', '!defined'] }),
  { id: 'status', label: 'Status', ops: ['==', '!='], status: true, builder: { kind: 'string', list: [{ value: 'draft', title: 'Draft' }] } },
]

test('entries: references, tags, options, booleans, the status and the sites; not text, dates or the language', () => {
  const kinds = Object.fromEntries(FIELDS.map((x) => [x.id, entryOf(x)?.kind ?? null]))
  assert.deepEqual(kinds, { title: null, author: 'refs', categories: 'refs', tags: 'strings', publishedAt: null, free: 'boolean', kind: 'list', _lang: null, _sites: 'sites', status: 'list' })
  const cats = entryOf(FIELDS[2])!
  assert.equal(cats.pos, 'in')
  assert.equal(cats.neg, '!in')
  assert.equal(cats.notSet, true)
  assert.deepEqual(cats.refTypes, ['category'])
  assert.equal(entryOf(FIELDS[5])!.neg, null, 'a boolean is Yes, No or Not set: no "none of"')
  assert.equal(entryOf(FIELDS.at(-1)!)!.notSet, false, 'every document has a status')
})

test('the order: the shown columns first, in their order, then the other fields', () => {
  assert.deepEqual(fieldEntries(FIELDS, ['tags', 'publishedAt', 'categories']).map((e) => e.id), ['tags', 'categories', 'author', 'free', 'kind', '_sites', 'status'])
})

test('is any of: one value is a condition, several an OR group; is none of: one row per value', () => {
  const cats = entryOf(FIELDS[2])!
  assert.deepEqual(writeEntry([], cats, { in: ['news'], not: [] }), [{ field: 'categories', op: 'in', value: 'news' }])
  const two = writeEntry([], cats, { in: ['news', 'guides'], not: [] })
  assert.deepEqual(two, [{ any: [{ field: 'categories', op: 'in', value: 'news' }, { field: 'categories', op: 'in', value: 'guides' }] }])
  assert.deepEqual(readEntry(two, cats).value, { in: ['news', 'guides'], not: [] })
  const none = writeEntry([], cats, { in: [], not: ['news', 'podcast'] })
  assert.deepEqual(none, [{ field: 'categories', op: '!in', value: 'news' }, { field: 'categories', op: '!in', value: 'podcast' }])
  assert.deepEqual(readEntry(none, cats).value, { in: [], not: ['news', 'podcast'] })
  // Not set, a boolean's Yes and No, an option that is a number.
  assert.deepEqual(writeEntry([], cats, { in: [NOT_SET, 'news'], not: [] }), [{ any: [{ field: 'categories', op: '!defined' }, { field: 'categories', op: 'in', value: 'news' }] }])
  const free = entryOf(FIELDS[5])!
  assert.deepEqual(writeEntry([], free, { in: ['true'], not: [] }), [{ field: 'free', op: 'true' }])
  assert.deepEqual(readEntry([{ any: [{ field: 'free', op: 'false' }, { field: 'free', op: '!defined' }] }], free).value, { in: ['false', NOT_SET], not: [] })
  const level = entryOf(f('level', 'number', { list: [{ value: '1', title: 'One' }] }))!
  assert.deepEqual(writeEntry([], level, { in: ['1'], not: [] }), [{ field: 'level', op: '==', value: 1 }])
  assert.deepEqual(writeEntry([], cats, null), [])
})

test('an entry replaces its own rows in place and leaves the others (Advanced) alone', () => {
  const cats = entryOf(FIELDS[2])!
  const tags = entryOf(FIELDS[3])!
  const filter: FilterItem[] = [
    { field: 'title', op: 'match', value: 'summit' },
    { field: 'categories', op: 'in', value: 'news' },
    { field: 'tags', op: '!in', value: 'old' },
    { any: [{ field: 'categories', op: 'in', value: 'x' }, { field: 'tags', op: 'in', value: 'y' }] },
  ]
  assert.deepEqual(readEntry(filter, cats), { value: { in: ['news'], not: [] }, rows: [1] })
  assert.deepEqual(readEntry(filter, tags), { value: { in: [], not: ['old'] }, rows: [2] })
  assert.deepEqual(advancedRows(filter, [cats, tags]), [0, 3], 'a text match and an OR group across fields stay Advanced')
  const next = writeEntry(filter, cats, { in: ['guides'], not: ['podcast'] })
  assert.deepEqual(next, [filter[0], { field: 'categories', op: 'in', value: 'guides' }, { field: 'categories', op: '!in', value: 'podcast' }, filter[2], filter[3]])
  assert.deepEqual(writeEntry(next, cats, null), [filter[0], filter[2], filter[3]])
  // A second "any of" row of the same field is an AND: it is not the entry's value, Advanced keeps it.
  const both: FilterItem[] = [{ field: 'categories', op: 'in', value: 'a' }, { field: 'categories', op: 'in', value: 'b' }]
  assert.deepEqual(readEntry(both, cats), { value: { in: ['a'], not: [] }, rows: [0] })
  assert.deepEqual(advancedRows(both, [cats]), [1])
})

test('a chart group as an entry value: the id, Yes or No, Not set; "Other" is no filter', () => {
  const cats = entryOf(FIELDS[2])!
  assert.equal(groupValue(cats, 'news'), 'news')
  assert.equal(groupValue(cats, null), NOT_SET)
  assert.equal(groupValue(cats, '__other'), null)
  assert.equal(groupValue(entryOf(FIELDS[5])!, false), 'false')
})

test('the server conditions: "does not include" keeps documents without the list; an empty list is not set', () => {
  assert.equal(filterCondition('references', 'categories', 'categories', '!in', '$v0'), '!($v0 in coalesce(categories[]._ref, []))')
  assert.equal(filterCondition('strings', 'tags', 'tags', '!in', '$v0'), '!($v0 in coalesce(tags, []))')
  assert.equal(filterCondition('byline', 'author', 'author', '!in', '$v0'), '!($v0 in coalesce(author[].person._ref, []))')
  assert.equal(filterCondition('references', 'categories', 'categories', '!defined'), 'count(coalesce(categories, [])) == 0')
  assert.equal(filterCondition('string', 'kind', 'kind', '!defined'), '!defined(kind)')
  assert.deepEqual(filterOpsFor({ kind: 'references' }), ['in', '!in', 'defined', '!defined'])
})
