// TES-281 (WS-M): docs/reference/automations.md, generated from the registry so it cannot drift.
// Write it with `node scripts/gen-automation-reference.mjs`; test/automations-docs.test.ts fails when it is stale.
import type { StepTypeMeta, TriggerTypeMeta } from './types.ts'
import { stepTypes, triggerTypes } from './registry.ts'
import { LIMITS, SETTINGS, ALERTS_SCHEMA } from './schema.ts'
import { AUTOMATION_CONDITION_OPS, OP_INFO } from './values.ts' // TES-857

/** Every validation issue code (validateDefinition), with its level and meaning. */
export const ISSUE_CODES: [code: string, level: 'error' | 'warning', meaning: string][] = [
  ['invalid_type', 'error', 'A value has the wrong JSON type (the definition itself must be an object).'],
  ['invalid_value', 'error', 'A value is outside its allowed range, enum, pattern or format.'],
  ['missing_field', 'error', 'A required field is missing (the hint shows an example).'],
  ['unknown_field', 'error', 'A field is not part of the format (a misspelling, or a `with` field placed on the step).'],
  ['invalid_id', 'error', 'The automation id is not lowercase letters, digits and hyphens.'],
  ['reserved_id', 'error', 'The automation id is taken by an API path (validate, templates, …).'],
  ['definition_too_large', 'error', `The definition is larger than ${LIMITS.definitionBytes / 1024} KB.`],
  ['no_steps', 'warning', 'The automation has no steps yet.'],
  ['too_many_steps', 'error', `More than ${LIMITS.steps} steps.`],
  ['unknown_trigger_type', 'error', 'trigger.type is not a trigger type (the hint suggests the closest one).'],
  ['schedule_needs_one', 'error', 'A schedule trigger needs exactly one of cron and everyMinutes.'],
  ['invalid_cron', 'error', 'The cron expression is not five valid fields.'],
  ['invalid_signature_config', 'error', 'trigger.signature of an incoming trigger is incomplete (scheme hmac needs header) or has fields its scheme does not use.'],
  ['invalid_timezone', 'error', 'The time zone is not an IANA name.'],
  ['invalid_step_id', 'error', 'A step id is not letters, digits and _ starting with a letter.'],
  ['duplicate_step_id', 'error', 'Two steps share an id.'],
  ['unknown_step_type', 'error', 'A step type is not registered (the hint suggests the closest one).'],
  ['expr_required', 'error', 'A field that takes only an expression got a literal value (x-expr-only, plugin steps).'],
  ['expr_not_allowed', 'error', 'An expression is used in a field that takes a literal value (method, labels, query text, …).'],
  ['secret_not_allowed', 'error', 'A secret reference is used in a field that does not accept secrets.'],
  ['value_not_allowed', 'error', 'A placeholder ({{ … }}) is used in a field that takes a fixed value (labels, a channel, a type, …).'],
  ['invalid_condition', 'error', 'A condition is not a rule { field, op, value } or an all / any / not group, an operator is unknown, or a rule misses its value.'],
  ['invalid_secret_name', 'error', 'A secret name is not UPPER_SNAKE_CASE.'],
  ['unknown_branch_step', 'error', 'then/else/cases/default/body/branches names a step that does not exist.'],
  ['step_in_two_branches', 'error', 'A step is listed in two branches.'],
  ['branch_cycle', 'error', 'A step is inside its own branch, directly or through other steps.'],
  ['branch_too_deep', 'error', `Branches are nested more than ${LIMITS.branchDepth} levels deep.`],
  ['unknown_next_step', 'error', 'next or onError goto names a step that does not exist.'],
  ['bad_jump', 'error', 'next or goto jumps into another branch, or out of a parallel branch or the body of a forEach with concurrency.'],
  ['groq_syntax', 'error', 'An expression, filter, condition or query is not valid GROQ-lite.'],
  ['expr_too_long', 'error', `An expression is longer than ${LIMITS.exprLength} characters.`],
  ['unknown_step_ref', 'error', '$steps.<id> names a step that does not exist.'],
  ['step_not_run', 'error', '$steps.<id> is read before that step can have run on every path (later in the list, only in one branch, inside a loop, in a sibling branch of a parallel step, or in trigger.filter).'],
  ['item_outside_foreach', 'error', '$item or $index is used outside a forEach body.'],
  ['cycle', 'warning', 'next or goto jumps backwards: a loop, ended by a filter or stop step or by the steps-per-run limit (prefer forEach).'],
  ['unreachable_step', 'warning', 'A step can never run (a stop, fail or jump comes before it).'],
  ['empty_branch', 'warning', 'An if step has neither then nor else steps, or a parallel step has fewer than two non-empty branches.'],
  ['disabled_step_ref', 'warning', '$steps.<id> reads a disabled step (its output is null).'],
  ['unknown_trigger_field', 'warning', '$trigger.<field> is not a field of the trigger type.'],
  ['unknown_var', 'warning', '$vars.<name> is never set by a set step.'],
  ['unknown_param', 'warning', 'A $parameter is not defined in this scope (it evaluates to null).'],
]

