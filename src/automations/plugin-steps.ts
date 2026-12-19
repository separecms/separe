// TES-281 (0.10, WS-K): plugin step types. A plugin lists `automationSteps` (defineStep in separe/schema); each
// becomes the step type "plugin:<plugin>/<name>" in the registry (src/automations/definition/registry.ts) with a runner
// here. The type exists only in projects where the plugin is enabled: the step-types route, validation and the
// runner all ask the plugin runtime of the app that runs the step.
//
// What plugin code gets (ctx), and what it does not:
//  - options (the plugin's effective options in the project), log (the plugin's logger: health in Settings › Modules & plugins);
//  - secret(name): a project automation secret, only when the step's `with` references it in a field the step's
//    withSchema marks "x-secret": true (input carries the placeholder "[secret:NAME]" there);
//  - fetch(): the outbound SSRF guard (private addresses refused unless SEPARE_ALLOW_PRIVATE_NETWORK allows them);
//    in a dry run it only sends GET and HEAD;
//  - signal: aborted when the step times out or the run is cancelled; idempotencyKey: the same on a resumed attempt;
//  - run, automation, project, dataset, step: ids only;
//  - context() (0.20, TES-328): the plugin context routes and tools get (content, llm, store, audit, …), acting as the
//    automation's run-as credential, so reads and writes follow that credential, its validation and history exactly
//    like the built-in content.* and ai.* steps. transactionId makes a write of a resumed attempt idempotent.
// A throw fails the step with plugin_step_failed (the message, the plugin and the step in details); the server and the
// other steps are not affected. Status: a SepareError's status is kept (4xx is not retried), anything else is 502.
import type { App } from '../server/context.ts'
import type { Project } from '../store/types.ts'
import type { Ctx } from '../content/service.ts'
import type { StepTypeMeta } from './definition/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { guardedFetch, allowPrivateNetwork } from '../lib/outbound.ts'
import { registerStepType, stepType, stepTypes } from './definition/registry.ts'
import { defineStepRunner, type StepContext } from './steps/index.ts'
import { SecretValue, plain, reveal } from './expr.ts'
import { checkJsonSchema } from './jsonschema.ts'
import { assertSecretHosts } from './secrets.ts'
import { AutomationStore } from './store.ts'
import { moduleEnabled } from '../modules.ts' // 0.54

const STEP_NAME = /^[a-z][a-z0-9-]{0,47}$/
const GROUPS = ['logic', 'content', 'ai', 'people', 'outbound', 'plugin']
const CANCEL_POLL_MS = 1000

type Obj = Record<string, unknown>

/** A plugin step definition (sdk/schema.d.ts AutomationStepDefinition). */
interface PluginStepDefinition {
  name: string
  title: string
  /** TES-857: one sentence for people (the palette and the step dialog); the description is for agents. */
  summary?: string
  description: string
  group?: StepTypeMeta['group']
  sideEffect: StepTypeMeta['sideEffect']
  withSchema: Obj
  outputSchema: Obj
  needs?: string[]
  dryRun: StepTypeMeta['dryRun']
  mockOutput?: unknown
  run(ctx: unknown, input: Obj): unknown
}

/** The part of the plugin runtime this module uses (src/plugins/runtime.ts implements it). */
export interface PluginStepHost {
  app: App
  isEnabled(project: Project, name: string): boolean
  options(project: Project, name: string): Obj
  stepLogger(name: string, projectId: string): { info(m: string, d?: unknown): void; warn(m: string, d?: unknown): void; error(m: string, d?: unknown): void }
  stepCalled(name: string): void
  stepFailed(name: string, where: string, projectId: string, err: unknown): void
  /** 0.20: the plugin context for the run-as credential. */
  stepContext(name: string, ctx: Ctx): unknown
}

interface Entry { plugin: string; pluginTitle: string; def: PluginStepDefinition; host: PluginStepHost }
/** Per app: type → the plugin step (several apps in one process, e.g. tests, keep their own plugins). */
const byApp = new WeakMap<App, Map<string, Entry>>()
/** Dry-run mocks by type (the engine calls the mock without an app). */
const mocks = new Map<string, unknown>()

export const pluginStepType = (plugin: string, name: string) => `plugin:${plugin}/${name}`

