// TES-281 (WS-M): static validation of an AutomationDefinition. Pure: no store, no network, no clock. E calls it in
// save and enable and adds runtime checks (credential, secrets exist, dataset exists); the API, MCP, CLI and the
// Studio's JSON tab show its issues. Every issue has a path ("steps[2].with.url", "trigger.filter"), a stable code,
// a message and, where there is a next step, a hint.
//
// Control flow (the same model the engine runs):
//  - the main sequence is every step that is not listed in a branch, in definition order;
//  - a branch (then/else, cases/default, body) is the list of step ids it names, in that order;
//  - after a step comes the next step of its sequence; `next: "<id>"` jumps forward within the same sequence or to a
//    later step of the main sequence; `next: null` ends the branch; `onError: "goto:<id>"` jumps like next on failure;
//  - after a branch ends, the flow continues after the branching step; stop and fail end the run.
// Jumps go forward only, so a definition has no loops: repeated work uses forEach.
// 0.10: `parallel` runs every list of `branches` at the same time; after it, the steps of all branches have run. A
// branch of a parallel step (and the body of a forEach with concurrency) cannot jump out of itself, and inside a branch
// the steps of another branch are not available (they may not have run yet).
import type { AutomationDefinition, SideEffect, StepTypeMeta, TriggerTypeMeta, ValidationIssue, ValidationResult } from './types.ts'
import { stepTypes as registeredSteps, triggerTypes as registeredTriggers } from './registry.ts'
import { signatureIssues } from '../signature.ts' // TES-589
import { validateSchema, isExpr, isSecretRef, type JsonSchema } from './jsonschema.ts'
import { LIMITS, AUTOMATION_ID, STEP_ID, SECRET_NAME, RESERVED_IDS, ALERTS_SCHEMA } from './schema.ts'
import { parse } from '../../query/parser.ts'
import { parseDuration, durationMs } from '../time.ts'
import type { Node } from '../../query/parser.ts'
import { isObj, type Obj } from '../../lib/json.ts'
import { checkConditionShape, conditionRules, isConditionObject, textParts } from './values.ts' // TES-857

interface ValidateOptions {
  stepTypes?: StepTypeMeta[]
  triggerTypes?: TriggerTypeMeta[]
  /** Accepted for the plan's signature; the schema is derived from stepTypes and triggerTypes. */
  schema?: unknown
}

const SCOPE_PARAMS = new Set(['trigger', 'steps', 'vars', 'item', 'index', 'automation', 'run', 'identity'])
const BASE_KEYS = ['id', 'type', 'title', 'with', 'next', 'retry', 'timeoutSeconds', 'onError', 'disabled']
const BRANCH_KEYS = ['then', 'else', 'cases', 'default', 'body', 'branches']
const BRANCH_OWNER: Record<string, string> = { then: 'if', else: 'if', cases: 'switch', default: 'switch', body: 'forEach', branches: 'parallel' }
/** Longest wait of approval and waitFor steps. */
const MAX_WAIT_MS = 90 * 864e5
const SIDE_ORDER: SideEffect[] = ['none', 'content', 'external']

/** A reference found in an expression: `$steps.lead.id` → { param: 'steps', path: ['lead', 'id'] }. */
interface Ref { param: string; path: string[] }
interface ExprSite { path: string; text: string; refs: Ref[]; extraParams?: Set<string> }

// ------------------------------------------------------------------------------------------------ GROQ helpers

/** Parse GROQ text; returns its references or the syntax error. */
export function groqRefs(text: string): { refs: Ref[] } | { error: string; pos?: number } {
  let ast: Node
  try { ast = parse(text) } catch (e) { return { error: (e as Error).message, pos: (e as { pos?: number }).pos } }
  const refs: Ref[] = []
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (!n || typeof n !== 'object') return
    const node = n as Node
    if (node.t === 'param') { refs.push({ param: node.name, path: [] }); return }
    if (node.t === 'attr') {
      const path: string[] = []
      let cur: Node | null = node
      while (cur && cur.t === 'attr') { path.unshift(cur.name); cur = cur.base }
      if (cur && cur.t === 'param') { refs.push({ param: cur.name, path }); return }
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v)
  }
  walk(ast)
  return { refs }
}

function levenshtein(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]
    d[0] = i
    for (let j = 1; j <= b.length; j++) {
      const t = d[j]
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = t
    }
  }
  return d[b.length]
}
const suggest = (x: string, options: Iterable<string>): string | undefined => {
  let best: string | undefined, score = Infinity
  for (const o of options) { const s = levenshtein(x.toLowerCase(), o.toLowerCase()); if (s < score) { score = s; best = o } }
  return best !== undefined && score <= Math.max(2, Math.floor(x.length / 3)) ? best : undefined
}

// ------------------------------------------------------------------------------------------------ cron / time zone

