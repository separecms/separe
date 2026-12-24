// TES-808: the Studio's error and state screens (admin/src/lib/state-screens.ts): which state an error puts a screen in,
// what each state says, the support details a person copies, the automatic retry's backoff, and a guard that keeps
// load failures on the one shared component (components/app/StateScreen.tsx ErrorState) instead of hand-made boxes.
// TES-809: the words of a failed action (ActionError), the connection state behind the offline bar
// (admin/src/lib/connection.ts), and a guard that keeps failed actions on ActionError.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { MAX_AUTO_RETRIES, actionWords, errorDetailRows, errorDetailsText, isChunkLoadError, retriesItself, retryDelayMs, stateCopy, stateKind, stateTone } from '../admin/src/lib/state-screens.ts'
import { connectionCopy, connectionState, connectionStore, reportAnswer } from '../admin/src/lib/connection.ts'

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
  assert.match(stateCopy('server', undefined, { status: 503, code: 'analytics_unavailable' }).description, /content is not affected/)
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

test('ActionError: the server’s words, the code muted, the hint; offline and an unreachable server in plain words', () => {
  const taken = { status: 409, code: 'slug_taken', message: 'The slug is taken', hint: 'Choose another slug' }
  assert.deepEqual(actionWords(taken), { message: 'The slug is taken', description: 'Choose another slug', code: 'slug_taken' })
  // The generic codes say nothing to a person and are left out.
  assert.equal(actionWords({ status: 400, code: 'error', message: 'Bad' }).code, undefined)
  // No answer: offline when the browser knows it, otherwise the server is away. Never a raw "Failed to fetch".
  const none = { status: 0, code: 'network', message: 'Failed to fetch' }
  assert.deepEqual(actionWords(none, false), { message: 'You are offline', description: 'Check your internet connection, then try again.' })
  assert.equal(actionWords(none).message, 'Cannot reach the server')
  assert.equal(actionWords(none).code, undefined)
  // A bare 500 gets the server state's words; a 500 with its own message keeps it.
  const bare = { status: 500, code: 'internal_error', message: 'Request failed with 500' }
  assert.equal(actionWords(bare).message, stateCopy('server').title)
  assert.equal(actionWords(bare).code, 'internal_error')
  assert.equal(actionWords({ status: 503, code: 'backup_failed', message: 'The disk is full' }).message, 'The disk is full')
  // describeError's words (the first problems of a 400 listed) win over the bare message; a plain string is its own message.
  assert.deepEqual(actionWords(taken, true, { title: 'Two fields are wrong', description: 'title: required' }), { message: 'Two fields are wrong', description: 'title: required', code: 'slug_taken' })
  assert.equal(actionWords('The preview URL did not answer').message, 'The preview URL did not answer')
  assert.equal(actionWords(null).message, 'Something went wrong')
})

test('the connection: the browser’s offline wins, a request without an answer makes it unreachable, any answer clears it', () => {
  assert.equal(connectionState(true, true), 'online')
  assert.equal(connectionState(false, true), 'offline')
  assert.equal(connectionState(false, false), 'offline')
  assert.equal(connectionState(true, false), 'unreachable')
  assert.equal(connectionStore.get(), 'online') // Node has no navigator.onLine: online
  assert.equal(connectionStore.server(), 'online')
  const seen: string[] = []
  const stop = connectionStore.subscribe(() => seen.push(connectionStore.get()))
  reportAnswer(false)
  reportAnswer(false) // no change, no event
  reportAnswer(true)
  stop()
  reportAnswer(false)
  reportAnswer(true)
  assert.deepEqual(seen, ['unreachable', 'online'])
  assert.deepEqual(connectionCopy('offline'), { title: 'You are offline.', description: 'Changes wait until the connection is back.' })
  assert.match(connectionCopy('unreachable').title, /Cannot reach the server/)
})