/** Shape check of one definition; returns the problem or null. */
function checkStepDefinition(d: unknown): string | null {
  if (!isObj(d)) return 'a step must be an object (defineStep({ … }))'
  if (typeof d.name !== 'string' || !STEP_NAME.test(d.name)) return `step name ${JSON.stringify(d.name)} must match ${STEP_NAME}`
  const n = d.name
  if (typeof d.title !== 'string' || !d.title.trim()) return `step ${n}: title is required`
  if (typeof d.description !== 'string' || d.description.trim().length < 10) return `step ${n}: description is required (tell agents what it does and returns)`
  if (d.summary !== undefined && (typeof d.summary !== 'string' || !d.summary.trim() || d.summary.length > 200)) return `step ${n}: summary must be one sentence for people, at most 200 characters`
  if (d.group !== undefined && !GROUPS.includes(d.group as string)) return `step ${n}: group must be one of ${GROUPS.join(', ')}`
  if (!['none', 'content', 'external'].includes(d.sideEffect as string)) return `step ${n}: sideEffect must be none, content or external`
  if (!['run', 'simulate', 'skip'].includes(d.dryRun as string)) return `step ${n}: dryRun must be run, simulate or skip`
  if (d.sideEffect !== 'none' && d.dryRun === 'run') return `step ${n}: a step with side effects cannot use dryRun "run" (use "simulate" or "skip")`
  if (!isObj(d.withSchema) || d.withSchema.type !== 'object') return `step ${n}: withSchema must be a JSON Schema of type object`
  if (!isObj(d.outputSchema)) return `step ${n}: outputSchema must be a JSON Schema`
  if (d.needs !== undefined && (!Array.isArray(d.needs) || !d.needs.every((x) => typeof x === 'string' && /^[a-z]+:[a-z]+$/.test(x)))) return `step ${n}: needs must be a list of permissions, e.g. ["content:read"]`
  if (typeof d.run !== 'function') return `step ${n}: run(ctx, input) is required`
  if (d.mockOutput !== undefined && typeof d.mockOutput !== 'function') { try { JSON.stringify(d.mockOutput) } catch { return `step ${n}: mockOutput must be JSON or a function` } }
  return null
}

/**
 * Register a plugin's steps for an app (called while the plugin loads). Returns an error message (the plugin is then
 * not loaded) or null. The registry entry is shared by the process; the runner resolves the plugin per app.
 */
export function registerPluginSteps(host: PluginStepHost, plugin: { name: string; title?: string }, list: unknown): string | null {
  if (list === undefined) return null
  if (!Array.isArray(list)) return 'automationSteps must be an array of defineStep(...) definitions'
  const seen = new Set<string>()
  for (const d of list) {
    const problem = checkStepDefinition(d)
    if (problem) return problem
    const name = (d as PluginStepDefinition).name
    if (seen.has(name)) return `step name "${name}" is used twice`
    seen.add(name)
  }
  let mine = byApp.get(host.app)
  if (!mine) byApp.set(host.app, (mine = new Map()))
  for (const d of list as PluginStepDefinition[]) {
    const type = pluginStepType(plugin.name, d.name)
    mine.set(type, { plugin: plugin.name, pluginTitle: plugin.title ?? plugin.name, def: d, host })
    if (stepType(type)) continue // registered by another app in this process (tests): same plugin, same contract
    const meta = registerStepType({
      type, group: 'plugin', title: d.title, ...(d.summary ? { summary: d.summary.trim() } : {}), description: `${d.description.trim()} (plugin: ${plugin.name})`, sideEffect: d.sideEffect,
      withSchema: d.withSchema, outputSchema: d.outputSchema, needs: [...(d.needs ?? [])], dryRun: d.dryRun,
    })
    Object.assign(meta, { group: d.group ?? 'plugin', plugin: { name: plugin.name, title: plugin.title ?? plugin.name } })
    mocks.set(type, d.mockOutput)
    defineStepRunner(type, runPluginStep, { mock: (input) => mockOf(type, input) })
  }
  return null
}

function mockOf(type: string, input: Obj): unknown {
  const m = mocks.get(type)
  let v: unknown = m
  if (typeof m === 'function') { try { v = (m as (i: Obj) => unknown)(plain(input) as Obj) } catch { v = undefined } }
  return v === undefined || v === null ? { mocked: true } : { ...(isObj(v) ? v : { value: v }), mocked: true }
}

