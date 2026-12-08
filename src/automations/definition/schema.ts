// TES-281 (WS-M): JSON Schema 2020-12 of a whole AutomationDefinition, built from the registry: the trigger and every
// step are discriminated unions on `type`, and wherever `with` accepts a value it also accepts { "expr": "<GROQ>" }
// (and { "secret": "NAME" } in fields marked x-secret). Served at GET /v1/projects/:pid/automations/schema.json.
import type { StepTypeMeta, TriggerTypeMeta } from './types.ts'
import { stepTypes as registeredSteps, triggerTypes as registeredTriggers } from './registry.ts'
import type { JsonSchema } from './jsonschema.ts'

/** Limits checked by validateDefinition (and documented in docs/guides/automations/runs-and-security.md#limits). */
export const LIMITS = {
  /** Steps per automation, including branch steps. */
  steps: 200,
  /** Serialized size of a definition. */
  definitionBytes: 128 * 1024,
  /** Length of one expression or GROQ field. */
  exprLength: 10_000,
  /** Nesting of branches (if inside forEach inside switch …). */
  branchDepth: 16,
  /** Request bodies of the automation API (definitions, dry-run samples, run inputs). */
  bodyBytes: 256 * 1024,
  /** Body of an incoming hook request. */
  hookBodyBytes: 64 * 1024,
} as const

export const AUTOMATION_ID = '^[a-z0-9][a-z0-9-]{0,63}$'
/** Ids taken by static API paths (POST /automations/validate, GET /automations/step-types, …). */
export const RESERVED_IDS: readonly string[] = ['validate', 'dry-run', 'step-types', 'trigger-types', 'schema', 'runs']
export const STEP_ID = '^[a-zA-Z][a-zA-Z0-9_]{0,63}$'
export const SECRET_NAME = '^[A-Z][A-Z0-9_]{0,63}$'

const EXPR: JsonSchema = { type: 'object', description: 'A GROQ-lite expression evaluated at run time against $trigger, $steps, $vars, $item, $automation, $run and $identity.', properties: { expr: { type: 'string', minLength: 1, maxLength: LIMITS.exprLength } }, required: ['expr'], additionalProperties: false }
const SECRET: JsonSchema = { type: 'object', description: 'A reference to an encrypted project secret (Automations › Secrets). Resolved only inside the runner; never logged or returned.', properties: { secret: { type: 'string', pattern: SECRET_NAME } }, required: ['secret'], additionalProperties: false }

/** Wrap a `with` field schema so it also accepts Expr (and SecretRef where x-secret), recursively for nested values. */
function valueSchema(node: JsonSchema): JsonSchema {
  if (!node || typeof node !== 'object') return node
  const inner: JsonSchema = { ...node }
  if (inner.properties && typeof inner.properties === 'object') inner.properties = Object.fromEntries(Object.entries(inner.properties as Record<string, JsonSchema>).map(([k, v]) => [k, valueSchema(v)]))
  if (inner.items && typeof inner.items === 'object') inner.items = valueSchema(inner.items as JsonSchema)
  if (inner.additionalProperties && typeof inner.additionalProperties === 'object') inner.additionalProperties = valueSchema(inner.additionalProperties as JsonSchema)
  if (node['x-literal'] === true) return inner
  if (node['x-expr-only'] === true) return { ...(inner.description ? { description: inner.description } : {}), $ref: '#/$defs/Expr' }
  const alts: JsonSchema[] = [{ $ref: '#/$defs/Expr' }]
  if (node['x-secret'] === true) alts.push({ $ref: '#/$defs/SecretRef' })
  const { description, ...rest } = inner
  return { ...(description ? { description } : {}), anyOf: [rest, ...alts] }
}

/** The `with` object of a step: its properties accept values or expressions; the object itself is literal. */
function withSchema(s: JsonSchema): JsonSchema {
  const out: JsonSchema = { ...s }
  if (out.properties) out.properties = Object.fromEntries(Object.entries(out.properties as Record<string, JsonSchema>).map(([k, v]) => [k, valueSchema(v)]))
  if (out.additionalProperties && typeof out.additionalProperties === 'object') out.additionalProperties = valueSchema(out.additionalProperties as JsonSchema)
  return out
}

const stepIds = (description: string): JsonSchema => ({ type: 'array', items: { type: 'string', pattern: STEP_ID }, uniqueItems: true, description })

function stepSchema(m: StepTypeMeta): JsonSchema {
  const branches: Record<string, JsonSchema> = {}
  for (const b of m.branches ?? []) {
    if (b === 'cases') branches.cases = { type: 'object', description: 'Case value → step ids of that branch.', additionalProperties: stepIds('Step ids of this case.'), minProperties: 1 }
    else if (b === 'branches') branches.branches = { type: 'array', maxItems: 20, items: stepIds('Step ids of one branch.'), description: 'Branches that run at the same time; each is a list of step ids.' }
    else branches[b] = stepIds(b === 'body' ? 'Step ids run once per item.' : `Step ids of the ${b} branch.`)
  }
  const required = ['id', 'type']
  if (m.type === 'switch') required.push('cases')
  if (m.type === 'forEach') required.push('body')
  if (m.type === 'parallel') required.push('branches')
  if (Object.keys((m.withSchema.properties ?? {}) as object).length && ((m.withSchema.required as string[] | undefined)?.length || m.withSchema.minProperties)) required.push('with')
  return {
    title: m.title,
    description: m.description,
    type: 'object',
    properties: {
      id: { type: 'string', pattern: STEP_ID, description: 'Unique step id; later steps read the output as $steps.<id>.' },
      type: { const: m.type },
      title: { type: 'string', maxLength: 200, description: 'Label on the canvas.' },
      with: withSchema(m.withSchema),
      next: { type: ['string', 'null'], description: 'Step id to continue with (default: the next step of the same list); a step of the same list or of the main list. null ends the branch.' },
      retry: { type: 'object', properties: { attempts: { type: 'integer', minimum: 0, maximum: 10 }, backoffSeconds: { type: 'integer', minimum: 1, maximum: 3600 } }, additionalProperties: false, description: 'Retries on failure (default: none).' },
      timeoutSeconds: { type: 'integer', minimum: 1, maximum: 600, description: 'Step timeout in seconds (default 60, at most 600).' },
      onError: { type: 'string', pattern: '^(stop|continue|goto:[a-zA-Z][a-zA-Z0-9_]{0,63})$', description: 'stop | continue | goto:<stepId> (overrides settings.onError).' },
      disabled: { type: 'boolean', description: 'Skip this step (its output is null).' },
      ...branches,
    },
    required,
    additionalProperties: false,
  }
}

