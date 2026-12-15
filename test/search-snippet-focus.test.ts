// TES-849: a list's one-line search snippet starts near its first match (admin/src/lib/search.ts focusParts), so a match
// late in the snippet is not cut off at the end of the line.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { focusParts, snippetParts } from '../admin/src/lib/search.ts'

const text = (parts: { text: string; mark: boolean }[]) => parts.map((p) => (p.mark ? `[${p.text}]` : p.text)).join('')

test('a match near the start keeps the snippet as it is', () => {
  const parts = snippetParts('The <mark>editor</mark> saves drafts as you type')
  assert.deepEqual(focusParts(parts), parts)
  assert.deepEqual(focusParts(snippetParts('No match here at all')), snippetParts('No match here at all'))
})

test('a late match: the text before it gives way to … and the words just before the match', () => {
  const s = 'This long introduction talks about many things that have nothing to do with the topic, until finally the <mark>webhook</mark> is named, and <mark>webhook</mark> again'
  const out = focusParts(snippetParts(s))
  assert.match(text(out), /^…\S/, 'starts at a word, after the ellipsis')
  assert.match(text(out), /finally the \[webhook\] is named, and \[webhook\] again$/)
  const before = out[0].text
  assert.ok(before.length <= 25, before)
  assert.equal(out.filter((p) => p.mark).length, 2, 'every match stays')
})