// A failed action (a save, a check, a run) shows ActionError: the message, the code muted, the hint, Details with Copy
// and an optional Retry, red only on the icon. The patterns below are the old hand-made boxes. The places that keep
// one are validation and status displays (not a server's answer to an action), each with its number of lines.
const ACTION_KEPT: Record<string, [number, string]> = {
  'components/agent/PublishDraftDialog.tsx': [1, 'the validation errors that keep a draft from being published'],
  'components/ai/AiCallPage.tsx': [1, 'a status: how a recorded AI call ended'],
  'components/ai/AiConversationPage.tsx': [1, 'a status: the error stored with a message of a conversation'],
  'components/ai/agents/RunPage.tsx': [2, 'a status: how an agent run ended (no model set up gets its next step)'],
  'components/ai/runs/RunReport.tsx': [1, 'the tint of the run report’s Failed outcome (a status)'],
  'components/app/AuthFrame.tsx': [1, 'the danger tone of the sign-in frame’s icon'],
  'components/branding/BrandCard.tsx': [1, 'the rule an uploaded brand image breaks, under its drop zone (a field validation)'],
  'components/app/CommandPaletteDialog.tsx': [1, 'a one-line note in the palette’s result list'],
  'components/app/DocumentPeek.tsx': [1, 'the one-line note of the small hover peek; the large one shows ErrorState'],
  'components/app/Notice.tsx': [1, 'the shared note box: the `bad` tone of its surface'],
  'components/automations/Canvas.tsx': [1, 'a step badge on the canvas'],
  'components/automations/RunViews.tsx': [3, 'a failed step in a run’s timeline (a status): its mark, its row and its error in one line; its ActionError is in the step'],
  'components/automations/StepDialog.tsx': [1, 'a row of the issues list that opens its step'],
  'components/dataops/BackupTargets.tsx': [2, 'a warning about the chosen target, before anything runs'],
  'components/digests/DigestsSettings.tsx': [1, 'the live preview’s validation of the edit in progress, beside the last valid preview'],
  'components/i18n/EditorControls.tsx': [2, 'a one-line note in a locale menu of the editor (Content screens keep their behaviour)'],
  'components/identity/NameFields.tsx': [1, 'a field’s own validation message'],
  'components/identity/TwoFactorPolicy.tsx': [1, 'the two-factor deadline (a status of the account: overdue)'],
  'components/access/WriteScopeEditor.tsx': [2, 'a limit that cannot be saved: a permission it cannot go with, and a filter the server refuses, next to where it is written (validation)'],
  'components/identity/roles.tsx': [1, 'the problems of a role plan, before it is saved'],
  'components/notifications/ChannelsPage.tsx': [2, 'a status: a notification channel paused or failing (the banner, and the channel’s sheet)'],
  'components/preview/PreviewCheck.tsx': [1, 'the preview check’s result: a status of the website with the steps to fix it'],
  'components/profiles/AccountProfileForm.tsx': [1, 'a field’s own validation messages'],
  'components/routing/UrlPreview.tsx': [1, 'URL conflicts found by the preview, before saving'],
  'components/reviews/DocumentReview.tsx': [1, 'a status: the review of the draft was rejected, with the reviewer’s comment'],
  'components/tasks/PublishReviews.tsx': [1, 'the validation errors that stop a publish (validation)'],
  'components/tasks/BulkDecide.tsx': [1, 'the outcome line of each task in a bulk result'],
  'components/taxonomy/TermsInput.tsx': [1, 'a missing term in the field'],
  'components/tree/PagesInput.tsx': [1, 'a missing page in the field'],
  'fields/InvalidValue.tsx': [1, 'a stored value that does not fit its field (validation)'],
  'lib/tone.ts': [1, 'the shared tone classes'],
  'screens/Auth.tsx': [1, 'a status: signed in as another person'],
  'screens/Projects.tsx': [1, 'a project card’s issue link'],
  'screens/activity/EventPage.tsx': [1, 'a status: the failure an audit event recorded'],
  'screens/automations/AutomationsPage.tsx': [1, 'the failing automations banner (a status of past runs)'],
  'screens/automations/Builder.tsx': [3, 'statuses: runs that keep failing (the banner and the alert setting) and a rejected approval'],
  'screens/backups/BackupsPanel.tsx': [1, 'a status: what is wrong with the backups'],
  'screens/backups/RestoreDialog.tsx': [1, 'a status: the server has not come back yet after a restore'],
  'screens/dataops/BackupsSettings.tsx': [1, 'a status: how a schedule’s last run ended'],
  'screens/dataops/SnapshotPage.tsx': [1, 'a status: the snapshot is missing'],
  'screens/editor/DataIntegrity.tsx': [1, 'invalid values found in the content (validation)'],
  'screens/email/EmailLog.tsx': [1, 'the error column of a sent email'],
  'screens/email/MailLog.tsx': [1, 'the error column of a sent email'],
  'screens/email/TransportStatusCard.tsx': [1, 'a status: the saved transport cannot send (the server, an organization, a project)'],
  'screens/firewall/ListsCard.tsx': [1, 'the sources that failed, inside an update’s result'],
  'screens/i18n/RedirectsSettings.tsx': [1, 'a redirect loop found in the rules (validation)'],
  'screens/instance/AllowedAddressesPage.tsx': [1, 'the answer to an address that is none, at its field (validation)'],
  'screens/instance/LlmConnections.tsx': [1, 'a status: the saved model cannot answer'],
  'screens/instance/MessageLog.tsx': [1, 'the error column of a failed message'],
  'screens/instance/UpdatesPage.tsx': [1, 'a status: the running version is deprecated'],
  'screens/instance/UpdaterPanel.tsx': [1, 'a status: the updater does not answer (with the steps to start it)'],
  'screens/organizations/OrgMembers.tsx': [1, 'a rule: the last admin cannot leave'],
  'screens/schema/FieldTree.tsx': [1, 'the Deprecated badge'],
  'screens/schema/SchemaPage.tsx': [1, 'structure problems found in the schema (validation)'],
  'screens/schema/builder/FieldRows.tsx': [1, 'a field row badge'],
  'screens/schema/builder/FieldSettings.tsx': [1, 'the field’s problems (validation)'],
  'screens/schema/builder/TypeBuilder.tsx': [1, 'the type’s problems (validation)'],
  'screens/organizations/sso/SetupSteps.tsx': [1, 'a status: what the last test sign-in at the provider found, with its reason and reference'],
  'screens/schema/builder/TypeSettings.tsx': [1, 'the type’s problems (validation)'],
  'screens/schema/dialogs.tsx': [2, 'breaking changes in a schema review, and the force switch'],
  'screens/schema/wizard/NewTypeWizard.tsx': [1, 'the new type’s problems (validation)'],
  'screens/settings/CustomFeeds.tsx': [1, 'fields the schema does not have (validation)'],
  'screens/setup/SetupWizard.tsx': [1, 'a status: the setup token in the address is wrong'],
  'screens/structure/Inspector.tsx': [1, 'the inline count of a structure item'],
  'screens/structure/StructureSettings.tsx': [1, 'structure problems found in the JSON (validation)'],
  'screens/taxonomy/ImportDialog.tsx': [2, 'the rows of an import that do not fit (validation)'],
  'screens/translation/PublishTranslationsDialog.tsx': [1, 'the translations that cannot be published yet (validation)'],
  'screens/releases/ReleaseDocuments.tsx': [1, 'the validation errors that keep a document of a release from being published'],
}

