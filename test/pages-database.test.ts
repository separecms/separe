// 0.54 (P, TES-447, TES-448): the pure model of the Studio's pages home and database views
// (admin/src/screens/pages/model.ts): view definitions, saved ids of default views, the per-document properties a
// type's pages use, setting one on a page, filter rows in the Query builder's shape and the values a new page starts
// with. The Studio e2e (pages-database.spec.ts) checks the UI; test/views.test.ts the server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defOf, fromBuilderFilter, isFilterGroup, newPageValues, newViewId, periodLabel, relativeDayLabel, sameDef, saveBody, savedIdOf, toBuilderFilter, type ViewDef } from '../admin/src/screens/pages/model.ts'
import { calendarRange } from '../admin/src/screens/pages/layoutRange.ts'
import { dayOfValue, shiftValue, stepTimeline, timelineLabel, timelineRange, valueOnDay } from '../admin/src/screens/pages/layoutNav.ts'
import { cellOf, gridKey, stepRow, type GridKeyInput } from '../admin/src/screens/pages/tableKeys.ts'

const table: ViewDef = { name: 'All', kind: 'table', columns: ['state'], sort: [{ field: 'title', dir: 'asc' }], filter: [], groupBy: 'state' }

test('defOf drops groupBy from tables; sameDef compares definitions (Sub-pages too)', () => {
  assert.deepEqual(defOf(table), { ...table, groupBy: null, nested: false })
  assert.equal(sameDef(table, { ...table, nested: false }), true, 'no nested is nested: false')
  assert.equal(sameDef(table, { ...table, nested: true }), false)
  assert.equal(defOf({ ...table, nested: true }).nested, true)
  assert.equal(defOf({ ...table, kind: 'board' }).groupBy, 'state')
  assert.equal(sameDef(table, { ...table, groupBy: 'other' }), true) // a table ignores groupBy
  assert.equal(sameDef(table, { ...table, columns: [] }), false)
  assert.equal(sameDef({ ...table, kind: 'board' }, { ...table, kind: 'board', groupBy: undefined }), false)
})

test('view ids: new ids are slugs with a suffix; saved default views are led by the type (ids are unique per dataset)', () => {
  assert.equal(newViewId('By state', 'ab12c'), 'by-state-ab12c')
  assert.equal(newViewId('Žltý stav!', 'x'), 'zlty-stav-x')
  assert.equal(newViewId('***', 'x'), 'view-x')
  assert.match(newViewId('Table'), /^table-[a-z0-9]{1,5}$/)
  assert.ok(newViewId('a'.repeat(100), 'x').length <= 64)
  assert.equal(savedIdOf({ id: 'default.note.table', type: 'note', kind: 'table', default: true }), 'note-table')
  assert.equal(savedIdOf({ id: 'default.note.board', type: 'note', kind: 'board', default: true }), 'note-board')
  assert.equal(savedIdOf({ id: 'mine', type: 'note', kind: 'table' }), 'mine')
  assert.equal(savedIdOf({ id: 'x', type: 'a'.repeat(64), kind: 'board', default: true }).length, 64)
})

test('filter rows: to the builder and back; incomplete rows wait; numbers stay numbers', () => {
  assert.deepEqual(toBuilderFilter({ field: 'points', op: '>=', value: 3 }), { field: 'points', op: '>=', value: '3' })
  assert.deepEqual(toBuilderFilter({ field: 'x', op: 'defined' }), { field: 'x', op: 'defined', value: '' })
  const num = { kind: 'number', ops: ['==', '>=', 'defined'] as never[] }
  assert.deepEqual(fromBuilderFilter({ field: 'points', op: '>=', value: '3,5' }, num), { field: 'points', op: '>=', value: 3.5 })
  assert.equal(fromBuilderFilter({ field: 'points', op: '>=', value: 'x' }, num), null)
  assert.equal(fromBuilderFilter({ field: 'points', op: '>=', value: ' ' }, num), null)
  assert.equal(fromBuilderFilter({ field: 'points', op: 'match', value: '3' }, num), null) // not an operator of the field
  assert.equal(fromBuilderFilter({ field: '', op: '==', value: '3' }, num), null)
  assert.equal(fromBuilderFilter({ field: 'p', op: '==', value: '3' }, undefined), null)
  assert.deepEqual(fromBuilderFilter({ field: 'points', op: 'defined', value: 'ignored' }, num), { field: 'points', op: 'defined' })
  const date = { kind: 'date', ops: ['<'] as never[] }
  assert.equal(fromBuilderFilter({ field: 'due', op: '<', value: '2026-1' }, date), null)
  assert.deepEqual(fromBuilderFilter({ field: 'due', op: '<', value: '2026-03-01' }, date), { field: 'due', op: '<', value: '2026-03-01' })
  assert.equal(fromBuilderFilter({ field: 'at', op: '<', value: 'soon' }, { kind: 'datetime', ops: ['<'] as never[] }), null)
  assert.deepEqual(fromBuilderFilter({ field: 'title', op: 'match', value: 'release' }, { kind: 'string', ops: ['match'] as never[] }), { field: 'title', op: 'match', value: 'release' })
  assert.deepEqual(fromBuilderFilter({ field: 'urgent', op: 'true', value: '' }, { kind: 'boolean', ops: ['true'] as never[] }), { field: 'urgent', op: 'true' })
})

