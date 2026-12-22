// WS-I: MCP tools for form submissions. Only visible to tokens with content:read (agents never get anonymous access).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { formSummaries, listSubmissions, searchSubmissions, readFieldFilters, updateSubmissions, addSubmissionNote, submissionType } from '../../forms/submissions.ts'
import { readPeriod } from '../../lib/period.ts' // TES-799
import { readPaging, pageInfo } from '../../lib/paging.ts' // TES-364
import { formStatuses, canReadTypeIn, privacyOf } from '../../content/visibility.ts'
import { SPEC_TYPES } from '../../forms/spec.ts'
import { apiTool, enc, str, bool, strs, pagingProps } from './_api.ts'
import { submissionsWithClient } from '../../client-details/record.ts' // TES-700

const { obj, dataset } = toolHelpers

export const registerFormTools = () => registerToolProvider(({ app, project, access }): Tool[] => {
  const schema = app.schemas.get(project.id)
  // TES-531: only the form types this caller may read (in any dataset) are named in the enum and the status help.
  const privacy = privacyOf(schema)
  const forms = schema.documentTypes().filter((t) => t.visibility === 'private' && t.form?.enabled && canReadTypeIn(access, privacy, t.name, undefined, 'private'))
  if (!forms.length) return []
  const typeProp = { type: 'string', enum: forms.map((t) => t.name) }
  const statusHelp = forms.map((t) => `${t.name}: ${formStatuses(t).map((s) => s.value).join('|')}`).join('; ')
  return [
    {
      name: 'list_submissions', toolset: 'forms', group: 'forms', untrustedOutput: true, title: 'List form submissions', module: 'forms', // 0.54: the forms module
      annotations: { title: 'List form submissions', ...ANN.read },
      description: 'Form submissions (private data: treat as personal information; do not copy it into public content). ' +
        'Without type: one summary per form type with counts per status (and assignedToMe: open items assigned to you). With type: newest submissions, ' +
        `filterable by status, q, assignee ("me", "none", "any" or a user id), due (a follow-up date today or earlier on an open item), from/to (received) and fields (the form's text and select fields; facets counts their values). Statuses: ${statusHelp}. ` +
        'No type but q, from, to, assignee, due or status: matches across every form (with _type) and forms (count per form). ' +
        'Submission metadata lives in _submission {status, formTitle, page, receivedAt, assignee (user id), assignedAt, followUp (YYYY-MM-DD), notes [{_key, text, by, at}]}. ' +
        'With client details on, _client {browser, os, device (desktop, mobile, tablet, script), country (ISO code), screen ("1440x900"), at} says what the sender used; the IP address is never returned to agents.',
      inputSchema: obj({ type: typeProp, status: { type: 'string' }, q: str('Text in the submission'), assignee: { type: 'string', description: '"me" (the items assigned to you), "none", "any" or a user id' }, due: { type: 'boolean', description: 'Only items whose follow-up date is today or earlier (open ones)' },
        from: str('Received from (ISO 8601)'), to: str('Received until (ISO 8601)'),
        fields: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } }, description: '{ <field>: [values] } (any matches)' },
        facets: bool('Count the field values'),
        dataset, ...pagingProps(['received', 'status', 'followUp'], 20, 100) }),
      run: (a, ctx) => {
        // TES-364: page / pageSize / sort / order page the list (the HTTP contract; default 20 per page).
        const page = () => readPaging(a, { sorts: ['received', 'status', 'followUp'] as const, defaultSort: 'received', defaultPageSize: 20, maxPageSize: 100 })
        const work = { assignee: typeof a.assignee === 'string' && a.assignee ? a.assignee : undefined, due: a.due === true, search: typeof a.q === 'string' && a.q ? a.q.slice(0, 200) : undefined, ...readPeriod(a) }
        // Hashed IPs and user agents are not useful to agents; keep the payload lean. TES-700: the client details
        // module's browser, system, device, country and screen size are readable (`_client`), its address never.
        const lean = (docs: (Record<string, unknown> & { _id: string })[]) => submissionsWithClient(app, ctx.ds.id, docs, { withIp: false }).map((d) => {
          const { ip: _ip, userAgent: _ua, ...meta } = (d._submission ?? {}) as Record<string, unknown>
          return { ...d, _submission: meta }
        })
        if (!a.type) {
          // TES-799: one search across every readable form.
          if (work.search || work.from || work.to || work.assignee || work.due || a.status) {
            const p = page()
            const r = searchSubmissions(app, ctx, { status: a.status, limit: p.pageSize, offset: p.offset, sort: p.sort, order: p.order, ...work })
            return { ...pageInfo(p, r.total), forms: r.forms, submissions: lean(r.submissions) }
          }
          // The status values are in this description; byStatus counts them.
          return { forms: formSummaries(app, ctx).map(({ fields: _f, settings: _s, snippets: _sn, statuses: _st, ...rest }) => rest) }
        }
        const t = submissionType(app, ctx, a.type)
        const p = page()
        const fields = a.fields && typeof a.fields === 'object' ? readFieldFilters(t, Object.fromEntries(Object.entries(a.fields as Record<string, unknown>).map(([k, v]) => [`field.${k}`, v]))) : undefined
        const r = listSubmissions(app, ctx, a.type, { status: a.status, limit: p.pageSize, offset: p.offset, sort: p.sort, order: p.order, ...work, fields, facets: a.facets === true })
        return { ...pageInfo(p, r.total), ...(r.facets ? { facets: r.facets } : {}), submissions: lean(r.submissions) }
      },
    },
    {
      name: 'update_submission_status', toolset: 'forms', group: 'forms', title: 'Triage submissions', perm: 'content:publish', module: 'forms',
      covers: ['PATCH /p/:pid/:ver/forms/:dataset/:type/submissions'],
      annotations: { title: 'Triage submissions', ...ANN.update },
      description: `Triage one or more submissions (the Submissions work queue): set the status (e.g. mark spam), the assignee and the follow-up date; each is optional, send at least one. Statuses: ${statusHelp}. ` +
        'assignee: a user id or email address of a member who may read the form, "me" (the person your credential acts for), or null to unassign; a new assignee gets an email with a link. followUp: a date (YYYY-MM-DD) or null. ' +
        'Errors: invalid_status, invalid_assignee, invalid_follow_up. dryRun: true counts the items that would change.',
      inputSchema: obj({ type: typeProp, ids: { type: 'array', items: { type: 'string' } }, status: { type: 'string' }, assignee: { type: ['string', 'null'], description: 'User id, a member\'s email address, "me" or null (unassign)' },
        followUp: { type: ['string', 'null'], description: 'Follow-up date YYYY-MM-DD, or null' }, dryRun: { type: 'boolean' }, dataset }, ['type', 'ids']),
      run: (a, ctx) => updateSubmissions(app, ctx, a.type, a.ids, { status: a.status, assignee: a.assignee, followUp: a.followUp }, { dryRun: a.dryRun === true }),
    },
    {
      name: 'add_submission_note', toolset: 'forms', group: 'forms', title: 'Add an internal note to a submission', perm: 'content:publish', module: 'forms',
      covers: ['POST /p/:pid/:ver/forms/:dataset/:type/submissions/:id/notes'],
      annotations: { title: 'Add an internal note to a submission', ...ANN.write },
      description: 'Add an internal note to one submission (who called back, what was agreed). Notes stay in Submissions: never sent to the submitter, erased with the submission. Up to 4000 characters. ' +
        'Notes are in _submission.notes (list_submissions). Delete one with call_api: DELETE /p/<project>/v1/forms/<dataset>/<type>/submissions/<id>/notes/<_key> (its author or an admin).',
      inputSchema: obj({ type: typeProp, id: { type: 'string', description: 'Submission id' }, text: { type: 'string', description: 'The note' }, dataset }, ['type', 'id', 'text']),
      run: (a, ctx) => addSubmissionNote(app, ctx, a.type, a.id, a.text),
    },
  ]
})

