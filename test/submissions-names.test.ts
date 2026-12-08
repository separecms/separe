// TES-659 (2026-11-28): the forms screen is Submissions, and so are its identifiers: the Studio route submissions/<form>,
// the automation triggers submission.status and submission.assigned, the step submission.update, the dashboard widget
// submissions, the notification kind submissions.assigned and the organization overview's `submissions`. Migration 022
// moves stored data that still has the old names: saved automations (every version, the trigger type, a waitFor event,
// a step filter), runs, steps, durable waits, notification switches, held digest items, the email log and the reason of
// erasures in the activity log.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { migrationSql } from './engines.ts'
import { automations } from '../src/automations/service.ts'
import { TRIGGER_TYPES } from '../src/automations/definition/registry.ts'
import { NOTIFICATION_KINDS, wantsEmail } from '../src/email/notifications.ts'
import type { AutomationDefinition } from '../src/automations/definition/types.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const PG = process.env.SEPARE_TEST_DB === 'postgres'
const sql = (name: string) => migrationSql(PG ? 'postgres' : 'sqlite', name) // in the squash record since 0.140
const now = () => new Date().toISOString()

test('the new names: triggers, the step, the notification kind; no inbox name is left', () => {
  assert.ok(TRIGGER_TYPES.includes('submission.status') && TRIGGER_TYPES.includes('submission.assigned'))
  assert.ok(![...TRIGGER_TYPES].some((t) => t.startsWith('inbox')))
  const kinds = NOTIFICATION_KINDS.map((k) => k.id)
  assert.ok(kinds.includes('submissions.assigned') && !kinds.some((k) => k.startsWith('inbox')))
})