const CRON_FIELDS: [string, number, number, string[]?][] = [
  ['minute', 0, 59], ['hour', 0, 23], ['day of month', 1, 31],
  ['month', 1, 12, ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']],
  ['day of week', 0, 7, ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']],
]
/** Null when the five-field cron expression is valid, else what is wrong. */
export function cronError(expr: string): string | null {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) return `cron needs 5 fields (minute hour day-of-month month day-of-week), got ${parts.length}`
  for (const [i, part] of parts.entries()) {
    const [name, min, max, names] = CRON_FIELDS[i]
    const num = (s: string) => {
      const n = names ? names.indexOf(s.toUpperCase()) : -1
      return n >= 0 ? n + (i === 3 ? 1 : 0) : /^\d+$/.test(s) ? Number(s) : NaN
    }
    for (const item of part.split(',')) {
      const m = /^(\*|[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)(?:\/(\d+))?$/.exec(item)
      if (!m) return `cron ${name}: "${item}" is not valid`
      if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > max)) return `cron ${name}: step /${m[2]} is out of range`
      if (m[1] === '*') continue
      const [a, b] = m[1].split('-').map(num)
      if (Number.isNaN(a) || a < min || a > max || (b !== undefined && (Number.isNaN(b) || b < a || b > max))) return `cron ${name}: "${m[1]}" is outside ${min}-${max}`
    }
  }
  return null
}
function validTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true } catch { return false }
}

// ------------------------------------------------------------------------------------------------ main

