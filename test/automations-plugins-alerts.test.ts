// TES-281 (0.10, WS-K): plugin step types (registration per project, isolation, timeouts and cancel, secrets only in
// x-secret fields, dry-run behaviour, no store access) and failure alerts (streaks, dry and cancelled runs, email
// recipients, the signed webhook through the SSRF guard, acknowledge with its denials, the API, MCP and the
// Automation.alert field). Runs on SQLite, and on Postgres with SEPARE_DATABASE_URL=… SEPARE_DATABASE_SCHEMA='t_*'.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHmac } from 'node:crypto'
import { securityHarness } from './security-helpers.ts'
import { definePlugin, defineStep } from '../sdk/schema.js'
import { automations } from '../src/automations/service.ts'
import { automationAlerts, alertRecipients } from '../src/automations/alerts.ts'
import { Mailer, MemoryTransport } from '../src/email/mailer.ts'
import { limits } from '../src/automations/engine.ts' // 0.17: constants instead of env tunables
limits.inlineMs = 2000
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
const { app, call, pid } = h
const svc = automations(app)
const mail = new MemoryTransport()
app.identity.mailer = new Mailer(mail, 'Separe <no-reply@cms.test>')
const A = `/v1/projects/${pid}`

// A local endpoint for webhooks and plugin fetches.
const hits: { url: string; body: string; headers: IncomingMessage['headers'] }[] = []
const server = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => { hits.push({ url: req.url ?? '', body, headers: req.headers }); res.writeHead(req.url === '/fail' ? 500 : 200, { 'content-type': 'application/json' }).end('{"ok":true}') })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
test.after(() => { server.closeAllConnections(); server.close(); svc.engine.stop(); h.cleanup() })

// ------------------------------------------------------------------------------------------------ the test plugin
const seen: { keys?: string[]; aborted?: unknown; dry?: boolean } = {}
const stepsPlugin = definePlugin({
  name: 'test-steps', version: '1.0.0', title: 'Test steps',
  options: [{ name: 'greeting', type: 'string', initialValue: 'hi' }],
  automationSteps: [
    defineStep({
      name: 'echo', title: 'Echo', summary: 'Repeat the text it gets.', description: 'Returns its input and what the context holds.', sideEffect: 'none', dryRun: 'run',
      withSchema: { type: 'object', properties: { text: { type: 'string', title: 'Text', 'x-ui': 'textarea' } } }, outputSchema: { type: 'object' },
      run(ctx: any, input: any) {
        seen.keys = Object.keys(ctx).sort()
        return { text: input.text, greeting: ctx.options.greeting, ids: { run: ctx.run, automation: ctx.automation, project: ctx.project, dataset: ctx.dataset, step: ctx.step }, dryRun: ctx.dryRun, key: ctx.idempotencyKey }
      },
    }),
    defineStep({
      name: 'boom', title: 'Boom', description: 'Always throws an error.', sideEffect: 'none', dryRun: 'run',
      withSchema: { type: 'object' }, outputSchema: { type: 'object' },
      run() { throw new Error('kaput') },
    }),
    defineStep({
      name: 'wait', title: 'Wait', description: 'Waits until its signal aborts.', sideEffect: 'none', dryRun: 'run',
      withSchema: { type: 'object' }, outputSchema: { type: 'object' },
      run(ctx: any) {
        return new Promise((resolve) => ctx.signal.addEventListener('abort', () => { seen.aborted = ctx.signal.reason?.code ?? true; resolve({ aborted: true }) }))
      },
    }),
    defineStep({
      name: 'send', title: 'Send', description: 'POSTs to a URL; simulated in dry runs.', sideEffect: 'external', dryRun: 'simulate',
      withSchema: { type: 'object', required: ['url'], properties: { url: { type: 'string' } } }, outputSchema: { type: 'object' },
      async run(ctx: any, input: any) {
        seen.dry = ctx.dryRun
        try {
          const res = await ctx.fetch(input.url, { method: 'POST', body: '{}' })
          return { status: res.status }
        } catch (e: any) { return { refused: e.code } }
      },
    }),
    defineStep({
      name: 'mail', title: 'Mail', description: 'Sends an email through ctx.email (WS-N).', sideEffect: 'external', dryRun: 'simulate',
      withSchema: { type: 'object', required: ['to'], properties: { to: { type: 'string' } } }, outputSchema: { type: 'object' },
      async run(ctx: any, input: any) {
        try { return await ctx.email.send({ to: input.to, subject: 'From a plugin', text: 'Hello from the plugin.' }) } catch (e: any) { return { refused: e.code } }
      },
    }),
    defineStep({
      name: 'secret', title: 'Secret', description: 'Reads a secret from an x-secret field.', sideEffect: 'external', dryRun: 'skip', mockOutput: { got: 'mock' },
      withSchema: { type: 'object', properties: { url: { type: 'string', 'x-secret': true }, note: { type: 'string' } } }, outputSchema: { type: 'object' },
      run(ctx: any, input: any) {
        let other: string | undefined
        try { ctx.secret('OTHER_SECRET') } catch (e: any) { other = e.code }
        return { placeholder: input.url, got: ctx.secret(input.url), byName: ctx.secret('STEP_URL').length, other }
      },
    }),
  ],
})
await app.plugins.register([stepsPlugin])
const other = (await call('POST', '/v1/projects', { body: { name: 'Other' } })).json.project
assert.equal((await call('PATCH', `/v1/projects/${other.id}/plugins`, { body: { plugins: { 'test-steps': false } } })).status, 200)
const otherToken = await h.token(['automations:read', 'automations:write', 'automations:run'], {}, other.id)
const admin = await h.member('admin@alerts.test', 'admin')
const editor = await h.member('editor@alerts.test', 'editor')
const viewer = await h.member('viewer@alerts.test', 'viewer')
const readTok = await h.token(['automations:read'])
const writeTok = await h.token(['automations:read', 'automations:write'])

