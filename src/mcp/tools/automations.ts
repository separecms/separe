// TES-281 (WS-M): automation tools for agents. Thin adapters over the HTTP API (src/server/routes/automations.ts),
// run in-process as the agent (../dispatch.ts), so permissions, validation and the audit log are the HTTP ones.
// Groups (policy): automations.read, automations.write (save, dry run), automations.manage (enable, disable, hook
// keys), automations.run (run, retry, cancel). Dry runs never perform side effects over MCP: `perform` is not exposed,
// and the route refuses it for internal dispatches. 0.121: plain route calls (delete, secrets, alert
// acknowledgements) go through call_api, judged in the same groups (src/mcp/api.ts); a tool here adds something.
import { registerToolProvider, ANN, type Tool, type ToolContext, type ToolExplain } from '../registry.ts'
import { automations } from '../../automations/service.ts'
import { apiTool, enc, str, bool, int, strs, objectArg, pagingProps, pagingQuery } from './_api.ts'
import { callApi } from '../dispatch.ts'
import { toolHelpers } from '../registry.ts'
import { SepareError } from '../../lib/errors.ts'

const id = str('Automation id, e.g. "lead-routing"')
const runId = str('Run id')
const definition = objectArg('The automation definition: { id, title, trigger: { type, … }, steps: [{ id, type, with, … }], settings? }. Call list_automation_step_types for the format.')
const RUN_STATUSES = ['queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled', 'timed_out']

const FORMAT = [
  'An automation is JSON: { id, title, trigger, steps, settings? }.',
  'trigger: { type, filter? } plus type-specific fields; filter is a GROQ condition on $trigger.',
  'steps: a list of { id, type, with }. Steps run in list order; if/switch/forEach list the step ids of their branches in then/else, cases/default or body, and those steps run only there. next: "<id>" jumps forward, next: null ends a branch.',
  'Any value in with is JSON or { "expr": "<GROQ-lite>" }, evaluated against $trigger (the event), $steps.<id> (outputs of steps that ran before), $vars (set steps), $item (inside forEach) and $identity.',
  'Secrets: { "secret": "NAME" } in fields that accept them (URLs, headers); never paste secret values into a definition.',
  'set: every key of with becomes $vars.<key>. forEach: $item and $index inside the body; with.concurrency (1-10) runs items side by side.',
  'parallel: branches is a list of step-id lists that run at the same time; their outputs are available after the parallel step, not in sibling branches.',
  'approval waits for a person (a task in Tasks; branch on $steps.<id>.decision == "approved"); waitFor waits for an event ($event in its filter) with a timeout. Both wait durably.',
  'Workflow: upsert_automation { dryRun: true } (validation) → test_automation on a real document or submission → upsert_automation (draft) → set_automation_enabled { enabled: true }. A close template (list_automation_templates) saves the first steps: create_automation_from_template.',
  'Versions: every save is a version; compare_automation_versions explains what changed, restore_automation_version rolls back (a new draft version).',
  'Debugging: get_automation_run (if/filter outputs: explain; waitFor outputs: why; retried steps: retries; onError fallbacks: fallback), retry_automation_run { fromStep }.',
  'Without a tool (call_api): DELETE /v1/projects/<project>/automations/<id>; secrets PUT|DELETE …/automation-secrets/<NAME> { value, hosts? }; alerts GET …/automation-alerts, POST …/automation-alerts/<id>/acknowledge.',
].join('\n')

