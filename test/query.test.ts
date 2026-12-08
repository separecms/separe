import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runQuery, viewFromDocs, type Doc } from '../src/query/index.ts'

const docs: Doc[] = [
  { _id: 'author-1', _type: 'author', name: 'Ada Lovelace' },
  { _id: 'author-2', _type: 'author', name: 'Alan Turing' },
  {
    _id: 'post-1', _type: 'post', title: 'Hello world', slug: { _type: 'slug', current: 'hello-world' },
    publishedAt: '2026-01-02T10:00:00Z', views: 10, tags: ['intro', 'news'],
    author: { _type: 'reference', _ref: 'author-1' },
    mainImage: { _type: 'image', asset: { _type: 'reference', _ref: 'image-abc-800x600-jpg' } },
    body: [
      { _type: 'block', _key: 'a', style: 'normal', children: [{ _type: 'span', _key: 's', text: 'First paragraph.' }] },
      { _type: 'block', _key: 'b', style: 'normal', children: [{ _type: 'span', _key: 't', text: 'Second one.' }] },
    ],
  },
  {
    _id: 'post-2', _type: 'post', title: 'Second post about machines', slug: { _type: 'slug', current: 'second' },
    publishedAt: '2026-03-01T10:00:00Z', views: 25, tags: ['news'],
    author: { _type: 'reference', _ref: 'author-2' },
  },
  { _id: 'post-3', _type: 'post', title: 'Draft-ish', views: 3 },
  { _id: 'image-abc-800x600-jpg', _type: 'separe.imageAsset', url: '/media/abc.jpg', metadata: { dimensions: { width: 800, height: 600 } } },
  { _id: 'settings', _type: 'siteSettings', title: 'My site' },
]
const view = viewFromDocs(docs)
const q = (query: string, params = {}) => runQuery(query, view, params)

test('filter by type and count', () => {
  assert.equal(q('count(*[_type == "post"])'), 3)
  assert.deepEqual(q('*[_type == "author"].name'), ['Ada Lovelace', 'Alan Turing'])
})

test('params, element access and projection', () => {
  const r = q('*[_type == "post" && slug.current == $slug][0]{title, "slug": slug.current}', { slug: 'second' })
  assert.deepEqual(r, { title: 'Second post about machines', slug: 'second' })
})

test('order and slice', () => {
  assert.deepEqual(q('*[_type == "post"] | order(views desc)[0...2].title'), ['Second post about machines', 'Hello world'])
  assert.deepEqual(q('*[_type == "post"] | order(views asc)[0..1]._id'), ['post-3', 'post-1'])
})

test('dereference with projection and attribute', () => {
  const r = q('*[_id == "post-1"][0]{title, author->{name}, "authorName": author->name, "img": mainImage.asset->url}')
  assert.deepEqual(r, { title: 'Hello world', author: { name: 'Ada Lovelace' }, authorName: 'Ada Lovelace', img: '/media/abc.jpg' })
})

test('defined, in, match, references', () => {
  assert.deepEqual(q('*[_type == "post" && defined(publishedAt)]._id'), ['post-1', 'post-2'])
  assert.deepEqual(q('*[_type == "post" && "intro" in tags]._id'), ['post-1'])
  assert.deepEqual(q('*[_type == "post" && title match "mach*"]._id'), ['post-2'])
  assert.deepEqual(q('*[references("author-1")]._id'), ['post-1'])
  assert.deepEqual(q('*[_type == "author"]{name, "posts": count(*[_type == "post" && references(^._id)])}'), [
    { name: 'Ada Lovelace', posts: 1 },
    { name: 'Alan Turing', posts: 1 },
  ])
})

test('spread, nested filters, pt::text, select, coalesce', () => {
  assert.deepEqual(q('*[_id == "settings"][0]{..., "extra": 1}'), { _id: 'settings', _type: 'siteSettings', title: 'My site', extra: 1 })
  assert.equal(q('*[_id == "post-1"][0].body[_key == "b"][0].children[0].text'), 'Second one.')
  assert.equal(q('pt::text(*[_id == "post-1"][0].body)'), 'First paragraph.\n\nSecond one.')
  assert.deepEqual(q('*[_type == "post"]{"popular": select(views > 20 => "yes", "no")}.popular'), ['no', 'yes', 'no'])
  assert.deepEqual(q('*[_type == "post"]{"d": coalesce(publishedAt, "never")}.d')?.toString(), '2026-01-02T10:00:00Z,2026-03-01T10:00:00Z,never')
})

test('top-level object query and arithmetic', () => {
  const r = q('{"settings": *[_type == "siteSettings"][0].title, "total": math::sum(*[_type == "post"].views), "x": 2 * 3 + 1}')
  assert.deepEqual(r, { settings: 'My site', total: 38, x: 7 })
})

test('parse errors are descriptive', () => {
  assert.throws(() => q('*[_type == "post"'), /Expected "\]"/)
  assert.throws(() => q('*[_type == $missing]'), /Missing parameter/)
})

test('pipes inside projections, function args and arrays', () => {
  assert.deepEqual(q('{"top": *[_type == "post"] | order(views desc)[0...2]._id}'), { top: ['post-2', 'post-1'] })
  assert.equal(q('count(*[_type == "post"] | order(views desc))'), 3)
  assert.deepEqual(q('*[_type == "author"][0]{name, "recent": *[_type == "post" && references(^._id)] | order(publishedAt desc)[0]._id}'), { name: 'Ada Lovelace', recent: 'post-1' })
})
