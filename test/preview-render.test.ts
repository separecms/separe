// TES-561: the preview page shows values as people read them: a byline's role by its title ("Author", an own role's
// title), never the stored value ("author"), and a value from a field's list of options by the option's title.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { renderDocument, type RenderEnv } from '../src/preview-links/render.ts'

const schema = new SchemaIndex({ types: [
  { name: 'author', type: 'document', title: 'Author', fields: [{ name: 'name', type: 'string' }] },
  { name: 'post', type: 'document', title: 'Post', fields: [
    { name: 'title', type: 'string' },
    { name: 'byline', type: 'byline', title: 'Byline', to: [{ type: 'author' }], options: { roles: [{ value: 'illustrations', title: 'Illustrations' }] } },
    { name: 'status', type: 'string', options: { list: [{ title: 'In review', value: 'review' }, { title: 'Done', value: 'done' }] } },
    { name: 'topics', type: 'array', of: [{ type: 'string' }], options: { list: [{ title: 'Search engines', value: 'seo' }, 'plain'] } },
  ] },
] } as never, 1)
const people: Record<string, { _id: string; _type: string; name: string }> = {
  mira: { _id: 'mira', _type: 'author', name: 'Mira Novak' },
  jonas: { _id: 'jonas', _type: 'author', name: 'Jonas Berg' },
}
const env: RenderEnv = { schema, lang: 'en', defaultLang: 'en', languages: [{ id: 'en', title: 'English' }], timeZone: 'UTC', dateLocale: 'en',
  lookup: (id) => people[id] as never, asset: () => null }

test('a byline shows each person with the title of their role; options show their titles', () => {
  const doc = { _id: 'drafts.p', _type: 'post', title: 'Edit in two passes', status: 'review', topics: ['seo', 'plain'], byline: [
    { _key: 'a', _type: 'bylineCredit', person: { _type: 'reference', _ref: 'mira' }, role: 'author' },
    { _key: 'b', _type: 'bylineCredit', person: { _type: 'reference', _ref: 'jonas' }, role: 'illustrations' },
    { _key: 'c', _type: 'bylineCredit', person: { _type: 'reference', _ref: 'nobody' }, role: 'editing' },
  ] }
  const html = renderDocument(doc as never, schema.get('post'), env).html
  assert.match(html, /Mira Novak<span class="ref-type">Author<\/span>/)
  assert.match(html, /Jonas Berg<span class="ref-type">Illustrations<\/span>/)
  assert.match(html, /not part of this preview \(Editing\)/, 'a person the link does not read keeps the role')
  assert.doesNotMatch(html, />author</, 'never the stored role value')
  assert.doesNotMatch(html, /Role|Person/, 'not the raw credit object')
  assert.match(html, />In review</)
  assert.match(html, /<li>Search engines<\/li><li>plain<\/li>/)
})