type S = Record<string, any>
const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ')

function typeOf(s: S | undefined): string {
  if (!s || typeof s !== 'object') return 'any'
  if (s.const !== undefined) return `\`${JSON.stringify(s.const)}\``
  if (Array.isArray(s.enum)) return s.enum.map((e: unknown) => `\`${JSON.stringify(e)}\``).join(' \\| ')
  const t = Array.isArray(s.type) ? s.type.join(' \\| ') : s.type
  if (t === 'array') {
    const it = s.items as S | undefined
    return it?.enum ? `array of ${typeOf(it)}` : `${typeOf(it)}[]`
  }
  if (t === 'string' && s.format) return `string (${s.format})`
  return t ?? 'any'
}

function accepts(s: S): string {
  const out: string[] = []
  if (s['x-expr-only'] === true) return 'expr only'
  if (s['x-condition'] === true) return 'condition'
  if (s['x-literal'] !== true) out.push('values, expr')
  if (s['x-secret'] === true) out.push('secret')
  if (s['x-groq'] === true) out.push('GROQ text')
  return out.join(', ') || 'literal'
}

function limits(s: S): string {
  const parts: string[] = []
  if (s.minimum !== undefined || s.maximum !== undefined) parts.push(`${s.minimum ?? ''}–${s.maximum ?? ''}`)
  if (s.maxLength !== undefined) parts.push(`max ${s.maxLength} chars`)
  if (s.maxItems !== undefined) parts.push(`max ${s.maxItems} items`)
  if (s.pattern) parts.push(`\`${s.pattern}\``)
  return parts.length ? ` (${parts.join(', ')})` : ''
}

/** A list item's text: no table escaping, one line. */
const plain = (s: string) => s.replace(/\n/g, ' ')
/** The type as a list shows it (typeOf escapes the pipes for tables). */
const typeIn = (s: S | undefined) => typeOf(s).replace(/ \\\| /g, ' | ')

/** The fields of a schema as a labelled list: one item per field, its type and rules in parentheses. */
function fieldTable(schema: S, opts: { withAccepts?: boolean; skip?: string[] } = {}): string {
  const props = (schema.properties ?? {}) as Record<string, S>
  const required = new Set((schema.required ?? []) as string[])
  const rows = Object.entries(props).filter(([k]) => !opts.skip?.includes(k))
  if (!rows.length) return '_No fields._\n'
  return rows.map(([k, s]) => {
    const facts = [typeIn(s), ...(required.has(k) ? ['required'] : []), ...(opts.withAccepts ? [`accepts ${accepts(s)}`] : [])]
    const text = `${plain(String(s.description ?? ''))}${limits(s)}`.trim()
    return `- **\`${k}\`** (${facts.join(', ')})${text ? `: ${text}` : ''}`
  }).join('\n') + '\n'
}

/** The fields an expression reads (`$trigger.…`), as a labelled list. */
function scopeTable(schema: S, prefix = '$trigger'): string {
  const rows: string[] = []
  const walk = (s: S, path: string, depth: number) => {
    for (const [k, v] of Object.entries((s.properties ?? {}) as Record<string, S>)) {
      const text = plain(String(v.description ?? ''))
      rows.push(`- **\`${path}.${k}\`** (${typeIn(v)})${text ? `: ${text}` : ''}`)
      if (depth < 1 && v.properties && v.additionalProperties === false) walk(v, `${path}.${k}`, depth + 1)
    }
  }
  walk(schema, prefix, 0)
  return rows.join('\n') + '\n'
}