test('failed actions use the one ActionError, not hand-made red boxes', () => {
  const alert = /Alert variant="destructive"|<Notice\b[^>]*\btone=(?:"bad"|\{[^}]*'bad')/
  const box = /(?:^|[^:\w\-[])bg-destructive\/(?:5|10)\b/
  const message = /describeError\(|\b(?:err|error|e)\??\.(?:message|title)\b|\.error\??\.message\b|as Error\)\.message/
  const found = new Map<string, number>()
  for (const p of files(ADMIN)) {
    const rel = relative(ADMIN, p)
    if (rel.startsWith('components/ui/') || rel === 'components/app/StateScreen.tsx') continue
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      // A destructive Alert, a Notice in the `bad` tone, a red-tinted box, or a red line that shows an error's message.
      if (alert.test(line) || box.test(line) || (/text-destructive/.test(line) && message.test(line) && /<(p|span|div|li|dd)\b/.test(line))) found.set(rel, (found.get(rel) ?? 0) + 1)
    }
  }
  const extra = [...found].filter(([rel, n]) => n > (ACTION_KEPT[rel]?.[0] ?? 0)).map(([rel, n]) => `${rel} (${n})`)
  assert.deepEqual(extra, [], 'Show a failed action with ActionError from components/app/StateScreen.tsx (error, title, onRetry); a validation or status display that stays goes in ACTION_KEPT with its reason')
  const stale = Object.keys(ACTION_KEPT).filter((rel) => !found.has(rel))
  assert.deepEqual(stale, [], 'These files no longer have the pattern: remove them from ACTION_KEPT')
})

test('ErrorState, ActionError and the connection bar stay shared: defined once, re-exported for screens and plugins', () => {
  for (const name of ['ErrorState', 'ActionError', 'ConnectionBar']) {
    const defs = files(ADMIN).filter((p) => new RegExp(`export (function|const) ${name}\\b`).test(readFileSync(p, 'utf8'))).map((p) => relative(ADMIN, p))
    assert.deepEqual(defs, ['components/app/StateScreen.tsx'], name)
  }
  assert.match(readFileSync(join(ADMIN, 'components/app/common.tsx'), 'utf8'), /export \{ ActionError, ErrorState, copy \} from '\.\/StateScreen'/)
})
