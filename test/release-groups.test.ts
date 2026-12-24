// The order of the Releases screen (admin/src/lib/release-groups.ts): what needs a person, what goes out by itself, what
// is planned, what has no date; published releases by month; the words of a row.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkText, contentsText, documents, groupOpen, groupPublished } from '../admin/src/lib/release-groups.ts'

const now = Date.parse('2027-01-10T12:00:00Z')
interface Row { id: string; state: string; releaseType: string; publishAt: string | null; publishedAt: string | null; updatedAt: string; check: { valid: boolean; invalid: number; reviews: number } }
const row = (id: string, x: Partial<Row> = {}): Row => ({ id, state: 'active', releaseType: 'asap', publishAt: null, publishedAt: null, updatedAt: '2027-01-01T00:00:00Z', check: { valid: true, invalid: 0, reviews: 0 }, ...x })
const keys = (rows: Row[]) => groupOpen(rows, now).map((g) => [g.key, g.releases.map((r) => r.id)])

test('open releases: what needs attention first, then by the time they go live', () => {
  assert.deepEqual(keys([
    row('no-date'),
    row('later', { state: 'scheduled', releaseType: 'scheduled', publishAt: '2027-02-01T08:00:00Z' }),
    row('next', { state: 'scheduled', releaseType: 'scheduled', publishAt: '2027-01-11T08:00:00Z' }),
    row('plan', { releaseType: 'scheduled', publishAt: '2027-01-20T08:00:00Z' }),
    row('plan-passed', { releaseType: 'scheduled', publishAt: '2027-01-09T08:00:00Z' }),
    row('would-fail', { state: 'scheduled', releaseType: 'scheduled', publishAt: '2027-01-12T08:00:00Z', check: { valid: false, invalid: 1, reviews: 0 } }),
    row('edited-last', { updatedAt: '2027-01-05T00:00:00Z' }),
  ]), [['attention', ['plan-passed', 'would-fail']], ['scheduled', ['next', 'later']], ['planned', ['plan']], ['undated', ['edited-last', 'no-date']]])
  assert.deepEqual(keys([]), [])
  // Errors in a release that nobody scheduled are work in progress, not an alarm.
  assert.deepEqual(keys([row('wip', { check: { valid: false, invalid: 2, reviews: 0 } })]), [['undated', ['wip']]])
})

test('published releases are by month', () => {
  const g = groupPublished([row('c', { publishedAt: '2027-01-09T08:00:00Z' }), row('b', { publishedAt: '2027-01-02T08:00:00Z' }), row('a', { publishedAt: '2026-12-10T08:00:00Z' })])
  assert.deepEqual(g.map((x) => [x.label, x.releases.map((r) => r.id)]), [['January 2027', ['c', 'b']], ['December 2026', ['a']]])
})

test('the words of a row', () => {
  assert.equal(documents(1), '1 document')
  assert.equal(contentsText({ new: 1, changed: 2, unpublish: 1 }), '1 new, 2 changed, 1 taken offline')
  assert.equal(contentsText({ new: 0, changed: 0, unpublish: 0 }), '')
  assert.equal(checkText({ valid: true, invalid: 0, reviews: 0 }, 0).label, 'Empty')
  assert.equal(checkText({ valid: true, invalid: 0, reviews: 0 }, 2).label, 'Ready to publish')
  assert.equal(checkText({ valid: false, invalid: 1, reviews: 1 }, 2).label, '1 document with errors')
  assert.equal(checkText({ valid: false, invalid: 0, reviews: 1 }, 2).label, '1 waits for a review')
  assert.equal(checkText({ valid: false, invalid: 0, reviews: 0, error: { code: 'x', message: 'y' } }, 2).label, 'Cannot publish')
})