/** Step types available in a project: built-ins plus the steps of plugins this app has and the project enables. */
export function stepTypesFor(app: App, project: Project): StepTypeMeta[] {
  const mine = byApp.get(app)
  return stepTypes().filter((m) => {
    if (m.type === 'ai.agent') return moduleEnabled(app, 'agents', project.id) // agents requires ai (src/modules.ts) // TES-551 (M2): the agents module
    if (m.type.startsWith('ai.')) return moduleEnabled(app, 'ai', project.id) // 0.54: AI steps need the AI module
    if (m.type === 'submission.update') return moduleEnabled(app, 'forms', project.id) // TES-589: the Submissions screen is the forms module's
    if (!m.type.startsWith('plugin:')) return true
    const e = mine?.get(m.type)
    return !!e && e.host.isEnabled(project, e.plugin)
  })
}

/** A better hint for an unknown plugin step type: which plugin to install or enable. */
function pluginStepHint(app: App, project: Project, type: string): string | undefined {
  const m = /^plugin:([a-z0-9][a-z0-9-]*)\/(.+)$/.exec(type)
  if (!m) return undefined
  const e = byApp.get(app)?.get(type)
  if (e) return e.host.isEnabled(project, e.plugin) ? undefined : `Enable the plugin "${e.plugin}" in this project (Settings › Modules & plugins, or PATCH /v1/projects/${project.id}/plugins with { "plugins": { "${e.plugin}": true } }); its steps exist only where it is enabled`
  const plugin = app.plugins?.plugins.get(m[1])
  if (plugin) return `The plugin "${m[1]}" has no step "${m[2]}"; list_automation_step_types lists the steps it provides`
  return `The plugin "${m[1]}" is not installed on this server; an operator adds it to the server config (docs/extending/plugins.md)`
}

/** Replace step-type issues about plugin steps with the plugin-aware hint (validation in a project). */
export function withPluginHints<T extends { code: string; message: string; hint?: string; path: string }>(app: App, project: Project, def: { steps?: unknown }, issues: T[]): T[] {
  const steps = Array.isArray(def?.steps) ? def.steps as Obj[] : []
  return issues.map((i) => {
    if (i.code !== 'unknown_step_type') return i
    const at = /^steps\[(\d+)\]\.type$/.exec(i.path)
    const type = at ? steps[Number(at[1])]?.type : undefined
    const hint = typeof type === 'string' ? pluginStepHint(app, project, type) : undefined
    return hint ? { ...i, message: `Step type "${type}" is not available in this project`, hint } : i
  })
}

// ------------------------------------------------------------------------------------------------ the runner

const unavailable = (app: App, project: Project, type: string) =>
  new SepareError(422, 'unknown_step_type', `Step type ${type} is not available in this project`, { hint: pluginStepHint(app, project, type) ?? 'list_automation_step_types lists the step types of this project' })

/** Walk the resolved `with`: secrets are allowed only under "x-secret" fields; returns the names that are. */
function secretNamesAllowed(v: unknown, schema: Obj | undefined, path: string, allowed: boolean, out: Set<string>, depth = 0): Set<string> {
  if (depth > 32) return out
  const here = allowed || schema?.['x-secret'] === true
  if (v instanceof SecretValue) {
    if (!here) throw new SepareError(422, 'secret_not_allowed', `${path} cannot hold a secret ({ "secret": "${v.name}" })`, { hint: 'Plugin steps accept secrets only in fields their withSchema marks "x-secret": true (list_automation_step_types shows them)' })
    out.add(v.name)
    return out
  }
  if (Array.isArray(v)) { v.forEach((x, i) => secretNamesAllowed(x, isObj(schema?.items) ? schema!.items as Obj : undefined, `${path}[${i}]`, here, out, depth + 1)); return out }
  if (isObj(v)) {
    const props = isObj(schema?.properties) ? schema!.properties as Record<string, Obj> : {}
    const extra = isObj(schema?.additionalProperties) ? schema!.additionalProperties as Obj : undefined
    for (const [k, x] of Object.entries(v)) secretNamesAllowed(x, props[k] ?? extra, `${path}.${k}`, here, out, depth + 1)
  }
  return out
}

