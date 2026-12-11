// TES-808: the Studio's error and state screens (admin/src/lib/state-screens.ts): which state an error puts a screen in,
// what each state says, the support details a person copies, the automatic retry's backoff, and a guard that keeps
// load failures on the one shared component (components/app/StateScreen.tsx ErrorState) instead of hand-made boxes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { MAX_AUTO_RETRIES, errorDetailRows, errorDetailsText, isChunkLoadError, retriesItself, retryDelayMs, stateCopy, stateKind, stateTone } from '../admin/src/lib/state-screens.ts'

const api = (status: number, extra: Record<string, unknown> = {}) => ({ status, code: 'x', message: 'm', ...extra })

test('error → state: network, server, not found, no access, other answers', () => {
  assert.equal(stateKind(api(0)), 'unreachable')
  assert.equal(stateKind(api(0), false), 'offline')
  assert.equal(stateKind(api(500)), 'server')
  assert.equal(stateKind(api(503)), 'server')
  assert.equal(stateKind(api(404)), 'not_found')
  assert.equal(stateKind(api(403)), 'no_access')
  assert.equal(stateKind(api(409)), 'error')
  assert.equal(stateKind(api(422)), 'error')
})

test('error → state: a crash in the Studio, and a chunk that is gone after an update', () => {
  assert.equal(stateKind(new TypeError('x is undefined')), 'crash')
  assert.equal(stateKind('a thrown string'), 'crash')
  assert.equal(stateKind(null), 'crash')
  const chunk = new TypeError('Failed to fetch dynamically imported module: https://cms.example.com/admin/assets/ReleasesPage-uJyD.js')
  assert.ok(isChunkLoadError(chunk))
  assert.ok(isChunkLoadError(new Error('Importing a module script failed.'))) // Safari
  assert.ok(isChunkLoadError(new Error('error loading dynamically imported module'))) // Firefox
  assert.equal(stateKind(chunk), 'outdated')
  assert.equal(stateKind(chunk, false), 'offline') // offline, the download failed for that reason
  assert.ok(!isChunkLoadError(new Error('Cannot read properties of undefined')))
})

test('which states retry by themselves, and which are red', () => {
  assert.deepEqual(['offline', 'unreachable', 'server'].map((k) => retriesItself(k as never)), [true, true, true])
  assert.deepEqual(['not_found', 'no_access', 'crash', 'outdated', 'error', 'unknown_address'].map((k) => retriesItself(k as never)), [false, false, false, false, false, false])
  // Errors are not alarms: only something that broke gets the red icon.
  assert.equal(stateTone('server'), 'danger')
  assert.equal(stateTone('crash'), 'danger')
  for (const k of ['offline', 'unreachable', 'not_found', 'no_access', 'outdated', 'unknown_address'] as const) assert.equal(stateTone(k), 'neutral', k)
})

test('the words of each state: a title and one sentence with the next step', () => {
  for (const k of ['offline', 'unreachable', 'server', 'not_found', 'no_access', 'outdated', 'crash', 'unknown_address', 'error'] as const) {
    const c = stateCopy(k)
    assert.ok(c.title.length > 3 && c.title.length < 60, k)
    assert.ok(c.description.length > 10, k)
    assert.ok(!/[!]/.test(c.title + c.description), `${k}: errors are not alarms`)
  }
  const missing = stateCopy('not_found', { kind: 'project', id: 'abc123' })
  assert.equal(missing.title, 'Project not found')
  assert.match(missing.description, /“abc123”/)
  assert.match(missing.description, /no access/) // the server answers 404 for a project the person may not open, too
  assert.match(stateCopy('server', { kind: 'project', id: 'p' }).description, /opening this project/)
  // Any other answer keeps the server's own words and hint.
  assert.deepEqual(stateCopy('error', { kind: 'screen' }, { status: 409, message: 'The slug is taken', hint: 'Choose another slug' }), { title: 'The slug is taken', description: 'Choose another slug' })
})