test('migration 022 moves stored automations, runs, waits, notification switches, digests, email tags and erasures to the new names', async () => {
  const db = h.app.admin.db
  const owner = h.app.admin.listUsers()[0]
  const project = h.app.project(h.pid)
  const actx = { access: h.app.identity.access({ kind: 'user', user: owner }, h.pid), project }
  const svc = automations(h.app)
  const def = {
    id: 'lead-follow-up', title: 'Lead follow-up',
    trigger: { type: 'submission.status', to: ['resolved'], filter: '$trigger.type == "submission.status"' },
    steps: [
      { id: 'wait', type: 'waitFor', with: { event: { type: 'submission.status' }, filter: '$event.documentId == $trigger.documentId', timeout: 'P2D' } },
      { id: 'route', type: 'submission.update', with: { id: { expr: '$trigger.documentId' }, note: 'Followed up' } },
    ],
  } as unknown as AutomationDefinition
  svc.save(actx, def)
  db.prepare("UPDATE automation_versions SET definition = replace(replace(definition, 'submission.status', 'inbox.status'), 'submission.update', 'inbox.update') WHERE project_id = ? AND automation_id = ?").run(h.pid, def.id)
  db.prepare("UPDATE automations SET trigger_type = 'inbox.status' WHERE project_id = ? AND id = ?").run(h.pid, def.id)
  const at = now()
  db.prepare('INSERT INTO automation_runs (id, project_id, automation_id, version, dataset, status, dry_run, trigger_type, trigger_summary, scope, started_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('run_old', h.pid, def.id, 1, 'production', 'succeeded', 0, 'inbox.assigned', 'Assigned', JSON.stringify({ type: 'inbox.assigned', documentId: 'lead-1' }), at, at)
  db.prepare('INSERT INTO automation_steps (run_id, step_id, iteration, seq, type, status) VALUES (?,?,?,?,?,?)').run('run_old', 'route', '', 1, 'inbox.update', 'succeeded')
  db.prepare('INSERT INTO automation_waits (id, project_id, automation_id, run_id, step_id, dataset, event_type, spec, until, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('wait_old', h.pid, def.id, 'run_old', 'wait', 'production', 'inbox.status', JSON.stringify({ event: { type: 'inbox.status' }, filter: 'true' }), at, at)
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(`notify:${owner.id}`, JSON.stringify({ email: { 'inbox.assigned': false, 'comments.reply': true }, digest: { 'inbox.assigned': true } }))
  db.prepare('INSERT INTO notification_digest (id, user_id, kind, project_id, dedupe_key, item, created_at) VALUES (?,?,?,?,?,?,?)').run('dig_old', owner.id, 'inbox.assigned', h.pid, 'assign:x', '{}', at)
  db.prepare('INSERT INTO email_messages (id, project_id, status, source, sender, recipients, subject, provider, tag, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('em_old', h.pid, 'sent', 'form', 'cms@x.test', '["a@x.test"]', 'Assigned to you', 'memory', 'inbox.assigned', at, at)
  db.prepare('INSERT INTO audit_log (id, ts, project_id, actor_kind, action, details) VALUES (?,?,?,?,?,?)').run('aud_old', at, h.pid, 'user', 'submissions.erased', JSON.stringify({ count: 2, reason: 'inbox' }))

  db.exec(sql('022_submissions_names.sql'))

  const stored = (db.prepare('SELECT definition FROM automation_versions WHERE project_id = ? AND automation_id = ?').all(h.pid, def.id) as { definition: string }[]).map((r) => r.definition).join('\n')
  assert.ok(!stored.includes('inbox.'), stored)
  const got = svc.get(actx, def.id)
  assert.deepEqual([got.draft.trigger.type, (got.draft.trigger as { filter?: string }).filter, got.draft.steps.map((s) => s.type)], ['submission.status', '$trigger.type == "submission.status"', ['waitFor', 'submission.update']])
  assert.equal(((got.draft.steps[0] as unknown as { with: { event: { type: string } } }).with.event.type), 'submission.status')
  assert.equal((db.prepare('SELECT trigger_type FROM automations WHERE project_id = ? AND id = ?').get(h.pid, def.id) as { trigger_type: string }).trigger_type, 'submission.status')
  const run = db.prepare("SELECT trigger_type, scope FROM automation_runs WHERE id = 'run_old'").get() as { trigger_type: string; scope: string }
  assert.deepEqual([run.trigger_type, JSON.parse(run.scope).type], ['submission.assigned', 'submission.assigned'])
  assert.equal((db.prepare("SELECT type FROM automation_steps WHERE run_id = 'run_old'").get() as { type: string }).type, 'submission.update')
  const wait = db.prepare("SELECT event_type, spec FROM automation_waits WHERE id = 'wait_old'").get() as { event_type: string; spec: string }
  assert.deepEqual([wait.event_type, JSON.parse(wait.spec).event.type], ['submission.status', 'submission.status'])
  const prefs = JSON.parse((db.prepare('SELECT value FROM meta WHERE key = ?').get(`notify:${owner.id}`) as { value: string }).value)
  assert.deepEqual(prefs, { email: { 'submissions.assigned': false, 'comments.reply': true }, digest: { 'submissions.assigned': true } })
  assert.equal(wantsEmail(h.app, owner.id, 'submissions.assigned'), false, 'the switch the person turned off stays off')
  assert.equal((db.prepare("SELECT kind FROM notification_digest WHERE id = 'dig_old'").get() as { kind: string }).kind, 'submissions.assigned')
  assert.equal((db.prepare("SELECT tag FROM email_messages WHERE id = 'em_old'").get() as { tag: string }).tag, 'submissions.assigned')
  assert.deepEqual(JSON.parse((db.prepare("SELECT details FROM audit_log WHERE id = 'aud_old'").get() as { details: string }).details), { count: 2, reason: 'api' })

  // Running it again changes nothing (no old names are left).
  db.exec(sql('022_submissions_names.sql'))
  assert.equal((db.prepare('SELECT trigger_type FROM automations WHERE project_id = ? AND id = ?').get(h.pid, def.id) as { trigger_type: string }).trigger_type, 'submission.status')
  for (const t of ['automation_waits', 'automation_steps']) db.prepare(`DELETE FROM ${t} WHERE ${t === 'automation_waits' ? "id = 'wait_old'" : "run_id = 'run_old'"}`).run()
  db.prepare("DELETE FROM automation_runs WHERE id = 'run_old'").run()
})