/** Input as the plugin sees it: JSON, with "[secret:NAME]" placeholders where secrets are. */
const pluginInput = (input: Obj): Obj => plain(input) as Obj

async function runPluginStep(sctx: StepContext, input: Obj): Promise<unknown> {
  const type = sctx.step.type
  const project = sctx.ctx.project
  const entry = byApp.get(sctx.app)?.get(type)
  if (!entry || !entry.host.isEnabled(project, entry.plugin)) throw unavailable(sctx.app, project, type)
  const { def, host, plugin } = entry
  const path = `steps.${sctx.step.id}.with`

  // Secrets: only under x-secret fields, readable through ctx.secret() for those names.
  const allowed = secretNamesAllowed(input, def.withSchema, path, false, new Set())
  const values = new Map<string, SecretValue>()
  const read = new Set<SecretValue>() // TES-450: secrets the step read; ctx.fetch goes only to hosts they all allow
  const collect = (v: unknown): void => {
    if (v instanceof SecretValue) values.set(v.name, v)
    else if (Array.isArray(v)) v.forEach(collect)
    else if (isObj(v)) Object.values(v).forEach(collect)
  }
  collect(input)
  const issues = checkJsonSchema(def.withSchema, reveal(input))
  if (issues.length) throw new SepareError(422, 'invalid_input', `${type}: ${path}.${issues[0].path} ${issues[0].message}`, { details: issues.slice(0, 10), hint: 'list_automation_step_types shows the step\'s with schema' })

  // Abort on the engine's timeout (sctx.signal) and on cancel (the run leaves "running"; polled).
  const ac = new AbortController()
  const onAbort = () => ac.abort(new SepareError(504, 'step_timeout', `Step ${sctx.step.id} timed out`))
  if (sctx.signal.aborted) onAbort(); else sctx.signal.addEventListener('abort', onAbort, { once: true })
  const store = new AutomationStore(sctx.app.admin.db)
  const poll = setInterval(() => {
    try { const s = store.run(sctx.run.id)?.status; if (s && s !== 'running') ac.abort(new SepareError(409, 'run_cancelled', `Run ${sctx.run.id} is ${s}`)) } catch { /* database closed */ }
  }, CANCEL_POLL_MS)
  poll.unref?.()

  const dry = sctx.dryRun
  const allowPrivate = allowPrivateNetwork(sctx.app.config.publicUrl)
  let emailCalls = 0
  let pctx: unknown
  const ctx = Object.freeze({
    options: host.options(project, plugin),
    secret(name: string): string {
      const n = typeof name === 'string' ? (/^\[secret:([A-Za-z0-9_]+)\]$/.exec(name)?.[1] ?? name) : ''
      if (!allowed.has(n) || !values.has(n)) {
        throw new SepareError(403, 'secret_not_allowed', `${type} cannot read the secret ${JSON.stringify(n)}`, { hint: 'A plugin step reads only the secrets its `with` references in fields marked "x-secret": true, e.g. "url": { "secret": "SLACK_WEBHOOK_URL" }' })
      }
      const v = values.get(n)!
      read.add(v)
      return v.value
    },
    async fetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
      const method = String(init.method ?? 'GET').toUpperCase()
      if (read.size) assertSecretHosts([...read], String(url), type) // TES-450
      if (dry && method !== 'GET' && method !== 'HEAD') throw new SepareError(409, 'dry_run_side_effect', `${type} tried to send ${method} ${String(url)} in a dry run`, { hint: 'In a dry run (ctx.dryRun), return what the step would do instead of sending writes' })
      const signal = init.signal ? AbortSignal.any([init.signal, ac.signal, AbortSignal.timeout(30_000)]) : AbortSignal.any([ac.signal, AbortSignal.timeout(30_000)])
      const headers = new Headers(init.headers)
      if (!headers.has('user-agent')) headers.set('user-agent', `Separe-Automations/1 (plugin ${plugin})`)
      if (!headers.has('idempotency-key') && method !== 'GET' && method !== 'HEAD') headers.set('idempotency-key', sctx.idempotencyKey)
      return guardedFetch(String(url), { ...init, method, headers, signal }, allowPrivate)
    },
    // WS-N: email through the project's pipeline (settings, sandbox, suppressions, the email log with source "plugin").
    // Each call has a stable idempotency key per step pass, so a retried step does not mail twice.
    email: Object.freeze({
      send: async (m: { to: string | string[]; subject: string; text: string; html?: string; replyTo?: string }) => {
        if (dry) throw new SepareError(409, 'dry_run_side_effect', `${type} tried to send an email in a dry run`, { hint: 'In a dry run (ctx.dryRun), return what the step would send instead' })
        const to = (Array.isArray(m?.to) ? m.to : [m?.to]).map((x) => String(x ?? '').trim()).filter(Boolean)
        if (!to.length || to.length > 20) throw new SepareError(422, 'invalid_input', 'ctx.email.send needs 1 to 20 recipients')
        const r = await sctx.app.email.send({ projectId: project.id, source: 'plugin', ref: { plugin, automationId: sctx.run.automationId, runId: sctx.run.id, stepId: sctx.step.id },
          idempotencyKey: `${sctx.stableKey}:email:${emailCalls++}`,
          message: { to, subject: String(m.subject ?? '').replace(/[\r\n]+/g, ' ').slice(0, 200), text: String(m.text ?? '').slice(0, 100_000), ...(typeof m.html === 'string' ? { html: m.html.slice(0, 500_000) } : {}), ...(typeof m.replyTo === 'string' ? { replyTo: m.replyTo } : {}), tag: `plugin:${plugin}` } })
        return { id: r.id, status: r.status, to: r.to, ...(r.error ? { error: r.error.message } : {}) }
      },
    }),
    log: host.stepLogger(plugin, project.id),
    // 0.20 (TES-328): the plugin context as the run-as credential (created on first use).
    context: () => (pctx ??= host.stepContext(plugin, sctx.ctx)),
    transactionId: sctx.transactionId,
    signal: ac.signal,
    idempotencyKey: sctx.idempotencyKey,
    dryRun: dry,
    attempt: sctx.run.attempt,
    run: sctx.run.id,
    automation: sctx.run.automationId,
    project: project.id,
    dataset: sctx.ctx.ds.name,
    step: sctx.step.id,
  })

  host.stepCalled(plugin)
  try {
    const aborted = new Promise<never>((_, reject) => {
      if (ac.signal.aborted) reject(ac.signal.reason)
      ac.signal.addEventListener('abort', () => reject(ac.signal.reason), { once: true })
    })
    aborted.catch(() => {})
    const out = await Promise.race([Promise.resolve().then(() => def.run(ctx, pluginInput(input))), aborted])
    if (dry && def.dryRun === 'simulate') sctx.mark('simulated')
    let json: unknown
    try { json = out === undefined ? null : JSON.parse(JSON.stringify(out)) } catch (e) { throw new Error(`the output is not JSON (${(e as Error).message})`) }
    return json
  } catch (e) {
    if (ac.signal.aborted && e === ac.signal.reason) throw e
    const message = e instanceof Error ? e.message : String(e)
    if (!(e instanceof SepareError)) host.stepFailed(plugin, `step ${def.name}`, project.id, e)
    const status = e instanceof SepareError && e.status >= 400 && e.status < 600 ? e.status : 502
    throw new SepareError(status, 'plugin_step_failed', `${type} failed: ${message}`.slice(0, 2000), {
      details: { plugin, step: def.name, ...(e instanceof SepareError ? { code: e.code } : {}) },
      hint: e instanceof SepareError && e.hint ? e.hint : status >= 500 ? `The plugin "${plugin}" failed; set retry on the step to try again, or check Settings › Modules & plugins (health)` : `Check the step's with; the plugin "${plugin}" refused it`,
    })
  } finally {
    clearInterval(poll)
    sctx.signal.removeEventListener('abort', onAbort)
  }
}

/** 0.21 (WS-W): a plugin unloaded at runtime: its steps leave this app (the step types stay registered but unusable). */
export function unregisterPluginSteps(app: App, plugin: string) {
  const mine = byApp.get(app)
  if (!mine) return
  for (const [type, e] of [...mine.entries()]) if (e.plugin === plugin) mine.delete(type)
}