test('the support details: code, status, message, request id, address, time and version', () => {
  const time = new Date('2026-12-11T10:00:00Z')
  const err = { status: 500, code: 'internal_error', message: 'Boom', requestId: 'Rq-1' }
  assert.deepEqual(errorDetailRows(err, { address: '/admin/p/x/production/releases', time, version: 'separe-studio/0.153.0' }), [
    ['Error', 'internal_error'], ['Status', '500'], ['Message', 'Boom'], ['Request id', 'Rq-1'],
    ['Address', '/admin/p/x/production/releases'], ['Time', '2026-12-11T10:00:00.000Z'], ['Studio', 'separe-studio/0.153.0'],
  ])
  // A network failure has no status code: "No answer". The generic code "error" and missing values are left out.
  assert.deepEqual(errorDetailRows({ status: 0, code: 'error', message: 'Cannot reach the Separe server' }), [['Status', 'No answer'], ['Message', 'Cannot reach the Separe server']])
  const text = errorDetailsText(err, { time })
  assert.equal(text, 'Error: internal_error\nStatus: 500\nMessage: Boom\nRequest id: Rq-1\nTime: 2026-12-11T10:00:00.000Z')
  // A crash adds the first lines of its stack.
  const crash = new TypeError('x is undefined')
  const lines = errorDetailsText(crash).split('\n')
  assert.equal(lines[0], 'Error: TypeError')
  assert.ok(lines.length > 3 && lines.length <= 2 + 1 + 8)
})

test('the automatic retry backs off: 5, 10, 20, 40 s, then every minute, about ten minutes in all', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(retryDelayMs), [5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000])
  const total = Array.from({ length: MAX_AUTO_RETRIES }, (_, i) => retryDelayMs(i)).reduce((a, b) => a + b, 0)
  assert.ok(total >= 8 * 60_000 && total <= 15 * 60_000, String(total))
})

// ------------------------------------------------------------------------------------------------- the one component
// A screen, list, panel or field that fails to load shows ErrorState (components/app/StateScreen.tsx), not a hand-made
// red box or a red line with its own Try again. The few quiet inline notes that stay on purpose are listed here.
const ADMIN = join(import.meta.dirname, '..', 'admin', 'src')
const KEPT: Record<string, string> = {
  'components/media/folders.tsx': 'TES-791: a quiet line beside the screen’s own error, not a second box',
  'components/media/ImageEditor.tsx': 'the image of the editor canvas, not a server answer',
  'fields/GalleryInput.tsx': 'a note inside the focal point status line',
  'fields/GeopointMap.tsx': 'the map’s own states (no WebGL, an API key, the style)',
  'fields/CodeInput.tsx': 'syntax colours only; the code is saved as typed',
  'screens/plugins/PluginsSettings.tsx': 'a one-line note in a plugin row; its page shows ErrorState',
}
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : []
})

test('load failures use the one ErrorState, not hand-made boxes', () => {
  const offenders: string[] = []
  const loadWords = /could not (be )?load|could not be loaded|couldn.t load|failed to load|cannot load/i
  for (const p of files(ADMIN)) {
    const rel = relative(ADMIN, p)
    if (rel === 'components/app/StateScreen.tsx' || rel === 'lib/state-screens.ts' || KEPT[rel]) continue
    readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
      const where = `${rel}:${i + 1}`
      // A red text element or an Alert that says something could not load (the old pattern).
      if (loadWords.test(line) && !/\bErrorState\b/.test(line) && /<(p|span|li|div|Hint|AlertTitle)\b/.test(line)) offenders.push(where)
      // A hand-rolled destructive box around a query error with its own Try again.
      if (/bg-destructive\/5/.test(line) && /Try again|refetch\(\)/.test(line)) offenders.push(where)
    })
  }
  assert.deepEqual(offenders, [], 'Use ErrorState from components/app/StateScreen.tsx (title, description, onRetry, size="compact")')
})

test('ErrorState stays the one shared component: defined once, re-exported for screens and plugins', () => {
  const defs = files(ADMIN).filter((p) => /export (function|const) ErrorState\b/.test(readFileSync(p, 'utf8'))).map((p) => relative(ADMIN, p))
  assert.deepEqual(defs, ['components/app/StateScreen.tsx'])
  assert.match(readFileSync(join(ADMIN, 'components/app/common.tsx'), 'utf8'), /export \{ ErrorState, copy \} from '\.\/StateScreen'/)
})