/** TES-699: what turning an automation on or off means, for the person who approves the held call. */
function explainEnable(tc: ToolContext, a: { id?: unknown; enabled?: unknown; version?: unknown }): ToolExplain | undefined {
  if (typeof a.id !== 'string') return undefined
  const svc = automations(tc.app)
  const row = svc.store.automation(tc.project.id, a.id)
  if (!row) return { headline: `${a.enabled === false ? 'Turn off' : 'Turn on'} the automation ${a.id}`, points: ['This automation no longer exists: approving the call fails.'] }
  const subject = { label: row.title, to: ['automations', row.id] }
  if (a.enabled === false) return { headline: `Turn off the automation “${row.title}”`, subject, points: ['It starts no new runs. Runs in progress finish. Its definition and history are kept.'] }
  const version = typeof a.version === 'number' ? a.version : row.draftVersion
  const def = svc.store.version(tc.project.id, row.id, version)?.definition
  if (!def) return { headline: `Turn on the automation “${row.title}”`, subject }
  const steps = new Map(svc.stepTypes().map((s) => [s.type, s]))
  const trigger = svc.triggerTypes().find((t) => t.type === def.trigger?.type)
  const form = (def.trigger as { form?: unknown } | undefined)?.form
  const points = [
    `Runs on its own from now on, when: ${trigger?.title ?? def.trigger?.type ?? 'its trigger fires'}${typeof form === 'string' ? ` (${form})` : ''}.`,
    ...(def.steps ?? []).filter((s) => !s.disabled).slice(0, 12).map((s, i) => {
      const m = steps.get(s.type)
      const strength = m?.sideEffect === 'external' ? ': reaches outside Separe' : m?.sideEffect === 'content' ? ': changes content' : ''
      return `Step ${i + 1}: ${m?.title ?? s.type} (${s.type})${strength}`
    }),
  ]
  return { headline: `Turn on the automation “${row.title}” (version ${version})`, subject, points }
}