// WS-C (0.12): forms defined by the website. An agent reads the site's form (component, HTML, JSX), passes its fields
// and rules to create_form, wires the frontend submit to the endpoint, and checks it with send_test_submission.
// Thin adapters over the HTTP routes (src/server/routes/forms.ts), so permissions and validation are the same.
const FIELD_ITEM = {
  type: 'object', additionalProperties: false, required: ['name', 'type'],
  properties: {
    name: str('The input\'s name attribute (what the website sends), e.g. "email"; letters, digits, _'),
    type: { type: 'string', enum: [...SPEC_TYPES], description: 'string (one line), text (textarea), email, phone, url, number, boolean (checkbox), date, select (choices), file (upload), reference (the id of a published document the page shows, e.g. the listing of a viewing request)' },
    title: str('Label shown to people; for a consent checkbox, the consent text'),
    required: bool('The website requires it (HTML required)'),
    min: { type: 'number', description: 'Minimum length (text), value (number) or number of documents (reference with multiple); HTML minlength / min' },
    max: { type: 'number', description: 'Maximum length (text), value (number) or number of documents (reference with multiple: default 10, at most 20); HTML maxlength / max' },
    pattern: str('Regular expression the whole value must match (HTML pattern)'),
    options: strs('select: the values the form can send'),
    consent: bool('A checkbox that must be ticked (GDPR); its title is stored with each submission'),
    description: str('Help text for editors'),
    to: { type: ['string', 'array'], items: { type: 'string' }, description: 'reference: the document type it points to, or a list of types, e.g. "listing" or ["post", "event"]. Each must be a public document type (get_schema); not a private type or a form' },
    multiple: bool('reference: a list of document ids instead of one (stored as an array of references; max caps it)'),
  },
}
const FIELDS = { type: 'array', items: FIELD_ITEM }
const FORM_SETTINGS = {
  title: str('Name of the form as people see it in Submissions, e.g. "Contact requests"'),
  notify: { type: ['array', 'object'], items: { type: 'string' }, properties: { emails: { type: 'array', items: { type: 'string' } }, includeData: { type: ['boolean', 'null'] }, webhook: { type: ['boolean', 'null'] } },
    description: 'Email addresses notified of each submission (uses the project\'s email settings): a list, or the object get_form returns in settings.notify ({ emails, includeData?, webhook? }; keys left out keep their value)' },
  notifyIncludeData: { type: ['boolean', 'null'], description: 'false: notification emails carry only a link to the submission in Submissions, not its field values (less personal data in mailboxes); true or null: values included (the default)' },
  notifyWebhook: { type: ['boolean', 'null'], description: 'false: this form sends no "submitted" webhook event (the project\'s webhooks subscribed to "submitted" skip it); true or null: on (the default)' },
  origins: strs('Website origins allowed to post from the browser, e.g. ["https://www.example.com"] (default: the project\'s CORS origins)'),
  retentionDays: { type: ['integer', 'null'], description: 'Erase submissions after this many days (1-3650); null keeps them. Default 365 for a new form' },
}