async function save(def: Record<string, unknown>, enable = true, path = A, opts: { token?: string } = {}) {
  const r = await call('PUT', `${path}/automations/${def.id}`, { ...opts, body: { definition: def } })
  assert.equal(r.status, 200, r.text)
  if (enable) assert.equal((await call('PATCH', `${path}/automations/${def.id}`, { ...opts, body: { enabled: true } })).status, 200)
  return r.json
}
async function run(id: string, input: unknown = {}, path = A, opts: { token?: string } = {}) {
  const r = await call('POST', `${path}/automations/${id}/run`, { ...opts, body: { input } })
  assert.equal(r.status, 202, r.text)
  await svc.engine.idle()
  return (await call('GET', `${path}/automation-runs/${r.json.id}`, opts)).json
}

// ------------------------------------------------------------------------------------------------ plugin steps
test('plugin steps: listed per project, run with options and ids only, no store or content access', async () => {
  const types = (await call('GET', `${A}/automations/step-types`)).json.stepTypes
  const echo = types.find((t: any) => t.type === 'plugin:test-steps/echo')
  assert.ok(echo, 'listed where the plugin is enabled')
  assert.equal(echo.group, 'plugin')
  assert.deepEqual(echo.plugin, { name: 'test-steps', title: 'Test steps' })
  assert.match(echo.description, /\(plugin: test-steps\)$/)
  // TES-857: the sentence for people and the form hints reach the Studio as the plugin wrote them; a step without a summary has none.
  assert.equal(echo.summary, 'Repeat the text it gets.')
  assert.deepEqual(echo.withSchema.properties.text, { type: 'string', title: 'Text', 'x-ui': 'textarea' })
  assert.equal(types.find((t: any) => t.type === 'plugin:test-steps/boom').summary, undefined)
  const otherTypes = (await call('GET', `/v1/projects/${other.id}/automations/step-types`, { token: otherToken })).json.stepTypes
  assert.ok(!otherTypes.some((t: any) => t.type.startsWith('plugin:test-steps/')), 'not listed where the plugin is disabled')
  assert.deepEqual((await call('GET', `${A}/plugins/test-steps`)).json.plugin.provides.automationSteps.slice(0, 2), ['plugin:test-steps/echo', 'plugin:test-steps/boom'])

  await save({ id: 'echo', title: 'Echo', trigger: { type: 'manual' }, steps: [{ id: 'e', type: 'plugin:test-steps/echo', with: { text: { expr: '$trigger.input.t' } } }] })
  const r = await run('echo', { t: 'hello' })
  assert.equal(r.status, 'succeeded', JSON.stringify(r))
  const out = r.steps[0].output
  assert.equal(out.text, 'hello')
  assert.equal(out.greeting, 'hi')
  assert.deepEqual(out.ids, { run: r.id, automation: 'echo', project: pid, dataset: 'production', step: 'e' })
  assert.equal(out.dryRun, false)
  assert.equal(out.key, `${r.id}:e:1`)
  assert.deepEqual(seen.keys, ['attempt', 'automation', 'context', 'dataset', 'dryRun', 'email', 'fetch', 'idempotencyKey', 'log', 'options', 'project', 'run', 'secret', 'signal', 'step', 'transactionId'])
})