/** Validate a definition statically. Never throws; `valid` is false when any issue is an error. */
export function validateDefinition(input: unknown, opts: ValidateOptions = {}): ValidationResult {
  const stepMetas = new Map((opts.stepTypes ?? registeredSteps()).map((m) => [m.type, m]))
  const triggerMetas = new Map((opts.triggerTypes ?? registeredTriggers()).map((m) => [m.type as string, m]))
  const issues: ValidationIssue[] = []
  const err = (path: string, code: string, message: string, hint?: string) => issues.push({ path, code, message, ...(hint ? { hint } : {}), level: 'error' })
  const warn = (path: string, code: string, message: string, hint?: string) => issues.push({ path, code, message, ...(hint ? { hint } : {}), level: 'warning' })
  const done = (needs: string[] = [], sideEffects: SideEffect[] = []): ValidationResult => ({ valid: !issues.some((i) => i.level === 'error'), issues, needs, sideEffects })

  if (!isObj(input)) { err('', 'invalid_type', 'An automation definition must be a JSON object', 'Start from the example in list_automation_step_types, or from an example of the separe-automations skill'); return done() }
  const def = input as unknown as AutomationDefinition & Obj
  let size = 0
  try { size = Buffer.byteLength(JSON.stringify(def)) } catch { err('', 'invalid_type', 'The definition is not serializable JSON'); return done() }
  if (size > LIMITS.definitionBytes) err('', 'definition_too_large', `The definition is ${Math.ceil(size / 1024)} KB; the limit is ${LIMITS.definitionBytes / 1024} KB`, 'Split it into several automations, or move large texts into documents and query them')

  // ---------------------------------------------------------------- top level
  const top: JsonSchema = {
    type: 'object', additionalProperties: false, required: ['id', 'title', 'trigger', 'steps'],
    properties: {
      id: { type: 'string', pattern: AUTOMATION_ID }, title: { type: 'string', minLength: 1, maxLength: 200 }, description: { type: 'string', maxLength: 2000 },
      trigger: { type: 'object' }, steps: { type: 'array' },
      settings: { type: 'object', additionalProperties: false, properties: { concurrency: { type: 'integer', minimum: 1, maximum: 50 }, timeoutSeconds: { type: 'integer', minimum: 1, maximum: 86_400 }, onError: { enum: ['stop', 'continue'] }, keepRunsDays: { type: 'integer', minimum: 1, maximum: 365 }, alerts: ALERTS_SCHEMA } },
      runAs: { type: 'object', additionalProperties: false, properties: { credential: { type: 'string', minLength: 1, maxLength: 100 } } },
      ui: { type: 'object', additionalProperties: false, properties: { positions: { type: 'object', additionalProperties: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } }, notes: { type: 'array', maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['id', 'text', 'at'], properties: { id: { type: 'string' }, text: { type: 'string', maxLength: 2000 }, at: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } } } } } },
    },
  }
  for (const i of validateSchema(def, top)) {
    if (i.path === 'id' && i.code === 'invalid_value') err('id', 'invalid_id', `id "${String(def.id)}" is not valid: lowercase letters, digits and hyphens, starting with a letter or digit (max 64)`, 'Example: "lead-routing"')
    else err(i.path, i.code, i.message, i.hint)
  }
  if (typeof def.id === 'string' && RESERVED_IDS.includes(def.id)) err('id', 'reserved_id', `"${def.id}" is reserved by the API`, 'Pick another id, e.g. "weekly-digest"')

  // ---------------------------------------------------------------- trigger
  const exprSites = new Map<string, ExprSite[]>() // step id (or "") → expression sites
  const addSite = (owner: string, site: ExprSite) => { const l = exprSites.get(owner) ?? []; l.push(site); exprSites.set(owner, l) }
  const groqField = (owner: string, path: string, text: unknown, what: string, extraParams?: Set<string>) => {
    if (typeof text !== 'string') return
    if (text.length > LIMITS.exprLength) { err(path, 'expr_too_long', `${what} is longer than ${LIMITS.exprLength} characters`, 'Move the logic into a query step and reference its result'); return }
    const r = groqRefs(text)
    if ('error' in r) { err(path, 'groq_syntax', `${what} is not valid GROQ: ${r.error}${r.pos !== undefined ? ` (at character ${r.pos})` : ''}`, 'Strings in GROQ use double quotes; inside JSON escape them as \\". Test the expression with the query tool first'); return }
    addSite(owner, { path, text, refs: r.refs, extraParams })
  }

  /** TES-857: a condition: GROQ text, `{ expr }`, a boolean, or a condition object (each rule's field is GROQ, its value a value). */
  const conditionField = (owner: string, path: string, cond: unknown, extraParams?: Set<string>) => {
    if (cond === undefined || cond === null || typeof cond === 'boolean') return
    if (typeof cond === 'string') { groqField(owner, path, cond, path, extraParams); return }
    if (isExpr(cond)) { groqField(owner, path, cond.expr, `${path} expression`, extraParams); return }
    if (!isConditionObject(cond)) { err(path, 'invalid_condition', `${path} is not a condition`, 'A condition is { "all": [{ "field": "$trigger.document.title", "op": "notEmpty" }] } (all / any / not groups of { field, op, value }) or GROQ text'); return }
    for (const i of checkConditionShape(cond, path)) err(i.path, 'invalid_condition', i.message, 'Rules are { "field": "<expression>", "op": "==", "value": … }; list_automation_step_types lists the operators')
    for (const { rule, path: rp } of conditionRules(cond, path)) {
      if (typeof rule.field === 'string' && rule.field.trim()) groqField(owner, `${rp}.field`, rule.field, `${rp}.field`, extraParams) // an empty one has its own issue
      if (rule.value !== undefined) collectValues(rule.value, `${rp}.value`, undefined, owner)
    }
  }

  const trigger = isObj(def.trigger) ? def.trigger : null
  const tmeta = trigger && typeof trigger.type === 'string' ? triggerMetas.get(trigger.type) : undefined
  if (trigger) {
    if (typeof trigger.type !== 'string') err('trigger.type', 'missing_field', 'trigger.type is required', `One of: ${[...triggerMetas.keys()].join(', ')}`)
    else if (!tmeta) err('trigger.type', 'unknown_trigger_type', `Unknown trigger type "${trigger.type}"`, `${suggest(trigger.type, triggerMetas.keys()) ? `Did you mean "${suggest(trigger.type, triggerMetas.keys())}"? ` : ''}Trigger types: ${[...triggerMetas.keys()].join(', ')}`)
    else {
      for (const i of validateSchema(trigger, tmeta.schema as JsonSchema, 'trigger')) err(i.path, i.code, i.message, i.hint)
      if (trigger.type === 'schedule') {
        const hasCron = typeof trigger.cron === 'string', hasEvery = trigger.everyMinutes !== undefined
        if (hasCron === hasEvery) err('trigger', 'schedule_needs_one', 'A schedule trigger needs exactly one of cron or everyMinutes', 'Example: { "type": "schedule", "cron": "0 7 * * 1", "timezone": "Europe/Bratislava" }')
        if (hasCron) { const e = cronError(trigger.cron as string); if (e) err('trigger.cron', 'invalid_cron', e, 'Five fields: minute hour day-of-month month day-of-week, e.g. "0 7 * * 1" (Mondays 07:00)') }
      }
      if (typeof trigger.timezone === 'string' && !validTimeZone(trigger.timezone)) err('trigger.timezone', 'invalid_timezone', `Unknown time zone "${trigger.timezone}"`, 'Use an IANA name such as Europe/Bratislava or America/New_York')
      for (const k of ['input'] as const) if (trigger[k] !== undefined && isObj(trigger[k]) && (trigger[k] as Obj).type !== undefined && (trigger[k] as Obj).type !== 'object') err(`trigger.${k}`, 'invalid_value', 'trigger.input must be a JSON Schema of type object')
      // TES-589: the cross-field rules of a signed incoming hook (the schema checks each field).
      if (trigger.type === 'incoming' && trigger.signature !== undefined) for (const m of signatureIssues(trigger.signature)) err('trigger.signature', 'invalid_signature_config', m, 'Example: { "scheme": "hmac", "header": "X-Signature", "encoding": "base64" }')
      conditionField('', 'trigger.filter', trigger.filter)
      conditionField('', 'trigger.condition', trigger.condition)
    }
  }

  // ---------------------------------------------------------------- steps: ids, types, envelopes, with
  const rawSteps = Array.isArray(def.steps) ? def.steps : []
  if (Array.isArray(def.steps) && !rawSteps.length) warn('steps', 'no_steps', 'The automation has no steps yet: its runs do nothing', 'Call list_automation_step_types for the step types and their examples')
  if (rawSteps.length > LIMITS.steps) err('steps', 'too_many_steps', `${rawSteps.length} steps; the limit is ${LIMITS.steps}`, 'Split the work into several automations')
  interface S { i: number; id: string; type: string; meta?: StepTypeMeta; raw: Obj; disabled: boolean }
  const byId = new Map<string, S>()
  const list: S[] = []
  const secrets = new Set<string>()
  const vars = new Set<string>()
  for (const [i, raw] of rawSteps.entries()) {
    const p = `steps[${i}]`
    if (!isObj(raw)) { err(p, 'invalid_type', `${p} must be an object`); continue }
    const id = raw.id
    if (typeof id !== 'string' || !new RegExp(STEP_ID).test(id)) { err(`${p}.id`, 'invalid_step_id', `${p}.id ${typeof id === 'string' ? `"${id}" ` : ''}is not a valid step id`, 'Letters, digits and _, starting with a letter (max 64): "createLead"'); continue }
    if (byId.has(id)) { err(`${p}.id`, 'duplicate_step_id', `Step id "${id}" is used twice (also steps[${byId.get(id)!.i}])`, 'Step ids must be unique; $steps.<id> reads the output'); continue }
    const type = typeof raw.type === 'string' ? raw.type : ''
    const meta = stepMetas.get(type)
    const s: S = { i, id, type, meta, raw, disabled: raw.disabled === true }
    byId.set(id, s)
    list.push(s)
    if (!type) { err(`${p}.type`, 'missing_field', `${p}.type is required`, 'Call list_automation_step_types for the step types'); continue }
    if (!meta) {
      const near = suggest(type, stepMetas.keys())
      err(`${p}.type`, 'unknown_step_type', `Unknown step type "${type}"`, type.startsWith('plugin:') && !near ? 'Plugin step types exist only where their plugin is installed and enabled (Settings › Modules & plugins); list_automation_step_types lists the ones this project has' : `${near ? `Did you mean "${near}"? ` : ''}Call list_automation_step_types for the step types and their schemas`)
      continue
    }
    // Envelope: known keys, branch fields of this type, retry/timeout/onError shapes.
    const branchKeys = meta.branches ?? []
    for (const k of Object.keys(raw)) {
      if (raw[k] === undefined || BASE_KEYS.includes(k) || branchKeys.includes(k)) continue
      const isBranch = BRANCH_KEYS.includes(k)
      err(`${p}.${k}`, 'unknown_field', `${p}.${k} is not a field of a ${type} step`, isBranch ? `${k} belongs to ${BRANCH_OWNER[k]} steps` : k in (meta.withSchema.properties as Obj ?? {}) ? `Put ${k} inside "with": { "${k}": … }` : `Step fields: ${[...BASE_KEYS, ...branchKeys].join(', ')}`)
    }
    const envelope: JsonSchema = { type: 'object', properties: {
      title: { type: 'string', maxLength: 200 }, next: { type: ['string', 'null'] }, disabled: { type: 'boolean' }, timeoutSeconds: { type: 'integer', minimum: 1, maximum: 600 },
      retry: { type: 'object', additionalProperties: false, properties: { attempts: { type: 'integer', minimum: 0, maximum: 10 }, backoffSeconds: { type: 'integer', minimum: 1, maximum: 3600 } } },
      onError: { type: 'string', pattern: '^(stop|continue|goto:.+)$' }, with: { type: 'object' },
      then: { type: 'array', items: { type: 'string' } }, else: { type: 'array', items: { type: 'string' } }, body: { type: 'array', items: { type: 'string' } }, default: { type: 'array', items: { type: 'string' } },
      cases: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } }, branches: { type: 'array', maxItems: 20, items: { type: 'array', items: { type: 'string' } } } } }
    for (const x of validateSchema(raw, envelope, p)) err(x.path, x.code, x.message, x.hint)
    if (type === 'switch' && !isObj(raw.cases)) err(`${p}.cases`, 'missing_field', 'A switch step needs cases: { "<value>": ["stepId", …] }')
    if (type === 'forEach' && !Array.isArray(raw.body)) err(`${p}.body`, 'missing_field', 'A forEach step needs body: ["stepId", …]', 'The body steps run once per item; $item is the item')
    if (type === 'if' && !(Array.isArray(raw.then) && raw.then.length) && !(Array.isArray(raw.else) && raw.else.length)) warn(p, 'empty_branch', `if step "${id}" has neither then nor else steps`, 'List the step ids to run in then (and else)')
    if (type === 'parallel') {
      if (!Array.isArray(raw.branches)) err(`${p}.branches`, 'missing_field', 'A parallel step needs branches: [["stepA", …], ["stepB", …]]', 'Each branch is a list of step ids; the branches run at the same time')
      else if (raw.branches.filter((b) => Array.isArray(b) && b.length).length < 2) warn(p, 'empty_branch', `parallel step "${id}" has fewer than two non-empty branches`, 'List at least two branches; one branch is the same as running its steps in order')
    }
    // `with` against the step's schema, expressions allowed.
    const w = raw.with === undefined ? {} : raw.with
    if (isObj(w)) {
      for (const x of validateSchema(w, meta.withSchema as JsonSchema, `${p}.with`, { values: true })) err(x.path, x.code, x.message, x.hint ?? (x.code === 'missing_field' ? `Example: ${JSON.stringify((meta.withSchema.examples as unknown[] | undefined)?.[0] ?? {})}` : undefined))
      collectValues(w, `${p}.with`, meta.withSchema as JsonSchema, id)
      if (type === 'set') for (const k of Object.keys(w)) vars.add(k)
      if (type === 'waitFor' && isObj(w.event) && typeof w.event.type === 'string') {
        const em = triggerMetas.get(w.event.type)
        if (em) {
          const { filter: inner, ...rest } = w.event
          if (inner !== undefined) err(`${p}.with.event.filter`, 'unknown_field', 'with.event.filter is not used by waitFor', 'Put the condition in with.filter, where $event is the event: "$event.documentId == $trigger.documentId"')
          for (const x of validateSchema(rest, em.schema as JsonSchema, `${p}.with.event`, { values: true })) err(x.path, x.code, x.message, x.hint)
          conditionField(id, `${p}.with.event.condition`, w.event.condition)
        }
      }
      if ((type === 'approval' || type === 'waitFor') && typeof w.timeout === 'string') {
        try { if (durationMs(parseDuration(w.timeout)) > MAX_WAIT_MS) err(`${p}.with.timeout`, 'invalid_value', `${p}.with.timeout is longer than 90 days`, 'Use at most P90D') } catch { /* the format check reported it */ }
      }
    }
  }

  /** Walk a `with` value: parse expressions, check secret names, parse GROQ text fields. */
  function collectValues(v: unknown, path: string, schema: JsonSchema | undefined, owner: string, depth = 0, secretOk = false): void {
    if (depth > 32) return
    const allowed = secretOk || schema?.['x-secret'] === true
    if (isExpr(v)) { groqField(owner, path, v.expr, `${path} expression`); return }
    if (schema?.['x-condition'] === true) {
      const extra = schema['x-groq-params']
      conditionField(owner, path, v, Array.isArray(extra) ? new Set(extra.map(String)) : undefined)
      return
    }
    // TES-857: text with {{ … }} placeholders: each placeholder is an expression (x-literal fields were refused above).
    if (typeof v === 'string' && v.includes('{{') && schema?.['x-groq'] !== true && schema?.['x-literal'] !== true) {
      textParts(v).forEach((part, i) => { if ('expr' in part) groqField(owner, path, part.expr, `${path} value ${i + 1}`) })
      return
    }
    if (isSecretRef(v)) {
      // Positions the schema describes were checked by validateSchema; free-form ones (inside an open object) are checked here.
      if (!schema && !allowed) err(path, 'secret_not_allowed', `${path} cannot hold a secret`, 'Secrets are allowed only in fields marked "accepts secrets" (URLs, headers, signing keys); the step would refuse it at run time')
      if (!new RegExp(SECRET_NAME).test(v.secret)) err(path, 'invalid_secret_name', `Secret name "${v.secret}" is not valid`, 'Secret names are UPPER_SNAKE_CASE, e.g. SLACK_WEBHOOK_URL')
      else secrets.add(v.secret)
      return
    }
    if (typeof v === 'string' && schema?.['x-groq'] === true) {
      let params = owner && isObj(byId.get(owner)?.raw.with) && isObj((byId.get(owner)!.raw.with as Obj).params) ? new Set(Object.keys((byId.get(owner)!.raw.with as Obj).params as Obj)) : undefined
      const extra = schema['x-groq-params'] // waitFor.filter: $event
      if (Array.isArray(extra)) params = new Set([...(params ?? []), ...extra.map(String)])
      groqField(owner, path, v, path, params)
      return
    }
    if (Array.isArray(v)) { v.forEach((x, i) => collectValues(x, `${path}[${i}]`, schema?.items as JsonSchema | undefined, owner, depth + 1, allowed)); return }
    if (isObj(v)) {
      const props = (schema?.properties ?? {}) as Record<string, JsonSchema>
      const extra = schema?.additionalProperties && typeof schema.additionalProperties === 'object' ? schema.additionalProperties as JsonSchema : undefined
      for (const [k, x] of Object.entries(v)) collectValues(x, `${path}.${k}`, props[k] ?? extra, owner, depth + 1, allowed)
    }
  }

  // ---------------------------------------------------------------- branches and sequences
  interface Place { seq: string; index: number }
  const parentOf = new Map<string, { parent: string; branch: string; path: string }>()
  const seqs = new Map<string, string[]>() // "" = main sequence; "<stepId>.<branch>" = a branch
  for (const s of list) {
    if (!s.meta?.branches) continue
    const p = `steps[${s.i}]`
    const lists: [string, unknown, string][] = []
    for (const b of s.meta.branches) {
      if (b === 'cases') { if (isObj(s.raw.cases)) for (const [k, v] of Object.entries(s.raw.cases)) lists.push([`cases.${k}`, v, `${p}.cases.${k}`]) }
      else if (b === 'branches') { if (Array.isArray(s.raw.branches)) s.raw.branches.forEach((v, k) => lists.push([`branches.${k}`, v, `${p}.branches[${k}]`])) }
      else if (s.raw[b] !== undefined) lists.push([b, s.raw[b], `${p}.${b}`])
    }
    for (const [branch, ids, bp] of lists) {
      if (!Array.isArray(ids)) continue
      const seq: string[] = []
      for (const [j, child] of ids.entries()) {
        if (typeof child !== 'string') continue
        const cp = `${bp}[${j}]`
        if (!byId.has(child)) { err(cp, 'unknown_branch_step', `Branch step "${child}" does not exist`, `${suggest(child, byId.keys()) ? `Did you mean "${suggest(child, byId.keys())}"? ` : ''}Add a step with id "${child}" to steps`); continue }
        if (child === s.id) { err(cp, 'branch_cycle', `Step "${s.id}" lists itself in its own ${branch}`); continue }
        const prev = parentOf.get(child)
        if (prev) { err(cp, 'step_in_two_branches', `Step "${child}" is already in ${prev.parent}.${prev.branch}`, 'A step belongs to one branch; duplicate it under a new id if two branches need the same work'); continue }
        parentOf.set(child, { parent: s.id, branch, path: cp })
        seq.push(child)
      }
      seqs.set(`${s.id}.${branch}`, seq)
    }
  }
  // Nesting cycles (a contains b contains a) and depth.
  const depthOf = new Map<string, number>()
  for (const s of list) {
    const seen = new Set<string>([s.id])
    let cur = parentOf.get(s.id), d = 0
    while (cur) {
      d++
      if (seen.has(cur.parent)) { err(cur.path, 'branch_cycle', `Branches of "${cur.parent}" contain each other`, 'A step cannot be inside its own branch, directly or through other branching steps'); parentOf.delete(s.id); d = 0; break }
      seen.add(cur.parent)
      cur = parentOf.get(cur.parent)
    }
    depthOf.set(s.id, d)
    if (d > LIMITS.branchDepth) err(`steps[${s.i}]`, 'branch_too_deep', `Step "${s.id}" is nested ${d} branches deep; the limit is ${LIMITS.branchDepth}`)
  }
  seqs.set('', list.filter((s) => !parentOf.has(s.id)).map((s) => s.id))
  const place = new Map<string, Place>()
  for (const [key, seq] of seqs) seq.forEach((id, index) => { if (key === '' || parentOf.get(id)?.parent === key.slice(0, key.indexOf('.'))) place.set(id, { seq: key, index }) })
  /** The nearest parallel step (or forEach with concurrency) a step is inside of: its threads cannot jump out. */
  const forkAncestor = (id: string): string | undefined => {
    for (let cur = parentOf.get(id), g = 0; cur && g < 100; cur = parentOf.get(cur.parent), g++) {
      const owner = byId.get(cur.parent)
      const conc = isObj(owner?.raw.with) ? (owner!.raw.with as Obj).concurrency : undefined
      if (owner?.type === 'parallel' || (owner?.type === 'forEach' && conc !== undefined && conc !== 1)) return cur.parent
    }
    return undefined
  }
  /** The main-sequence step a step is (transitively) inside of. */
  const topAncestor = (id: string): string => { let cur = id; for (let g = 0; parentOf.has(cur) && g < 100; g++) cur = parentOf.get(cur)!.parent; return cur }

  // Jumps: next and onError goto.
  interface Jump { from: string; to: string; kind: 'next' | 'goto'; path: string }
  const jumps: Jump[] = []
  const backJumps = new Set<string>()
  for (const s of list) {
    const p = `steps[${s.i}]`
    const targets: [string, 'next' | 'goto', string][] = []
    if (typeof s.raw.next === 'string') targets.push([s.raw.next, 'next', `${p}.next`])
    if (typeof s.raw.onError === 'string' && s.raw.onError.startsWith('goto:')) targets.push([s.raw.onError.slice(5), 'goto', `${p}.onError`])
    for (const [to, kind, path] of targets) {
      if (!byId.has(to)) { err(path, 'unknown_next_step', `${kind === 'next' ? 'next' : 'onError goto'} points to "${to}", which does not exist`, suggest(to, byId.keys()) ? `Did you mean "${suggest(to, byId.keys())}"?` : 'Use the id of a later step'); continue }
      const from = place.get(s.id), target = place.get(to)
      if (!from || !target) continue
      if (target.seq !== from.seq && target.seq !== '') { err(path, 'bad_jump', `"${s.id}" cannot jump into another branch (step "${to}" is in ${target.seq})`, 'Jump to a later step of the same branch or of the main list, or restructure with if/switch'); continue }
      if (target.seq !== from.seq) {
        const fork = forkAncestor(s.id)
        if (fork) { err(path, 'bad_jump', `"${s.id}" cannot jump out of ${byId.get(fork)!.type === 'parallel' ? `a branch of parallel step "${fork}"` : `the body of forEach "${fork}" (it runs items concurrently)`}`, 'Jump only within the same branch; the steps after the parallel or forEach step run once every branch has ended'); continue }
      }
      const fromIndex = target.seq === from.seq ? from.index : place.get(topAncestor(s.id))!.index
      if (target.index <= fromIndex) {
        // The engine runs loops made with next/goto, stopped by the steps-per-run limit (limits.maxSteps).
        warn(path, 'cycle', `${kind === 'next' ? 'next' : 'onError goto'} from "${s.id}" to "${to}" jumps backwards: a loop that runs until a filter or stop ends it, or the run hits the steps-per-run limit`, 'Prefer a forEach step for repeated work; make sure a filter or stop ends the loop')
        if (kind === 'next') backJumps.add(s.id)
        continue
      }
      jumps.push({ from: s.id, to, kind, path })
    }
  }
  const nextOf = new Map(jumps.filter((j) => j.kind === 'next').map((j) => [j.from, j.to]))
  const gotoOf = new Map(jumps.filter((j) => j.kind === 'goto').map((j) => [j.from, j.to]))

  // ---------------------------------------------------------------- flow analysis: which steps ran on every path
  type Avail = Set<string> | null // null = unreachable
  const meet = (a: Avail, b: Avail): Avail => (a === null ? (b ? new Set(b) : null) : b === null ? new Set(a) : new Set([...a].filter((x) => b.has(x))))
  const plus = (a: Set<string>, id: string) => new Set([...a, id])
  const availAt = new Map<string, Avail>()
  const inLoop = new Map<string, boolean>()
  const topIncoming = new Map<string, Avail>()

  /** Walk one sequence; returns what is available where it ends. `quiet`: its parent is unreachable (already reported). */
  function walk(seqKey: string, entry: Avail, loop: boolean, visiting: Set<string>, quiet = false): Avail {
    const seq = seqs.get(seqKey) ?? []
    const incoming = new Map<string, Avail>()
    let flow: Avail = entry
    let end: Avail = null
    const contribute = (to: string, v: Avail) => {
      if (v === null) return
      const target = place.get(to)
      const map = target?.seq === seqKey ? incoming : topIncoming
      map.set(to, map.has(to) ? meet(map.get(to)!, v) : new Set(v))
    }
    for (const id of seq) {
      if (visiting.has(id)) continue // nesting cycle (already reported)
      const s = byId.get(id)!
      let IN: Avail = flow
      if (incoming.has(id)) IN = IN === null ? incoming.get(id)! : meet(IN, incoming.get(id)!)
      if (seqKey === '' && topIncoming.has(id)) IN = IN === null ? topIncoming.get(id)! : meet(IN, topIncoming.get(id)!)
      availAt.set(id, IN)
      inLoop.set(id, loop)
      if (IN === null) {
        if (!quiet) warn(`steps[${s.i}]`, 'unreachable_step', `Step "${id}" can never run`, 'A step before it stops the run or jumps past it; remove the step or point a next/goto at it')
        // Still analyse the branches (so their steps are not reported twice) with nothing available.
        for (const b of branchSeqs(s)) walk(b, null, loop || s.type === 'forEach', plus(visiting, id), true)
        flow = null
        continue
      }
      let out: Avail = plus(IN, id)
      if (s.meta?.branches?.length && !s.disabled) {
        const inner = new Set([...visiting, id])
        if (s.type === 'forEach') {
          for (const b of branchSeqs(s)) walk(b, IN, true, inner)
        } else if (s.type === 'parallel') {
          // Every branch runs; afterwards what any branch made available is available (a branch that fails fails the step).
          const ends = branchSeqs(s).map((b) => walk(b, plus(IN, id), loop, inner))
          const all = plus(IN, id)
          for (const e of ends) if (e) for (const x of e) all.add(x)
          out = all
        } else {
          const ends: Avail[] = branchSeqs(s).map((b) => walk(b, plus(IN, id), loop, inner))
          const listed = new Set(branchSeqs(s).map((b) => b.slice(id.length + 1)))
          if (s.type === 'if' && (!listed.has('then') || !listed.has('else'))) ends.push(plus(IN, id))
          if (s.type === 'switch' && !listed.has('default')) ends.push(plus(IN, id))
          out = ends.reduce<Avail>((a, b) => (a === null ? b : b === null ? a : meet(a, b)), null)
        }
      }
      const g = gotoOf.get(id)
      if (g) contribute(g, IN)
      if (!s.disabled && (s.type === 'stop' || s.type === 'fail')) { flow = null; continue }
      if (s.raw.next === null) { end = end === null ? out : out === null ? end : meet(end, out); flow = null; continue }
      const n = nextOf.get(id)
      if (n) { contribute(n, out); flow = null; continue }
      if (backJumps.has(id)) { flow = null; continue } // a loop back: what follows in the list runs only through other paths
      flow = out
    }
    return end === null ? flow : flow === null ? end : meet(end, flow)
  }
  function branchSeqs(s: S): string[] {
    return [...seqs.keys()].filter((k) => k !== '' && k.slice(0, k.indexOf('.')) === s.id)
  }
  walk('', new Set(), false, new Set())

  // ---------------------------------------------------------------- references in expressions
  const triggerScope = tmeta?.scopeSchema as JsonSchema | undefined
  const describeWhere = (x: string): string => {
    const p = parentOf.get(x)
    if (!p) return ''
    const branch = p.branch.startsWith('cases.') ? `case "${p.branch.slice(6)}"` : p.branch
    if (byId.get(p.parent)?.type === 'parallel') return ` (it runs in branch ${Number(p.branch.slice(9)) + 1} of parallel step "${p.parent}", at the same time as the other branches)`
    return byId.get(p.parent)?.type === 'forEach' ? ` (it runs inside forEach "${p.parent}")` : ` (it runs only in the ${branch} branch of "${p.parent}")`
  }
  for (const [owner, sites] of exprSites) {
    const s = owner ? byId.get(owner) : undefined
    const avail = s ? availAt.get(owner) : new Set<string>()
    if (s && avail === null) continue // unreachable: already reported
    for (const site of sites) {
      for (const ref of site.refs) {
        if (ref.param === 'steps') {
          const x = ref.path[0]
          if (x === undefined) continue
          if (!byId.has(x)) { err(site.path, 'unknown_step_ref', `$steps.${x} refers to a step that does not exist`, suggest(x, byId.keys()) ? `Did you mean $steps.${suggest(x, byId.keys())}?` : `Step ids: ${[...byId.keys()].join(', ')}`); continue }
          if (!s) { err(site.path, 'step_not_run', `${site.path} cannot read $steps.${x}: the trigger is checked before any step runs`, 'Move the condition into a filter or if step after that step'); continue }
          if (x === owner) { err(site.path, 'step_not_run', `Step "${owner}" reads its own output ($steps.${x})`, 'A step\'s output exists only after it ran; use the value you would compute directly'); continue }
          if (avail && !avail.has(x)) {
            const later = byId.get(x)!.i > s.i && !parentOf.has(x) && !parentOf.has(owner)
            const sibling = parentOf.get(x) && byId.get(parentOf.get(x)!.parent)?.type === 'parallel' && forkAncestorOf(owner, parentOf.get(x)!.parent)
            err(site.path, 'step_not_run', `$steps.${x} is used before step "${x}" can have run on every path${describeWhere(x)}`,
              sibling ? `Branches of "${parentOf.get(x)!.parent}" run at the same time: read $steps.${x} after the parallel step, or move both steps into the same branch`
              : later ? `Move step "${x}" before "${owner}", or read $steps.${x} in a later step`
                : parentOf.get(x) && byId.get(parentOf.get(x)!.parent)?.type === 'forEach' ? `After the loop read $steps.${parentOf.get(x)!.parent}.results; inside the body only steps of the same iteration are available`
                  : `Read it inside the same branch, or set a variable with a set step in every branch and read $vars.<name> here`)
            continue
          }
          if (byId.get(x)!.disabled) warn(site.path, 'disabled_step_ref', `$steps.${x} reads a disabled step (its output is null)`, `Enable step "${x}" or remove the reference`)
        } else if (ref.param === 'item' || ref.param === 'index') {
          if (!s || !inLoop.get(owner)) err(site.path, 'item_outside_foreach', `$${ref.param} is only defined inside a forEach body${s ? `; step "${owner}" is not in one` : ''}`, 'List this step in a forEach step\'s body, or use $trigger / $steps here')
        } else if (ref.param === 'vars') {
          const name = ref.path[0]
          if (name !== undefined && !vars.has(name)) warn(site.path, 'unknown_var', `$vars.${name} is never set`, vars.size ? `Variables: ${[...vars].join(', ')}` : 'Set variables with a set step: { "type": "set", "with": { "name": … } }')
        } else if (ref.param === 'trigger') {
          if (triggerScope) checkTriggerPath(ref.path, site.path)
        } else if (!SCOPE_PARAMS.has(ref.param) && !site.extraParams?.has(ref.param)) {
          warn(site.path, 'unknown_param', `$${ref.param} is not defined here (it evaluates to null)`, `Available: ${[...SCOPE_PARAMS].map((p) => `$${p}`).join(', ')}${site.extraParams?.size ? `, ${[...site.extraParams].map((p) => `$${p}`).join(', ')}` : ''}`)
        }
      }
    }
  }
  /** True when step `id` is (transitively) inside a branch of `parallel`. */
  function forkAncestorOf(id: string, parallel: string): boolean {
    for (let cur = parentOf.get(id), g = 0; cur && g < 100; cur = parentOf.get(cur.parent), g++) if (cur.parent === parallel) return true
    return false
  }
  function checkTriggerPath(path: string[], where: string) {
    let node: JsonSchema | undefined = triggerScope
    for (const [i, key] of path.entries()) {
      if (!node || typeof node !== 'object') return
      const props = node.properties as Record<string, JsonSchema> | undefined
      if (props && key in props) { node = props[key]; continue }
      if (node.additionalProperties === false) {
        const at = path.slice(0, i).join('.')
        warn(where, 'unknown_trigger_field', `$trigger.${path.slice(0, i + 1).join('.')} is not a field of the ${String(trigger?.type)} trigger${at ? ` (in $trigger.${at})` : ''}`, `Fields${at ? ` of $trigger.${at}` : ''}: ${Object.keys(props ?? {}).join(', ')}`)
      }
      return
    }
  }

  // ---------------------------------------------------------------- needs and side effects
  const needs = new Set<string>()
  const effects = new Set<SideEffect>()
  for (const s of list) {
    if (!s.meta || s.disabled) continue
    for (const n of s.meta.needs) needs.add(n)
    effects.add(s.meta.sideEffect)
    const w = isObj(s.raw.with) ? s.raw.with : {}
    if (['content.create', 'content.patch'].includes(s.type) && (w.publish === true || isExpr(w.publish))) needs.add('content:publish')
  }
  return done([...needs].sort(), SIDE_ORDER.filter((e) => effects.has(e)))
}

/** Names of the secrets a definition references ({ "secret": "NAME" } anywhere in steps). E checks they exist at save time. */
export function referencedSecrets(def: unknown): string[] {
  const out = new Set<string>()
  const walk = (v: unknown, depth: number) => {
    if (depth > 64) return
    if (isSecretRef(v)) { out.add(v.secret); return }
    if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1))
    else if (isObj(v)) for (const x of Object.values(v)) walk(x, depth + 1)
  }
  if (isObj(def) && Array.isArray(def.steps)) walk(def.steps, 0)
  return [...out].sort()
}

/** A one-line summary of a validation result for CLIs and logs. */
export function summarizeIssues(r: ValidationResult): string {
  const errors = r.issues.filter((i) => i.level === 'error').length
  const warnings = r.issues.length - errors
  return r.valid ? `valid${warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}` : `${errors} error${errors === 1 ? '' : 's'}${warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}`
}
