// TES-928: two Apps in one process, as in `separe-server demo --organization … --refresh` (the server's own and the
// throwaway instance of the seed). What is registered once per process (the form notifier, the audit of erasures)
// works for the App it is called for, not for the one made last.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { activityEvents } from './activity-helpers.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { saveFormSettings } from '../src/forms/settings.ts'

const h = await securityHarness()
const dir = mkdtempSync(join(tmpdir(), 'separe-two-apps-'))
const second = new App(loadConfig({ dataDir: dir, publicUrl: 'http://second.test' })) // made last
test.after(() => { h.cleanup(); rmSync(dir, { recursive: true, force: true }) })
const P = `/p/${h.pid}/v1`

test('a form submission is mailed, and its erasure recorded, by the App it was stored in', async (t) => {
  const errors = t.mock.method(console, 'error', () => {})
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'name', type: 'string' }], form: { enabled: true } },
  ] } } })
  assert.equal(d.status, 200, d.text)
  saveFormSettings(h.app, h.pid, 'lead', { notify: { emails: ['sales@forms.test'] } } as never)
  const r = await h.call('POST', `${P}/forms/production/lead`, { anonymous: true, body: { name: 'Jane' } })
  assert.equal(r.status, 201, r.text)
  await new Promise((done) => setImmediate(done))
  assert.deepEqual(errors.mock.calls.map((c) => c.arguments), [])
  assert.deepEqual(h.app.email.store.listMessages({ projectId: h.pid, source: ['form'] }).map((m) => m.to), [['sales@forms.test']])
  const del = await h.call('POST', `${P}/forms/production/lead/submissions/delete`, { body: { ids: [r.json.id] } })
  assert.equal(del.status, 200, del.text)
  assert.equal(activityEvents(h.app, { projectId: h.pid, action: 'submissions.erased' }).length, 1)
  assert.equal(activityEvents(second, { projectId: h.pid, action: 'submissions.erased' }).length, 0)
})