test('newPageValues: "is" filters, booleans and the board column; not the title, localized fields or other operators', () => {
  const fields = [
    { id: 'title', kind: 'string', field: { name: 'title' } },
    { id: 'state', kind: 'string', field: { name: 'state' } },
    { id: 'points', kind: 'number', field: { name: 'points' } },
    { id: 'urgent', kind: 'boolean', field: { name: 'urgent' } },
    { id: 'label', kind: 'string', field: { name: 'label', localized: true } },
  ]
  const r = newPageValues([
    { field: 'title', op: '==', value: 'X' }, { field: 'state', op: '==', value: 'review' }, { field: 'points', op: '>=', value: 3 },
    { field: 'urgent', op: 'false' }, { field: 'label', op: '==', value: 'Hi' }, { field: 'gone', op: '==', value: 1 },
  ], fields, 'title', { field: 'points', value: 5 })
  assert.deepEqual(r.set, { state: 'review', urgent: false, points: 5 })
  assert.deepEqual(newPageValues([], fields, 'title', { field: 'state', value: null }), { set: {} }) // the "No value" column
})

// TES-487: relative dates, periods, "@me" and OR groups in the Studio's filter rows.
test('filter rows keep dynamic values; new pages skip them and OR groups', () => {
  const date = { kind: 'date', ops: ['==', '<', 'within', 'defined'] as never }
  assert.deepEqual(fromBuilderFilter({ field: 'due', op: 'within', value: 'last_30_days' }, date), { field: 'due', op: 'within', value: 'last_30_days' })
  assert.equal(fromBuilderFilter({ field: 'due', op: 'within', value: 'Last 30 days' }, date), null)
  assert.deepEqual(fromBuilderFilter({ field: 'due', op: '<', value: '@today-7d' }, date), { field: 'due', op: '<', value: '@today-7d' })
  assert.deepEqual(fromBuilderFilter({ field: 'owner', op: '==', value: '@me' }, { kind: 'string', ops: ['=='] as never }), { field: 'owner', op: '==', value: '@me' })
  assert.equal(periodLabel('last_14_days'), 'Last 14 days')
  assert.equal(periodLabel('this_week'), 'This week')
  assert.equal(relativeDayLabel('@today'), 'Today')
  assert.equal(relativeDayLabel('@today-1d'), '1 day ago')
  assert.equal(relativeDayLabel('@today+30d'), '30 days from now')
  assert.equal(relativeDayLabel('2026-01-01'), null)
  assert.ok(isFilterGroup({ any: [] }) && !isFilterGroup({ field: 'x', op: 'defined' }))
  const people = [{ id: 'owner', kind: 'string', field: { name: 'owner' } }, { id: 'state', kind: 'string', field: { name: 'state' } }]
  assert.deepEqual(newPageValues([{ field: 'owner', op: '==', value: '@me' }, { any: [{ field: 'state', op: '==', value: 'a' }] }, { field: 'state', op: '==', value: 'b' }], people, 'title').set, { state: 'b' })
  assert.deepEqual(saveBody(table, true), { ...defOf(table), personal: true })
})

