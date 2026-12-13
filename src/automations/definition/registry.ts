// TES-281 (WS-M): metadata of every automation step type and trigger type. One source for the definition JSON Schema
// (schema.ts), static validation (validate.ts), the Studio's side-panel forms and GROQ completion, the MCP tool
// list_automation_step_types and the generated reference (docs/reference/automations.md).
//
// E implements each step in src/automations/steps/<group>.ts (defineStepRunner); a type is complete when both exist.
//
// Schema conventions (JSON Schema 2020-12 plus three annotations):
//  - every value in `with` may also be { "expr": "<GROQ>" } unless the field says "x-literal": true;
//  - "x-secret": true marks fields that accept { "secret": "NAME" } (URLs, headers, signing keys);
//  - "x-groq": true marks string fields that hold GROQ text (parsed by the validator);
//  - "x-literal": true marks fields that take no expression; "x-expr-only": true fields that take only one (plugins);
//  - `examples` on withSchema / trigger schema holds one complete, valid example.
import type { StepTypeMeta, TriggerType, TriggerTypeMeta } from './types.ts'
import { SepareError } from '../../lib/errors.ts'

type S = Record<string, unknown>
const str = (description: string, extra: S = {}): S => ({ type: 'string', description, ...extra })
const int = (description: string, extra: S = {}): S => ({ type: 'integer', description, ...extra })
const bool = (description: string, extra: S = {}): S => ({ type: 'boolean', description, ...extra })
const strs = (description: string, extra: S = {}): S => ({ type: 'array', items: { type: 'string' }, description, ...extra })
const obj = (properties: S, required: string[] = [], extra: S = {}): S => ({ type: 'object', properties, required, additionalProperties: false, ...extra })
const open = (description: string, extra: S = {}): S => ({ type: 'object', description, ...extra })
const any = (description: string): S => ({ description })
const groq = (description: string, extra: S = {}): S => ({ type: 'string', description, 'x-groq': true, 'x-literal': true, minLength: 1, maxLength: 10_000, ...extra })
const secretStr = (description: string, extra: S = {}): S => ({ type: 'string', description: `${description} Accepts a secret: { "secret": "NAME" }.`, 'x-secret': true, ...extra })
const docId = (description = 'Document id (base id, without "drafts.").') => str(description, { minLength: 1, maxLength: 200 })
const dateTime = (description: string) => str(description, { format: 'date-time' })
const duration = (description: string) => str(description, { format: 'duration' })

const actor = obj({ kind: str('user | token | …'), id: str('Actor id'), label: str('Display name') }, [], { description: 'Who caused the event.' })
const documentScope = (what: string) => ({ type: ['object', 'null'], description: `${what} (the full document, as the run-as credential may read it).`, properties: { _id: str('Document id'), _type: str('Type'), _rev: str('Revision') } })
const condition = (what: string): S => ({ type: ['boolean', 'string'], description: `${what} Usually { "expr": "<GROQ>" }; a plain string is evaluated as GROQ too.`, 'x-groq': true })
const docOut = (extra: S = {}, required: string[] = []) => obj({ id: str('Document id (without drafts.).'), transactionId: { type: ['string', 'null'], description: 'Transaction of the write (null in dry runs).' },
  ...extra, dryRun: bool('True in dry runs.'), validation: { type: 'array', description: 'Dry runs: validation of the simulated write.' }, document: open('Dry runs: the document as it would be written.'), replayed: bool('True when a retried attempt found its write already done.') }, ['id', ...required])

// ------------------------------------------------------------------------------------------------ step types

/** TES-774: why a condition matched or not (if, filter): its checks and the values they read. */
const explainSchema = () => open('Why the condition matched or not: { expr, result, checks: [{ expr, result, values: [{ expr, value }] }] }. Each check is a part of the condition between && and ||; values are what it read (long values are shortened).')