function triggerSection(t: TriggerTypeMeta): string {
  const ex = (t.schema.examples as unknown[] | undefined)?.[0]
  return [
    `### \`${t.type}\``, '', `**${t.title}.** ${t.description}`, '',
    'Trigger fields (besides `type`; every trigger also takes `dataset` and `filter`):', '', fieldTable(t.schema, { skip: ['type', 'dataset', 'filter'] }),
    '`$trigger` in expressions:', '', scopeTable(t.scopeSchema),
    ...(ex ? ['Example:', '', '```json', JSON.stringify(ex, null, 2), '```', ''] : []),
  ].join('\n')
}

const DRY: Record<StepTypeMeta['dryRun'], string> = { run: 'runs (no side effects)', simulate: 'simulated: validated, not written', skip: 'skipped: mocked output, nothing sent' }

function stepSection(s: StepTypeMeta): string {
  const ex = (s.withSchema.examples as unknown[] | undefined)?.[0]
  const output = s.outputSchema as S
  return [
    `#### \`${s.type}\``, '', `**${s.title}.** ${s.description}`, '',
    `- Side effect: **${s.sideEffect}** · dry run: ${DRY[s.dryRun]} · needs: ${s.needs.length ? s.needs.map((n) => `\`${n}\``).join(', ') : 'nothing'}${s.branches?.length ? ` · branches: ${s.branches.map((b) => `\`${b}\``).join(', ')}` : ''}`, '',
    '`with`:', '', fieldTable(s.withSchema, { withAccepts: true }),
    `Output (\`$steps.<id>\`): ${output.properties ? '' : `${esc(String(output.description ?? 'any value'))}`}`, '',
    ...(output.properties ? [fieldTable(output)] : []),
    ...(ex ? ['Example:', '', '```json', JSON.stringify({ id: 'example', type: s.type, with: ex }, null, 2), '```', ''] : []),
  ].join('\n')
}

const GROUPS: [StepTypeMeta['group'], string][] = [['logic', 'Logic'], ['content', 'Content'], ['ai', 'AI'], ['people', 'People'], ['outbound', 'Outbound'], ['plugin', 'Plugin steps']]