// TES-522: the later layouts' keys in the definition the routes take, and the calendar and timeline date helpers.
test('defOf keeps a layout\'s own keys only on that layout; the header is the type\'s, not the view\'s', () => {
  const cal: ViewDef = { ...table, kind: 'calendar', date: 'due', endDate: 'end', geo: 'place', chart: { by: 'state' } }
  assert.deepEqual(defOf(cal), { ...defOf(table), groupBy: null, kind: 'calendar', date: 'due' })
  assert.deepEqual(defOf({ ...cal, kind: 'timeline' }).endDate, 'end')
  assert.equal(defOf({ ...cal, kind: 'map' }).geo, 'place')
  assert.equal(defOf({ ...cal, kind: 'map' }).date, undefined)
  assert.deepEqual(defOf({ ...cal, kind: 'chart', chart: { by: 'state', type: 'bar' } }).chart, { by: 'state' }, 'bar is the default and not sent')
  assert.deepEqual(defOf({ ...cal, kind: 'chart', chart: { by: 'state', sum: 'points', type: 'line' } }).chart, { by: 'state', sum: 'points', type: 'line' })
  // TES-522 (0.77): a stored view that still carries the old per-view header never sends it back.
  assert.equal((defOf({ ...table, header: { description: 'Old' } } as ViewDef) as unknown as Record<string, unknown>).header, undefined)
})

test('layout ranges and moving dates (calendar, timeline)', () => {
  assert.deepEqual(calendarRange('month', '2026-11-20'), { from: '2026-10-26', to: '2026-12-06' })
  assert.deepEqual(calendarRange('week', '2026-11-20'), { from: '2026-11-16', to: '2026-11-22' })
  assert.deepEqual(timelineRange('week', '2026-11-20'), { from: '2026-11-16', to: '2026-11-29' })
  assert.deepEqual(timelineRange('quarter', '2026-11-20'), { from: '2026-09-28', to: '2027-01-07' })
  assert.equal(stepTimeline('quarter', '2026-11-20', 1), '2027-02-01')
  assert.equal(timelineLabel('quarter', '2026-11-20'), 'Q4 2026')
  assert.equal(timelineLabel('week', '2026-11-20'), 'Nov 16 – 29, 2026')
})

// TES-522 review: moving a datetime keeps the instant's wall-clock time in the project's time zone, its seconds and
// milliseconds, and the way it was written; across a change of summer time too.
test('shiftValue and valueOnDay keep the wall-clock time, seconds, milliseconds and format (Bratislava, New York, DST)', () => {
  const BA = 'Europe/Bratislava', NY = 'America/New_York'
  assert.equal(shiftValue('2026-11-03', 2, 'date', BA), '2026-11-05')
  assert.equal(shiftValue('nope', 1, 'datetime', BA), null)
  for (const tz of [BA, NY]) {
    assert.equal(shiftValue('2026-11-20T09:30:45.123Z', 1, 'datetime', tz), '2026-11-21T09:30:45.123Z', `${tz}: seconds and milliseconds`)
    assert.equal(shiftValue('2026-11-20T09:30:00Z', -3, 'datetime', tz), '2026-11-17T09:30:00Z', `${tz}: no milliseconds stay none`)
    assert.equal(shiftValue('2026-11-20T09:30:00+05:00', 1, 'datetime', tz), '2026-11-21T09:30:00+05:00', `${tz}: an offset stays`)
  }
  // Summer time starts: 10:00 local stays 10:00 local (one hour less in UTC).
  assert.equal(shiftValue('2026-03-28T09:00:00.000Z', 1, 'datetime', BA), '2026-03-29T08:00:00.000Z')
  assert.equal(shiftValue('2026-03-07T15:00:00.000Z', 1, 'datetime', NY), '2026-03-08T14:00:00.000Z')
  // Summer time ends: one hour more in UTC.
  assert.equal(shiftValue('2026-10-24T08:00:00.000Z', 1, 'datetime', BA), '2026-10-25T09:00:00.000Z')
  assert.equal(shiftValue('2026-10-31T14:00:00.000Z', 1, 'datetime', NY), '2026-11-01T15:00:00.000Z')
  // 02:30 does not exist on the day summer time starts: the time moves forward (03:30), not back.
  assert.equal(shiftValue('2026-03-28T01:30:00.000Z', 1, 'datetime', BA), '2026-03-29T01:30:00.000Z')
  assert.equal(valueOnDay('2026-11-03T09:30:15Z', '2026-11-10', 'datetime', BA), '2026-11-10T09:30:15Z')
  assert.equal(valueOnDay(null, '2026-11-10', 'datetime', BA), '2026-11-10T08:00:00.000Z', 'a new datetime starts at 09:00 in the zone')
  assert.equal(valueOnDay(null, '2026-07-10', 'datetime', NY), '2026-07-10T13:00:00.000Z')
  assert.equal(valueOnDay(null, '2026-11-10', 'date', BA), '2026-11-10')
  assert.equal(dayOfValue('2026-11-03', BA), '2026-11-03')
  assert.equal(dayOfValue('2026-11-30T23:30:00Z', BA), '2026-12-01')
  assert.equal(dayOfValue('2026-11-30T23:30:00Z', NY), '2026-11-30')
  assert.equal(dayOfValue('', BA), null)
})