/** 0.10 (WS-K): settings.alerts (src/automations/alerts.ts). Shared with the validator's top-level schema. */
export const ALERTS_SCHEMA: JsonSchema = {
  type: 'object', additionalProperties: false,
  description: 'Failure alerts: after afterFailures failed runs in a row (dry runs and cancelled runs do not count), notify once until a run succeeds again.',
  properties: {
    afterFailures: { type: 'integer', minimum: 1, maximum: 100, description: 'Open the alert after this many failed runs in a row (default 1).' },
    notify: {
      type: 'object', additionalProperties: false, description: 'Project members to email: by role and/or by user id (or email). The Studio shows open alerts to everyone with automations:read.',
      properties: {
        roles: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 }, description: 'Roles, e.g. ["owner", "admin"].' },
        users: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 254 }, description: 'User ids or emails of project members.' },
        email: { type: 'boolean', description: 'Send the email (default true).' },
      },
    },
    webhook: { type: 'string', format: 'uri', pattern: '^https?://', maxLength: 2000, description: 'POST { automation, run, error, failures } here, signed (separe-signature) with the automation secret ALERTS_WEBHOOK_SECRET.' },
  },
}

export const SETTINGS: JsonSchema = {
  type: 'object', additionalProperties: false, description: 'Run settings.',
  properties: {
    concurrency: { type: 'integer', minimum: 1, maximum: 50, description: 'Runs of this automation at the same time (default 5).' },
    timeoutSeconds: { type: 'integer', minimum: 1, maximum: 86_400, description: 'Whole-run timeout, waits excluded (default 3600).' },
    onError: { enum: ['stop', 'continue'], description: 'Default for steps without onError (default stop).' },
    keepRunsDays: { type: 'integer', minimum: 1, maximum: 365, description: 'Keep run logs this many days (default 30).' },
    alerts: ALERTS_SCHEMA,
  },
}

/** JSON Schema 2020-12 of an AutomationDefinition with every registered step and trigger type. */
export function definitionSchema(opts: { stepTypes?: StepTypeMeta[]; triggerTypes?: TriggerTypeMeta[] } = {}): JsonSchema {
  const steps = opts.stepTypes ?? registeredSteps()
  const triggers = opts.triggerTypes ?? registeredTriggers()
  const key = (t: string) => t.replace(/[^a-zA-Z0-9]+/g, '_')
  const defs: Record<string, JsonSchema> = { Expr: EXPR, SecretRef: SECRET, Settings: SETTINGS }
  for (const t of triggers) defs[`trigger_${key(t.type)}`] = { title: t.title, description: t.description, ...t.schema }
  for (const s of steps) defs[`step_${key(s.type)}`] = stepSchema(s)
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://separe.dev/schemas/automation-definition.json',
    title: 'Separe automation',
    description: 'One trigger and a list of steps with explicit branches (then/else, cases/default, body) and optional next jumps. Values in `with` are JSON or { "expr": "<GROQ>" }. See docs/guides/automations.md.',
    type: 'object',
    properties: {
      id: { type: 'string', pattern: AUTOMATION_ID, description: 'Automation id (lowercase, digits, hyphens).' },
      title: { type: 'string', minLength: 1, maxLength: 200 },
      description: { type: 'string', maxLength: 2000 },
      trigger: { oneOf: triggers.map((t) => ({ $ref: `#/$defs/trigger_${key(t.type)}` })) },
      steps: { type: 'array', maxItems: LIMITS.steps, items: { oneOf: steps.map((s) => ({ $ref: `#/$defs/step_${key(s.type)}` })) } },
      settings: { $ref: '#/$defs/Settings' },
      runAs: { type: 'object', properties: { credential: { type: 'string', minLength: 1, maxLength: 100, description: 'Agent credential (token) id of this project. Absent: created on first enable with the saver\'s permissions ∩ what the steps need.' } }, additionalProperties: false },
      ui: {
        type: 'object', additionalProperties: false, description: 'Canvas layout only; ignored by the engine.',
        properties: {
          positions: { type: 'object', additionalProperties: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } },
          notes: { type: 'array', maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['id', 'text', 'at'], properties: { id: { type: 'string' }, text: { type: 'string', maxLength: 2000 }, at: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } } } },
        },
      },
    },
    required: ['id', 'title', 'trigger', 'steps'],
    additionalProperties: false,
    $defs: defs,
  }
}