/** The Markdown of docs/reference/automations.md. */
export function automationReference(): string {
  const steps = stepTypes(), triggers = triggerTypes()
  const lines = [
    '# Automation reference',
    '',
    '<!-- Generated from src/automations/definition/registry.ts by `node scripts/gen-automation-reference.mjs`. Do not edit by hand. -->',
    '',
    `Every trigger type, step type and validation code of [automations](../guides/automations.md), with their fields. The same metadata is served as JSON by \`GET /v1/projects/:pid/automations/step-types\` and \`…/trigger-types\`, by the MCP tool \`list_automation_step_types\`, and as a JSON Schema 2020-12 at \`GET /v1/projects/:pid/automations/schema.json\`.`,
    '',
    'In the field lists, **accepts** says what a `with` value may be: `values` means text may hold placeholders such as `"Published: {{ $trigger.document.title }}"` (a value that is one placeholder and nothing else keeps its type: a list stays a list), `expr` means `{ "expr": "<GROQ-lite>" }` instead of a literal, `secret` means `{ "secret": "NAME" }`, `condition` means a condition (below), and `literal` means the value must be written out.',
    '',
    '## Conditions',
    '',
    'Trigger filters, `content.matches` and `date.relative` conditions, and the conditions of `if`, `filter`, `waitFor` and `content.find` take a condition object, the shape the Studio\'s condition builder writes, or GROQ-lite text. A condition object is a rule or a group:',
    '',
    '```json',
    '{ "all": [',
    '  { "field": "$trigger.document.category", "op": "==", "value": "news" },',
    '  { "any": [ { "field": "$trigger.document.stock", "op": "<", "value": 5 }, { "not": { "field": "$trigger.document.tags", "op": "notEmpty" } } ] }',
    '] }',
    '```',
    '',
    '`field` is an expression (in document conditions, a field of the document itself: `stock`, `seo.description`). `value` may hold placeholders. Text compares without case; references compare by id. The operators:',
    '',
    ...AUTOMATION_CONDITION_OPS.map((op) => `- \`${op}\`: ${OP_INFO[op].label}${OP_INFO[op].value === 'none' ? ' (no value)' : OP_INFO[op].value === 'list' ? ' (a list of values)' : OP_INFO[op].value === 'duration' ? ' (a duration such as `P7D`)' : ''}`),
    '',
    '`changed` holds when the field differs between `$trigger.before` and the document after a content change.',
    '',
    '## Triggers',
    '',
    '| Type | Title |',
    '|---|---|',
    ...triggers.map((t) => `| [\`${t.type}\`](#${t.type.toLowerCase().replace(/\./g, '')}) | ${t.title} |`),
    '',
    ...triggers.map(triggerSection),
    '## Steps',
    '',
    'Fields every step has: `id` (unique, `^[a-zA-Z][a-zA-Z0-9_]{0,63}$`), `type`, `title`, `with`, `next` (a later step id, or null to end the branch), `retry` (`{ attempts: 0–10, backoffSeconds: 1–3600 }`), `timeoutSeconds` (1–600, default 60), `onError` (`stop`, `continue` or `goto:<stepId>`) and `disabled`.',
    '',
    '| Type | In the Studio | Side effect | Dry run |',
    '|---|---|---|---|',
    ...steps.map((s) => `| [\`${s.type}\`](#${s.type.toLowerCase().replace(/[.:/]/g, '')}) | ${s.title} | ${s.sideEffect} | ${s.dryRun} |`),
    '',    'Plugins can add their own steps, named `plugin:<plugin>/<step>` (for example `plugin:shopify/create-order`). They exist only in projects where the plugin is enabled, are listed by `list_automation_step_types` and in the canvas palette, and have the same fields as built-in steps; see [Plugin API](plugin-api/routes-and-tools.md#automation-steps).',
    '',
  ]
  for (const [g, title] of GROUPS) {
    const list = steps.filter((s) => s.group === g)
    if (!list.length) continue
    lines.push(`### ${title}`, '', ...list.map(stepSection))
  }
  const alertProps = (ALERTS_SCHEMA.properties ?? {}) as Record<string, S>
  lines.push(
    '## Settings',
    '',
    '`settings` of a definition (all optional):',
    '',
    fieldTable(SETTINGS as S),
    '`settings.alerts` ([failure alerts](../guides/automations/runs-and-security.md#failure-alerts)):',
    '',
    fieldTable(ALERTS_SCHEMA as S),
    '`settings.alerts.notify`:',
    '',
    fieldTable(alertProps.notify),
    'The server adds warnings when it validates `settings.alerts` in a project: `unknown_member` (a user in `notify.users` is not a member), `member_cannot_read_automations` (that member cannot open automations, so the alert is not mailed to them), `no_members_in_role` (no member has a role in `notify.roles`) and `alert_secret_missing` (`webhook` is set but the automation secret `ALERTS_WEBHOOK_SECRET` that signs it is not).',
    '',
    '## Validation codes',
    '',
    `\`validateDefinition\` (POST …/automations/validate, \`upsert_automation\` with \`dryRun: true\`, \`separe deploy --dry-run\`) returns issues with \`path\`, \`code\`, \`message\`, \`hint\` and \`level\`. Errors make the definition invalid; warnings do not.`,
    '',
    '| Code | Level | Meaning |',
    '|---|---|---|',
    ...ISSUE_CODES.map(([c, l, m]) => `| \`${c}\` | ${l} | ${esc(m)} |`),
    '',
    '## Limits',
    '',
    '| Limit | Value |',
    '|---|---|',
    `| Steps per automation | ${LIMITS.steps} |`,
    `| Definition size | ${LIMITS.definitionBytes / 1024} KB |`,
    `| Expression length | ${LIMITS.exprLength} characters |`,
    `| Branch nesting | ${LIMITS.branchDepth} levels |`,
    '| `parallel` branches | 20 |',
    '| `forEach` concurrency | 10 items at a time |',
    '| `approval` and `waitFor` timeout | 90 days |',
    `| API request body | ${LIMITS.bodyBytes / 1024} KB |`,
    `| Incoming hook body | ${LIMITS.hookBodyBytes / 1024} KB |`,
    '',
  )
  return lines.join('\n')
}