registerToolProvider((tc: ToolContext): Tool[] => {
  // Every tool names its module: while automations are off, projectTools leaves them out and a call answers
  // 404 module_disabled with how to turn the module on (src/mcp/server.ts).
  const t = (d: Parameters<typeof apiTool>[1]) => apiTool(tc, d)
  const base = (pid: string) => `/v1/projects/${enc(pid)}`
  // 0.121: the failure alert (open or acknowledged) and a pause are part of the summary, so one list says what needs attention.
  const summary = (a: any) => ({ id: a.id, title: a.title, enabled: a.enabled, trigger: a.draft?.trigger?.type, draftVersion: a.draftVersion, activeVersion: a.activeVersion, hasChanges: a.hasChanges, approval: a.approval ?? null, lastRun: a.lastRun ?? null, stats: a.stats ?? null,
    alert: a.alert ? { state: a.alert.state, failures: a.alert.failures, since: a.alert.since, lastRunId: a.alert.lastRunId, error: a.alert.error } : null, paused: a.paused ?? null, ...(a.incoming ? { incoming: a.incoming } : {}), updatedAt: a.updatedAt })
  const call = (c: Parameters<typeof callApi>[2]) => callApi(tc.app, tc.access.principal, c)
  return [
    {
      name: 'list_automation_step_types', toolset: 'automations', title: 'Automation format: step and trigger types', group: 'automations.read', module: 'automations', perm: 'automations:read', annotations: { title: 'Automation format: step and trigger types', ...ANN.read },
      description: 'Call this first when you build or change an automation. Without types: the format and an index of every step and trigger type (type, title, what it does, side effect). ' +
        'With types (e.g. ["if", "content.create", "form.submitted"]): their full definitions: the `with` JSON Schema, output schema, needed permissions, dry-run behaviour and an example, and for triggers the fields of $trigger. ' +
        'Values in `with` may be GROQ expressions: { "expr": "$trigger.submission.email" }.',
      inputSchema: toolHelpers.obj({ types: strs('Step or trigger types to describe in full') }),
      run: async (a: { types?: string[] }) => {
        const [s, tr] = await Promise.all([call({ method: 'GET', path: `${base(tc.project.id)}/automations/step-types` }), call({ method: 'GET', path: `${base(tc.project.id)}/automations/trigger-types` })])
        const want = a.types?.length ? new Set(a.types) : null
        if (want) return { format: FORMAT, stepTypes: s.stepTypes.filter((x: { type: string }) => want.has(x.type)), triggerTypes: tr.triggerTypes.filter((x: { type: string }) => want.has(x.type)) }
        // 0.121: the full list is over 100 KB; the index names every type, and types: [...] returns the ones you use.
        const brief = (d: unknown) => (typeof d === 'string' ? (d.match(/^.*?[.!?](\s|$)/)?.[0] ?? d).trim().slice(0, 200) : undefined)
        return { format: FORMAT,
          stepTypes: s.stepTypes.map((x: any) => ({ type: x.type, group: x.group, title: x.title, sideEffect: x.sideEffect, description: brief(x.description), ...(x.plugin ? { plugin: x.plugin } : {}) })),
          triggerTypes: tr.triggerTypes.map((x: any) => ({ type: x.type, title: x.title, description: brief(x.description) })),
          next: 'Call again with types: [...] for the schemas and examples of the types you use' }
      },
    },
    t({ name: 'list_automations', toolset: 'automations', title: 'List automations', group: 'automations.read', module: 'automations', perm: 'automations:read', ann: 'read',
      description: 'The project\'s automations: id, title, enabled, trigger type, draft and active version, whether the draft has unpublished changes, a pending approval, the last run and 24-hour run counts.',
      call: (_a, pid) => ({ method: 'GET', path: `${base(pid)}/automations` }), out: (r) => ({ automations: r.automations.map(summary) }) }),
    {
      ...t({ name: 'get_automation', toolset: 'automations', title: 'Get automation', group: 'automations.read', module: 'automations', perm: 'automations:read', ann: 'read',
        description: 'One automation with its draft definition (the JSON you edit and save back), versions, enabled state and last run. versions: true adds the saved versions (who saved, when, definition).',
        props: { id, versions: bool('Also return the saved versions') }, required: ['id'],
        call: (a, pid) => ({ method: 'GET', path: `${base(pid)}/automations/${enc(a.id)}` }) }),
      run: async (a: { id: string; versions?: boolean }) => {
        const automation = await callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base(tc.project.id)}/automations/${enc(a.id)}` })
        if (!a.versions) return automation
        const v = await callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base(tc.project.id)}/automations/${enc(a.id)}/versions` })
        return { ...automation, versions: v.versions }
      },
    },
    // TES-774: templates (recipes that make an automation), readable version diffs and rollback.
    t({ name: 'list_automation_templates', toolset: 'automations', title: 'List automation templates', group: 'automations.read', module: 'automations', perm: 'automations:read', ann: 'read',
      description: 'Ready automations to start from (announce published content, approve before publishing, unpublish after a date, a weekly digest, translate on a flag, email form submissions, remind about unanswered submissions, an AI research-write-review team). ' +
        'Each has its steps in words and its params with this project\'s options and default values (document types, fields, forms, languages, the caller\'s email). available: false names the modules it needs. ' +
        'Start here when the user\'s request is close to one; then create_automation_from_template.',
      call: (_a, pid) => ({ method: 'GET', path: `${base(pid)}/automations/templates` }) }),
    t({ name: 'create_automation_from_template', toolset: 'automations', egress: true, untrustedOutput: true, title: 'Create automation from template', group: 'automations.write', module: 'automations', perm: 'automations:write', ann: 'update',
      description: 'Build an automation from a template with params (omitted ones take the defaults list_automation_templates shows). dryRun: true saves nothing and returns the definition, its validation (issues, needs, sideEffects) and, with test, a dry run of it ' +
        '(test: { documentId } or { sample } or { input }, as test_automation). Without dryRun it saves the automation as a draft (off; id defaults to the template\'s, or a free one next to it) and, with test, dry-runs the saved draft. ' +
        'Invalid params: 422 invalid_template_params with each param\'s problem. A template with agents (research-write-review) also installs them, off (project admin). Enable it afterwards with set_automation_enabled, when the user agrees.',
      props: { template: str('Template id from list_automation_templates'), params: objectArg('The template\'s params, e.g. { "type": "post" }'), id: str('Automation id (default: the template\'s)'), title: str('Title (default: the template\'s)'),
        test: objectArg('Dry-run it: { documentId } | { sample } | { input }'), dryRun: toolHelpers.dryRun }, required: ['template'],
      call: (a, pid) => ({ method: 'POST', path: `${base(pid)}/automations/templates/${enc(a.template)}`, body: { ...(a.params ? { params: a.params } : {}), ...(a.id ? { id: a.id } : {}), ...(a.title ? { title: a.title } : {}), ...(a.test ? { test: a.test } : {}), ...(a.dryRun ? { dryRun: true } : {}) } }) }),
    t({ name: 'compare_automation_versions', toolset: 'automations', title: 'Compare automation versions', group: 'automations.read', module: 'automations', perm: 'automations:read', ann: 'read',
      description: 'What changed between two saved versions of an automation, readable: the trigger, each step added, removed or changed (with the fields and their values before and after), the order of the steps and the settings, plus a one-line summary. ' +
        'from and to are a version number, "draft" or "active"; to defaults to the draft, from to the version before it. Use it before restore_automation_version, or to explain why runs of two versions behaved differently.',
      props: { id, from: str('Version number, "draft" or "active" (default: the version before to)'), to: str('Version number, "draft" or "active" (default: the draft)') }, required: ['id'],
      call: (a, pid) => ({ method: 'GET', path: `${base(pid)}/automations/${enc(a.id)}/diff`, query: { from: a.from === undefined ? undefined : String(a.from), to: a.to === undefined ? undefined : String(a.to) } }) }),
    t({ name: 'restore_automation_version', toolset: 'automations', title: 'Restore automation version', group: 'automations.write', module: 'automations', perm: 'automations:write', ann: 'update',
      description: 'Roll back: save the definition of an earlier version as a new draft version (noted "Restored from version n"); every version stays in the history. It does not enable it: the active version keeps running until set_automation_enabled. ' +
        'dryRun: true saves nothing and returns what would change against the current draft (as compare_automation_versions). Pass ifVersion (the draftVersion you read) so a concurrent edit is not overwritten.',
      props: { id, version: int('The version to restore', { minimum: 1 }), ifVersion: int('Only when the draft is still at this version', { minimum: 0 }), dryRun: toolHelpers.dryRun }, required: ['id', 'version'],
      call: (a, pid) => ({ method: 'POST', path: `${base(pid)}/automations/${enc(a.id)}/versions/${enc(String(a.version))}/restore`, body: { ...(a.dryRun ? { dryRun: true } : {}), ...(a.ifVersion !== undefined ? { ifVersion: a.ifVersion } : {}) } }) }),
    t({ name: 'test_automation', toolset: 'automations', untrustedOutput: true, egress: true, title: 'Dry-run automation', group: 'automations.write', module: 'automations', perm: 'automations:write', ann: 'update',
      description: 'Test an automation without side effects: pass id (the saved draft) or definition (unsaved), and the event to test with: documentId (content and date triggers build $trigger from that document) or sample (a $trigger payload, e.g. { "submission": { … } } for form.submitted). ' +
        'Every step reports its input, output and what the dry run did: ran (logic, queries), simulated (content writes validated but not saved, delays not waited) or skipped (AI calls, HTTP, webhooks, email: mocked output, e.g. ai.classify returns its first label). Over MCP nothing is ever really sent. ' +
        'ai: true runs AI steps on the model (costs money; writes simulated). ' +
        'if/filter outputs (and a failed trigger filter\'s error) have explain: each check with the values it read. ' +
        'Dry-run on a real document or submission before you save, once per branch.',
      props: { id: str('Saved automation id (dry-runs its draft)'), definition: objectArg('An unsaved definition (instead of id)'), documentId: str('Build $trigger from this document'), sample: objectArg('A $trigger payload to test with'),
        input: objectArg('$trigger.input'), ai: bool('Run AI steps on the model') },
      call: (a, pid) => {
        const input = { ...(a.documentId ? { documentId: a.documentId } : {}), ...(a.sample !== undefined ? { sample: a.sample } : {}), ...(a.input !== undefined ? { input: a.input } : {}), ...(a.ai === true ? { ai: true } : {}) }
        if (!a.definition && !a.id) throw new SepareError(400, 'bad_request', 'test_automation needs id (a saved automation) or definition (an unsaved one)', { hint: 'Pass the definition you validated, or the id of the saved automation' })
        return { method: 'POST', path: `${base(pid)}/automations/dry-run`, body: { ...(a.definition ? { definition: a.definition } : { id: a.id }), ...input } }
      } }),
    {
      ...t({ name: 'upsert_automation', toolset: 'automations', egress: true, title: 'Save automation draft', group: 'automations.write', module: 'automations', perm: 'automations:write', ann: 'update',
        description: 'Save a definition as the automation\'s draft (a new version; creates the automation when the id is new). Saving never activates it: the enabled version keeps running until set_automation_enabled. ' +
          'dryRun: true saves nothing and checks the definition: valid, issues (schema errors with paths, unknown step types, branch references, loops, GROQ syntax, $steps.<id> used before that step ran, unknown $trigger fields, missing secrets; each with path, code, level and usually a hint), ' +
          'needs (permissions) and sideEffects, plus the saved automation\'s current draftVersion. Fix every error before test_automation and saving. ' +
          'Pass ifVersion (the draftVersion you read) so a concurrent edit is not overwritten (409 version_mismatch). An invalid definition is not saved (400 invalid_automation with the issues).',
        props: { definition, ifVersion: int('Only save when the draft is still at this version (from get_automation)', { minimum: 0 }), dryRun: toolHelpers.dryRun }, required: ['definition'],
        call: (a, pid) => ({ method: 'PUT', path: `${base(pid)}/automations/${enc(a.definition?.id ?? '_')}`, body: { definition: a.definition, ifVersion: a.ifVersion } }) }),
      run: async (a: { definition?: { id?: unknown }; ifVersion?: number; dryRun?: boolean }) => {
        const path = `${base(tc.project.id)}/automations/${enc(typeof a.definition?.id === 'string' && a.definition.id ? a.definition.id : '_')}`
        if (!a.dryRun) return summary(await call({ method: 'PUT', path, body: { definition: a.definition, ifVersion: a.ifVersion } }))
        // 0.121: a dry run is the validation (POST …/automations/validate) plus the save's own checks (ifVersion, the id).
        const v = await call({ method: 'POST', path: `${base(tc.project.id)}/automations/validate`, body: { definition: a.definition } })
        if (!v.valid) return { dryRun: true, ...v }
        const current = await call({ method: 'PUT', path, body: { definition: a.definition, ifVersion: a.ifVersion, dryRun: true } })
        return { dryRun: true, ...v, automation: { id: current.id, exists: current.draftVersion > 0, draftVersion: current.draftVersion, activeVersion: current.activeVersion, enabled: current.enabled } }
      },
    },
    // TES-517: one tool with a flag (was enable_automation and disable_automation).
    t({ name: 'set_automation_enabled', toolset: 'automations', title: 'Enable or disable automation', group: 'automations.manage', module: 'automations', perm: 'automations:write', ann: 'destructive',
      description: 'enabled: true activates an automation (its current draft, or version): from now on it runs on its own whenever its trigger fires. Validate and dry-run first and tell the user what it will do. ' +
        'When it has external or destructive steps and your credential\'s policy requires it, enabling waits for a person: the result then has approval.state "pending"; do not retry. ' +
        'enabled: false stops it from starting new runs (runs in progress finish; cancel them with cancel_automation_run); its definition and history are kept, and it also works on an archived project.',
      props: { id, enabled: bool('true: activate; false: stop new runs'), version: int('Enable this saved version (default: the current draft)', { minimum: 1 }) }, required: ['id', 'enabled'],
      explain: (a) => explainEnable(tc, a),
      call: (a, pid) => ({ method: 'PATCH', path: `${base(pid)}/automations/${enc(a.id)}`, body: { enabled: a.enabled === true, ...(a.enabled && a.version ? { version: a.version } : {}) } }),
      out: (r) => ({ ...summary(r), ...(r.incoming ? { incoming: r.incoming } : {}) }) }),
    t({ name: 'rotate_automation_hook_key', toolset: 'automations', title: 'Rotate incoming hook key', group: 'automations.manage', module: 'automations', perm: 'automations:write', ann: 'destructive', confirm: true, sensitiveArgs: ['secret'], // TES-589 review: a pasted signing secret
      description: 'Give an automation\'s incoming hook URL a new secret key, for a lost or leaked key: the old URL stops working at once. Returns incoming.url with the new key, shown once; ' +
        'hand it to the tool that calls the hook (n8n, Zapier, an ERP) and never store it in content. Only automations with an incoming trigger or a waitFor step on an incoming event have a hook (409 no_incoming_hook otherwise). ' +
        'signingSecret: true changes the signing secret of a signed incoming trigger (trigger.signature) instead: pass secret (the sender\'s own, e.g. Shopify\'s webhook signing key or a Stripe whsec_…) or omit it for a new random one; returns signing.secret once (give it to the sender); clear: true removes it. Needs confirm: true.',
      props: { id, signingSecret: bool('Change the signing secret instead of the URL key'), secret: str('signingSecret: the sender\'s secret (16 to 512 characters); omit for a new random one'), clear: bool('signingSecret: remove the secret (signed requests are then refused)') }, required: ['id'],
      call: (a, pid) => (a.signingSecret
        ? (a.clear ? { method: 'DELETE', path: `${base(pid)}/automations/${enc(a.id)}/hook-secret` } : { method: 'POST', path: `${base(pid)}/automations/${enc(a.id)}/hook-secret`, body: a.secret ? { secret: a.secret } : {} })
        : { method: 'POST', path: `${base(pid)}/automations/${enc(a.id)}/hook-key`, body: {} }) }),
    t({ name: 'run_automation', toolset: 'automations', untrustedOutput: true, egress: true, title: 'Run automation', group: 'automations.run', module: 'automations', perm: 'automations:run', ann: { ...ANN.write, openWorldHint: true },
      description: 'Start a real run of an enabled automation now (manual and mcp triggers; input is validated against the trigger\'s input schema). documentId / documentIds run it for documents (manual document buttons). ' +
        'Performs the steps for real; dryRun: true tests the saved draft (needs automations:write). Returns the run; follow it with get_automation_run.',
      props: { id, input: objectArg('Input for the run (manual/mcp/incoming triggers)'), documentId: str('Run for this document'), documentIds: strs('Run for these documents'), dryRun: bool('Test, no side effects') }, required: ['id'],
      call: (a, pid) => (a.dryRun === true
        // TES-774: a dry run of this run (the saved draft; writes simulated, external calls mocked, nothing sent).
        ? { method: 'POST', path: `${base(pid)}/automations/dry-run`, body: { id: a.id, ...(a.input !== undefined ? { input: a.input } : {}), ...((a.documentId ?? a.documentIds?.[0]) ? { documentId: a.documentId ?? a.documentIds[0] } : {}) } }
        : { method: 'POST', path: `${base(pid)}/automations/${enc(a.id)}/run`, body: { input: a.input, documentId: a.documentId, documentIds: a.documentIds } }) }),
    t({ name: 'list_automation_runs', toolset: 'automations', untrustedOutput: true, title: 'List automation runs', group: 'automations.read', module: 'automations', perm: 'automations:read', ann: 'read',
      description: 'Runs, newest first: status (queued, running, waiting, succeeded, failed, cancelled, timed_out), trigger summary, error and timings. Filter by automation id, status or documentId.',
      props: { id: str('Only runs of this automation'), status: strs('Only these statuses', { enum: RUN_STATUSES }), documentId: str('Only runs for this document'), ...pagingProps(['time', 'status', 'automation', 'finished']) },
      call: (a, pid) => ({ method: 'GET', path: `${base(pid)}/automation-runs`, query: { automationId: a.id, status: a.status?.join(','), documentId: a.documentId, ...pagingQuery(a) } }),
      // The trigger's full payload (scope) is in get_automation_run; the list keeps the summary.
      out: (r) => ({ ...r, runs: r.runs.map(({ scope: _s, ...run }: Record<string, unknown>) => run) }) }),
    t({ name: 'get_automation_run', toolset: 'automations', untrustedOutput: true, title: 'Get automation run', group: 'automations.read', module: 'automations', perm: 'automations:read', ann: 'read',
      description: 'One run with every step: status, attempt, resolved input (secrets redacted), output, error with hint, timings, and what it is waiting for. Use it to explain a failure and to decide whether to retry.',
      props: { runId }, required: ['runId'],
      call: (a, pid) => ({ method: 'GET', path: `${base(pid)}/automation-runs/${enc(a.runId)}` }) }),
    t({ name: 'retry_automation_run', toolset: 'automations', untrustedOutput: true, egress: true, title: 'Retry automation run', group: 'automations.run', module: 'automations', perm: 'automations:run', ann: 'write',
      description: 'Retry a failed, timed-out or cancelled run, from the failed step (default) or from fromStep, with the automation\'s current active version. Fix the cause first (get_automation_run shows it).',
      props: { runId, fromStep: str('Step id to restart from') }, required: ['runId'],
      call: (a, pid) => ({ method: 'POST', path: `${base(pid)}/automation-runs/${enc(a.runId)}/retry`, body: a.fromStep ? { fromStep: a.fromStep } : {} }) }),
    t({ name: 'cancel_automation_run', toolset: 'automations', title: 'Cancel automation run', group: 'automations.run', module: 'automations', perm: 'automations:run', ann: 'destructive',
      description: 'Cancel a queued, running or waiting run (steps already done are not undone).',
      props: { runId }, required: ['runId'],
      call: (a, pid) => ({ method: 'POST', path: `${base(pid)}/automation-runs/${enc(a.runId)}/cancel`, body: {} }) }),
  ]
})
