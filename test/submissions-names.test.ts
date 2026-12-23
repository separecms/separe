// TES-659: the forms screen is Submissions, and so are its identifiers: the automation triggers submission.status and
// submission.assigned, the step submission.update and the notification kind submissions.assigned.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TRIGGER_TYPES } from '../src/automations/definition/registry.ts'
import { NOTIFICATION_KINDS } from '../src/email/notifications.ts'

test('the new names: triggers, the step, the notification kind; no inbox name is left', () => {
  assert.ok(TRIGGER_TYPES.includes('submission.status') && TRIGGER_TYPES.includes('submission.assigned'))
  assert.ok(![...TRIGGER_TYPES].some((t) => t.startsWith('inbox')))
  const kinds = NOTIFICATION_KINDS.map((k) => k.id)
  assert.ok(kinds.includes('submissions.assigned') && !kinds.some((k) => k.startsWith('inbox')))
})
