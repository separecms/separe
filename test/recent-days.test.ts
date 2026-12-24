// The headings of Content's Recently edited (admin/src/lib/recent-days.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recentDays } from '../admin/src/lib/recent-days.ts'

test('edits are grouped by the reader\'s days, without empty headings', () => {
  const now = new Date(2026, 11, 24, 9, 0).getTime()
  const at = (d: number, h: number) => ({ updatedAt: new Date(2026, 11, d, h).toISOString() })
  const groups = recentDays([at(24, 8), at(24, 0), at(23, 23), at(18, 0), at(17, 23), at(1, 5)], now)
  assert.deepEqual(groups.map((g) => [g.label, g.items.length]), [['Today', 2], ['Yesterday', 1], ['Last 7 days', 1], ['Earlier', 2]])
  assert.deepEqual(recentDays([at(25, 1)], now).map((g) => g.label), ['Today'], 'a clock that runs ahead')
  assert.deepEqual(recentDays([], now), [])
})
