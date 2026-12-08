// The media summary under a Notion-style page: what it collects from a document.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pageMedia, pageMediaSummary } from '../admin/src/screens/editor/page-media.ts'

const ref = (id: string) => ({ _type: 'reference', _ref: id })

test('page media: every image, video, file and link of the document, once, in reading order', () => {
  const doc = {
    _id: 'drafts.page', _type: 'handbook', title: 'A page',
    cover: { _type: 'image', asset: ref('image-cover-1x1-png') },
    body: [
      { _type: 'block', _key: 'a', children: [{ _type: 'span', text: 'Text' }] },
      { _type: 'inlineImage', _key: 'b', asset: ref('image-one-1x1-png'), alt: 'A chart' },
      { _type: 'gallery', _key: 'c', images: [{ _type: 'image', _key: 'c1', asset: ref('image-two-1x1-png'), caption: { en: 'Second' } }, { _type: 'image', _key: 'c2', asset: ref('image-one-1x1-png') }] },
      { _type: 'video', _key: 'd', asset: ref('file-clip-mp4'), poster: { _type: 'image', asset: ref('image-poster-1x1-png') } },
      { _type: 'video', _key: 'e', url: 'https://youtu.be/x', provider: 'youtube' },
      { _type: 'file', _key: 'f', asset: ref('private-file-plan-pdf') },
      { _type: 'embed', _key: 'g', url: 'https://example.com/post', title: 'A post' },
      { _type: 'image', _key: 'h' }, // an image block without an image yet
    ],
  }
  const items = pageMedia(doc)
  assert.deepEqual(items.map((i) => [i.id, i.kind, i.count, i.field, i.blockKey]), [
    ['asset:image-cover-1x1-png', 'image', 1, 'cover', undefined],
    ['asset:image-one-1x1-png', 'image', 2, 'body', 'b'],
    ['asset:image-two-1x1-png', 'image', 1, 'body', 'c'],
    ['asset:file-clip-mp4', 'video', 1, 'body', 'd'],
    ['asset:image-poster-1x1-png', 'image', 1, 'body', 'd'],
    ['link:https://youtu.be/x', 'video', 1, 'body', 'e'],
    ['asset:private-file-plan-pdf', 'file', 1, 'body', 'f'],
    ['link:https://example.com/post', 'link', 1, 'body', 'g'],
  ])
  assert.deepEqual([items[1].label, items[2].label, items[7].label], ['A chart', 'Second', 'A post'])
  assert.equal(pageMediaSummary(items), '4 images, 2 videos, 1 file and 1 link')
})

test('page media: nothing for a document without media', () => {
  assert.deepEqual(pageMedia({ _id: 'x', title: 'T', body: [{ _type: 'block', _key: 'a', children: [] }] }), [])
  assert.deepEqual(pageMedia(null), [])
  assert.equal(pageMediaSummary([]), '')
})