test('plugin steps: ctx.email sends through the project pipeline and the email log, never in a dry run', async () => {
  const def = { id: 'mailer-step', title: 'Mailer', trigger: { type: 'manual' }, steps: [{ id: 'm', type: 'plugin:test-steps/mail', with: { to: 'plugin@site.test' } }] }
  const dry = await call('POST', `${A}/automations/dry-run`, { body: { definition: def } })
  assert.equal(dry.json.steps[0].output.refused, 'dry_run_side_effect')
  await save(def)
  const before = mail.sent.length
  const r = await run('mailer-step')
  assert.equal(r.status, 'succeeded', JSON.stringify(r))
  const out = r.steps[0].output
  assert.equal(out.status, 'sent')
  assert.equal(mail.sent.length, before + 1)
  assert.equal(mail.sent.at(-1)!.to, 'plugin@site.test')
  const log = await call('GET', `${A}/email/messages?runId=${r.id}`)
  assert.equal(log.json.messages[0].id, out.id)
  assert.equal(log.json.messages[0].source, 'plugin')
  assert.equal(log.json.messages[0].ref.plugin, 'test-steps')
})

test('plugin steps: a project without the plugin gets unknown_step_type with a hint to enable it (validate, save, run)', async () => {
  const def = { id: 'echo-other', title: 'Echo', trigger: { type: 'manual' }, steps: [{ id: 'e', type: 'plugin:test-steps/echo', with: { text: 'x' } }] }
  const v = (await call('POST', `/v1/projects/${other.id}/automations/validate`, { token: otherToken, body: { definition: def } })).json
  assert.equal(v.valid, false)
  const issue = v.issues.find((i: any) => i.code === 'unknown_step_type')
  assert.ok(issue, JSON.stringify(v.issues))
  assert.match(issue.hint, /Enable the plugin "test-steps"/)
  const saved = await call('PUT', `/v1/projects/${other.id}/automations/echo-other`, { token: otherToken, body: { definition: def } })
  assert.equal(saved.status, 400)
  assert.equal(saved.json.error.code, 'invalid_automation')
  // Not installed at all.
  const missing = (await call('POST', `${A}/automations/validate`, { body: { definition: { ...def, steps: [{ id: 'e', type: 'plugin:nope/x' }] } } })).json
  assert.equal(missing.issues[0].code, 'unknown_step_type')
  assert.match(missing.issues[0].hint, /not installed/)
  // Enabled when saved, disabled later: the run fails cleanly.
  await save({ ...def, id: 'echo-later' })
  assert.equal((await call('PATCH', `${A}/plugins`, { body: { plugins: { 'test-steps': false } } })).status, 200)
  try {
    const r = await run('echo-later')
    assert.equal(r.status, 'failed')
    assert.equal(r.error.code, 'unknown_step_type')
  } finally { assert.equal((await call('PATCH', `${A}/plugins`, { body: { plugins: { 'test-steps': true } } })).status, 200) }
})

test('plugin steps: a throw fails the step with plugin_step_failed, is recorded in health, and the server carries on', async () => {
  await save({ id: 'boom', title: 'Boom', trigger: { type: 'manual' }, steps: [{ id: 'b', type: 'plugin:test-steps/boom' }] })
  const failures = app.plugins.plugins.get('test-steps')!.health.failures
  const r = await run('boom')
  assert.equal(r.status, 'failed')
  assert.equal(r.error.code, 'plugin_step_failed')
  assert.match(r.error.message, /kaput/)
  assert.equal(r.steps[0].error.code, 'plugin_step_failed')
  assert.ok(r.steps[0].error.hint)
  assert.equal(app.plugins.plugins.get('test-steps')!.health.failures, failures + 1)
  assert.equal((await call('GET', '/healthz')).status, 200)
})

test('plugin steps: the signal aborts on the step timeout and on cancel', async () => {
  seen.aborted = undefined
  await save({ id: 'slow', title: 'Slow', trigger: { type: 'manual' }, steps: [{ id: 'w', type: 'plugin:test-steps/wait', timeoutSeconds: 1 }] })
  const r = await run('slow')
  assert.equal(r.status, 'failed')
  assert.equal(r.error.code, 'step_timeout')
  assert.equal(seen.aborted, 'step_timeout')

  seen.aborted = undefined
  await save({ id: 'cancel-me', title: 'Cancel', trigger: { type: 'manual' }, steps: [{ id: 'w', type: 'plugin:test-steps/wait', timeoutSeconds: 30 }] })
  limits.inlineMs = 20
  try {
    const started = await call('POST', `${A}/automations/cancel-me/run`, { body: {} })
    assert.equal(started.json.status, 'running')
    assert.equal((await call('POST', `${A}/automation-runs/${started.json.id}/cancel`, { body: {} })).status, 200)
    await svc.engine.idle()
    assert.equal(seen.aborted, 'run_cancelled')
    assert.equal((await call('GET', `${A}/automation-runs/${started.json.id}`)).json.status, 'cancelled')
  } finally { limits.inlineMs = 2000 }
})