const STEPS: StepTypeMeta[] = [
  // ---------------------------------------------------------------- logic
  {
    type: 'if', group: 'logic', title: 'If / else', sideEffect: 'none', needs: [], dryRun: 'run', branches: ['then', 'else'],
    description: 'Branch on a condition. `then` and `else` are lists of step ids that run as a branch; afterwards the flow continues after the `if` step. ' +
      'Output: { result, branch, explain } (explain: the checks of the condition and the values they read). Example: { "id": "big", "type": "if", "with": { "condition": { "expr": "$trigger.submission.budget >= 10000" } }, "then": ["notify"], "else": ["log"] }.',
    withSchema: { ...obj({ condition: condition('The condition; truthy runs then.') }, ['condition']), examples: [{ condition: { expr: '$trigger.submission.budget >= 10000' } }] },
    outputSchema: obj({ result: bool('The evaluated condition.'), branch: str('then or else.', { enum: ['then', 'else'] }), explain: explainSchema() }, ['result', 'branch']),
  },
  {
    type: 'switch', group: 'logic', title: 'Switch', sideEffect: 'none', needs: [], dryRun: 'run', branches: ['cases', 'default'],
    description: 'Pick one branch by value: `with.value` (usually an expression) is turned into text and compared with the keys of `cases` (each a list of step ids); `default` runs when no key matches. ' +
      'Output: { value, case } (case is the matching key or null; then cases lists the keys the value was compared with). Example: { "type": "switch", "with": { "value": { "expr": "$steps.classify.label" } }, "cases": { "eshop": ["slack"], "website": ["mail"] }, "default": ["log"] }.',
    withSchema: { ...obj({ value: any('Value to compare with the case keys (as text; null becomes "null").') }, ['value']), examples: [{ value: { expr: '$steps.classify.label' } }] },
    outputSchema: obj({ value: any('The evaluated value.'), case: { type: ['string', 'null'], description: 'The matching case key, or null when default ran.' }, cases: { type: 'array', items: { type: 'string' }, description: 'When no case matched: the keys the value was compared with.' } }, ['value', 'case']),
  },
  {
    type: 'forEach', group: 'logic', title: 'For each', sideEffect: 'none', needs: [], dryRun: 'run', branches: ['body'],
    description: 'Run the `body` steps once per item, one item at a time, or `with.concurrency` (2-10) items at a time. Give `with.items` (an array, or an expression returning one) or `with.query` (GROQ over published content, with `params`). ' +
      'Inside the body, `$item` is the current item, `$index` its position and `$steps.<bodyStep>` the output of this iteration. Output after the loop: { count, results } where results[i] maps body step ids to their outputs (in item order, also with concurrency). ' +
      'With concurrency, items run side by side: a body step that waits (delay, approval, waitFor) holds its slot, and a failing item cancels the others. ' +
      'At most 1000 items; more fail the step with foreach_too_large, so slice the list.',
    withSchema: { ...obj({ items: { type: 'array', description: 'The items: an array, or an expression returning one.' }, query: groq('GROQ query returning the items (instead of items); published perspective.'), params: open('Query parameters (with query).'),
      concurrency: int('Items processed at the same time, 1-10 (default 1: one after another).', { minimum: 1, maximum: 10 }) }, [], { anyOf: [{ required: ['items'] }, { required: ['query'] }] }),
      examples: [{ query: '*[_type == "product" && stock < $min][0...50]{_id, title, stock}', params: { min: 5 } }] },
    outputSchema: obj({ count: int('Number of items processed.'), results: { type: 'array', items: open('Outputs of the body steps for one item, by step id.'), description: 'One entry per item.' } }, ['count', 'results']),
  },
  {
    type: 'parallel', group: 'logic', title: 'Parallel', sideEffect: 'none', needs: [], dryRun: 'run', branches: ['branches'],
    description: 'Run several branches at the same time: `branches` is a list of branches, each a list of step ids (like then/else). The step ends when every branch has ended; afterwards the flow continues after it, ' +
      'and the outputs of the branch steps ($steps.<id>) are available to the steps after the parallel step. Inside a branch, do not read the steps of another branch (they may not have run yet). ' +
      'A branch that waits (delay, approval, waitFor) waits on its own while the others go on. failFast (default true) cancels the other branches when one fails; a failed branch fails the step unless onError says otherwise. ' +
      'Output: { branches: [{ status, error? }] } in branch order (status succeeded, failed or cancelled). ' +
      'Example: { "id": "fanOut", "type": "parallel", "branches": [["notifySlack"], ["mailSales", "logMail"]] }.',
    withSchema: { ...obj({ failFast: bool('Cancel the other branches when one fails (default true).', { 'x-literal': true }) }), examples: [{ failFast: true }] },
    outputSchema: obj({ branches: { type: 'array', description: 'One entry per branch, in order.', items: obj({ status: str('succeeded, failed or cancelled.', { enum: ['succeeded', 'failed', 'cancelled', 'stopped'] }), error: open('The branch\'s error: { code, message, stepId }.') }, ['status']) }, error: open('With onError continue or goto: the error of the failed branch.') }, ['branches']),
  },
  {
    type: 'set', group: 'logic', title: 'Set variables', sideEffect: 'none', needs: [], dryRun: 'run',
    description: 'Set run variables: every key of `with` becomes `$vars.<key>` for the following steps (and this step\'s output). Use it to compute a value once, or to set the same variable in both branches of an if. ' +
      'Example: { "type": "set", "with": { "isVip": { "expr": "$trigger.submission.budget > 50000" } } }.',
    withSchema: { type: 'object', description: 'Variable name → value or expression.', propertyNames: { pattern: '^[a-zA-Z][a-zA-Z0-9_]{0,63}$' }, additionalProperties: any('The value of the variable.'), examples: [{ isVip: { expr: '$trigger.submission.budget > 50000' } }] },
    outputSchema: open('The variables that were set, by name.'),
  },
  {
    type: 'transform', group: 'logic', title: 'Transform', sideEffect: 'none', needs: [], dryRun: 'run',
    description: 'Compute a value: `with.value` (usually an expression), or `with.projection` (GROQ evaluated with @ bound to `with.input`). The output is the value itself, so later steps read `$steps.<id>` or `$steps.<id>.field`. ' +
      'Example: { "type": "transform", "with": { "value": { "expr": "{ \\"name\\": $trigger.submission.name, \\"email\\": lower($trigger.submission.email) }" } } }.',
    withSchema: { ...obj({ value: any('The value, usually { "expr": "<GROQ>" }.'), input: any('Input of the projection (@).'), projection: groq('GROQ evaluated with @ = input, e.g. "{name, \\"slug\\": slug.current}".') }, [], { minProperties: 1 }),
      examples: [{ value: { expr: '{ "name": $trigger.submission.name, "email": lower($trigger.submission.email) }' } }] },
    outputSchema: any('The computed value.'),
  },
  {
    type: 'filter', group: 'logic', title: 'Continue only if', sideEffect: 'none', needs: [], dryRun: 'run',
    description: 'End the run quietly (successfully) unless the condition is true. Use it for conditions that need data from earlier steps; conditions on the event itself belong in trigger.filter. Output: { passed, explain } (explain: the checks of the condition and the values they read).',
    withSchema: { ...obj({ condition: condition('Continue when true.') }, ['condition']), examples: [{ condition: { expr: 'count($steps.recent.result) > 0' } }] },
    outputSchema: obj({ passed: bool('Whether the run continued.'), explain: explainSchema() }, ['passed']),
  },
  {
    type: 'delay', group: 'logic', title: 'Delay', sideEffect: 'none', needs: [], dryRun: 'run',
    description: 'Wait durably (the run survives restarts and continues afterwards): `until` (a date-time), `duration` (ISO 8601: "PT2H", "P1D"), or seconds/minutes/hours/days (added up). At most one year. Dry runs do not wait. Output: { until }.',
    withSchema: { ...obj({ until: dateTime('Continue at this date-time (ISO 8601). In the past: continue at once.'), duration: duration('ISO 8601 duration, e.g. PT15M, PT2H, P1D.'),
      seconds: { type: 'number', minimum: 0, description: 'Seconds.' }, minutes: { type: 'number', minimum: 0, description: 'Minutes.' }, hours: { type: 'number', minimum: 0, description: 'Hours.' }, days: { type: 'number', minimum: 0, description: 'Days.' } }, [], { minProperties: 1 }),
      examples: [{ duration: 'P1D' }] },
    outputSchema: obj({ until: dateTime('When the run continued (or would continue, in a dry run).') }, ['until']),
  },
  {
    type: 'waitFor', group: 'logic', title: 'Wait for an event', sideEffect: 'none', needs: [], dryRun: 'simulate',
    description: 'Wait durably until an event happens, then continue: a content change, a document starting to match a condition, a form submission, a submission status change, a call of this automation\'s incoming hook or a published release. ' +
      '`event` is shaped like the trigger of that type (same fields, e.g. { "type": "content.changed", "types": ["post"], "events": ["published"] }); `filter` is a GROQ condition where $event is the event (the fields $trigger has for that trigger type) and $trigger, $steps and $vars are this run\'s, ' +
      'e.g. "$event.documentId == $trigger.documentId". Only events after the step started count; the first match wins. timeout (required, at most P90D): onTimeout "continue" (default) goes on with { event: null, timedOut: true }, "fail" fails the step with wait_timed_out. ' +
      'Writes of this automation are ignored like ignoreOwnWrites. Dry runs do not wait: they return sample.event (or sample.events.<stepId>), or a timeout when the sample has none. Output: { event, timedOut }.',
    withSchema: { ...obj({
      event: { type: 'object', required: ['type'], description: 'The event, shaped like a trigger of that type (its fields; dataset defaults to the run\'s).', properties: { type: { enum: ['content.changed', 'content.matches', 'form.submitted', 'submission.status', 'incoming', 'release.published'], description: 'Event type.' } } },
      filter: groq('GROQ condition on the event: $event is the event, $trigger, $steps and $vars are this run\'s. Example: "$event.documentId == $trigger.documentId".', { 'x-groq-params': ['event'] }),
      timeout: duration('How long to wait at most (ISO 8601, at most P90D), e.g. P3D.'),
      onTimeout: str('continue (default): go on with timedOut true; fail: the step fails with wait_timed_out.', { enum: ['continue', 'fail'], 'x-literal': true }),
    }, ['event', 'timeout']), examples: [{ event: { type: 'submission.status', form: 'contact' }, filter: '$event.documentId == $trigger.documentId', timeout: 'P2D' }] },
    outputSchema: obj({ event: { type: ['object', 'null'], description: 'The matching event ($trigger shape of its type), or null after a timeout.' }, timedOut: bool('True when the timeout ended the wait.'), dryRun: bool('True in dry runs.') }, ['event', 'timedOut']),
  },
  {
    type: 'stop', group: 'logic', title: 'Stop', sideEffect: 'none', needs: [], dryRun: 'run',
    description: 'End the run successfully here (later steps do not run). Optional reason for the run log.',
    withSchema: { ...obj({ reason: str('Why the run stopped (shown in the run log).', { maxLength: 500 }) }), examples: [{ reason: 'Nothing to do' }] },
    outputSchema: obj({ reason: { type: ['string', 'null'] } }),
  },
  {
    type: 'fail', group: 'logic', title: 'Fail', sideEffect: 'none', needs: [], dryRun: 'run',
    description: 'End the run as failed with a message (and an optional snake_case code, default automation_failed). Retries and failure alerts treat it like any failure.',
    withSchema: { ...obj({ message: str('Error message.', { minLength: 1, maxLength: 1000 }), code: str('Error code, snake_case.', { pattern: '^[a-z][a-z0-9_]{0,63}$' }) }, ['message']), examples: [{ message: 'The lead has no email address', code: 'missing_email' }] },
    outputSchema: obj({}),
  },

  // ---------------------------------------------------------------- content
  {
    type: 'query', group: 'content', title: 'Query (GROQ)', sideEffect: 'none', needs: ['content:read'], dryRun: 'run',
    description: 'Run a GROQ-lite query against the trigger\'s dataset with the run-as permissions (read scopes apply). Pass values with `params` (each may be an expression); in the query they are $name. ' +
      'Output: { result }. Example: { "type": "query", "with": { "query": "*[_type == \\"product\\" && stock < $min]{_id, title, stock}", "params": { "min": 5 } } }.',
    withSchema: { ...obj({ query: groq('GROQ-lite query text (literal; use params for values).'), params: open('Query parameters: name → value or expression.'), perspective: str('published (default), drafts or raw.', { enum: ['published', 'drafts', 'raw'], 'x-literal': true }) },
      ['query']), examples: [{ query: '*[_type == "product" && stock < $min]{_id, title, stock}', params: { min: 5 } }] },
    outputSchema: obj({ result: any('The query result.') }, ['result']),
  },
  {
    type: 'content.create', group: 'content', title: 'Create document', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    description: 'Create a draft document (publish: true also publishes it and needs content:publish). `document` holds the fields (no _id/_type), usually an expression object; input is normalized like the API (Markdown for Portable Text, plain ids for references). ' +
      'The id is stable per run step, so a retry does not create a second document. Output: { id, transactionId, published }. ' +
      'Example: { "type": "content.create", "with": { "type": "lead", "document": { "expr": "{ \\"name\\": $trigger.submission.name, \\"email\\": $trigger.submission.email }" }, "publish": true } }.',
    withSchema: { ...obj({ type: str('Document type.', { minLength: 1, 'x-literal': true }), document: open('Field values of the new document.'), id: docId('Document id (default: generated, stable per run step).'), publish: bool('Publish right away (needs content:publish). Default false.') }, ['type', 'document']),
      examples: [{ type: 'lead', document: { expr: '{ "name": $trigger.submission.name, "email": $trigger.submission.email }' }, publish: true }] },
    outputSchema: docOut({ published: bool('Whether it was published.') }, ['published']),
  },
  {
    type: 'content.patch', group: 'content', title: 'Patch document', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    description: 'Change fields of a document\'s draft (created from the published version when needed): set, unset, setIfMissing, inc, dec and append (path → items to add to an array). publish: true publishes the result (needs content:publish). ' +
      'Paths look like "title", "seo.description", "tags". Output: { id, transactionId, published }. Example: { "type": "content.patch", "with": { "id": { "expr": "$trigger.documentId" }, "set": { "needsTranslation": false } } }.',
    withSchema: { ...obj({ id: docId(), set: open('Path → value.'), unset: strs('Paths to remove.'), setIfMissing: open('Path → value, only when empty.'), inc: open('Path → number to add.'), dec: open('Path → number to subtract.'), append: open('Path → array of items to append.'),
      publish: bool('Publish after patching (needs content:publish). Default false.') }, ['id'], { anyOf: ['set', 'unset', 'setIfMissing', 'inc', 'dec', 'append', 'publish'].map((k) => ({ required: [k] })) }),
      examples: [{ id: { expr: '$trigger.documentId' }, set: { needsTranslation: false } }] },
    outputSchema: docOut({ published: bool('Whether it was published.') }, ['published']),
  },
  {
    type: 'content.upsert', group: 'content', title: 'Create or update by a unique field', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    description: 'Create a document, or update the one whose matchBy field has the same value (e.g. a contact by email), so a run never creates a duplicate. The match field needs "validation": { "unique": true } in the schema (slugs are unique by default). ' +
      '`document` holds the fields (set on the match\'s draft, or the new document\'s); publish: true also publishes it (needs content:publish). A new document\'s id is stable per run step, so a retry does not create a second one. Output: { id, transactionId, created, published }. ' +
      'Example: { "type": "content.upsert", "with": { "type": "contact", "matchBy": "email", "document": { "expr": "{ \\"email\\": $trigger.submission.email, \\"name\\": $trigger.submission.name }" } } }.',
    withSchema: { ...obj({ type: str('Document type.', { minLength: 1, 'x-literal': true }), matchBy: str('The unique field to match by, e.g. "email".', { minLength: 1, 'x-literal': true }), document: open('Field values; must include the matchBy field.'),
      publish: bool('Publish the document (needs content:publish). Default false.') }, ['type', 'matchBy', 'document']),
      examples: [{ type: 'contact', matchBy: 'email', document: { expr: '{ "email": $trigger.submission.email, "name": $trigger.submission.name }' } }] },
    outputSchema: docOut({ created: bool('True when a new document was created, false when one was updated.'), published: bool('Whether it was published.') }, ['created', 'published']),
  },
  {
    type: 'content.publish', group: 'content', title: 'Publish document', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    description: 'Publish a document\'s draft (validated with publish rules; an invalid draft fails the step, and so does one whose embargo time is still ahead, with the code embargoed). Output: { id, transactionId, published }.',
    withSchema: { ...obj({ id: docId() }, ['id']), examples: [{ id: { expr: '$trigger.documentId' } }] },
    outputSchema: docOut({ published: bool('True.') }),
  },
  {
    type: 'content.unpublish', group: 'content', title: 'Unpublish document', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    description: 'Take a document offline (its content stays as a draft). Output: { id, transactionId, published: false }. Typical use: one day after event.date (trigger date.relative).',
    withSchema: { ...obj({ id: docId() }, ['id']), examples: [{ id: { expr: '$trigger.documentId' } }] },
    outputSchema: docOut({ published: bool('False.') }),
  },
  {
    type: 'content.delete', group: 'content', title: 'Delete document', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    description: 'Delete a document (draft and published). Refuses while published documents reference it, unless force is true. Output: { id, transactionId, deleted }. Destructive: enabling an automation with this step from an agent credential may need a person\'s approval.',
    withSchema: { ...obj({ id: docId(), force: bool('Delete even when other documents reference it.') }, ['id']), examples: [{ id: { expr: '$trigger.documentId' } }] },
    outputSchema: docOut({ deleted: bool('True.') }),
  },
  {
    type: 'content.duplicate', group: 'content', title: 'Duplicate document', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    description: 'Copy a document into a new draft; `attributes` replace fields of the copy (slugs get a unique -copy suffix). Output: { id, transactionId, source }.',
    withSchema: { ...obj({ id: docId('Source document id.'), newId: docId('Id of the copy (default: generated, stable per run step).'), attributes: open('Field values that replace the copied ones.') }, ['id']), examples: [{ id: { expr: '$trigger.documentId' }, attributes: { title: { expr: '$trigger.document.title + " (copy)"' } } }] },
    outputSchema: docOut({ source: str('Copied document id.') }, ['source']),
  },
  {
    type: 'content.from_template', group: 'content', title: 'Create from template', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    description: 'Create a new draft from a page template (with its child pages, for page trees): its values and body, with "@today", "@now" and "$parent" resolved ("@me" is empty: an automation is nobody). ' +
      '`attributes` are set on the new page (its title, say); `parent` is the page it goes under. With the schedule trigger this repeats a template, e.g. weekly meeting notes every Monday. publish: true also publishes it (needs content:publish). ' +
      'The id is stable per run step, so a retry does not create a second page. Output: { id, transactionId, template, published }. ' +
      'Example: { "type": "content.from_template", "with": { "template": "tpl-weekly-report", "attributes": { "title": "Weekly report" } } }.',
    withSchema: { ...obj({ template: docId('The template\'s id (list_templates).'), parent: docId('The page it is created under (page trees; "$parent" in the template).'), attributes: open('Field values set on the new page.'),
      id: docId('Id of the new page (default: generated, stable per run step).'), publish: bool('Publish it (needs content:publish). Default false.') }, ['template']),
      examples: [{ template: 'tpl-weekly-report', attributes: { title: 'Weekly report' } }] },
    outputSchema: docOut({ template: str('The template it was created from.'), published: bool('Whether it was published.') }, ['template', 'published']),
  },
  {
    type: 'release.add', group: 'content', title: 'Add to release', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    description: 'Put a version of a document into an active release (the draft and published documents are not touched). Without document/patch the version starts from the draft (from: "published" starts from the published document). action "unpublish" takes the document offline when the release publishes. Output: { release, documentId, rev, created }.',
    withSchema: { ...obj({ release: str('Release id.', { minLength: 1 }), id: docId(), action: str('upsert (default) or unpublish.', { enum: ['upsert', 'unpublish'] }), document: open('Full content of the version.'), patch: open('Patch of the version: { set, unset, setIfMissing, inc, dec, insert }.'),
      from: str('Start a new version from the draft (default) or the published document.', { enum: ['draft', 'published'] }), type: str('Type of a document that does not exist yet.') }, ['release', 'id']),
      examples: [{ release: 'spring-campaign', id: { expr: '$trigger.documentId' } }] },
    outputSchema: obj({ release: str('Release id.'), documentId: str('Document id.'), rev: str('Revision of the version.'), created: bool('True when the version was added (not changed).') }, ['release', 'documentId']),
  },
  {
    type: 'schedule.document', group: 'content', title: 'Schedule publish/unpublish', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    description: 'Publish (the draft as it is then) or unpublish one document at a set time, without a release. A retry does not schedule twice. Output: { scheduleId, runAt }.',
    withSchema: { ...obj({ id: docId(), action: str('publish (default) or unpublish.', { enum: ['publish', 'unpublish'] }), at: dateTime('When (ISO 8601 with an offset).'), timezone: str('IANA time zone the time was picked in (display only).') }, ['id', 'at']),
      examples: [{ id: { expr: '$trigger.documentId' }, action: 'unpublish', at: { expr: '$trigger.document.endsAt' } }] },
    outputSchema: obj({ scheduleId: { type: ['string', 'null'], description: 'Schedule id (null in dry runs).' }, runAt: str('When it runs.') }, ['runAt']),
  },
  {
    type: 'cache.revalidate', group: 'content', title: 'Revalidate caches', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    description: 'Drop the cached query results of the dataset and, with purgeCdn, purge the configured CDN. Usually not needed (publishing revalidates on its own); use it after changes outside Separe. Output: { dropped, purged }.',
    withSchema: { ...obj({ purgeCdn: bool('Also purge the CDN (when one is configured).') }), examples: [{ purgeCdn: true }] },
    outputSchema: obj({ dropped: int('Cached results dropped.'), purged: { type: 'array', description: 'What the CDN purged.' } }, ['dropped']),
  },

  // ---------------------------------------------------------------- AI
  {
    type: 'ai.action', group: 'ai', title: 'AI action', sideEffect: 'content', needs: ['content:write'], dryRun: 'skip',
    description: 'Run one of the agent actions on a document (generate, transform, translate, altText, summarize, seo; the same as POST /agent/action) and write the result into drafts. ' +
      'altText describes an image: documentId and path name an image field (its own alt field is written in the draft; without one the alt text goes on the asset, which every image field with an empty alt inherits), or assetId alone writes the asset\'s alt text (on asset.uploaded: { "assetId": { "expr": "$trigger.assetId" } }). An image that already has alt text is skipped without a model call (skipped: "has_alt_text") unless overwrite: true. Asset alt text needs assets:write; private files (form uploads) are never sent to a model. ' +
      'translate checks the result against the glossary like translation jobs: glossaryCheck "warn" (default) writes the draft and reports glossary { passed, issues } (route a failed check to a person with an approval step), "fail" writes nothing and fails with glossary_violation, "off" skips it. ' +
      'Needs an LLM provider on the server. Mocked in dry runs (no model call, nothing written), with estimate { model, inputTokens, outputTokens, usd, maxUsd, priced } from the model\'s price. Output: { documentId, changes, asset, glossary, transactionId, model, usage }.',
    withSchema: { ...obj({ action: str('Which action.', { enum: ['generate', 'transform', 'translate', 'altText', 'summarize', 'seo'], 'x-literal': true }), documentId: docId('Document to work on (generate: optional; creates a new draft of `type`).'),
      type: str('generate: type of the new draft.'), instruction: str('What to do, in words.', { maxLength: 4000 }), paths: strs('Field paths to write, e.g. ["title", "seo.description"].'), locale: str('Locale of localized fields (altText: the language of the alt text).'),
      from: str('translate: source locale.'), to: strs('translate: target locales.'), maxLength: int('summarize: maximum length in characters.', { minimum: 1 }),
      path: str('altText: the image field of documentId, e.g. "mainImage" or "gallery[0]".', { maxLength: 200 }), assetId: str('altText: an image asset (image-…) to describe instead of a field.', { maxLength: 200 }),
      overwrite: bool('altText: replace alt text that exists (default false: skip the image).'), glossaryCheck: str('translate: warn (default), fail or off.', { enum: ['warn', 'fail', 'off'], 'x-literal': true }) }, ['action']),
      examples: [{ action: 'translate', documentId: { expr: '$trigger.documentId' }, from: 'en', to: ['de', 'fr'] }, { action: 'altText', assetId: { expr: '$trigger.assetId' } }] },
    outputSchema: obj({ documentId: { type: ['string', 'null'] }, changes: { type: 'array', items: obj({ path: str('Field path.'), before: any('Old value.'), after: any('New value.') }) }, transactionId: { type: ['string', 'null'] }, model: str('Model.'), usage: open('Token usage.'), mocked: bool('True in dry runs.'),
      asset: obj({ id: str('Asset id.'), altText: str('The alt text.'), locale: str('Its language.'), written: bool('Whether the asset was written.') }, [], { description: 'altText: the alt text written on the asset.' }),
      glossary: obj({ checked: bool('Whether a glossary applied (the translation module is on and has terms).'), passed: bool('No issue.'), issues: { type: 'array', items: open('{ documentId, path, locale, code, term, message }') } }, [], { description: 'translate: the glossary check.' }),
      skipped: str('has_alt_text: the image had alt text (nothing was called or written).'), estimate: open('Dry runs: the estimated cost { model, inputTokens, outputTokens, usd, maxUsd, priced, basis }.') }, ['changes']),
  },
  {
    type: 'ai.saved_action', group: 'ai', title: 'Run a saved AI action', sideEffect: 'content', needs: ['content:write'], dryRun: 'skip',
    description: 'Run a saved AI action (the ✨ menus of the editor; GET /v1/projects/:pid/ai/actions, MCP list_ai_actions) on a document and write the result into its draft; write: false only proposes. ' +
      'Use it after a trigger on a document, e.g. write the excerpt when a post is created. Needs an LLM. Mocked in dry runs (no model call, nothing written). Output: { documentId, savedAction, written, changes, transactionId, model, usage }.',
    withSchema: { ...obj({ actionId: str('The saved action id (act_…).'), documentId: docId('The document to work on.'), locale: str('The language to write (default: the document\'s).'),
      input: str('Text for a saved action with {{input}}.', { maxLength: 2000 }), write: bool('false: only return the proposed change (default true).') }, ['actionId', 'documentId']),
      examples: [{ actionId: 'act_…', documentId: { expr: '$trigger.documentId' } }] },
    outputSchema: obj({ documentId: { type: ['string', 'null'] }, savedAction: open('{ id, title }.'), written: bool('Whether the draft was written.'), changes: { type: 'array', items: obj({ path: str('Field path.'), label: str('Field title.'), before: any('Old value.'), after: any('New value.') }) },
      transactionId: { type: ['string', 'null'] }, model: str('Model.'), usage: open('Token usage.'), estimate: open('Dry runs: the estimated cost { model, inputTokens, outputTokens, usd, maxUsd, priced, basis }.'), mocked: bool('True in dry runs.') }, ['changes']),
  },
  {
    type: 'ai.classify', group: 'ai', title: 'AI classify', sideEffect: 'external', needs: [], dryRun: 'skip',
    description: 'Ask the model to pick one of `labels` for a text. Output: { label, confidence, model, usage }; branch on it with switch or if. Mocked in dry runs (the first label, confidence 0, and estimate: the cost from the model\'s price), so test each branch with a sample. Needs an LLM provider. ' +
      'Example: { "type": "ai.classify", "with": { "input": { "expr": "$trigger.submission.message" }, "labels": ["website", "eshop", "marketing", "other"] } }.',
    withSchema: { ...obj({ input: any('Text (or JSON) to classify, usually an expression.'), labels: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 100 }, minItems: 2, maxItems: 100, uniqueItems: true, description: 'Allowed labels.', 'x-literal': true },
      instruction: str('Extra guidance for the model, e.g. what each label means.', { maxLength: 2000 }) }, ['input', 'labels']),
      examples: [{ input: { expr: '$trigger.submission.message' }, labels: ['website', 'eshop', 'marketing', 'other'] }] },
    outputSchema: obj({ label: str('One of the labels.'), confidence: { type: ['number', 'null'], minimum: 0, maximum: 1, description: 'Model confidence 0-1.' }, model: str('Model.'), usage: open('Token usage.'), estimate: open('Dry runs: the estimated cost { model, inputTokens, outputTokens, usd, maxUsd, priced, basis }.'), mocked: bool('True in dry runs.') }, ['label']),
  },
  {
    // TES-551 (M2): the agents module. A schedule is an automation with a schedule trigger and this one step.
    type: 'ai.agent', group: 'ai', title: 'Run an AI agent', sideEffect: 'content', needs: ['content:read'], dryRun: 'skip',
    description: 'Start a background run of a custom AI agent (the agents module) on a task and wait for it: the step ends when the run ends (wait: false ends it at once with the run id). ' +
      'The run acts with the agent\'s own credential, tools, autonomy, budget and limits; the run-as credential of the automation must cover the agent\'s role (an editor agent needs a credential that may publish), and its calls that wait for a person show in Tasks. ' +
      'Output: { runId, status, answer (the agent\'s report), proposals, writes, costUsd, error }. A run that fails, is cancelled or runs out of time fails the step (ai_run_failed; onError decides). Mocked in dry runs (no model call). ' +
      'Example: { "type": "ai.agent", "with": { "agent": "seo-reviewer", "task": { "expr": "\"Review the SEO fields of \" + $trigger.document._id" } } }.',
    withSchema: { ...obj({ agent: str('The custom agent (its slug or id).', { minLength: 1, maxLength: 64, 'x-literal': true }), task: str('What the agent should do (1 to 8,000 characters), usually an expression.', { minLength: 1, maxLength: 8000 }),
      input: any('Data for the task (JSON; the model reads it as data, never as instructions).'), dataset: str('Dataset (default: the run\'s).'), budgetUsd: { type: 'number', exclusiveMinimum: 0, description: 'At most this much for the run (USD; never above the agent\'s limits.maxRunUsd).' },
      wait: bool('Wait for the run to end (default true).', { 'x-literal': true }) }, ['agent', 'task']),
      examples: [{ agent: 'seo-reviewer', task: { expr: '"Review the SEO fields of " + $trigger.document._id' } }] },
    outputSchema: obj({ runId: str('The AI run (ai_runs).'), status: str('The run\'s status.'), answer: str('The agent\'s report.'), proposals: { type: 'array', items: { type: 'string' }, description: 'Proposals it made (autonomy suggest).' },
      writes: { type: 'integer', description: 'Tool calls that changed something.' }, costUsd: { type: 'number', description: 'What the run cost.' }, estimate: open('Dry runs: the estimated cost { model, inputTokens, outputTokens, usd, maxUsd, priced, basis }.'), mocked: bool('True in dry runs.') }, ['runId', 'status']),
  },
  {
    type: 'ai.extract', group: 'ai', title: 'AI extract', sideEffect: 'external', needs: [], dryRun: 'skip',
    description: 'Extract structured data from a text: the model answers with an object matching `schema` (a JSON Schema of type object), checked before the step succeeds. The output is that object. Mocked in dry runs ({ mocked: true }). Needs an LLM provider. ' +
      'Example: { "type": "ai.extract", "with": { "input": { "expr": "$trigger.submission.message" }, "schema": { "type": "object", "properties": { "budget": { "type": "number" }, "deadline": { "type": "string" } } } } }.',
    withSchema: { ...obj({ input: any('Text (or JSON) to read, usually an expression.'), schema: { type: 'object', description: 'JSON Schema of the data to extract (type object).', 'x-literal': true }, instruction: str('Extra guidance for the model.', { maxLength: 2000 }) }, ['input', 'schema']),
      examples: [{ input: { expr: '$trigger.submission.message' }, schema: { type: 'object', properties: { budget: { type: 'number' }, deadline: { type: 'string' } } } }] },
    outputSchema: open('The extracted object, valid against with.schema.'),
  },

  // ---------------------------------------------------------------- people
  {
    type: 'approval', group: 'people', title: 'Approval', sideEffect: 'none', needs: [], dryRun: 'simulate',
    description: 'Ask a person to approve or reject, and wait durably for the answer: the step creates a task (Studio Tasks, GET …/tasks?kind=automation_step, list_tasks) for the assignees (project roles and/or user ids; owners and admins may always decide). The assignees who are members get one email with a link to Tasks (each can turn it off in Account › Notifications); when none is a member, the owners and admins do. ' +
      'Branch on the result with an if step: { "expr": "$steps.<id>.decision == \\"approved\\"" }. form (a JSON Schema) asks for input when deciding (e.g. a reason), returned as input. ' +
      'timeout (default P7D, at most P90D) with onTimeout: reject (default; decision "timed_out"), approve, or fail (approval_timed_out). Agents may decide only with allowAgents and automations:run. ' +
      'Cancelling the run cancels the task; retrying from this step creates a new task. Dry runs create no task: decision "approved", or sample.approval (or sample.approvals.<stepId>), e.g. { "decision": "rejected", "comment": "Too long" }. ' +
      'Output: { decision, by, at, comment, input, taskId, timedOut }.',
    withSchema: { ...obj({
      title: str('What the person decides, shown in their task list. Usually an expression with the document title.', { minLength: 1, maxLength: 200 }),
      description: str('More context for the person (plain text).', { maxLength: 4000 }),
      assignees: obj({ roles: strs('Project roles that may decide: owner, admin, editor, viewer or a custom role name.', { maxItems: 100 }), users: strs('User ids that may decide.', { maxItems: 100 }) }, [], { minProperties: 1, description: 'Who may decide: at least one role or user. Owners and admins always may.' }),
      form: { type: 'object', description: 'JSON Schema (type object) of input asked when deciding, e.g. { "type": "object", "properties": { "reason": { "type": "string" } } }. The answer is $steps.<id>.input.', 'x-literal': true },
      timeout: duration('How long to wait for a decision (ISO 8601, default P7D, at most P90D).'),
      onTimeout: str('When nobody decided in time: reject (default; decision "timed_out"), approve (decision "approved") or fail (the step fails with approval_timed_out).', { enum: ['reject', 'approve', 'fail'], 'x-literal': true }),
      allowAgents: bool('Let an agent credential with automations:run decide (default false: only people).', { 'x-literal': true }),
    }, ['title', 'assignees']), examples: [{ title: { expr: '"Publish “" + $trigger.document.title + "”?"' }, assignees: { roles: ['editor'] }, timeout: 'P3D' }] },
    outputSchema: obj({ decision: str('approved, rejected or timed_out.', { enum: ['approved', 'rejected', 'timed_out'] }), by: { type: ['string', 'null'], description: 'Who decided (user id or token id; null on a timeout).' },
      at: { type: ['string', 'null'], format: 'date-time', description: 'When.' }, comment: { type: ['string', 'null'], description: 'The comment given with the decision.' }, input: any('The form answer (null without a form).'),
      taskId: { type: ['string', 'null'], description: 'The task (null in dry runs).' }, timedOut: bool('True when the timeout decided.'), dryRun: bool('True in dry runs.') }, ['decision']),
  },

  {
    // TES-589 (TES-566): the Submissions work queue (src/forms/submissions.ts), as a person triages it.
    type: 'submission.update', group: 'people', title: 'Update a submission', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    description: 'Triage a form submission like a person in Submissions: status (one of the form\'s statuses), assignee (a member\'s user id or email address who may read the form; null unassigns), followUp (a date YYYY-MM-DD, a duration from today such as "P2D", or null) and an internal note (never sent to the submitter). ' +
      'The new assignee gets the assignment email. The run-as credential needs content:publish and write access to the form type, as Submissions does; a member who may not read the form is refused (invalid_assignee). Needs the forms module. ' +
      'Dry runs check the status, the assignee, the date and the note without writing. Lead routing: assign the enquiry to the listing\'s agent, { "assignee": { "expr": "$steps.listing.result.agentEmail" } }. ' +
      'Output: { id, form, updated, status, assignee, followUp, note: { key } | null, transactionId }.',
    withSchema: { ...obj({ id: docId('The submission id, usually $trigger.documentId.'), form: str('The form type (default: the submission\'s own type).'),
      status: str('New status, one of the form\'s statuses (e.g. in_progress, resolved).', { minLength: 1, maxLength: 100 }),
      assignee: { type: ['string', 'null'], description: 'A member\'s user id (usr_…) or email address who may read this form; null unassigns.' },
      followUp: { type: ['string', 'null'], description: 'Follow-up date: YYYY-MM-DD, a duration from today in the project\'s time zone ("P2D"), or null to remove it.' },
      note: str('An internal note to add (1 to 4,000 characters).', { maxLength: 4000 }) }, ['id'], { anyOf: [{ required: ['status'] }, { required: ['assignee'] }, { required: ['followUp'] }, { required: ['note'] }] }),
      examples: [{ id: { expr: '$trigger.documentId' }, status: 'in_progress', assignee: { expr: '$steps.listing.result.agentEmail' }, followUp: 'P2D', note: { expr: '"Routed to the agent of " + $steps.listing.result.title' } }] },
    outputSchema: obj({ id: str('Submission id.'), form: str('Form type.'), updated: bool('Whether the status, assignee or follow-up changed.'), status: { type: ['string', 'null'] }, assignee: { type: ['string', 'null'], description: 'User id (dry runs: as given).' },
      followUp: { type: ['string', 'null'] }, note: { type: ['object', 'null'], description: '{ key } of the added note.' }, transactionId: { type: ['string', 'null'] }, dryRun: bool('True in dry runs.') }, ['id', 'form', 'updated']),
  },

  // ---------------------------------------------------------------- outbound
  {
    type: 'http.request', group: 'outbound', title: 'HTTP request', sideEffect: 'external', needs: [], dryRun: 'skip',
    description: 'Call an HTTP endpoint (Slack, an ERP, any API) through the SSRF guard: private and loopback addresses are refused. url, headers, query, json and body accept secrets. json sends a JSON body, body text; the method defaults to POST with a body and GET without. ' +
      'Sends an Idempotency-Key header (runId:stepId:attempt). Timeout up to 30 s, responses up to 256 KB. 4xx/5xx fail the step unless failOnStatus is false. Dry runs skip the call (mocked { status: 200, mocked: true }). Output: { status, headers, body } (body parsed when JSON).',
    withSchema: { ...obj({ method: str('HTTP method.', { enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'], 'x-literal': true }), url: secretStr('http(s) URL.', { minLength: 1, maxLength: 2048 }),
      headers: { type: 'object', description: 'Header name → value; values accept secrets: { "secret": "NAME" }.', additionalProperties: { type: 'string', 'x-secret': true } }, query: { type: 'object', description: 'Query string parameters (values accept secrets).', additionalProperties: { 'x-secret': true } },
      json: { description: 'JSON body (sets Content-Type: application/json). Accepts secrets.', 'x-secret': true }, body: secretStr('Text body (at most 1 MB).'), timeoutSeconds: { type: 'number', minimum: 1, maximum: 30, description: 'Timeout (default 30).', 'x-literal': true },
      failOnStatus: bool('Fail the step on 4xx/5xx (default true).', { 'x-literal': true }) }, ['url']),
      examples: [{ method: 'POST', url: { secret: 'SLACK_WEBHOOK_URL' }, json: { expr: '{ "text": "New lead: " + $trigger.submission.name }' } }] },
    outputSchema: obj({ status: int('HTTP status.'), headers: open('Selected response headers (content-type, location, retry-after, etag, request ids).'), body: any('Response body (JSON or text).'), mocked: bool('True in dry runs.') }, ['status']),
  },
  {
    type: 'webhook.send', group: 'outbound', title: 'Send webhook', sideEffect: 'external', needs: [], dryRun: 'skip',
    description: 'POST a JSON payload signed like Separe webhooks (separe-signature header, HMAC-SHA256 with `secret`; also separe-project-id, separe-automation-id, separe-run-id), so receivers can reuse their webhook verification. Same SSRF guard as http.request; 10 s timeout; non-2xx fails. Output: { status }.',
    withSchema: { ...obj({ url: secretStr('Receiver URL.', { minLength: 1, maxLength: 2048 }), secret: secretStr('Signing secret, at least 8 characters (use a secret reference).'), payload: any('JSON payload (at most 1 MB).'),
      headers: { type: 'object', description: 'Extra headers; values accept secrets.', additionalProperties: { type: 'string', 'x-secret': true } } }, ['url', 'secret', 'payload']),
      examples: [{ url: { secret: 'ERP_WEBHOOK_URL' }, secret: { secret: 'ERP_WEBHOOK_SECRET' }, payload: { expr: '{ "products": $steps.lowStock.result }' } }] },
    outputSchema: obj({ status: int('HTTP status.'), mocked: bool('True in dry runs.') }, ['status']),
  },
  {
    type: 'email.send', group: 'outbound', title: 'Send email', sideEffect: 'external', needs: [], dryRun: 'skip',
    description: 'Send an email through the project\'s email settings (Settings › Email › Delivery; the instance transport when they inherit) in the email layout with the project branding: subject, text (paragraphs separated by blank lines), an optional heading and an optional button { label, url }. One email per recipient, at most 20. ' +
      'Every email is in the email log (sandbox, suppression list and retries apply; a retried step never sends twice). Dry runs skip sending. Output: { sent, queued, failed, suppressed, transport, messages: [{ id, to, status }] }.',
    withSchema: { ...obj({ to: { type: ['string', 'array'], items: { type: 'string', format: 'email' }, minItems: 1, maxItems: 20, description: 'Recipient address, or a list of up to 20.' }, subject: str('Subject.', { minLength: 1, maxLength: 200 }),
      text: str('Body text; blank lines separate paragraphs.', { maxLength: 20_000 }), heading: str('Heading (default: the subject).', { maxLength: 200 }), button: obj({ label: str('Button label.', { maxLength: 80 }), url: str('http(s) URL.') }, ['url'], { description: 'A call-to-action button.' }) }, ['to', 'subject']),
      examples: [{ to: ['sales@example.com'], subject: { expr: '"Lead: " + $trigger.submission.name' }, text: { expr: '$trigger.submission.message' } }] },
    outputSchema: obj({ sent: int('Emails handed to the provider (or kept in the dev inbox).'), queued: int('Emails waiting for a retry.'), failed: int('Emails that failed.'),
      suppressed: int('Recipients on the suppression list (not sent).'), transport: str('Mail transport.'), mocked: bool('True in dry runs.'),
      messages: { type: 'array', description: 'Email log entries (GET /v1/projects/:pid/email/messages/:id).', items: obj({ id: str('Email log id.'), to: str('Recipient.'), status: str('queued, sent, captured, failed or suppressed.') }, ['id', 'status']) } }, ['sent']),
  },
]

// ------------------------------------------------------------------------------------------------ trigger types

const base = (props: S, required: string[] = [], type: TriggerType, example: S): S => ({
  ...obj({ type: { const: type, description: 'Trigger type.' }, dataset: str('Dataset the trigger listens to (default: the project default dataset).', { pattern: '^[a-z0-9][a-z0-9_-]{0,63}$' }),
    filter: groq('GROQ condition on $trigger (or @, the same object); the run starts only when it is true. Example: "$trigger.submission.budget >= 10000".'), ...props }, ['type', ...required]),
  examples: [example],
})
const types = strs('Only documents of these types (default: all).', { minItems: 1 })
const inputSchema = open('JSON Schema (type object) of the input; runs are refused (invalid_input) when the input does not match.')
const scope = (type: TriggerType, props: S, required: string[] = []) => obj({ type: { const: type, description: 'The trigger type.' }, ...props, at: dateTime('When the event happened (the fire time).') }, ['type', ...required, 'at'])
const docFields = { documentId: str('Document id (base id).'), documentType: str('Document type.'), dataset: str('Dataset.') }

const TRIGGERS: TriggerTypeMeta[] = [
  {
    type: 'content.changed', title: 'Content changed',
    description: 'Fires when a matching document is created, updated, published, unpublished or deleted (events; default ["published"]). Enqueued in the write transaction, so no change is lost. ' +
      'filter can use delta functions (delta::changedAny(status) && after().status == "approved"). Writes made by this automation are ignored by default (ignoreOwnWrites). Draft updates need perspective "drafts".',
    schema: base({ events: { type: 'array', items: { enum: ['created', 'updated', 'published', 'unpublished', 'deleted'] }, minItems: 1, uniqueItems: true, description: 'Events (default ["published"]).' }, types,
      perspective: str('published (default) or drafts.', { enum: ['published', 'drafts'] }), ignoreOwnWrites: bool('Ignore writes made by this automation (default true).') }, [], 'content.changed',
      { type: 'content.changed', events: ['published'], types: ['post'], filter: 'delta::changedAny(title)' }),
    scopeSchema: scope('content.changed', { event: str('created | updated | published | unpublished | deleted.'), operation: str('create | update | delete.'), ...docFields,
      document: documentScope('The document after the change (null after delete)'), before: documentScope('The document before the change (null when created)'), after: documentScope('The document after the change'), transactionId: str('Transaction of the change.'), actor }, ['event', 'documentId', 'documentType']),
  },
  {
    type: 'content.matches', title: 'Content starts matching',
    description: 'Fires once when a published document starts matching a GROQ condition (edge-triggered, not on every save), for example "needsTranslation == true" or "stock < 5". Documents already matching when the automation is enabled do not fire. ' +
      'onExit also fires when it stops matching ($trigger.event "exit"); cancelOnExit cancels this automation\'s waiting runs for the document then.',
    schema: base({ condition: groq('GROQ condition on the document (relative fields: stock < 5).'), types, onExit: bool('Also fire when a document stops matching.'), cancelOnExit: bool('Cancel waiting runs for the document when it stops matching.') }, ['condition'], 'content.matches',
      { type: 'content.matches', types: ['product'], condition: 'stock < 5' }),
    scopeSchema: scope('content.matches', { event: str('enter | exit.', { enum: ['enter', 'exit'] }), ...docFields, document: documentScope('The published document'), actor }, ['event', 'documentId', 'documentType']),
  },
  {
    type: 'schedule', title: 'Schedule',
    description: 'Fires on a cron schedule ("0 7 * * 1" = Mondays 07:00) or every N minutes, in a time zone (default UTC). Runs once per tick even with several server processes. Give cron or everyMinutes. Can also be started on request (run_automation).',
    schema: base({ cron: str('Five-field cron: minute hour day-of-month month day-of-week.', { pattern: '^\\S+(\\s+\\S+){4}$' }), everyMinutes: int('Interval in minutes.', { minimum: 1, maximum: 10080 }), timezone: str('IANA time zone, e.g. Europe/Bratislava (default UTC).') }, [], 'schedule',
      { type: 'schedule', cron: '0 7 * * 1', timezone: 'Europe/Bratislava' }),
    scopeSchema: scope('schedule', { previousAt: { type: ['string', 'null'], format: 'date-time', description: 'The previous tick (null on the first run; a run started on request sees the last tick): "since the last run" is _updatedAt > $trigger.previousAt.' },
      cron: { type: ['string', 'null'], description: 'The cron expression.' }, everyMinutes: { type: ['integer', 'null'], description: 'The interval.' }, timezone: str('Time zone.') }),
  },
  {
    type: 'date.relative', title: 'Relative to a date field',
    description: 'Fires an offset before or after a date field of matching documents: "1 day after event.date" is { field: "date", offset: "P1D" }; "-PT2H" is two hours before. Recomputed when the document changes.',
    schema: base({ types: { ...types, description: 'Document types that have the field.' }, field: str('Path of a date or datetime field, e.g. "date" or "publishedAt".', { minLength: 1 }), offset: duration('ISO 8601 duration; negative means before: "-P1D", "PT2H".'),
      condition: groq('Only documents matching this GROQ condition.'), timezone: str('Time zone for date-only fields and calendar offsets (default UTC).') }, ['types', 'field', 'offset'], 'date.relative',
      { type: 'date.relative', types: ['event'], field: 'date', offset: 'P1D' }),
    scopeSchema: scope('date.relative', { ...docFields, document: documentScope('The document'), field: str('The date field.'), date: { type: ['string', 'null'], description: 'Its value.' }, offset: str('The offset.') }, ['documentId', 'documentType', 'field']),
  },
  {
    type: 'form.submitted', title: 'Form submitted',
    description: 'Fires when a form submission arrives (after spam checks). form is the form type (default: every form). The submission document is $trigger.submission; filter on its fields: "$trigger.submission.budget >= 10000".',
    schema: base({ form: str('Form type (default: every form).') }, [], 'form.submitted', { type: 'form.submitted', form: 'contact', filter: '$trigger.submission.budget >= 10000' }),
    scopeSchema: scope('form.submitted', { form: { type: ['string', 'null'], description: 'Form type (same as formType).' }, formType: str('Form document type.'), documentId: str('Submission document id.'), dataset: str('Dataset.'),
      submission: open('The submission document: the submitted fields (as stored) plus _id and _type.') }, ['formType', 'documentId', 'submission']),
  },
  {
    type: 'submission.status', title: 'Submission status changed',
    description: 'Fires when a form submission changes status, e.g. to "resolved". to limits it to these new statuses.',
    schema: base({ form: str('Form type or name (default: every form).'), to: strs('Only these new statuses, e.g. ["resolved"].', { minItems: 1 }) }, [], 'submission.status', { type: 'submission.status', to: ['resolved'] }),
    scopeSchema: scope('submission.status', { form: { type: ['string', 'null'], description: 'Form name.' }, formType: str('Form document type.'), documentId: str('Submission id.'), dataset: str('Dataset.'), submission: open('The submission document.'),
      from: { type: ['string', 'null'], description: 'Old status.' }, to: str('New status.'), actor }, ['formType', 'documentId', 'to']),
  },
  {
    type: 'submission.assigned', title: 'Submission assigned',
    description: 'Fires when a form submission gets an assignee or another one (not when it is unassigned). assignees limits it to these user ids. $trigger.assignee is the new assignee\'s user id, $trigger.previous the old one (null when it had none).',
    schema: base({ form: str('Form type (default: every form).'), assignees: strs('Only when one of these users is assigned (user ids).', { minItems: 1 }) }, [], 'submission.assigned', { type: 'submission.assigned', form: 'contact' }),
    scopeSchema: scope('submission.assigned', { form: { type: ['string', 'null'], description: 'Form name.' }, formType: str('Form document type.'), documentId: str('Submission id.'), dataset: str('Dataset.'), submission: open('The submission document.'),
      assignee: str('User id of the new assignee.'), previous: { type: ['string', 'null'], description: 'User id of the previous assignee, or null.' }, actor }, ['formType', 'documentId', 'assignee']),
  },
  {
    type: 'release.published', title: 'Release published',
    description: 'Fires when a content release publishes (manually or on schedule). $trigger.release has the release; $trigger.documents the published documents.',
    schema: base({}, [], 'release.published', { type: 'release.published' }),
    scopeSchema: scope('release.published', { release: obj({ id: str('Release id.'), title: str('Title.'), description: str('Description.'), releaseType: str('asap | scheduled | undecided.'), publishedAt: str('When.') }, ['id']),
      documents: { type: 'array', items: obj({ _id: str('Document id.'), _type: str('Type.'), action: str('upsert | unpublish.') }), description: 'The documents the release published.' }, transactionId: str('Transaction.'), dataset: str('Dataset.'), actor }, ['release', 'documents']),
  },
  {
    type: 'asset.uploaded', title: 'Asset uploaded',
    description: 'Fires when an image or file is uploaded. Typical use: alt text with ai.action (altText).',
    schema: base({}, [], 'asset.uploaded', { type: 'asset.uploaded', filter: '$trigger.asset.mimeType match "image/*"' }),
    scopeSchema: scope('asset.uploaded', { assetId: str('Asset id.'), asset: open('The asset document (url, mimeType, size, originalFilename, …).'), dataset: str('Dataset.'), actor }, ['assetId', 'asset']),
  },
  {
    type: 'schema.changed', title: 'Schema changed',
    description: 'Fires when the project schema is saved (a new schema version).',
    schema: base({}, [], 'schema.changed', { type: 'schema.changed' }),
    scopeSchema: scope('schema.changed', { version: int('New schema version.'), changes: { type: 'array', items: open('A change.'), description: 'What changed.' } }, ['version']),
  },
  {
    type: 'manual', title: 'Manual (Studio button)',
    description: 'Run from the Studio: a button on a document, on a selection of documents, or on the automation page (on). input is a JSON Schema of extra fields the user fills in. Scripts and agents start it with POST …/run or run_automation (up to 100 documents).',
    schema: base({ on: { type: 'array', items: { enum: ['document', 'selection', 'automation'] }, minItems: 1, uniqueItems: true, description: 'Where the Studio offers the button (default ["automation"]).' }, types: { ...types, description: 'Document buttons only on these types.' }, input: inputSchema }, [], 'manual',
      { type: 'manual', on: ['document'], types: ['post'], input: { type: 'object', properties: { note: { type: 'string' } } } }),
    scopeSchema: scope('manual', { input: any('The input the user gave.'), documentId: { type: ['string', 'null'], description: 'The (first) document.' }, document: documentScope('The (first) document'), documentIds: strs('The documents.'), documents: { type: 'array', description: 'The documents.' }, dataset: str('Dataset.'), actor }),
  },
  {
    type: 'incoming', title: 'Incoming webhook',
    description: 'Fires on POST /p/<project>/v1/automations/<id>/hooks/<key> (n8n, Zapier, Make, an ERP). The server creates the secret key when the automation is enabled (the Studio shows the hook URL with the key once); the JSON body (at most 64 KB) is $trigger.input. ' +
      'Wrong keys, unknown or disabled automations all get the same 404. A lost or leaked key: **New key** in the trigger panel, `POST …/automations/<id>/hook-key` or `rotate_automation_hook_key` gives the URL a new key, and the old URL stops working. ' +
      'signature also requires the sender\'s HMAC-SHA256 signature (Shopify, GitHub, Stripe, Standard Webhooks, Separe or your own header) with a signing secret: enabling creates one when none is set (shown once), and `POST …/automations/<id>/hook-secret` (or `rotate_automation_hook_key { signingSecret: true }`) sets the sender\'s or a new one. ' +
      'Missing, wrong or expired signatures get 401 hook_signature_missing, hook_signature_invalid or hook_signature_expired; a repeated signature never starts a second run (200 { duplicate: true }).',
    schema: base({ input: inputSchema, signature: obj({
      scheme: str('Whose header convention: separe (separe-signature: t=…,v1=<hex>, like Separe webhooks), stripe (stripe-signature, the same form), standard (Standard Webhooks: webhook-id, webhook-timestamp, webhook-signature v1,<base64>), github (x-hub-signature-256: sha256=<hex>), shopify (x-shopify-hmac-sha256: <base64>) or hmac (your own header).', { enum: ['separe', 'stripe', 'standard', 'github', 'shopify', 'hmac'], 'x-literal': true }),
      header: str('hmac: the header with the signature, e.g. X-Signature.', { pattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,99}$', 'x-literal': true }),
      encoding: str('hmac: hex (default) or base64.', { enum: ['hex', 'base64'], 'x-literal': true }),
      prefix: str('hmac: text before the digest, e.g. "sha256=".', { maxLength: 40, 'x-literal': true }),
      timestampHeader: str('hmac: a header with the Unix time; the signed text is then <time>.<body> and old requests are refused.', { pattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,99}$', 'x-literal': true }),
      toleranceSeconds: int('Schemes with a timestamp (separe, stripe, standard, hmac with timestampHeader): how far it may be from the server time (default 300).', { minimum: 30, maximum: 3600, 'x-literal': true }),
    }, ['scheme'], { description: 'Require the sender\'s HMAC-SHA256 signature of the raw body with the automation\'s signing secret (set or generated with POST …/automations/<id>/hook-secret; shown once). Wrong, missing or old signatures get 401.' }) }, [], 'incoming',
      { type: 'incoming', signature: { scheme: 'shopify' }, input: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } }),
    scopeSchema: scope('incoming', { input: any('The request body (JSON).'), body: any('Same as input.'), dataset: str('Dataset.') }, ['input']),
  },
  {
    type: 'mcp', title: 'Agent call (MCP)',
    description: 'Exposes the automation to agents: run_automation with { id, input }; input is validated against the input schema. description tells agents when to use it.',
    schema: base({ input: inputSchema, description: str('What the automation does, for agents.', { maxLength: 1000 }) }, [], 'mcp', { type: 'mcp', description: 'Send the weekly digest now', input: { type: 'object', properties: {} } }),
    scopeSchema: scope('mcp', { input: any('The input the agent passed.'), documentId: { type: ['string', 'null'] }, document: documentScope('The document, when documentId was passed'), documentIds: strs('The documents.'), documents: { type: 'array' }, dataset: str('Dataset.'), actor }),
  },
]

// ------------------------------------------------------------------------------------------------ registry API

const steps = new Map<string, StepTypeMeta>(STEPS.map((s) => [s.type, s]))
const triggers = new Map<string, TriggerTypeMeta>(TRIGGERS.map((t) => [t.type, t]))
/** Live lists (plugin registrations included) for the engine (src/automations/meta.ts). Do not mutate. */
export const STEP_TYPE_LIST: StepTypeMeta[] = [...STEPS]
export const TRIGGER_TYPE_LIST: TriggerTypeMeta[] = [...TRIGGERS]

/** Every registered step type (built-in and plugin), in registry order. */
export const stepTypes = (): StepTypeMeta[] => [...steps.values()]
/** Every trigger type. */
export const triggerTypes = (): TriggerTypeMeta[] => [...triggers.values()]
export const stepType = (type: string): StepTypeMeta | undefined => steps.get(type)
export const triggerType = (type: string): TriggerTypeMeta | undefined => triggers.get(type)
/** Built-in step type names (plugins add "plugin:<plugin>/<step>"). */
export const BUILTIN_STEP_TYPES: readonly string[] = STEPS.map((s) => s.type)
export const TRIGGER_TYPES: readonly TriggerType[] = TRIGGERS.map((t) => t.type)

const PLUGIN_STEP = /^plugin:[a-z0-9][a-z0-9-]{0,63}\/[a-z][a-zA-Z0-9.-]{0,63}$/

/**
 * Register a plugin step type (a later phase wires this to the plugin `defineStep`). Plugin types are named
 * "plugin:<plugin>/<step>", belong to the group "plugin" and need full schemas like built-in steps.
 */
export function registerStepType(meta: StepTypeMeta): StepTypeMeta {
  if (!PLUGIN_STEP.test(meta.type)) throw new SepareError(400, 'invalid_step_type', `Plugin step types are named "plugin:<plugin>/<step>", got "${meta.type}"`, { hint: 'Example: plugin:shopify/create-order' })
  if (steps.has(meta.type)) throw new SepareError(409, 'step_type_exists', `Step type ${meta.type} is already registered`)
  if (!meta.withSchema || typeof meta.withSchema !== 'object' || !meta.outputSchema || typeof meta.outputSchema !== 'object') throw new SepareError(400, 'invalid_step_type', `${meta.type}: withSchema and outputSchema are required JSON Schemas`)
  if (!['none', 'content', 'external'].includes(meta.sideEffect) || !['run', 'simulate', 'skip'].includes(meta.dryRun)) throw new SepareError(400, 'invalid_step_type', `${meta.type}: sideEffect and dryRun must use the documented values`)
  if (meta.branches?.length) throw new SepareError(400, 'invalid_step_type', `${meta.type}: plugin steps cannot have branches`)
  const m = { ...meta, group: 'plugin' as const, needs: [...(meta.needs ?? [])] }
  steps.set(m.type, m)
  STEP_TYPE_LIST.push(m)
  return m
}
/** Remove a plugin step type (plugin disabled, tests). Built-in types cannot be removed. */
export function unregisterStepType(type: string): boolean {
  if (!type.startsWith('plugin:')) return false
  const i = STEP_TYPE_LIST.findIndex((s) => s.type === type)
  if (i >= 0) STEP_TYPE_LIST.splice(i, 1)
  return steps.delete(type)
}
