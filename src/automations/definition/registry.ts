// TES-281 (WS-M): metadata of every automation step type and trigger type. One source for the definition JSON Schema
// (schema.ts), static validation (validate.ts), the Studio's side-panel forms and GROQ completion, the MCP tool
// list_automation_step_types and the generated reference (docs/reference/automations.md).
//
// E implements each step in src/automations/steps/<group>.ts (defineStepRunner); a type is complete when both exist.
//
// Schema conventions (JSON Schema 2020-12 plus annotations):
//  - TES-857: text in `with` may hold placeholders "{{ $trigger.document.title }}" (a string that is one placeholder
//    gives the raw value); every value may also be { "expr": "<GROQ>" } unless the field says "x-literal": true;
//  - "x-condition": true marks condition fields (a condition object, or GROQ text);
//  - Studio form hints: `title` (the label), "x-ui" (the widget), "x-advanced" (under More options), "x-labels"
//    (words for enum values), "x-type-from" (the sibling field naming the document type);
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
const any = (description: string, extra: S = {}): S => ({ description, ...extra })
const groq = (description: string, extra: S = {}): S => ({ type: 'string', description, 'x-groq': true, 'x-literal': true, minLength: 1, maxLength: 10_000, ...extra })
const secretStr = (description: string, extra: S = {}): S => ({ type: 'string', description: `${description} Accepts a secret: { "secret": "NAME" }.`, 'x-secret': true, ...extra })
const docId = (description = 'Document id (base id, without "drafts.").', extra: S = {}) => str(description, { minLength: 1, maxLength: 200, ...extra })
const dateTime = (description: string, extra: S = {}) => str(description, { format: 'date-time', ...extra })
const duration = (description: string, extra: S = {}) => str(description, { format: 'duration', ...extra })
/** TES-857: a document id the Studio picks with a document picker (or a value such as the trigger's document). */
const docIdField = (description: string, extra: S = {}) => str(description, { minLength: 1, maxLength: 200, title: 'Document', 'x-ui': 'document', ...extra })

const actor = obj({ kind: str('user | token | …', { title: 'Kind' }), id: str('Actor id', { title: 'Id' }), label: str('Display name', { title: 'Name' }) }, [], { description: 'Who caused the event.', title: 'Who did it' })
const documentScope = (what: string, title?: string) => ({ type: ['object', 'null'], description: `${what} (the full document, as the run-as credential may read it).`, ...(title ? { title } : {}), properties: { _id: str('Document id', { title: 'Id' }), _type: str('Type', { title: 'Type' }), _rev: str('Revision', { title: 'Revision' }) } })
const docOut = (extra: S = {}, required: string[] = []) => obj({ id: str('Document id (without drafts.).'), transactionId: { type: ['string', 'null'], description: 'Transaction of the write (null in dry runs).' },
  ...extra, dryRun: bool('True in dry runs.'), validation: { type: 'array', description: 'Dry runs: validation of the simulated write.' }, document: open('Dry runs: the document as it would be written.'), replayed: bool('True when a retried attempt found its write already done.') }, ['id', ...required])

// ------------------------------------------------------------------------------------------------ step types

/** TES-774: why a condition matched or not (if, filter): its checks and the values they read. */
const explainSchema = () => open('Why the condition matched or not: { expr, result, checks: [{ expr, result, values: [{ expr, value }] }] }. Each check is one rule (or a part of a GROQ condition between && and ||); values are what it read.')
/** TES-857: Studio form hints: the field's label, its widget, and whether it sits under "More options". */
const ui = (title: string, widget?: string, extra: S = {}): S => ({ title, ...(widget ? { 'x-ui': widget } : {}), ...extra })
const adv = { 'x-advanced': true }
const DOC = '{{ $trigger.documentId }}'
const recipients = (description: string): S => ({
  type: 'object', additionalProperties: false, minProperties: 1, description,
  properties: { roles: strs('Project roles: owner, admin, editor, contributor, viewer or a custom role.', { maxItems: 20 }), users: strs('Members: user ids (usr_…) or their email addresses; placeholders such as "{{ $trigger.actor.id }}" work.', { maxItems: 50 }), emails: strs('Email addresses (also placeholders such as "{{ $trigger.submission.email }}").', { maxItems: 20 }) },
})
const conditionField = (description: string, extra: S = {}): S => ({ type: ['object', 'string', 'boolean'], description: `${description} A condition object { "all": [{ "field": "$trigger.document.category", "op": "==", "value": "news" }] } (all / any / not groups of rules; ops ${['==', '!=', 'contains', 'notContains', 'startsWith', 'endsWith', 'empty', 'notEmpty', '>', '>=', '<', '<=', 'in', 'notIn', 'before', 'after', 'olderThan', 'newerThan', 'changed'].join(' ')}), or GROQ text.`, 'x-condition': true, 'x-ui': 'condition', ...extra })
const PH = 'Text fields take placeholders: "Published: {{ $trigger.document.title }}".'