test('plugin steps: secrets only through x-secret fields; never in the run log', async () => {
  assert.equal((await call('PUT', `${A}/automation-secrets/STEP_URL`, { body: { value: 'https://hooks.example.test/T000/secret-path' } })).status, 201)
  assert.equal((await call('PUT', `${A}/automation-secrets/OTHER_SECRET`, { body: { value: 'other-secret-value' } })).status, 201)
  // A secret in a field without x-secret is refused by validation.
  const bad = (await call('POST', `${A}/automations/validate`, { body: { definition: { id: 'sec', title: 'S', trigger: { type: 'manual' }, steps: [{ id: 's', type: 'plugin:test-steps/secret', with: { note: { secret: 'OTHER_SECRET' } } }] } } })).json
  assert.equal(bad.valid, false)
  assert.ok(bad.issues.some((i: any) => i.code === 'secret_not_allowed' && i.path.includes('note')), JSON.stringify(bad.issues))
  await save({ id: 'sec', title: 'S', trigger: { type: 'manual' }, steps: [{ id: 's', type: 'plugin:test-steps/secret', with: { url: { secret: 'STEP_URL' }, note: 'plain' } }] })
  const r = await run('sec')
  assert.equal(r.status, 'succeeded', JSON.stringify(r))
  const o = r.steps[0].output
  assert.equal(o.placeholder, '[secret:STEP_URL]')
  assert.equal(o.got, '[secret:STEP_URL]', 'the plain value was read and scrubbed from the output')
  assert.equal(o.byName, 'https://hooks.example.test/T000/secret-path'.length)
  assert.equal(o.other, 'secret_not_allowed', 'a secret the step does not reference cannot be read')
  assert.ok(!JSON.stringify(r).includes('secret-path'))
})