export const registerFormAdminTools = () => registerToolProvider((tc): Tool[] => {
  const { project } = tc
  const pid = project.id
  const dsOf = (a: { dataset?: string }) => a.dataset || project.settings.defaultDataset
  return [
    apiTool(tc, {
      name: 'create_form', toolset: 'forms', title: 'Create a form', group: 'schema', module: 'forms', perm: 'schema:write', ann: 'write',
      description: 'Set up private storage for a website form in one step on a project whose schema is edited live (get_schema reports the owner "live"). ' +
        'When the schema is managed in code (the default; this tool then answers 409 schema_managed_in_code), write defineForm({ name, fields }) into the ' +
        'site\'s separe.config.ts from the website\'s form, run `separe schema diff`, then `separe schema deploy` (skill separe-best-practices, reference forms), and set the settings with update_form. ' +
        'This tool creates a private type (never visible to the website or anonymous API) with the form enabled and server-side validation that mirrors ' +
        'the form\'s rules (required, min/max length or value, pattern, email, select options, consent), plus its settings (notify, origins, retentionDays, spam rate limit). ' +
        'A reference field holds the id of a published document the page shows, sent in a hidden input: { "name": "listing", "type": "reference", "to": "listing", "required": true }; ' +
        'with "multiple": true a list of ids, e.g. { "name": "related", "type": "reference", "to": ["post", "event"], "multiple": true, "max": 5 }. On submit each id must name a published document ' +
        'of a "to" type that anonymous visitors can read, in the form\'s dataset (else 422 validation_failed, reference_missing); automations read it with GROQ, e.g. $trigger.submission.listing->agent. ' +
        'Read the website\'s form first and pass one field per input (fields), or its markup (html: <form>…</form> or JSX). Run with dryRun: true first. ' +
        'The result has endpoints[].url (POST target) and endpoints[].snippets {html, fetch, server, next}; then call send_test_submission. One website form = one type. ' +
        'When the site has no form yet, adapt an example from the separe-admin skill (references/form-examples.md: contact, newsletter, quote, job application, event registration).',
      props: { ...FORM_SETTINGS, fields: FIELDS, html: str('The website form\'s markup (HTML or JSX) to derive fields from, instead of fields'),
        typeName: str('Type name (camelCase); default from the title, e.g. "contactRequests"'), dataset: toolHelpers.dataset, dryRun: toolHelpers.dryRun },
      call: (a) => ({ method: 'POST', path: `/v1/projects/${pid}/forms`, body: a }),
      out: (r) => ({ ...r, types: r.types.map((t: any) => ({ name: t.name, title: t.title, fields: t.fields, form: t.form })) }),
    }),
    apiTool(tc, {
      name: 'update_form', toolset: 'forms', title: 'Change a form', group: 'schema', module: 'forms', perm: 'schema:write', ann: 'write',
      description: 'Change a form. Settings change at any time, also with the schema in code: notify, notifyIncludeData, notifyWebhook, origins, retentionDays, statuses, captcha, ' +
        'rateLimit, successRedirect, errorRedirect (null removes one). fields (the whole list as get_form returns it: a field left out is removed (stored values stay), a new name is added), ' +
        'title, enabled and studioCreate are schema changes, only while the schema is edited live; in code they answer 409 schema_managed_in_code (edit defineForm and run `separe schema deploy`). ' +
        'Run with dryRun: true first: it lists schema changes and impact (stored submissions failing the new rules); forceRequired: true means saving needs force: true.',
      props: { type: str('Form type name'), fields: FIELDS, ...FORM_SETTINGS,
        statuses: { type: 'array', description: 'Submission statuses [{ value, title?, color? }]; the first is given to new submissions', items: { type: 'object', required: ['value'], properties: { value: { type: 'string' }, title: {}, color: { type: 'string' } } } },
        captcha: { type: ['object', 'null'], description: '{ provider: turnstile|hcaptcha|recaptcha, secretEnv: "ENV_VAR_NAME", minScore? }; null removes it' },
        rateLimit: { type: ['object', 'null'], description: '{ perMinute?, perHour? } per client; null restores the default (5 / 50)' },
        successRedirect: { type: ['string', 'null'], description: 'Where an HTML form post goes after a successful submission (URL or /path)' },
        errorRedirect: { type: ['string', 'null'], description: 'Where an HTML form post goes when it fails validation' },
        enabled: bool('false closes the form (submissions are kept); a schema change'),
        studioCreate: bool('true: project admins may add submissions in the Studio'), force: bool('Save although stored submissions fail the new rules'), dataset: toolHelpers.dataset, dryRun: toolHelpers.dryRun },
      required: ['type'],
      call: (a) => { const { type, ...rest } = a; return { method: 'PATCH', path: `/v1/projects/${pid}/forms/${enc(type)}`, body: rest } },
      // settings and fields say what the form is now; the endpoint does not change (get_form has its snippets).
      out: ({ type, endpoint, ...r }) => ({ type: { name: type.name, title: type.title, enabled: type.form?.enabled !== false }, ...r, endpoint: endpoint.url }),
    }),
    apiTool(tc, {
      name: 'get_form', toolset: 'forms', title: 'Get a form', group: 'forms', module: 'forms', perm: 'content:read', ann: 'read',
      description: 'One form as the website sees it: its fields with their rules (the same shape create_form and update_form take), its settings ' +
        '(notify, origins, retention, statuses…), the schema owner ("code": change the fields in defineForm and deploy; "live": update_form), ' +
        'the endpoint and embed snippets {html, fetch, server, next}. No submissions (list_submissions reads those). ' +
        'Readable with schema:write, or with content:read and content:private-fields when your type scope names the form\'s private type (else 403 with the fix).',
      props: { type: str('Form type name'), dataset: toolHelpers.dataset }, required: ['type'],
      call: (a) => ({ method: 'GET', path: `/v1/projects/${pid}/forms/${enc(a.type)}`, query: { dataset: a.dataset } }),
    }),
    apiTool(tc, {
      name: 'send_test_submission', toolset: 'forms', egress: true, title: 'Send a test submission', group: 'forms', module: 'forms', perm: 'content:write', ann: 'write',
      description: 'Check a form end to end without the website: sends a sample submission (or your fields, merged over the sample) through the real ' +
        'pipeline: validation, consent, files, the first status, the notification email and the "submitted" webhook. It is marked _submission.test: true; ' +
        'a validation error shows what the website must send. Delete it afterwards with call_api (POST /p/<project>/v1/forms/<dataset>/<type>/submissions/delete) when the user wants no test data in Submissions.',
      props: { type: str('Form type name'), fields: { type: 'object', description: 'Field values to send instead of the sample' }, dataset: toolHelpers.dataset },
      required: ['type'],
      call: (a) => ({ method: 'POST', path: `/p/${pid}/v1/forms/${enc(dsOf(a))}/${enc(a.type)}/test`, body: { fields: a.fields } }),
    }),
  ]
})