const STEPS: StepTypeMeta[] = [
  // ---------------------------------------------------------------- notify (people and channels)
  {
    type: 'email.send', group: 'outbound', category: 'notify', title: 'Send an email', sideEffect: 'external', needs: [], dryRun: 'skip',
    summary: 'Email people, roles or addresses, with the project\'s branding and an optional button.',
    description: 'Send an email through the project\'s email settings (Settings › Email › Delivery) in the email layout with the project branding: subject, text (paragraphs separated by blank lines), an optional heading and an optional button { label, url }. ' +
      '`to` is { roles, users, emails } (members of those roles, members by id or email, addresses), or an address or a list of addresses. One email per recipient, at most 50. ' + PH +
      ' Every email is in the email log (sandbox, suppression list and retries apply; a retried step never sends twice). Dry runs skip sending. Output: { sent, queued, failed, suppressed, transport, recipients, messages: [{ id, to, status }] }.',
    withSchema: { ...obj({
      to: { ...ui('To', 'recipients'), anyOf: [recipients('Who gets it.'), { type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 }], description: 'Who gets it: { roles, users, emails }, an address or a list of addresses.' },
      subject: str('Subject.', { ...ui('Subject', 'text'), minLength: 1, maxLength: 200 }),
      text: str('The message; blank lines separate paragraphs.', { ...ui('Message', 'textarea'), maxLength: 20_000 }),
      heading: str('Large heading above the message (default: the subject).', { ...ui('Heading', 'text', adv), maxLength: 200 }),
      button: obj({ label: str('Button label.', { ...ui('Button label', 'text'), maxLength: 80 }), url: str('http(s) URL the button opens.', ui('Button link', 'text')) }, ['url'], { ...ui('Button', 'button'), description: 'A button under the message (optional).' }),
    }, ['to', 'subject']), examples: [{ to: { roles: ['editor'] }, subject: 'Published: {{ $trigger.document.title }}', text: 'A post went live: {{ $trigger.document.title }}.' }] },
    outputSchema: obj({ sent: int('Emails handed to the provider (or kept in the dev inbox).'), queued: int('Emails waiting for a retry.'), failed: int('Emails that failed.'),
      suppressed: int('Recipients on the suppression list (not sent).'), transport: str('Mail transport.'), recipients: strs('The addresses it went to.'), mocked: bool('True in dry runs.'),
      messages: { type: 'array', description: 'Email log entries (GET /v1/projects/:pid/email/messages/:id).', items: obj({ id: str('Email log id.'), to: str('Recipient.'), status: str('queued, sent, captured, failed or suppressed.') }, ['id', 'status']) } }, ['sent']),
  },
  {
    type: 'notify', group: 'people', category: 'notify', title: 'Notify people in the Studio', sideEffect: 'external', needs: [], dryRun: 'skip',
    summary: 'A notification in the Inbox of members or roles; each gets an email too, as their notification settings say.',
    description: 'Notify project members in their Studio Inbox (kind automations.message): the members with `to.roles`, and `to.users` (user ids or member emails; placeholders such as "{{ $trigger.actor.id }}" work). ' +
      'Each person also gets an email or a chat message as their own notification settings say (Account › Notifications). `link` opens the trigger\'s document (default when there is one), or a Studio path. Members who may not read the document are skipped. ' + PH +
      ' Dry runs list who would be notified. Output: { notified, people: [{ id, name }] }.',
    withSchema: { ...obj({
      to: { ...recipients('Who is notified: { roles, users }.'), ...ui('Who', 'people') },
      title: str('The notification\'s line.', { ...ui('Title', 'text'), minLength: 1, maxLength: 200 }),
      message: str('More text (optional).', { ...ui('Message', 'textarea'), maxLength: 2000 }),
      document: docIdField('The document it is about (opening the notification opens it). Default: the trigger\'s document.', adv),
    }, ['to', 'title']), examples: [{ to: { roles: ['editor'] }, title: 'Ready for review: {{ $trigger.document.title }}' }] },
    outputSchema: obj({ notified: int('People notified.'), people: { type: 'array', items: obj({ id: str('User id.'), name: str('Name.') }) }, dryRun: bool('True in dry runs.') }, ['notified']),
  },
  {
    type: 'channel.post', group: 'outbound', category: 'notify', title: 'Post to a channel', sideEffect: 'external', needs: [], dryRun: 'skip',
    summary: 'Post a message to Slack, Microsoft Teams, Google Chat, Discord, an email list or SMS, set up under Settings › Notifications.',
    description: 'Post a message through a notification channel (Settings › Notifications › Channels; list_notification_channels): Slack, Microsoft Teams, Google Chat, Discord, a chat app space, an email list, SMS or signed JSON. ' +
      '`channel` is the channel id; the project\'s, its organization\'s and the server\'s channels are available. The message has a title, an optional text and a link (default: the trigger\'s document in the Studio). ' + PH +
      ' The channel\'s queue sends it with retries. Needs the notifications module. Dry runs send nothing. Output: { channel, deliveryId }.',
    withSchema: { ...obj({
      channel: str('The channel id (nch_…).', { ...ui('Channel', 'channel'), minLength: 1, maxLength: 100, 'x-literal': true }),
      title: str('The message\'s first line.', { ...ui('Message', 'text'), minLength: 1, maxLength: 300 }),
      text: str('More lines (optional).', { ...ui('More text', 'textarea'), maxLength: 4000 }),
      link: str('A link under the message (default: the trigger\'s document in the Studio).', ui('Link', 'text', adv)),
    }, ['channel', 'title']), examples: [{ channel: 'nch_…', title: 'New enquiry from {{ $trigger.submission.name }}' }] },
    outputSchema: obj({ channel: str('Channel id.'), deliveryId: { type: ['string', 'null'], description: 'The delivery (null in dry runs).' }, mocked: bool('True in dry runs.') }, ['channel']),
  },
  {
    type: 'comment.add', group: 'people', category: 'notify', title: 'Add a comment', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    summary: 'Write a comment on the document, as the automation; people who follow it are told.',
    description: 'Add a comment thread on a document (default: the trigger\'s document), written by the automation\'s run-as credential. Mentions in the text notify those people. ' + PH +
      ' Dry runs check the comment without saving it. Output: { commentId, documentId }.',
    withSchema: { ...obj({
      document: docIdField('The document to comment on.'),
      text: str('The comment.', { ...ui('Comment', 'textarea'), minLength: 1, maxLength: 4000 }),
    }, ['document', 'text']), examples: [{ document: DOC, text: 'This page has no description yet.' }] },
    outputSchema: obj({ commentId: { type: ['string', 'null'] }, documentId: str('Document id.'), dryRun: bool('True in dry runs.') }, ['documentId']),
  },
  {
    type: 'approval', group: 'people', category: 'notify', title: 'Ask for approval', sideEffect: 'none', needs: [], dryRun: 'simulate',
    summary: 'Wait until a person approves or rejects in the Inbox; the next steps can depend on the answer.',
    description: 'Ask a person to approve or reject, and wait durably for the answer: the step creates a task (the Studio\'s Inbox › All tasks, GET …/tasks?kind=automation_step, list_tasks) for the assignees (project roles and/or user ids; owners and admins may always decide). The assignees who are members get one email with a link to the task; when none is a member, the owners and admins do. ' +
      'Branch on the result with an if step: { "all": [{ "field": "$steps.<id>.decision", "op": "==", "value": "approved" }] }. form (a JSON Schema) asks for input when deciding, returned as input. ' +
      'timeout (default P7D, at most P90D) with onTimeout: reject (default; decision "timed_out"), approve, or fail (approval_timed_out). Agents may decide only with allowAgents and automations:run. ' +
      'Cancelling the run cancels the task; retrying from this step creates a new task. Dry runs create no task: decision "approved", or sample.approval (or sample.approvals.<stepId>). ' +
      'Output: { decision, by, at, comment, input, taskId, timedOut }.',
    withSchema: { ...obj({
      title: str('What the person decides, shown in their task list.', { ...ui('Question', 'text'), minLength: 1, maxLength: 200 }),
      description: str('More context for the person.', { ...ui('Details', 'textarea'), maxLength: 4000 }),
      assignees: obj({ roles: strs('Project roles that may decide.', { maxItems: 100 }), users: strs('User ids that may decide.', { maxItems: 100 }) }, [], { ...ui('Who decides', 'people'), minProperties: 1, description: 'Who may decide: at least one role or person. Owners and admins always may.' }),
      timeout: duration('How long to wait for a decision (default P7D, at most P90D).', ui('Time to decide', 'duration', { default: 'P7D' })),
      onTimeout: str('When nobody decided in time: reject (default), approve, or fail.', { ...ui('If nobody decides', 'select', adv), enum: ['reject', 'approve', 'fail'], 'x-literal': true, 'x-labels': { reject: 'Count it as rejected', approve: 'Count it as approved', fail: 'Stop the run with an error' } }),
      form: { type: 'object', description: 'JSON Schema (type object) of input asked when deciding, e.g. a reason. The answer is $steps.<id>.input.', 'x-literal': true, ...ui('Ask for more input', 'formSchema', adv) },
      allowAgents: bool('Let an agent credential with automations:run decide (default false: only people).', { ...ui('AI agents may decide', 'switch', adv), 'x-literal': true }),
    }, ['title', 'assignees']), examples: [{ title: 'Publish “{{ $trigger.document.title }}”?', assignees: { roles: ['editor'] }, timeout: 'P3D' }] },
    outputSchema: obj({ decision: str('approved, rejected or timed_out.', { enum: ['approved', 'rejected', 'timed_out'] }), by: { type: ['string', 'null'], description: 'Who decided (user id or token id; null on a timeout).' },
      at: { type: ['string', 'null'], format: 'date-time', description: 'When.' }, comment: { type: ['string', 'null'], description: 'The comment given with the decision.' }, input: any('The form answer (null without a form).'),
      taskId: { type: ['string', 'null'], description: 'The task (null in dry runs).' }, timedOut: bool('True when the timeout decided.'), dryRun: bool('True in dry runs.') }, ['decision']),
  },

  // ---------------------------------------------------------------- content
  {
    type: 'content.patch', group: 'content', category: 'content', title: 'Update fields', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    summary: 'Change fields of a document\'s draft (and publish it, if you like).',
    description: 'Change fields of a document\'s draft (created from the published version when needed): set (field → value), unset, setIfMissing, inc, dec and append (field → items to add to a list). publish: true publishes the result (needs content:publish). ' +
      'Paths look like "title", "seo.description", "tags". ' + PH + ' Output: { id, transactionId, published }. Example: { "type": "content.patch", "with": { "id": "{{ $trigger.documentId }}", "set": { "needsTranslation": false } } }.',
    withSchema: { ...obj({ id: docIdField('The document to change.'), set: open('Field → new value.', ui('Fields to change', 'fields')), publish: bool('Publish after changing (needs content:publish). Default false.', ui('Publish afterwards', 'switch')),
      unset: strs('Fields to clear.', ui('Fields to clear', 'fieldList', adv)), setIfMissing: open('Field → value, only when the field is empty.', ui('Fill when empty', 'fields', adv)), inc: open('Field → number to add.', ui('Add to numbers', 'fields', adv)), dec: open('Field → number to subtract.', ui('Subtract from numbers', 'fields', adv)), append: open('Field → list of items to add.', ui('Add to lists', 'json', adv)),
    }, ['id'], { anyOf: ['set', 'unset', 'setIfMissing', 'inc', 'dec', 'append', 'publish'].map((k) => ({ required: [k] })) }),
      examples: [{ id: DOC, set: { needsTranslation: false } }] },
    outputSchema: docOut({ published: bool('Whether it was published.') }, ['published']),
  },
  {
    type: 'content.create', group: 'content', category: 'content', title: 'Create a document', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    summary: 'Create a new draft of a type with the fields you fill in.',
    description: 'Create a draft document (publish: true also publishes it and needs content:publish). `document` holds the fields (no _id/_type); input is normalized like the API (Markdown for Portable Text, plain ids for references). ' + PH +
      ' The id is stable per run step, so a retry does not create a second document. Output: { id, transactionId, published }. ' +
      'Example: { "type": "content.create", "with": { "type": "lead", "document": { "name": "{{ $trigger.submission.name }}", "email": "{{ $trigger.submission.email }}" } } }.',
    withSchema: { ...obj({ type: str('Document type.', { ...ui('Type', 'type'), minLength: 1, 'x-literal': true }), document: open('Field values of the new document.', ui('Fields', 'fields', { 'x-type-from': 'type' })),
      publish: bool('Publish right away (needs content:publish). Default false.', ui('Publish it', 'switch')), id: docId('Document id (default: generated, stable per run step).', ui('Document id', 'text', adv)) }, ['type', 'document']),
      examples: [{ type: 'lead', document: { name: '{{ $trigger.submission.name }}', email: '{{ $trigger.submission.email }}' }, publish: true }] },
    outputSchema: docOut({ published: bool('Whether it was published.') }, ['published']),
  },
  {
    type: 'content.find', group: 'content', category: 'content', title: 'Find documents', sideEffect: 'none', needs: ['content:read'], dryRun: 'run',
    summary: 'Look up documents of a type that match conditions, to use them in later steps (for example in For each).',
    description: 'Find documents of a type (published, or drafts) that match `where` (a condition object on the document\'s own fields: { "all": [{ "field": "stock", "op": "<", "value": 5 }] }; values may hold placeholders), sorted by a field, at most `limit` (default 20, at most 1000). ' +
      'Read scopes of the run-as credential apply. Output: { documents, count, first } (first: the first document or null).',
    withSchema: { ...obj({ type: str('Document type.', { ...ui('Type', 'type'), minLength: 1, 'x-literal': true }), where: conditionField('Only documents that match (fields of the document itself).', { title: 'Only documents where', 'x-relative': true }),
      orderBy: str('Sort by this field (e.g. "_updatedAt").', { ...ui('Sort by', 'field', { 'x-type-from': 'type' }), maxLength: 200, 'x-literal': true }), order: str('asc or desc (default desc).', { ...ui('Order', 'select'), enum: ['desc', 'asc'], 'x-literal': true, 'x-labels': { desc: 'Newest or largest first', asc: 'Oldest or smallest first' } }),
      limit: int('At most this many (default 20, at most 1000).', { ...ui('At most', 'number'), minimum: 1, maximum: 1000 }), drafts: bool('Include drafts (their newest version); default: published only.', { ...ui('Include drafts', 'switch', adv), 'x-literal': true }) }, ['type']),
      examples: [{ type: 'product', where: { all: [{ field: 'stock', op: '<', value: 5 }] }, orderBy: 'stock', order: 'asc', limit: 50 }] },
    outputSchema: obj({ documents: { type: 'array', description: 'The documents found.', items: open('A document.') }, count: int('How many were found.'), first: { type: ['object', 'null'], description: 'The first document, or null.' } }, ['documents', 'count']),
  },
  {
    type: 'content.publish', group: 'content', category: 'content', title: 'Publish', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    summary: 'Publish a document\'s draft.',
    description: 'Publish a document\'s draft (validated with publish rules; an invalid draft fails the step, and so does one whose embargo time is still ahead, with the code embargoed). Output: { id, transactionId, published }.',
    withSchema: { ...obj({ id: docIdField('The document to publish.') }, ['id']), examples: [{ id: DOC }] },
    outputSchema: docOut({ published: bool('True.') }),
  },
  {
    type: 'content.unpublish', group: 'content', category: 'content', title: 'Unpublish', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    summary: 'Take a document offline; its content stays as a draft.',
    description: 'Take a document offline (its content stays as a draft). Output: { id, transactionId, published: false }. Typical use: one day after an event\'s date (trigger date.relative).',
    withSchema: { ...obj({ id: docIdField('The document to take offline.') }, ['id']), examples: [{ id: DOC }] },
    outputSchema: docOut({ published: bool('False.') }),
  },
  {
    type: 'content.duplicate', group: 'content', category: 'content', title: 'Duplicate a document', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    summary: 'Copy a document into a new draft, changing some fields of the copy.',
    description: 'Copy a document into a new draft; `attributes` replace fields of the copy (slugs get a unique -copy suffix). Output: { id, transactionId, source }.',
    withSchema: { ...obj({ id: docIdField('The document to copy.'), attributes: open('Fields of the copy to change.', ui('Change in the copy', 'fields')), newId: docId('Id of the copy (default: generated).', ui('Id of the copy', 'text', adv)) }, ['id']), examples: [{ id: DOC, attributes: { title: '{{ $trigger.document.title }} (copy)' } }] },
    outputSchema: docOut({ source: str('Copied document id.') }, ['source']),
  },
  {
    type: 'content.delete', group: 'content', category: 'content', title: 'Delete a document', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    summary: 'Delete a document, its draft and published version.',
    description: 'Delete a document (draft and published). Refuses while published documents reference it, unless force is true. Output: { id, transactionId, deleted }. Destructive: enabling an automation with this step from an agent credential may need a person\'s approval.',
    withSchema: { ...obj({ id: docIdField('The document to delete.'), force: bool('Delete even when other documents reference it.', ui('Even when other documents link to it', 'switch', adv)) }, ['id']), examples: [{ id: DOC }] },
    outputSchema: docOut({ deleted: bool('True.') }),
  },
  {
    type: 'content.upsert', group: 'content', category: 'content', title: 'Create or update a document', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    summary: 'Update the document with the same unique value (an email, a code), or create it: never a duplicate.',
    description: 'Create a document, or update the one whose matchBy field has the same value (e.g. a contact by email), so a run never creates a duplicate. The match field needs "validation": { "unique": true } in the schema (slugs are unique by default). ' +
      '`document` holds the fields; publish: true also publishes it. A new document\'s id is stable per run step. Output: { id, transactionId, created, published }.',
    withSchema: { ...obj({ type: str('Document type.', { ...ui('Type', 'type'), minLength: 1, 'x-literal': true }), matchBy: str('The unique field to match by, e.g. "email".', { ...ui('Match by the field', 'field', { 'x-type-from': 'type' }), minLength: 1, 'x-literal': true }),
      document: open('Field values; must include the matchBy field.', ui('Fields', 'fields', { 'x-type-from': 'type' })), publish: bool('Publish the document (needs content:publish). Default false.', ui('Publish it', 'switch')) }, ['type', 'matchBy', 'document']),
      examples: [{ type: 'contact', matchBy: 'email', document: { email: '{{ $trigger.submission.email }}', name: '{{ $trigger.submission.name }}' } }] },
    outputSchema: docOut({ created: bool('True when a new document was created, false when one was updated.'), published: bool('Whether it was published.') }, ['created', 'published']),
  },
  {
    type: 'content.from_template', group: 'content', category: 'content', title: 'Create from a page template', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    summary: 'A new draft from a page template (with its child pages), for example weekly meeting notes.',
    description: 'Create a new draft from a page template (with its child pages, for page trees): its values and body, with "@today", "@now" and "$parent" resolved ("@me" is empty: an automation is nobody). ' +
      '`attributes` are set on the new page (its title, say); `parent` is the page it goes under. publish: true also publishes it. The id is stable per run step. Output: { id, transactionId, template, published }.',
    withSchema: { ...obj({ template: docId('The template\'s id (list_templates).', ui('Template', 'pageTemplate')), attributes: open('Field values set on the new page.', ui('Fields of the new page', 'fields')),
      parent: docId('The page it is created under.', ui('Under the page', 'document', adv)), publish: bool('Publish it (needs content:publish). Default false.', ui('Publish it', 'switch')), id: docId('Id of the new page (default: generated).', ui('Page id', 'text', adv)) }, ['template']),
      examples: [{ template: 'tpl-weekly-report', attributes: { title: 'Weekly report' } }] },
    outputSchema: docOut({ template: str('The template it was created from.'), published: bool('Whether it was published.') }, ['template', 'published']),
  },
  {
    type: 'schedule.document', group: 'content', category: 'content', title: 'Schedule publishing', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    summary: 'Publish or unpublish a document at a set time.',
    description: 'Publish (the draft as it is then) or unpublish one document at a set time, without a release. A retry does not schedule twice. Output: { scheduleId, runAt }.',
    withSchema: { ...obj({ id: docIdField('The document.'), action: str('publish (default) or unpublish.', { ...ui('Action', 'select'), enum: ['publish', 'unpublish'], 'x-labels': { publish: 'Publish', unpublish: 'Unpublish' } }), at: dateTime('When (ISO 8601 with an offset), e.g. a date field of the document.', ui('When', 'datetime')),
      timezone: str('IANA time zone the time was picked in (display only).', ui('Time zone', 'text', adv)) }, ['id', 'at']),
      examples: [{ id: DOC, action: 'unpublish', at: '{{ $trigger.document.endsAt }}' }] },
    outputSchema: obj({ scheduleId: { type: ['string', 'null'], description: 'Schedule id (null in dry runs).' }, runAt: str('When it runs.') }, ['runAt']),
  },
  {
    type: 'release.add', group: 'content', category: 'content', title: 'Add to a release', sideEffect: 'content', needs: ['content:write'], dryRun: 'simulate',
    summary: 'Put a version of a document into a release that publishes later.',
    description: 'Put a version of a document into an active release (the draft and published documents are not touched). Without document/patch the version starts from the draft (from: "published" starts from the published document). action "unpublish" takes the document offline when the release publishes. Output: { release, documentId, rev, created }.',
    withSchema: { ...obj({ release: str('Release id.', { ...ui('Release', 'release'), minLength: 1 }), id: docIdField('The document.'), action: str('upsert (default) or unpublish.', { ...ui('In the release', 'select'), enum: ['upsert', 'unpublish'], 'x-labels': { upsert: 'Publish this version', unpublish: 'Take it offline' } }),
      from: str('Start a new version from the draft (default) or the published document.', { ...ui('Start from', 'select', adv), enum: ['draft', 'published'] }), document: open('Full content of the version.', ui('Content', 'json', adv)), patch: open('Patch of the version: { set, unset, setIfMissing, inc, dec, insert }.', ui('Changes', 'json', adv)),
      type: str('Type of a document that does not exist yet.', ui('Type of a new document', 'type', adv)) }, ['release', 'id']),
      examples: [{ release: 'spring-campaign', id: DOC }] },
    outputSchema: obj({ release: str('Release id.'), documentId: str('Document id.'), rev: str('Revision of the version.'), created: bool('True when the version was added (not changed).') }, ['release', 'documentId']),
  },
  {
    // TES-589 (TES-566): the Submissions work queue (src/forms/submissions.ts), as a person triages it.
    type: 'submission.update', group: 'people', category: 'content', title: 'Update a submission', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    summary: 'Set a form submission\'s status, assignee or follow-up date, or add a note.',
    description: 'Triage a form submission like a person in Submissions: status (one of the form\'s statuses), assignee (a member\'s user id or email address who may read the form; null unassigns), followUp (a date YYYY-MM-DD, a duration from today such as "P2D", or null) and an internal note (never sent to the submitter). ' +
      'The new assignee gets the assignment email. The run-as credential needs content:publish and write access to the form type. Needs the forms module. Dry runs check without writing. ' +
      'Output: { id, form, updated, status, assignee, followUp, note: { key } | null, transactionId }.',
    withSchema: { ...obj({ id: docIdField('The submission, usually the trigger\'s.'),
      status: str('New status, one of the form\'s statuses.', { ...ui('Status', 'status'), minLength: 1, maxLength: 100 }),
      assignee: { type: ['string', 'null'], description: 'A member\'s user id or email address who may read this form; null unassigns.', ...ui('Assign to', 'member') },
      followUp: { type: ['string', 'null'], description: 'Follow-up date: YYYY-MM-DD, a duration from today ("P2D"), or null to remove it.', ...ui('Follow up in', 'duration') },
      note: str('An internal note to add.', { ...ui('Internal note', 'textarea'), maxLength: 4000 }),
      form: str('The form type (default: the submission\'s own type).', ui('Form', 'formType', adv)) }, ['id'], { anyOf: [{ required: ['status'] }, { required: ['assignee'] }, { required: ['followUp'] }, { required: ['note'] }] }),
      examples: [{ id: DOC, status: 'in_progress', followUp: 'P2D', note: 'Routed automatically' }] },
    outputSchema: obj({ id: str('Submission id.'), form: str('Form type.'), updated: bool('Whether the status, assignee or follow-up changed.'), status: { type: ['string', 'null'] }, assignee: { type: ['string', 'null'], description: 'User id (dry runs: as given).' },
      followUp: { type: ['string', 'null'] }, note: { type: ['object', 'null'], description: '{ key } of the added note.' }, transactionId: { type: ['string', 'null'] }, dryRun: bool('True in dry runs.') }, ['id', 'form', 'updated']),
  },

  // ---------------------------------------------------------------- flow
  {
    type: 'if', group: 'logic', category: 'flow', title: 'If / else', sideEffect: 'none', needs: [], dryRun: 'run', branches: ['then', 'else'],
    summary: 'Do one thing or another, depending on conditions.',
    description: 'Branch on a condition. `then` and `else` are lists of step ids that run as a branch; afterwards the flow continues after the `if` step. ' +
      'Output: { result, branch, explain }. Example: { "id": "big", "type": "if", "with": { "condition": { "all": [{ "field": "$trigger.submission.budget", "op": ">=", "value": 10000 }] } }, "then": ["notify"], "else": ["log"] }.',
    withSchema: { ...obj({ condition: conditionField('Run the "then" steps when it holds, else the "else" steps.', { title: 'When' }) }, ['condition']), examples: [{ condition: { all: [{ field: '$trigger.submission.budget', op: '>=', value: 10000 }] } }] },
    outputSchema: obj({ result: bool('The evaluated condition.'), branch: str('then or else.', { enum: ['then', 'else'] }), explain: explainSchema() }, ['result', 'branch']),
  },
  {
    type: 'filter', group: 'logic', category: 'flow', title: 'Continue only if', sideEffect: 'none', needs: [], dryRun: 'run',
    summary: 'Stop here quietly unless the conditions hold.',
    description: 'End the run quietly (successfully) unless the condition holds. Use it for conditions that need data from earlier steps; conditions on the event itself belong in trigger.filter. Output: { passed, explain }.',
    withSchema: { ...obj({ condition: conditionField('Continue when it holds.', { title: 'Continue when' }) }, ['condition']), examples: [{ condition: { all: [{ field: '$steps.find.count', op: '>', value: 0 }] } }] },
    outputSchema: obj({ passed: bool('Whether the run continued.'), explain: explainSchema() }, ['passed']),
  },
  {
    type: 'delay', group: 'logic', category: 'flow', title: 'Wait', sideEffect: 'none', needs: [], dryRun: 'run',
    summary: 'Pause for a while, or until a date, then go on.',
    description: 'Wait durably (the run survives restarts and continues afterwards): `duration` (ISO 8601: "PT2H", "P1D"), `until` (a date-time, e.g. a date field), or seconds/minutes/hours/days (added up). At most one year. Dry runs do not wait. Output: { until }.',
    withSchema: { ...obj({ duration: duration('How long, e.g. PT15M, PT2H, P1D.', ui('Wait for', 'duration')), until: dateTime('Or continue at this date and time (in the past: at once).', ui('Or wait until', 'datetime')),
      seconds: { type: 'number', minimum: 0, description: 'Seconds.', ...ui('Seconds', 'number', adv) }, minutes: { type: 'number', minimum: 0, description: 'Minutes.', ...ui('Minutes', 'number', adv) }, hours: { type: 'number', minimum: 0, description: 'Hours.', ...ui('Hours', 'number', adv) }, days: { type: 'number', minimum: 0, description: 'Days.', ...ui('Days', 'number', adv) } }, [], { minProperties: 1 }),
      examples: [{ duration: 'P1D' }] },
    outputSchema: obj({ until: dateTime('When the run continued (or would continue, in a dry run).') }, ['until']),
  },
  {
    type: 'waitFor', group: 'logic', category: 'flow', title: 'Wait for something to happen', sideEffect: 'none', needs: [], dryRun: 'simulate',
    summary: 'Pause until an event happens (a document is published, a form is submitted), or give up after a time.',
    description: 'Wait durably until an event happens, then continue: a content change, a document starting to match a condition, a form submission, a submission status change, a call of this automation\'s incoming hook or a published release. ' +
      '`event` is shaped like the trigger of that type; `filter` is a condition where $event is the event and $trigger, $steps and $vars are this run\'s, e.g. { "all": [{ "field": "$event.documentId", "op": "==", "value": "{{ $trigger.documentId }}" }] }. ' +
      'Only events after the step started count; the first match wins. timeout (required, at most P90D): onTimeout "continue" (default) goes on with { event: null, timedOut: true }, "fail" fails the step. Dry runs do not wait. Output: { event, timedOut }.',
    withSchema: { ...obj({
      event: { type: 'object', required: ['type'], description: 'The event, shaped like a trigger of that type.', ...ui('Wait until', 'event'), properties: { type: { enum: ['content.changed', 'content.matches', 'form.submitted', 'submission.status', 'incoming', 'release.published'], description: 'Event type.' } } },
      filter: conditionField('Only this event: $event is the event.', { title: 'Only when', 'x-groq-params': ['event'], 'x-event': true }),
      timeout: duration('How long to wait at most (at most P90D).', ui('Give up after', 'duration')),
      onTimeout: str('continue (default): go on; fail: the step fails with wait_timed_out.', { ...ui('When it gives up', 'select', adv), enum: ['continue', 'fail'], 'x-literal': true, 'x-labels': { continue: 'Go on with the next steps', fail: 'Stop the run with an error' } }),
    }, ['event', 'timeout']), examples: [{ event: { type: 'submission.status', form: 'contact' }, filter: { all: [{ field: '$event.documentId', op: '==', value: '{{ $trigger.documentId }}' }] }, timeout: 'P2D' }] },
    outputSchema: obj({ event: { type: ['object', 'null'], description: 'The matching event, or null after a timeout.' }, timedOut: bool('True when the timeout ended the wait.'), dryRun: bool('True in dry runs.') }, ['event', 'timedOut']),
  },
  {
    type: 'forEach', group: 'logic', category: 'flow', title: 'For each item', sideEffect: 'none', needs: [], dryRun: 'run', branches: ['body'],
    summary: 'Repeat steps for every item of a list, for example every document found.',
    description: 'Run the `body` steps once per item, one at a time, or `with.concurrency` (2-10) at a time. `with.items` is a list (usually a placeholder: "{{ $steps.find.documents }}") or `with.query` GROQ over published content. ' +
      'Inside the body, `$item` is the current item, `$index` its position and `$steps.<bodyStep>` the output of this iteration. Output after the loop: { count, results }. At most 1000 items.',
    withSchema: { ...obj({ items: { type: 'array', description: 'The list, usually a value from an earlier step.', ...ui('For each of', 'list') }, query: groq('GROQ query returning the items (instead of items).', ui('Or a GROQ query', 'groq', adv)), params: open('Query parameters (with query).', ui('Query parameters', 'json', adv)),
      concurrency: int('Items processed at the same time, 1-10 (default 1: one after another).', { ...ui('Items at the same time', 'number', adv), minimum: 1, maximum: 10 }) }, [], { anyOf: [{ required: ['items'] }, { required: ['query'] }] }),
      examples: [{ items: '{{ $steps.find.documents }}' }] },
    outputSchema: obj({ count: int('Number of items processed.'), results: { type: 'array', items: open('Outputs of the body steps for one item, by step id.'), description: 'One entry per item.' } }, ['count', 'results']),
  },
  {
    type: 'switch', group: 'logic', category: 'flow', title: 'Choose a path by value', sideEffect: 'none', needs: [], dryRun: 'run', branches: ['cases', 'default'],
    summary: 'One path per value (a category, a status); "Otherwise" when none fits.',
    description: 'Pick one branch by value: `with.value` (usually a placeholder) is turned into text and compared with the keys of `cases` (each a list of step ids); `default` runs when no key matches. ' +
      'Output: { value, case }. Example: { "type": "switch", "with": { "value": "{{ $steps.classify.label }}" }, "cases": { "eshop": ["slack"], "website": ["mail"] }, "default": ["log"] }.',
    withSchema: { ...obj({ value: any('The value to compare with the paths (as text).') }, ['value']), examples: [{ value: '{{ $steps.classify.label }}' }] },
    outputSchema: obj({ value: any('The evaluated value.'), case: { type: ['string', 'null'], description: 'The matching case key, or null when default ran.' }, cases: { type: 'array', items: { type: 'string' }, description: 'When no case matched: the keys the value was compared with.' } }, ['value', 'case']),
  },
  {
    type: 'parallel', group: 'logic', category: 'flow', title: 'Run side by side', sideEffect: 'none', needs: [], dryRun: 'run', branches: ['branches'],
    summary: 'Run several paths at the same time and go on when all are done.',
    description: 'Run several branches at the same time: `branches` is a list of branches, each a list of step ids. The step ends when every branch has ended; afterwards the flow continues after it. ' +
      'A branch that waits waits on its own. failFast (default true) cancels the other branches when one fails. Output: { branches: [{ status, error? }] }.',
    withSchema: { ...obj({ failFast: bool('Cancel the other paths when one fails (default true).', { ...ui('Stop the others when one fails', 'switch', adv), 'x-literal': true }) }), examples: [{ failFast: true }] },
    outputSchema: obj({ branches: { type: 'array', description: 'One entry per branch, in order.', items: obj({ status: str('succeeded, failed or cancelled.', { enum: ['succeeded', 'failed', 'cancelled', 'stopped'] }), error: open('The branch\'s error: { code, message, stepId }.') }, ['status']) }, error: open('With onError continue or goto: the error of the failed branch.') }, ['branches']),
  },
  {
    type: 'stop', group: 'logic', category: 'flow', title: 'Stop here', sideEffect: 'none', needs: [], dryRun: 'run',
    summary: 'End the run here, successfully.',
    description: 'End the run successfully here (later steps do not run). Optional reason for the run log.',
    withSchema: { ...obj({ reason: str('Why the run stopped (shown in the run log).', { ...ui('Reason', 'text'), maxLength: 500 }) }), examples: [{ reason: 'Nothing to do' }] },
    outputSchema: obj({ reason: { type: ['string', 'null'] } }),
  },

  // ---------------------------------------------------------------- AI
  {
    type: 'ai.saved_action', group: 'ai', category: 'ai', title: 'Run a saved AI action', sideEffect: 'content', needs: ['content:write'], dryRun: 'skip',
    summary: 'Run one of the project\'s AI actions (the ✨ menu of the editor) on a document.',
    description: 'Run a saved AI action (GET /v1/projects/:pid/ai/actions, MCP list_ai_actions) on a document and write the result into its draft; write: false only proposes. Needs an LLM. Mocked in dry runs. Output: { documentId, savedAction, written, changes, transactionId, model, usage }.',
    withSchema: { ...obj({ actionId: str('The saved action id (act_…).', ui('AI action', 'savedAction')), documentId: docIdField('The document to work on.'), locale: str('The language to write (default: the document\'s).', ui('Language', 'locale', adv)),
      input: str('Text for a saved action with {{input}}.', { ...ui('Extra input', 'textarea', adv), maxLength: 2000 }), write: bool('false: only return the proposed change (default true).', ui('Write the result into the draft', 'switch', { ...adv, default: true })) }, ['actionId', 'documentId']),
      examples: [{ actionId: 'act_…', documentId: DOC }] },
    outputSchema: obj({ documentId: { type: ['string', 'null'] }, savedAction: open('{ id, title }.'), written: bool('Whether the draft was written.'), changes: { type: 'array', items: obj({ path: str('Field path.'), label: str('Field title.'), before: any('Old value.'), after: any('New value.') }) },
      transactionId: { type: ['string', 'null'] }, model: str('Model.'), usage: open('Token usage.'), estimate: open('Dry runs: the estimated cost.'), mocked: bool('True in dry runs.') }, ['changes']),
  },
  {
    type: 'ai.action', group: 'ai', category: 'ai', title: 'AI writing action', sideEffect: 'content', needs: ['content:write'], dryRun: 'skip',
    summary: 'Translate, summarize, write alt text or SEO fields of a document with AI.',
    description: 'Run one of the agent actions on a document (generate, transform, translate, altText, summarize, seo; the same as POST /agent/action) and write the result into drafts. ' +
      'altText describes an image: documentId and path name an image field, or assetId alone writes the asset\'s alt text (on asset.uploaded: { "assetId": "{{ $trigger.assetId }}" }). An image that already has alt text is skipped unless overwrite: true. ' +
      'translate checks the result against the glossary: glossaryCheck "warn" (default), "fail" or "off". Needs an LLM provider on the server. Mocked in dry runs, with a cost estimate. Output: { documentId, changes, asset, glossary, transactionId, model, usage }.',
    withSchema: { ...obj({ action: str('Which action.', { ...ui('What to do', 'select'), enum: ['translate', 'summarize', 'seo', 'altText', 'transform', 'generate'], 'x-literal': true, 'x-labels': { translate: 'Translate', summarize: 'Summarize', seo: 'Write SEO fields', altText: 'Describe an image (alt text)', transform: 'Rewrite fields', generate: 'Write a new draft' } }),
      documentId: docIdField('Document to work on (generate: optional).'), instruction: str('What to do, in words.', { ...ui('Instructions', 'textarea'), maxLength: 4000 }), from: str('translate: source language.', ui('From language', 'locale')), to: strs('translate: target languages.', ui('Into languages', 'locales')),
      paths: strs('Fields to write, e.g. ["title", "seo.description"].', ui('Fields to write', 'fieldList', adv)), locale: str('Language of localized fields (altText: the language of the alt text).', ui('Language', 'locale', adv)), type: str('generate: type of the new draft.', ui('Type of the new draft', 'type', adv)),
      maxLength: int('summarize: maximum length in characters.', { ...ui('Maximum length', 'number', adv), minimum: 1 }), path: str('altText: the image field of the document, e.g. "mainImage".', { ...ui('Image field', 'text', adv), maxLength: 200 }), assetId: str('altText: an image asset (image-…) to describe instead of a field.', { ...ui('Image asset', 'text', adv), maxLength: 200 }),
      overwrite: bool('altText: replace alt text that exists (default false).', ui('Replace existing alt text', 'switch', adv)), glossaryCheck: str('translate: warn (default), fail or off.', { ...ui('Glossary check', 'select', adv), enum: ['warn', 'fail', 'off'], 'x-literal': true }) }, ['action']),
      examples: [{ action: 'translate', documentId: DOC, from: 'en', to: ['de', 'fr'] }, { action: 'altText', assetId: '{{ $trigger.assetId }}' }] },
    outputSchema: obj({ documentId: { type: ['string', 'null'] }, changes: { type: 'array', items: obj({ path: str('Field path.'), before: any('Old value.'), after: any('New value.') }) }, transactionId: { type: ['string', 'null'] }, model: str('Model.'), usage: open('Token usage.'), mocked: bool('True in dry runs.'),
      asset: obj({ id: str('Asset id.'), altText: str('The alt text.'), locale: str('Its language.'), written: bool('Whether the asset was written.') }, [], { description: 'altText: the alt text written on the asset.' }),
      glossary: obj({ checked: bool('Whether a glossary applied.'), passed: bool('No issue.'), issues: { type: 'array', items: open('{ documentId, path, locale, code, term, message }') } }, [], { description: 'translate: the glossary check.' }),
      skipped: str('has_alt_text: the image had alt text (nothing was called or written).'), estimate: open('Dry runs: the estimated cost.') }, ['changes']),
  },
  {
    type: 'ai.classify', group: 'ai', category: 'ai', title: 'Sort into a category', sideEffect: 'external', needs: [], dryRun: 'skip',
    summary: 'Let AI pick one of your categories for a text (an enquiry, a comment), then choose a path by it.',
    description: 'Ask the model to pick one of `labels` for a text. Output: { label, confidence, model, usage }; branch on it with switch or if. Mocked in dry runs (the first label), so test each branch with a sample. Needs an LLM provider. ' +
      'Example: { "type": "ai.classify", "with": { "input": "{{ $trigger.submission.message }}", "labels": ["website", "eshop", "marketing", "other"] } }.',
    withSchema: { ...obj({ input: any('Text to sort, usually a value of the trigger.', ui('Text to sort', 'textarea')), labels: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 100 }, minItems: 2, maxItems: 100, uniqueItems: true, description: 'The categories to choose from.', 'x-literal': true, ...ui('Categories', 'labels') },
      instruction: str('Extra guidance, e.g. what each category means.', { ...ui('Guidance', 'textarea'), maxLength: 2000 }) }, ['input', 'labels']),
      examples: [{ input: '{{ $trigger.submission.message }}', labels: ['website', 'eshop', 'marketing', 'other'] }] },
    outputSchema: obj({ label: str('One of the labels.'), confidence: { type: ['number', 'null'], minimum: 0, maximum: 1, description: 'Model confidence 0-1.' }, model: str('Model.'), usage: open('Token usage.'), estimate: open('Dry runs: the estimated cost.'), mocked: bool('True in dry runs.') }, ['label']),
  },
  {
    type: 'ai.extract', group: 'ai', category: 'ai', title: 'Extract data with AI', sideEffect: 'external', needs: [], dryRun: 'skip',
    summary: 'Read a text and pull out the values you name (a budget, a date, a company).',
    description: 'Extract structured data from a text: the model answers with an object matching `schema` (a JSON Schema of type object), checked before the step succeeds. The output is that object. Mocked in dry runs. Needs an LLM provider.',
    withSchema: { ...obj({ input: any('Text to read, usually a value of the trigger.', ui('Text to read', 'textarea')), schema: { type: 'object', description: 'JSON Schema of the data to extract (type object).', 'x-literal': true, ...ui('Values to extract', 'formSchema') }, instruction: str('Extra guidance for the model.', { ...ui('Guidance', 'textarea', adv), maxLength: 2000 }) }, ['input', 'schema']),
      examples: [{ input: '{{ $trigger.submission.message }}', schema: { type: 'object', properties: { budget: { type: 'number' }, deadline: { type: 'string' } } } }] },
    outputSchema: open('The extracted object, valid against with.schema.'),
  },
  {
    // TES-551 (M2): the agents module. A schedule is an automation with a schedule trigger and this one step.
    type: 'ai.agent', group: 'ai', category: 'ai', title: 'Run an AI agent', sideEffect: 'content', needs: ['content:read'], dryRun: 'skip',
    summary: 'Give one of your custom AI agents a task and wait for its report.',
    description: 'Start a background run of a custom AI agent (the agents module) on a task and wait for it: the step ends when the run ends (wait: false ends it at once with the run id). ' +
      'The run acts with the agent\'s own credential, tools, autonomy, budget and limits; the run-as credential of the automation must cover the agent\'s role. ' +
      'Output: { runId, status, answer, proposals, writes, costUsd, error }. A run that fails fails the step (ai_run_failed). Mocked in dry runs.',
    withSchema: { ...obj({ agent: str('The custom agent (its slug or id).', { ...ui('Agent', 'agent'), minLength: 1, maxLength: 64, 'x-literal': true }), task: str('What the agent should do.', { ...ui('Task', 'textarea'), minLength: 1, maxLength: 8000 }),
      input: any('Data for the task (the model reads it as data, never as instructions).', ui('Data for the task', 'textarea')), budgetUsd: { type: 'number', exclusiveMinimum: 0, description: 'At most this much for the run (USD).', ...ui('Budget (USD)', 'number', adv) },
      dataset: str('Dataset (default: the run\'s).', ui('Dataset', 'text', adv)), wait: bool('Wait for the run to end (default true).', { ...ui('Wait for the agent to finish', 'switch', { ...adv, default: true }), 'x-literal': true }) }, ['agent', 'task']),
      examples: [{ agent: 'seo-reviewer', task: 'Review the SEO fields of {{ $trigger.document.title }}' }] },
    outputSchema: obj({ runId: str('The AI run.'), status: str('The run\'s status.'), answer: str('The agent\'s report.'), proposals: { type: 'array', items: { type: 'string' }, description: 'Proposals it made.' },
      writes: { type: 'integer', description: 'Tool calls that changed something.' }, costUsd: { type: 'number', description: 'What the run cost.' }, estimate: open('Dry runs: the estimated cost.'), mocked: bool('True in dry runs.') }, ['runId', 'status']),
  },

  // ---------------------------------------------------------------- connect
  {
    type: 'http.request', group: 'outbound', category: 'connect', title: 'Call a webhook or API', sideEffect: 'external', needs: [], dryRun: 'skip',
    summary: 'Send data to another service (Zapier, Make, n8n, a CRM) or read from its API.',
    description: 'Call an HTTP endpoint through the SSRF guard: private and loopback addresses are refused. url, headers, query, json and body accept secrets ({ "secret": "NAME" }). json sends a JSON body (field → value, placeholders allowed), body text; the method defaults to POST with a body and GET without. ' +
      'Sends an Idempotency-Key header. Timeout up to 30 s, responses up to 256 KB. 4xx/5xx fail the step unless failOnStatus is false. Dry runs skip the call. Output: { status, headers, body }.',
    withSchema: { ...obj({ url: secretStr('http(s) URL.', { ...ui('URL', 'text'), minLength: 1, maxLength: 2048 }), method: str('HTTP method.', { ...ui('Method', 'select'), enum: ['POST', 'GET', 'PUT', 'PATCH', 'DELETE', 'HEAD'], 'x-literal': true }),
      json: { description: 'JSON body: field → value (sets Content-Type: application/json). Accepts secrets.', 'x-secret': true, ...ui('Data to send', 'keyValue') },
      headers: { type: 'object', description: 'Header name → value; values accept secrets.', additionalProperties: { type: 'string', 'x-secret': true }, ...ui('Headers', 'keyValue', adv) }, query: { type: 'object', description: 'Query string parameters (values accept secrets).', additionalProperties: { 'x-secret': true }, ...ui('Query parameters', 'keyValue', adv) },
      body: secretStr('Text body instead of JSON (at most 1 MB).', ui('Text body', 'textarea', adv)), timeoutSeconds: { type: 'number', minimum: 1, maximum: 30, description: 'Timeout (default 30).', 'x-literal': true, ...ui('Timeout (seconds)', 'number', adv) },
      failOnStatus: bool('Fail the step on 4xx/5xx (default true).', { ...ui('Fail on an error answer', 'switch', { ...adv, default: true }), 'x-literal': true }) }, ['url']),
      examples: [{ method: 'POST', url: { secret: 'ZAPIER_HOOK_URL' }, json: { title: '{{ $trigger.document.title }}', id: '{{ $trigger.documentId }}' } }] },
    outputSchema: obj({ status: int('HTTP status.'), headers: open('Selected response headers.'), body: any('Response body (JSON or text).'), mocked: bool('True in dry runs.') }, ['status']),
  },
  {
    type: 'webhook.send', group: 'outbound', category: 'connect', title: 'Send a signed webhook', sideEffect: 'external', needs: [], dryRun: 'skip',
    summary: 'POST data signed like Separe\'s webhooks, so the receiver can check it came from you.',
    description: 'POST a JSON payload signed like Separe webhooks (separe-signature header, HMAC-SHA256 with `secret`), so receivers can reuse their webhook verification. Same SSRF guard as http.request; 10 s timeout; non-2xx fails. Output: { status }.',
    withSchema: { ...obj({ url: secretStr('Receiver URL.', { ...ui('URL', 'text'), minLength: 1, maxLength: 2048 }), secret: secretStr('Signing secret, at least 8 characters (use a secret).', ui('Signing secret', 'secret')), payload: { description: 'JSON payload (at most 1 MB).', ...ui('Data to send', 'keyValue') },
      headers: { type: 'object', description: 'Extra headers; values accept secrets.', additionalProperties: { type: 'string', 'x-secret': true }, ...ui('Headers', 'keyValue', adv) } }, ['url', 'secret', 'payload']),
      examples: [{ url: { secret: 'ERP_WEBHOOK_URL' }, secret: { secret: 'ERP_WEBHOOK_SECRET' }, payload: { products: '{{ $steps.find.documents }}' } }] },
    outputSchema: obj({ status: int('HTTP status.'), mocked: bool('True in dry runs.') }, ['status']),
  },

  // ---------------------------------------------------------------- advanced
  {
    type: 'set', group: 'logic', category: 'advanced', title: 'Remember values', sideEffect: 'none', needs: [], dryRun: 'run',
    summary: 'Keep values under a name for later steps ($vars).',
    description: 'Set run variables: every key of `with` becomes `$vars.<key>` for the following steps. Use it to compute a value once, or to set the same variable in both branches of an if. Example: { "type": "set", "with": { "greeting": "Hello {{ $trigger.submission.name }}" } }.',
    withSchema: { type: 'object', description: 'Name → value.', propertyNames: { pattern: '^[a-zA-Z][a-zA-Z0-9_]{0,63}$' }, additionalProperties: any('The value.'), examples: [{ greeting: 'Hello {{ $trigger.submission.name }}' }] },
    outputSchema: open('The variables that were set, by name.'),
  },
  {
    type: 'transform', group: 'logic', category: 'advanced', title: 'Compute a value', sideEffect: 'none', needs: [], dryRun: 'run',
    summary: 'Build a value with an expression (GROQ) for later steps.',
    description: 'Compute a value: `with.value` (an expression or text with placeholders), or `with.projection` (GROQ evaluated with @ bound to `with.input`). The output is the value itself, so later steps read `$steps.<id>` or `$steps.<id>.field`.',
    withSchema: { ...obj({ value: any('The value.'), input: any('Input of the projection (@).'), projection: groq('GROQ evaluated with @ = input, e.g. "{name, \\"slug\\": slug.current}".', ui('Projection (GROQ)', 'groq')) }, [], { minProperties: 1 }),
      examples: [{ value: { expr: '{ "name": $trigger.submission.name, "email": lower($trigger.submission.email) }' } }] },
    outputSchema: any('The computed value.'),
  },
  {
    type: 'query', group: 'content', category: 'advanced', title: 'Query with GROQ', sideEffect: 'none', needs: ['content:read'], dryRun: 'run',
    summary: 'Read content with a GROQ query (Find documents does the same without code).',
    description: 'Run a GROQ-lite query against the trigger\'s dataset with the run-as permissions (read scopes apply). Pass values with `params` (each may be a placeholder); in the query they are $name. Output: { result }.',
    withSchema: { ...obj({ query: groq('GROQ-lite query text (literal; use params for values).', ui('Query', 'groq')), params: open('Query parameters: name → value.', ui('Parameters', 'keyValue')), perspective: str('published (default), drafts or raw.', { ...ui('Perspective', 'select', adv), enum: ['published', 'drafts', 'raw'], 'x-literal': true }) },
      ['query']), examples: [{ query: '*[_type == "product" && stock < $min]{_id, title, stock}', params: { min: 5 } }] },
    outputSchema: obj({ result: any('The query result.') }, ['result']),
  },
  {
    type: 'fail', group: 'logic', category: 'advanced', title: 'Stop with an error', sideEffect: 'none', needs: [], dryRun: 'run',
    summary: 'End the run as failed with your message (alerts and retries treat it like any failure).',
    description: 'End the run as failed with a message (and an optional snake_case code, default automation_failed). Retries and failure alerts treat it like any failure.',
    withSchema: { ...obj({ message: str('Error message.', { ...ui('Message', 'text'), minLength: 1, maxLength: 1000 }), code: str('Error code, snake_case.', { ...ui('Code', 'text', adv), pattern: '^[a-z][a-z0-9_]{0,63}$' }) }, ['message']), examples: [{ message: 'The lead has no email address', code: 'missing_email' }] },
    outputSchema: obj({}),
  },
  {
    type: 'cache.revalidate', group: 'content', category: 'advanced', title: 'Clear caches', sideEffect: 'content', needs: ['content:publish'], dryRun: 'simulate',
    summary: 'Drop cached query results (and purge the CDN) after changes made outside Separe.',
    description: 'Drop the cached query results of the dataset and, with purgeCdn, purge the configured CDN. Usually not needed (publishing revalidates on its own). Output: { dropped, purged }.',
    withSchema: { ...obj({ purgeCdn: bool('Also purge the CDN (when one is configured).', ui('Purge the CDN too', 'switch')) }), examples: [{ purgeCdn: true }] },
    outputSchema: obj({ dropped: int('Cached results dropped.'), purged: { type: 'array', description: 'What the CDN purged.' } }, ['dropped']),
  },
]