test('plugin steps: dry runs follow dryRun (run, simulate with GET-only fetch, skip with mockOutput)', async () => {
  const def = { id: 'dry', title: 'Dry', trigger: { type: 'manual' }, steps: [
    { id: 'e', type: 'plugin:test-steps/echo', with: { text: 'x' } },
    { id: 'send', type: 'plugin:test-steps/send', with: { url: `${base}/dry` } },
    { id: 's', type: 'plugin:test-steps/secret', with: { url: { secret: 'STEP_URL' } } },
  ] }
  const before = hits.length
  const r = (await call('POST', `${A}/automations/dry-run`, { body: { definition: def } })).json
  assert.equal(r.status, 'succeeded', JSON.stringify(r))
  assert.equal(r.steps[0].dryRun, 'ran')
  assert.equal(r.steps[0].output.dryRun, true)
  assert.equal(r.steps[1].dryRun, 'simulated')
  assert.deepEqual(r.steps[1].output, { refused: 'dry_run_side_effect' })
  assert.equal(seen.dry, true)
  assert.equal(r.steps[2].dryRun, 'skipped')
  assert.deepEqual(r.steps[2].output, { got: 'mock', mocked: true })
  assert.equal(hits.length, before, 'nothing was sent')
  // A real run of the simulate step does send, through the guard, with an Idempotency-Key.
  await save({ id: 'send', title: 'Send', trigger: { type: 'manual' }, steps: [{ id: 'send', type: 'plugin:test-steps/send', with: { url: `${base}/real` } }] })
  const real = await run('send')
  assert.deepEqual(real.steps[0].output, { status: 200 })
  const hit = hits.find((x) => x.url === '/real')!
  assert.equal(hit.headers['idempotency-key'], `${real.id}:send:1`)
  // The SSRF guard applies to ctx.fetch.
  process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '0'
  try { assert.deepEqual((await run('send')).steps[0].output, { refused: 'private_address' }) } finally { process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' }
})

test('plugin steps: invalid definitions do not load the plugin', async () => {
  const errors = app.plugins.loadErrors.length
  await app.plugins.register([{ name: 'bad-steps', version: '1.0.0', automationSteps: [{ name: 'Bad Name', title: 'x', description: 'xxxxxxxxxxxx', sideEffect: 'none', dryRun: 'run', withSchema: { type: 'object' }, outputSchema: {}, run() {} }] } as never])
  assert.equal(app.plugins.loadErrors.length, errors + 1)
  assert.match(app.plugins.loadErrors.at(-1)!.message, /step name/)
  assert.ok(!app.plugins.plugins.has('bad-steps'))
  assert.throws(() => defineStep({ name: 'x', title: 'X', description: 'does things', sideEffect: 'external', dryRun: 'run', withSchema: { type: 'object' }, outputSchema: {}, run() {} } as never), /cannot use dryRun "run"/)
  // TES-857: a summary is one sentence for people, at most 200 characters.
  assert.throws(() => defineStep({ name: 'x', title: 'X', summary: 'x'.repeat(201), description: 'does things', sideEffect: 'none', dryRun: 'run', withSchema: { type: 'object' }, outputSchema: {}, run() {} } as never), /summary must be one sentence/)
  await app.plugins.register([{ name: 'bad-summary', version: '1.0.0', automationSteps: [{ name: 'x', title: 'X', summary: '', description: 'does things', sideEffect: 'none', dryRun: 'run', withSchema: { type: 'object' }, outputSchema: {}, run() {} }] } as never])
  assert.match(app.plugins.loadErrors.at(-1)!.message, /summary must be one sentence/)
  assert.ok(!app.plugins.plugins.has('bad-summary'))
})

// ------------------------------------------------------------------------------------------------ alerts
const flaky = (alerts: Record<string, unknown>, id = 'flaky') => ({
  id, title: 'Flaky', trigger: { type: 'manual' }, settings: { alerts },
  steps: [
    { id: 'check', type: 'if', with: { condition: { expr: '$trigger.input.fail == true' } }, then: ['boom'] },
    { id: 'boom', type: 'fail', with: { message: 'asked to fail', code: 'asked_to_fail' } },
  ],
})
const alertsOf = async (state?: string, token?: string) => (await call('GET', `${A}/automation-alerts${state ? `?state=${state}` : ''}`, token ? { token } : {})).json.alerts

test('alerts: open on the N-th failure in a row, notify once (email + signed webhook), resolve on success, open again', async () => {
  assert.equal((await call('PUT', `${A}/automation-secrets/ALERTS_WEBHOOK_SECRET`, { body: { value: 'alert-signing-secret-123', hosts: ['127.0.0.1'] } })).status, 201) // TES-450: hosts
  await save(flaky({ afterFailures: 2, notify: { roles: ['admin'], users: [editor.user.id] }, webhook: `${base}/alert` }))
  mail.sent.length = 0
  const hooksBefore = hits.filter((x) => x.url === '/alert').length

  const r1 = await run('flaky', { fail: true })
  assert.equal(r1.status, 'failed')
  assert.equal((await call('GET', `${A}/automations/flaky`)).json.alert, null, 'one failure is not enough')
  assert.deepEqual(await alertsOf(), [])

  const r2 = await run('flaky', { fail: true })
  await automationAlerts(app).idle()
  const [alert] = await alertsOf()
  assert.equal(alert.automationId, 'flaky')
  assert.equal(alert.title, 'Flaky')
  assert.equal(alert.state, 'open')
  assert.equal(alert.failures, 2)
  assert.equal(alert.lastRunId, r2.id)
  assert.equal(alert.error.code, 'asked_to_fail')
  assert.equal(alert.error.stepId, 'boom')
  assert.deepEqual(alert.notified.email.map((e: any) => e.to).sort(), ['admin@alerts.test', 'editor@alerts.test'])
  assert.deepEqual(alert.notified.webhook, { ok: true, status: 200 })
  const a = (await call('GET', `${A}/automations/flaky`)).json.alert
  // TES-301: Automation.alert carries the last error and its run, so the list banner can show it and link there.
  assert.deepEqual(a, { state: 'open', since: alert.since, failures: 2, error: alert.error, lastRunId: r2.id, lastFailureAt: alert.lastFailureAt, acknowledgedBy: null, acknowledgedAt: null })
  assert.equal((await call('GET', `${A}/automations`)).json.automations.find((x: { id: string }) => x.id === 'flaky').alert.lastRunId, r2.id)
  // TES-774: each failed run is also the activity entry automation.run.failed, which the Inbox emails to the automation's
  // maker (src/inbox/events.ts); the alert's own emails are these.
  const alertMails = () => mail.sent.filter((m) => /Automation failing/.test(m.subject))
  assert.deepEqual(alertMails().map((m) => m.to).sort(), ['admin@alerts.test', 'editor@alerts.test'])
  assert.match(alertMails()[0].subject, /Automation failing: Flaky/)
  assert.match(alertMails()[0].text, /asked_to_fail/)
  const hook = hits.filter((x) => x.url === '/alert')
  assert.equal(hook.length, hooksBefore + 1)
  const sent = hook.at(-1)!
  const body = JSON.parse(sent.body)
  assert.equal(body.automation.id, 'flaky')
  assert.equal(body.run.id, r2.id)
  assert.equal(body.failures, 2)
  assert.equal(body.error.code, 'asked_to_fail')
  const sig = String(sent.headers['separe-signature'])
  const [t, v1] = sig.split(',').map((p) => p.split('=')[1])
  assert.equal(v1, createHmac('sha256', 'alert-signing-secret-123').update(`${t}.${sent.body}`).digest('hex'))
  assert.equal(sent.headers['separe-automation-id'], 'flaky')

  // A third failure updates the count, sends nothing.
  await run('flaky', { fail: true })
  await automationAlerts(app).idle()
  assert.equal((await alertsOf())[0].failures, 3)
  assert.equal(alertMails().length, 2)
  assert.equal(hits.filter((x) => x.url === '/alert').length, hooksBefore + 1)

  // Success resolves it.
  const ok = await run('flaky', { fail: false })
  assert.equal(ok.status, 'succeeded')
  assert.deepEqual(await alertsOf(), [])
  const [resolved] = await alertsOf('resolved')
  assert.equal(resolved.state, 'resolved')
  assert.equal(resolved.resolvedRunId, ok.id)
  assert.equal((await call('GET', `${A}/automations/flaky`)).json.alert, null)

  // The next streak opens it again and notifies again.
  await run('flaky', { fail: true })
  await run('flaky', { fail: true })
  await automationAlerts(app).idle()
  assert.equal((await alertsOf())[0].state, 'open')
  assert.equal(alertMails().length, 4)
})

// TES-845 (owner, 2026-12-15): a failure that sends the alert email does not also send the Inbox email to the same
// people; their Inbox row stays. A failure while the alert is open (no alert email) sends the Inbox email again.
test('alerts: who gets the alert email gets no Inbox email for the same failure, only the Inbox row', async () => {
  const flush = () => new Promise((r) => setTimeout(r, 20))
  await save(flaky({ afterFailures: 1, notify: { roles: ['owner'] } }, 'once'))
  const inboxMails = () => mail.sent.filter((m) => m.to === 'owner@sec.test' && /^Automation run failed/.test(m.subject))
  const alertMails = () => mail.sent.filter((m) => m.to === 'owner@sec.test' && /Automation failing: Flaky/.test(m.subject))
  const rows = async () => (await call('GET', `${A}/inbox?tab=updates&limit=200`)).json.items.filter((x: any) => x.kind === 'automations.failed' && JSON.stringify(x).includes('automations/once'))
  mail.sent.length = 0
  const r1 = await run('once', { fail: true })
  await automationAlerts(app).idle(); await flush()
  assert.equal(alertMails().length, 1, 'the alert opened and emailed the owner')
  assert.equal(inboxMails().length, 0, 'no second email about the same failure')
  assert.ok((await rows()).length >= 1, 'the Inbox row is there')
  // The alert stays open: the next failure sends no alert email, so the Inbox email goes out.
  const r2 = await run('once', { fail: true })
  assert.notEqual(r2.id, r1.id)
  await automationAlerts(app).idle(); await flush()
  assert.equal(alertMails().length, 1)
  assert.equal(inboxMails().length, 1, 'a failure without an alert email is emailed by the Inbox')
  assert.equal((await run('once', { fail: false })).status, 'succeeded') // resolves it: the later tests count open alerts
})

test('alerts: dry runs and cancelled runs do not count; automations without settings.alerts have no alert', async () => {
  await save(flaky({ afterFailures: 1 }, 'quiet'))
  for (let i = 0; i < 3; i++) {
    const d = (await call('POST', `${A}/automations/dry-run`, { body: { id: 'quiet', sample: { input: { fail: true } } } })).json
    assert.equal(d.status, 'failed')
  }
  assert.equal((await call('GET', `${A}/automations/quiet`)).json.alert, null, 'dry runs never open an alert')
  // A cancelled run neither counts nor resets.
  await save({ id: 'waits', title: 'Waits', trigger: { type: 'manual' }, settings: { alerts: { afterFailures: 1 } }, steps: [{ id: 'd', type: 'delay', with: { duration: 'PT1H' } }] })
  const w = await run('waits')
  assert.equal(w.status, 'waiting')
  assert.equal((await call('POST', `${A}/automation-runs/${w.id}/cancel`, { body: {} })).status, 200)
  assert.equal((await call('GET', `${A}/automations/waits`)).json.alert, null)
  assert.equal(automationAlerts(app).store.get(pid, 'waits'), undefined)
  // No settings.alerts: failures are not tracked.
  await save({ ...flaky({}, 'untracked'), settings: {} })
  await run('untracked', { fail: true })
  assert.equal(automationAlerts(app).store.get(pid, 'untracked'), undefined)
})

test('alerts: acknowledge needs automations:write in the project; viewer, editor, read token and other project are denied', async () => {
  const path = `${A}/automation-alerts/flaky/acknowledge`
  assert.equal((await call('GET', `${A}/automation-alerts`, { anonymous: true })).status, 401)
  assert.ok([401, 403].includes((await call('POST', path, { anonymous: true })).status))
  assert.equal((await call('POST', path, { cookie: viewer.cookie, csrf: viewer.csrf })).status, 403)
  const ed = await call('POST', path, { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(ed.status, 403)
  assert.equal(ed.json.error.details.required, 'automations:write')
  assert.equal((await call('POST', path, { token: readTok })).status, 403)
  const cross = await call('POST', path, { token: otherToken })
  assert.ok([403, 404].includes(cross.status), `another project's token: ${cross.status}`)
  assert.equal((await call('POST', `/v1/projects/${other.id}/automation-alerts/flaky/acknowledge`, { token: otherToken })).status, 404, 'the other project has no such automation')
  // Viewers cannot list either; a read token can.
  assert.equal((await call('GET', `${A}/automation-alerts`, { cookie: viewer.cookie })).status, 403)
  assert.equal((await alertsOf(undefined, readTok)).length, 1)
  assert.equal((await call('GET', `${A}/automation-alerts?state=nope`)).status, 400)

  const ack = await call('POST', path, { token: writeTok })
  assert.equal(ack.status, 200, ack.text)
  assert.equal(ack.json.state, 'acknowledged')
  assert.ok(ack.json.acknowledgedBy && ack.json.acknowledgedAt)
  assert.equal((await call('POST', path, { token: writeTok })).json.acknowledgedAt, ack.json.acknowledgedAt, 'acknowledging twice is a no-op')
  assert.equal((await call('GET', `${A}/automations/flaky`)).json.alert.state, 'acknowledged')
  assert.equal((await alertsOf('acknowledged')).length, 1)
  const none = await call('POST', `${A}/automation-alerts/quiet/acknowledge`, { token: writeTok })
  assert.equal(none.status, 409)
  assert.equal(none.json.error.code, 'no_open_alert')
  assert.equal((await call('POST', `${A}/automation-alerts/missing/acknowledge`, { token: writeTok })).status, 404)
  // An acknowledged alert still resolves on success.
  await run('flaky', { fail: false })
  assert.equal((await call('GET', `${A}/automations/flaky`)).json.alert, null)
})

test('alerts: the webhook goes through the SSRF guard; a missing signing secret is reported, not sent', async () => {
  process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '0'
  try {
    await save(flaky({ webhook: `${base}/ssrf` }, 'ssrf'))
    await run('ssrf', { fail: true })
    await automationAlerts(app).idle()
    const a = (await alertsOf()).find((x: any) => x.automationId === 'ssrf')
    assert.equal(a.notified.webhook.ok, false)
    assert.match(a.notified.webhook.error, /private_address/)
    assert.ok(!hits.some((x) => x.url === '/ssrf'))
  } finally { process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' }
  // TES-450: the signing secret goes only to the hosts it allows.
  assert.equal((await call('PUT', `${A}/automation-secrets/ALERTS_WEBHOOK_SECRET`, { body: { hosts: ['alerts.example.com'] } })).status, 200)
  await save(flaky({ webhook: `${base}/elsewhere` }, 'elsewhere'))
  await run('elsewhere', { fail: true })
  await automationAlerts(app).idle()
  const other = (await alertsOf()).find((x: any) => x.automationId === 'elsewhere')
  assert.equal(other.notified.webhook.ok, false)
  assert.match(other.notified.webhook.error, /secret_host_not_allowed/)
  assert.ok(!hits.some((x) => x.url === '/elsewhere'))
  assert.equal((await call('DELETE', `${A}/automation-secrets/ALERTS_WEBHOOK_SECRET`)).status, 200)
  const v = (await call('POST', `${A}/automations/validate`, { body: { definition: flaky({ webhook: `${base}/nosecret` }, 'nosecret') } })).json
  assert.ok(v.issues.some((i: any) => i.code === 'alert_secret_missing' && i.level === 'warning'))
  await save(flaky({ webhook: `${base}/nosecret` }, 'nosecret'))
  await run('nosecret', { fail: true })
  await automationAlerts(app).idle()
  const a = (await alertsOf()).find((x: any) => x.automationId === 'nosecret')
  assert.equal(a.notified.webhook.ok, false)
  assert.match(a.notified.webhook.error, /secret_missing/)
  assert.ok(!hits.some((x) => x.url === '/nosecret'))
})

test('alerts: email recipients are active project members by role, id or email; notify.email false sends none', async () => {
  const project = app.project(pid)
  assert.deepEqual(alertRecipients(app, project, { notify: { roles: ['owner'] } }), ['owner@sec.test'])
  // TES-530: a viewer cannot open the run (no automations:read), so the alert and its error are not mailed to them.
  assert.deepEqual(alertRecipients(app, project, { notify: { users: ['VIEWER@alerts.test', admin.user.id, editor.user.id] } }).sort(), ['admin@alerts.test', 'editor@alerts.test'])
  const v = (await call('POST', `${A}/automations/validate`, { body: { definition: flaky({ notify: { users: [viewer.user.id] } }) } })).json
  assert.ok(v.issues.some((i: any) => i.code === 'member_cannot_read_automations' && i.level === 'warning' && i.path === 'settings.alerts.notify.users[0]'))
  // TES-530: a person who turned automation alerts off (Account › Notifications) is left out.
  assert.equal((await call('PATCH', '/v1/auth/notifications', { cookie: editor.cookie, csrf: editor.csrf, body: { email: { 'automations.alert': false } } })).status, 200)
  assert.deepEqual(alertRecipients(app, project, { notify: { users: [editor.user.id, admin.user.id] } }), ['admin@alerts.test'])
  assert.equal((await call('PATCH', '/v1/auth/notifications', { cookie: editor.cookie, csrf: editor.csrf, body: { email: { 'automations.alert': true } } })).status, 200)
  assert.deepEqual(alertRecipients(app, project, { notify: { roles: ['admin'], email: false } }), [])
  assert.deepEqual(alertRecipients(app, project, { notify: { users: ['stranger@elsewhere.test'] } }), [], 'only members are emailed')
  assert.deepEqual(alertRecipients(app, project, {}), [])
  assert.deepEqual(alertRecipients(app, app.project(other.id), { notify: { users: [editor.user.id] } }), [], 'members of another project are not')
})

test('alerts: settings.alerts is validated', async () => {
  const v = (await call('POST', `${A}/automations/validate`, { body: { definition: flaky({ afterFailures: 0, notify: { roles: 'admin' }, webhook: 'ftp://x', extra: 1 }) } })).json
  assert.equal(v.valid, false)
  const paths = v.issues.map((i: any) => i.path)
  for (const p of ['settings.alerts.afterFailures', 'settings.alerts.notify.roles', 'settings.alerts.webhook', 'settings.alerts.extra']) assert.ok(paths.includes(p), `${p}: ${JSON.stringify(v.issues)}`)
  const w = (await call('POST', `${A}/automations/validate`, { body: { definition: flaky({ notify: { users: ['nobody'], roles: ['ghost'] } }) } })).json
  assert.equal(w.valid, true)
  assert.ok(w.issues.some((i: any) => i.code === 'unknown_member'))
  assert.ok(w.issues.some((i: any) => i.code === 'no_members_in_role'))
})

test('alerts over MCP: list_automations shows the alert; call_api acknowledges it (automations.manage)', async () => {
  await run('flaky', { fail: true })
  await run('flaky', { fail: true })
  const token = await h.token(['content:read', 'automations:read', 'automations:write'])
  let id = 0
  const rpc = async (tok: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
  const tool = async (tok: string, name: string, args: unknown) => JSON.parse((await rpc(tok, 'tools/call', { name, arguments: args })).result.content[0].text)
  const listed = await tool(token, 'list_automations', {})
  const flaky = listed.automations.find((a: any) => a.id === 'flaky')
  assert.equal(flaky.alert.state, 'open')
  assert.ok(flaky.alert.failures >= 2 && flaky.alert.lastRunId && flaky.alert.error.code)
  const done = await tool(token, 'call_api', { method: 'POST', path: `/v1/projects/${pid}/automation-alerts/flaky/acknowledge` })
  assert.equal(done.state, 'acknowledged')
  assert.equal((await tool(token, 'list_automations', {})).automations.find((a: any) => a.id === 'flaky').alert.state, 'acknowledged')
  // A policy on automations.manage holds the acknowledgement through call_api as well.
  const held = await h.token(['content:read', 'automations:read', 'automations:write'], { policy: { requireApproval: ['automations.manage'] } })
  assert.equal((await tool(held, 'call_api', { method: 'POST', path: `/v1/projects/${pid}/automation-alerts/flaky/acknowledge` })).status, 'approval_required')
  const ro = await h.token(['content:read', 'automations:read'])
  assert.equal((await tool(ro, 'call_api', { method: 'POST', path: `/v1/projects/${pid}/automation-alerts/flaky/acknowledge` })).error.code, 'forbidden')
})
