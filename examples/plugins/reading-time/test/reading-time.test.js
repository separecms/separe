import { test } from 'node:test'
import assert from 'node:assert/strict'
import plugin from '../index.js'
import { countWords, readingTime } from '../studio/count.js'

const post = { name: 'post', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'readingMinutes', type: 'number' }] }

test('counts words in strings, Portable Text and localized values', () => {
  assert.equal(countWords('Hello, world: it’s 2 o’clock.'), 5)
  const doc = { title: { en: 'Two words', de: 'Zwei Wörter hier' }, body: [{ _type: 'block', children: [{ _type: 'span', text: 'three more words' }] }] }
  assert.deepEqual(readingTime(doc, { typeDef: post, locale: 'en' }), { words: 5, minutes: 1, fields: { title: 2, body: 3 } })
  assert.equal(readingTime({ body: 'word '.repeat(900) }, { fields: ['body'], wordsPerMinute: 300 }).minutes, 3)
})

test('the hook fills readingMinutes when the type has that field', () => {
  const doc = { _type: 'post', title: 'Hello', body: 'word '.repeat(450) }
  const ctx = { options: { wordsPerMinute: 200 }, project: { defaultLocale: 'en' }, schema: { type: () => post } }
  plugin.hooks.beforeWrite({ ctx, doc })
  assert.equal(doc.readingMinutes, 2)
})

test('the validator warns outside the range, per language', () => {
  const check = (value, ruleOptions) => plugin.validators.length(value, { ruleOptions, project: { locales: ['en', 'de'] } })
  assert.equal(check('one two three', { max: 5 }), true)
  assert.deepEqual(check('one two three', { min: 5 }), [{ message: '3 words; aim for at least 5' }])
  assert.deepEqual(check({ en: 'one two', de: 'eins zwei drei' }, { max: 2 }), [{ message: '3 words (DE); aim for at most 2', path: 'de' }])
})

test('the Longest reads widget lists the longest documents of the chosen types', () => {
  const w = plugin.dashboardWidgets.find((x) => x.name === 'longest-reads')
  assert.equal(w.scope, 'project')
  const docs = [
    { _id: 'drafts.a', _type: 'post', title: 'Short', body: 'word '.repeat(10) },
    { _id: 'b', _type: 'post', title: 'Long', body: 'word '.repeat(900) },
    { _id: 'c', _type: 'post' },
  ]
  const ctx = { options: { wordsPerMinute: 300 }, project: { defaultLocale: 'en' }, schema: { types: () => [{ ...post, type: 'document' }], type: () => post },
    content: { query: (q, params) => (params.types.includes('post') ? docs : []) } }
  const r = w.data(ctx, { limit: 5 })
  assert.deepEqual(r.documents.map((d) => [d.id, d.title, d.minutes]), [['b', 'Long', 3], ['a', 'Short', 1]])
  assert.deepEqual(w.data(ctx, { types: ['page'], limit: 5 }).documents, [])
  assert.equal(w.visible({ can: (p) => p === 'content:read' }), true)
})