// TES-803: the table's keys match the document list's: arrows and J / K move, Enter opens, Space peeks, X selects.
test('the database table: arrows move, Enter opens or edits, Space and X are left to the peek and the selection', () => {
  const at = (o: Partial<GridKeyInput>): GridKeyInput => ({ key: 'ArrowDown', mod: false, r: 1, c: 0, rows: 3, cols: 2, editable: false, toggle: false, selectable: true, ...o })
  assert.deepEqual(gridKey(at({ key: 'ArrowDown' })), { kind: 'move', r: 2, c: 0 })
  assert.deepEqual(gridKey(at({ key: 'ArrowDown', r: 2 })), { kind: 'move', r: 2, c: 0 }) // the last row stays
  assert.deepEqual(gridKey(at({ key: 'ArrowUp', r: 0 })), { kind: 'move', r: 0, c: 0 })
  assert.deepEqual(gridKey(at({ key: 'ArrowRight', c: 2 })), { kind: 'move', r: 1, c: 2 }) // the last column stays
  assert.deepEqual(gridKey(at({ key: 'End' })), { kind: 'move', r: 1, c: 2 })
  assert.deepEqual(gridKey(at({ key: 'Home', c: 2 })), { kind: 'move', r: 1, c: 0 })
  // Enter: the title and a read-only cell open the document; an editable cell edits; a checkbox cell does neither.
  assert.deepEqual(gridKey(at({ key: 'Enter' })), { kind: 'open' })
  assert.deepEqual(gridKey(at({ key: 'Enter', c: 1 })), { kind: 'open' })
  assert.deepEqual(gridKey(at({ key: 'Enter', c: 1, editable: true })), { kind: 'edit' })
  assert.deepEqual(gridKey(at({ key: 'Enter', c: 1, editable: true, toggle: true })), { kind: 'none' })
  assert.deepEqual(gridKey(at({ key: 'F2', c: 1, editable: true })), { kind: 'edit' })
  assert.deepEqual(gridKey(at({ key: 'F2', c: 1 })), { kind: 'none' })
  // Space peeks (the peek host's shortcut) everywhere but on a checkbox cell, which it ticks; X is the screen's.
  assert.deepEqual(gridKey(at({ key: ' ' })), { kind: 'none' })
  assert.deepEqual(gridKey(at({ key: ' ', c: 1, editable: true })), { kind: 'none' })
  assert.deepEqual(gridKey(at({ key: ' ', c: 1, editable: true, toggle: true })), { kind: 'toggle' })
  assert.deepEqual(gridKey(at({ key: 'x' })), { kind: 'none' })
  assert.deepEqual(gridKey(at({ key: 'j' })), { kind: 'none' })
  // ⌘A / Ctrl+A select every row where rows can be selected; other ⌘ keys are not the grid's.
  assert.deepEqual(gridKey(at({ key: 'a', mod: true })), { kind: 'selectAll' })
  assert.deepEqual(gridKey(at({ key: 'a', mod: true, selectable: false })), { kind: 'none' })
  assert.deepEqual(gridKey(at({ key: 'ArrowDown', mod: true })), { kind: 'none' })
  // Sub-pages on the title cell.
  assert.deepEqual(gridKey(at({ key: 'ArrowRight', nested: { children: true, expanded: false, parent: false } })), { kind: 'expand' })
  assert.deepEqual(gridKey(at({ key: 'ArrowLeft', nested: { children: true, expanded: true, parent: true } })), { kind: 'collapse' })
  assert.deepEqual(gridKey(at({ key: 'ArrowLeft', nested: { children: false, expanded: false, parent: true } })), { kind: 'parent' })
  assert.deepEqual(gridKey(at({ key: 'ArrowRight', nested: { children: false, expanded: false, parent: false } })), { kind: 'move', r: 1, c: 1 })
})

test('the database table: J and K step through the rows from the focused one, or start at an end', () => {
  assert.equal(stepRow(null, 4, 1), 0)
  assert.equal(stepRow(null, 4, -1), 3)
  assert.equal(stepRow(1, 4, 1), 2)
  assert.equal(stepRow(3, 4, 1), 3)
  assert.equal(stepRow(0, 4, -1), 0)
  assert.equal(stepRow(null, 0, 1), null)
  assert.deepEqual(cellOf('3:1'), { r: 3, c: 1 })
  assert.equal(cellOf('x'), null)
  assert.equal(cellOf(null), null)
})
