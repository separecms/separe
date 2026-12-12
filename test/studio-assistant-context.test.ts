// TES-770: the assistant's context chips (admin/src/lib/assistant-context.ts): the open document, the selection and the
// screen, each removable; only what the chips show is sent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contextChips, contextPayload, type ContextKind } from '../admin/src/lib/assistant-context.ts'

const editor = { path: '/p/p1/production/content/post/hello?release=r1&focus=hello', screen: { id: 'editor', label: 'Post editor' }, params: { dataset: 'production', type: 'post', doc: 'drafts.hello', locale: 'en' } }
const list = { path: '/p/p1/production/content/post?sort=title', screen: { id: 'content', label: 'Content › Posts' }, params: { dataset: 'production', type: 'post', sort: 'title' }, selection: { ids: ['a', 'b'], count: 3 } }
const doc = { id: 'hello', typeTitle: 'Post', title: 'Hello world' }
const none = new Set<ContextKind>()

test('the chips: the document, the selection and the screen with its dataset and what each sends', () => {
  assert.deepEqual(contextChips(editor, doc).map((c) => c.kind), ['document', 'screen'])
  const chips = contextChips(list, null)
  assert.deepEqual(chips.map((c) => [c.kind, c.label, c.detail]), [['selection', '3 selected', undefined], ['screen', 'Content › Posts', 'production']])
  assert.match(chips[0].sends, /first 2/)
  assert.match(chips[1].sends, /type: post; sort: title/)
  assert.deepEqual(contextChips(null, null), [])
})

test('everything is sent while every chip is there', () => {
  assert.deepEqual(contextPayload(editor, doc, none), { documentId: 'hello', location: editor })
  assert.deepEqual(contextPayload(list, null, none), { documentId: null, location: list })
})

test('a removed document leaves no trace: not as the open document, not in the path or the parameters', () => {
  const r = contextPayload(editor, doc, new Set<ContextKind>(['document']))
  assert.equal(r.documentId, null)
  assert.equal(r.location?.path, '/p/p1/production/content/post?release=r1')
  assert.deepEqual(r.location?.params, { dataset: 'production', type: 'post', locale: 'en' })
  assert.ok(!JSON.stringify(r).includes('hello'))
})

test('a removed selection or screen is not sent; with nothing left, no location at all', () => {
  const noSel = contextPayload(list, null, new Set<ContextKind>(['selection']))
  assert.equal(noSel.location?.selection, undefined)
  assert.equal(noSel.location?.screen?.id, 'content')
  const selOnly = contextPayload(list, null, new Set<ContextKind>(['screen']))
  assert.deepEqual(selOnly.location, { selection: list.selection })
  assert.deepEqual(contextPayload(list, null, new Set<ContextKind>(['screen', 'selection'])), { documentId: null })
  assert.deepEqual(contextPayload(editor, doc, new Set<ContextKind>(['screen'])), { documentId: 'hello' })
})
