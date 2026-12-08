// 0.12 WS-A: helpers that replaced duplicated copies (src/lib/text.ts, names.ts, markdown.ts; principal helpers).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { escapeHtml, slugBase, slugify } from '../src/lib/text.ts'
import { DOC_ID, BASE_DOC_ID, DATASET_NAME, FIELD_NAME, DOTTED_NAME, EMAIL } from '../src/lib/names.ts'
import { headingSlug, markdownHeadings } from '../src/lib/markdown.ts'
import { inDatasetScope, personOf, principalKey, type Principal } from '../src/auth/permissions.ts'
import type { ApiToken, User } from '../src/store/types.ts'

test('escapeHtml escapes the five HTML-significant characters', () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
})

test('slugs: transliteration, edge dashes, the cap and the cut', () => {
  assert.equal(slugBase('  Héllo, Wörld & Friends! '), 'hello-world-friends')
  assert.equal(slugify('Ábc déf', 5), 'abc-d')
  assert.equal(slugify('abcd efgh', 5), 'abcd') // no dash left at the cut
  assert.equal(slugBase('abcd efgh').slice(0, 5), 'abcd-') // callers that keep the old cut behaviour
  assert.equal(slugify('x'.repeat(120)).length, 96)
})

test('id and name formats', () => {
  assert.ok(DOC_ID.test('drafts.post-1') && DOC_ID.test('a_b') && !DOC_ID.test('../x') && !DOC_ID.test('x'.repeat(129)))
  assert.ok(BASE_DOC_ID.test('post-1') && !BASE_DOC_ID.test('drafts.post-1'))
  assert.ok(DATASET_NAME.test('production') && DATASET_NAME.test('stage_2') && !DATASET_NAME.test('Prod') && !DATASET_NAME.test('-x'))
  assert.ok(FIELD_NAME.test('seoTitle') && !FIELD_NAME.test('1x') && !FIELD_NAME.test('a-b'))
  assert.ok(DOTTED_NAME.test('separe.imageAsset') && DOTTED_NAME.test('seo.title') && !DOTTED_NAME.test('a..b'))
  assert.ok(EMAIL.test('a@b.co') && !EMAIL.test('a b@c.d') && !EMAIL.test('a@b'))
})

test('heading anchors follow GitHub: slug, then -1, -2 for duplicates', () => {
  assert.equal(headingSlug('Set up `separe` **now**!'), 'set-up-separe-now')
  assert.deepEqual(markdownHeadings('# A\n\n## B b\n\n## B b\n').map((h) => [h.depth, h.anchor]), [[1, 'a'], [2, 'b-b'], [2, 'b-b-1']])
})

test('principal helpers: in-memory key, the person behind it, dataset scope', () => {
  const user = { id: 'usr_1' } as User
  const token = { id: 'tok_1', userId: 'usr_2' } as ApiToken
  const cases: [Principal, string | null, string | null][] = [
    [{ kind: 'user', user }, 'user:usr_1', 'usr_1'],
    [{ kind: 'token', token }, 'token:tok_1', 'usr_2'],
    [{ kind: 'token', token: { ...token, userId: undefined } as ApiToken }, 'token:tok_1', null],
    // TES-680: a personal agent credential acts for its person (the AI log and automations record them).
    [{ kind: 'personal', user, credential: { id: 'pat_1' } as never }, 'personal:pat_1', 'usr_1'],
    [{ kind: 'anonymous' }, null, null],
  ]
  for (const [p, key, uid] of cases) {
    assert.equal(principalKey(p), key)
    assert.equal(personOf({ principal: p }), uid)
  }
  assert.ok(inDatasetScope({ datasets: null }, 'x') && inDatasetScope(undefined, 'x'))
  assert.ok(inDatasetScope({ datasets: ['a'] }, 'a') && !inDatasetScope({ datasets: ['a'] }, 'b'))
})