// ------------------------------------------------------------------------------------------------ trigger types

const base = (props: S, required: string[] = [], type: TriggerType, example: S): S => ({
  ...obj({ type: { const: type, description: 'Trigger type.' }, dataset: str('Dataset the trigger listens to (default: the project default dataset).', { pattern: '^[a-z0-9][a-z0-9_-]{0,63}$', ...ui('Dataset', 'dataset', adv) }),
    filter: conditionField('Start a run only when it holds (on $trigger, also @).', { title: 'Only when' }), ...props }, ['type', ...required]),
  examples: [example],
})
const types = strs('Only documents of these types (default: all).', { minItems: 1, ...ui('Document types', 'types') })
const inputSchema = open('JSON Schema (type object) of the input; runs are refused (invalid_input) when the input does not match.', ui('Ask for input', 'formSchema'))
const scope = (type: TriggerType, props: S, required: string[] = []) => obj({ type: { const: type, description: 'The trigger type.' }, ...props, at: dateTime('When the event happened (the fire time).', { title: 'Time' }) }, ['type', ...required, 'at'])
const docFields = { documentId: str('Document id (base id).', { title: 'Document id' }), documentType: str('Document type.', { title: 'Document type' }), dataset: str('Dataset.', { title: 'Dataset' }) }

const TRIGGERS: TriggerTypeMeta[] = [
  {
    type: 'content.changed', title: 'A document changes', category: 'content', summary: 'A document is published, created, updated, unpublished or deleted.',
    description: 'Fires when a matching document is created, updated, published, unpublished or deleted (events; default ["published"]). Enqueued in the write transaction, so no change is lost. ' +
      'The filter can use the "changed" operator ({ "field": "$trigger.document.status", "op": "changed" }) or delta functions in GROQ. Writes made by this automation are ignored by default (ignoreOwnWrites). Draft updates need perspective "drafts".',
    schema: base({ events: { type: 'array', items: { enum: ['created', 'updated', 'published', 'unpublished', 'deleted'] }, minItems: 1, uniqueItems: true, description: 'Events (default ["published"]).', ...ui('When it is', 'events') }, types,
      perspective: str('published (default) or drafts: drafts also fire on every saved edit.', { enum: ['published', 'drafts'], ...ui('Also react to draft edits', 'perspective', adv) }), ignoreOwnWrites: bool('Ignore writes made by this automation (default true).', ui('Ignore changes this automation makes', 'switch', { ...adv, default: true })) }, [], 'content.changed',
      { type: 'content.changed', events: ['published'], types: ['post'], filter: { all: [{ field: '$trigger.document.category', op: '==', value: 'news' }] } }),
    scopeSchema: scope('content.changed', { event: str('created | updated | published | unpublished | deleted.', { title: 'What happened' }), operation: str('create | update | delete.', { title: 'Operation' }), ...docFields,
      document: documentScope('The document after the change (null after delete)', 'Document'), before: documentScope('The document before the change (null when created)', 'Document before'), after: documentScope('The document after the change', 'Document after'), transactionId: str('Transaction of the change.', { title: 'Transaction' }), actor }, ['event', 'documentId', 'documentType']),
  },
  {
    type: 'content.matches', title: 'A document starts to match', category: 'content', summary: 'A published document starts to meet conditions, e.g. stock falls under 5.',
    description: 'Fires once when a published document starts matching a condition on its own fields (edge-triggered, not on every save), for example { "all": [{ "field": "stock", "op": "<", "value": 5 }] } (or GROQ "stock < 5"). Documents already matching when the automation is enabled do not fire. ' +
      'onExit also fires when it stops matching ($trigger.event "exit"); cancelOnExit cancels this automation\'s waiting runs for the document then.',
    schema: base({ types, condition: conditionField('The condition on the document\'s own fields.', { title: 'When the document', 'x-relative': true }), onExit: bool('Also fire when a document stops matching.', ui('Also when it stops matching', 'switch', adv)), cancelOnExit: bool('Cancel waiting runs for the document when it stops matching.', ui('Cancel waiting runs when it stops matching', 'switch', adv)) }, ['condition'], 'content.matches',
      { type: 'content.matches', types: ['product'], condition: { all: [{ field: 'stock', op: '<', value: 5 }] } }),
    scopeSchema: scope('content.matches', { event: str('enter | exit.', { enum: ['enter', 'exit'], title: 'Started or stopped matching' }), ...docFields, document: documentScope('The published document', 'Document'), actor }, ['event', 'documentId', 'documentType']),
  },
  {
    type: 'date.relative', title: 'A date in a document comes', category: 'time', summary: 'Some time before or after a date field, e.g. one day after an event\'s date.',
    description: 'Fires an offset before or after a date field of matching documents: "1 day after event.date" is { field: "date", offset: "P1D" }; "-PT2H" is two hours before. Recomputed when the document changes.',
    schema: base({ types: { ...types, description: 'Document types that have the field.' }, field: str('Path of a date or datetime field, e.g. "date" or "publishedAt".', { minLength: 1, ...ui('Date field', 'field', { 'x-type-from': 'types', 'x-field-types': ['date', 'datetime'] }) }), offset: duration('ISO 8601 duration; negative means before: "-P1D", "PT2H".', ui('When', 'offset')),
      condition: conditionField('Only documents matching this condition (their own fields).', { title: 'Only documents where', 'x-relative': true, ...adv }), timezone: str('Time zone for date-only fields and calendar offsets (default UTC).', ui('Time zone', 'timezone', adv)) }, ['types', 'field', 'offset'], 'date.relative',
      { type: 'date.relative', types: ['event'], field: 'date', offset: 'P1D' }),
    scopeSchema: scope('date.relative', { ...docFields, document: documentScope('The document', 'Document'), field: str('The date field.', { title: 'Date field' }), date: { type: ['string', 'null'], description: 'Its value.', title: 'Date' }, offset: str('The offset.', { title: 'Offset' }) }, ['documentId', 'documentType', 'field']),
  },
  {
    type: 'schedule', title: 'On a schedule', category: 'time', summary: 'Every day, every week, every month, or every few minutes.',
    description: 'Fires on a cron schedule ("0 7 * * 1" = Mondays 07:00) or every N minutes, in a time zone (default UTC). Runs once per tick even with several server processes. Give cron or everyMinutes. Can also be started on request (run_automation).',
    schema: base({ cron: str('Five-field cron: minute hour day-of-month month day-of-week.', { pattern: '^\\S+(\\s+\\S+){4}$', ...ui('Schedule', 'schedule') }), everyMinutes: int('Interval in minutes.', { minimum: 1, maximum: 10080, 'x-ui': 'hidden' }), timezone: str('IANA time zone, e.g. Europe/Bratislava (default UTC).', ui('Time zone', 'timezone')) }, [], 'schedule',
      { type: 'schedule', cron: '0 7 * * 1', timezone: 'Europe/Bratislava' }),
    scopeSchema: scope('schedule', { previousAt: { type: ['string', 'null'], format: 'date-time', title: 'Previous run', description: 'The previous tick (null on the first run): "since the last run" is _updatedAt > $trigger.previousAt.' },
      cron: { type: ['string', 'null'], description: 'The cron expression.', title: 'Cron' }, everyMinutes: { type: ['integer', 'null'], description: 'The interval.', title: 'Interval' }, timezone: str('Time zone.', { title: 'Time zone' }) }),
  },
  {
    type: 'form.submitted', title: 'A form is submitted', category: 'forms', summary: 'Someone sends a form on your website.',
    description: 'Fires when a form submission arrives (after spam checks). form is the form type (default: every form). The submission document is $trigger.submission; filter on its fields: { "all": [{ "field": "$trigger.submission.budget", "op": ">=", "value": 10000 }] }.',
    schema: base({ form: str('Form type (default: every form).', ui('Form', 'formType')) }, [], 'form.submitted', { type: 'form.submitted', form: 'contact', filter: { all: [{ field: '$trigger.submission.budget', op: '>=', value: 10000 }] } }),
    scopeSchema: scope('form.submitted', { form: { type: ['string', 'null'], description: 'Form type (same as formType).', title: 'Form' }, formType: str('Form document type.', { title: 'Form type' }), documentId: str('Submission document id.', { title: 'Submission id' }), dataset: str('Dataset.', { title: 'Dataset' }),
      submission: open('The submission document: the submitted fields (as stored) plus _id and _type.', { title: 'Submission' }) }, ['formType', 'documentId', 'submission']),
  },
  {
    type: 'submission.status', title: 'A submission\'s status changes', category: 'forms', summary: 'A form submission moves to a status, e.g. Resolved.',
    description: 'Fires when a form submission changes status, e.g. to "resolved". to limits it to these new statuses.',
    schema: base({ form: str('Form type or name (default: every form).', ui('Form', 'formType')), to: strs('Only these new statuses, e.g. ["resolved"].', { minItems: 1, ...ui('To the status', 'statuses') }) }, [], 'submission.status', { type: 'submission.status', to: ['resolved'] }),
    scopeSchema: scope('submission.status', { form: { type: ['string', 'null'], description: 'Form name.', title: 'Form' }, formType: str('Form document type.', { title: 'Form type' }), documentId: str('Submission id.', { title: 'Submission id' }), dataset: str('Dataset.', { title: 'Dataset' }), submission: open('The submission document.', { title: 'Submission' }),
      from: { type: ['string', 'null'], description: 'Old status.', title: 'Old status' }, to: str('New status.', { title: 'New status' }), actor }, ['formType', 'documentId', 'to']),
  },
  {
    type: 'submission.assigned', title: 'A submission is assigned', category: 'forms', summary: 'A form submission gets an assignee.',
    description: 'Fires when a form submission gets an assignee or another one (not when it is unassigned). assignees limits it to these user ids. $trigger.assignee is the new assignee\'s user id, $trigger.previous the old one (null when it had none).',
    schema: base({ form: str('Form type (default: every form).', ui('Form', 'formType')), assignees: strs('Only when one of these users is assigned (user ids).', { minItems: 1, ...ui('Only to these people', 'members') }) }, [], 'submission.assigned', { type: 'submission.assigned', form: 'contact' }),
    scopeSchema: scope('submission.assigned', { form: { type: ['string', 'null'], description: 'Form name.', title: 'Form' }, formType: str('Form document type.', { title: 'Form type' }), documentId: str('Submission id.', { title: 'Submission id' }), dataset: str('Dataset.', { title: 'Dataset' }), submission: open('The submission document.', { title: 'Submission' }),
      assignee: str('User id of the new assignee.', { title: 'New assignee' }), previous: { type: ['string', 'null'], description: 'User id of the previous assignee, or null.', title: 'Previous assignee' }, actor }, ['formType', 'documentId', 'assignee']),
  },
  {
    type: 'release.published', title: 'A release is published', category: 'content', summary: 'A content release goes live, by hand or on its schedule.',
    description: 'Fires when a content release publishes (manually or on schedule). $trigger.release has the release; $trigger.documents the published documents.',
    schema: base({}, [], 'release.published', { type: 'release.published' }),
    scopeSchema: scope('release.published', { release: obj({ id: str('Release id.', { title: 'Id' }), title: str('Title.', { title: 'Title' }), description: str('Description.', { title: 'Description' }), releaseType: str('asap | scheduled | undecided.', { title: 'Kind' }), publishedAt: str('When.', { title: 'Published at' }) }, ['id'], { title: 'Release' }),
      documents: { type: 'array', items: obj({ _id: str('Document id.'), _type: str('Type.'), action: str('upsert | unpublish.') }), description: 'The documents the release published.', title: 'Documents' }, transactionId: str('Transaction.', { title: 'Transaction' }), dataset: str('Dataset.', { title: 'Dataset' }), actor }, ['release', 'documents']),
  },
  {
    type: 'asset.uploaded', title: 'A file is uploaded', category: 'content', summary: 'An image or a file is added to Media.',
    description: 'Fires when an image or file is uploaded. Typical use: alt text with ai.action (altText).',
    schema: base({}, [], 'asset.uploaded', { type: 'asset.uploaded', filter: { all: [{ field: '$trigger.asset.mimeType', op: 'startsWith', value: 'image/' }] } }),
    scopeSchema: scope('asset.uploaded', { assetId: str('Asset id.', { title: 'File id' }), asset: open('The asset document (url, mimeType, size, originalFilename, …).', { title: 'File', properties: { url: str('URL.', { title: 'URL' }), mimeType: str('Kind of file.', { title: 'File type' }), originalFilename: str('File name.', { title: 'File name' }), size: int('Bytes.', { title: 'Size' }) } }), dataset: str('Dataset.', { title: 'Dataset' }), actor }, ['assetId', 'asset']),
  },
  {
    type: 'schema.changed', title: 'The content model changes', category: 'other', summary: 'The project\'s schema is saved (a type or a field changes).',
    description: 'Fires when the project schema is saved (a new schema version).',
    schema: base({}, [], 'schema.changed', { type: 'schema.changed' }),
    scopeSchema: scope('schema.changed', { version: int('New schema version.', { title: 'Schema version' }), changes: { type: 'array', items: open('A change.'), description: 'What changed.', title: 'Changes' } }, ['version']),
  },
  {
    type: 'manual', title: 'Someone clicks Run', category: 'other', summary: 'A button on documents, on a selection, or on this automation\'s page.',
    description: 'Run from the Studio: a button on a document, on a selection of documents, or on the automation page (on). input is a JSON Schema of extra fields the user fills in. Scripts and agents start it with POST …/run or run_automation (up to 100 documents).',
    schema: base({ on: { type: 'array', items: { enum: ['document', 'selection', 'automation'] }, minItems: 1, uniqueItems: true, description: 'Where the Studio offers the button (default ["automation"]).', ...ui('Show the button', 'places') }, types: { ...types, description: 'Document buttons only on these types.' }, input: inputSchema }, [], 'manual',
      { type: 'manual', on: ['document'], types: ['post'], input: { type: 'object', properties: { note: { type: 'string' } } } }),
    scopeSchema: scope('manual', { input: { ...any('The input the user gave.'), title: 'Input' }, documentId: { type: ['string', 'null'], description: 'The (first) document.', title: 'Document id' }, document: documentScope('The (first) document', 'Document'), documentIds: strs('The documents.', { title: 'Document ids' }), documents: { type: 'array', description: 'The documents.', title: 'Documents' }, dataset: str('Dataset.', { title: 'Dataset' }), actor }),
  },
  {
    type: 'incoming', title: 'Another app calls a webhook', category: 'other', summary: 'Zapier, Make, n8n, a shop or an ERP sends data to this automation\'s address.',
    description: 'Fires on POST /p/<project>/v1/automations/<id>/hooks/<key> (n8n, Zapier, Make, an ERP). The server creates the secret key when the automation is enabled (the Studio shows the hook URL with the key once); the JSON body (at most 64 KB) is $trigger.input. ' +
      'Wrong keys, unknown or disabled automations all get the same 404. A lost or leaked key: **New key** in the trigger dialog, `POST …/automations/<id>/hook-key` or `rotate_automation_hook_key` gives the URL a new key, and the old URL stops working. ' +
      'signature also requires the sender\'s HMAC-SHA256 signature (Shopify, GitHub, Stripe, Standard Webhooks, Separe or your own header) with a signing secret: enabling creates one when none is set (shown once), and `POST …/automations/<id>/hook-secret` (or `rotate_automation_hook_key { signingSecret: true }`) sets the sender\'s or a new one. ' +
      'Missing, wrong or expired signatures get 401 hook_signature_missing, hook_signature_invalid or hook_signature_expired; a repeated signature never starts a second run (200 { duplicate: true }).',
    schema: base({ input: inputSchema, signature: obj({
      scheme: str('Whose header convention: separe, stripe, standard (Standard Webhooks), github, shopify or hmac (your own header).', { enum: ['separe', 'stripe', 'standard', 'github', 'shopify', 'hmac'], 'x-literal': true, ...ui('Sender', 'select'), 'x-labels': { separe: 'Separe', stripe: 'Stripe', standard: 'Standard Webhooks', github: 'GitHub', shopify: 'Shopify', hmac: 'Your own header' } }),
      header: str('hmac: the header with the signature, e.g. X-Signature.', { pattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,99}$', 'x-literal': true, ...ui('Signature header', 'text') }),
      encoding: str('hmac: hex (default) or base64.', { enum: ['hex', 'base64'], 'x-literal': true, ...ui('Encoding', 'select') }),
      prefix: str('hmac: text before the digest, e.g. "sha256=".', { maxLength: 40, 'x-literal': true, ...ui('Prefix', 'text') }),
      timestampHeader: str('hmac: a header with the Unix time; the signed text is then <time>.<body> and old requests are refused.', { pattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,99}$', 'x-literal': true, ...ui('Time header', 'text') }),
      toleranceSeconds: int('How far the time may be from the server time (default 300).', { minimum: 30, maximum: 3600, 'x-literal': true, ...ui('Tolerance (seconds)', 'number') }),
    }, ['scheme'], { ...ui('Require a signature', 'signature', adv), description: 'Require the sender\'s HMAC-SHA256 signature of the raw body with the automation\'s signing secret. Wrong, missing or old signatures get 401.' }) }, [], 'incoming',
      { type: 'incoming', signature: { scheme: 'shopify' }, input: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } } }),
    scopeSchema: scope('incoming', { input: { ...any('The request body (JSON).'), title: 'Data received' }, body: { ...any('Same as input.'), title: 'Body' }, dataset: str('Dataset.', { title: 'Dataset' }) }, ['input']),
  },
  {
    type: 'mcp', title: 'An AI agent asks', category: 'other', summary: 'An AI agent connected over MCP runs it as a tool, with the input you describe.',
    description: 'Exposes the automation to agents: run_automation with { id, input }; input is validated against the input schema. description tells agents when to use it.',
    schema: base({ description: str('What the automation does, for agents.', { maxLength: 1000, ...ui('Tell agents when to use it', 'textarea') }), input: inputSchema }, [], 'mcp', { type: 'mcp', description: 'Send the weekly digest now', input: { type: 'object', properties: {} } }),
    scopeSchema: scope('mcp', { input: { ...any('The input the agent passed.'), title: 'Input' }, documentId: { type: ['string', 'null'], title: 'Document id' }, document: documentScope('The document, when documentId was passed', 'Document'), documentIds: strs('The documents.', { title: 'Document ids' }), documents: { type: 'array', title: 'Documents' }, dataset: str('Dataset.', { title: 'Dataset' }), actor }),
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
