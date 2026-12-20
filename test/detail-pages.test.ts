// 2026-11-16: the pure helpers of the Studio's detail pages that replaced side sheets (admin/src/lib/detail-pages.ts):
// list ↔ detail addresses, an activity event's before/after values, an email's delivery timeline and a conversation's
// totals. The pages themselves are covered by the e2e specs (activity, email,
// instance-email, requests, ai-governance, ai-assistant).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  aiActivityKindOf, aiActivityList, aiActivityRedirect, changeText, conversationStats, detailHref, emailTimeline, changedFields, eventChanges, eventSentence, fieldLabel, issueFieldLabel, issueText, isActivityTab, searchWithout, sentenceText,
  type LabelSchema, type SentenceInput,
} from '../admin/src/lib/detail-pages.ts'

test('searchWithout keeps the list\'s filters and drops only the named keys', () => {
  assert.equal(searchWithout('?status=failed&q=hello&page=2'), '?status=failed&q=hello&page=2')
  assert.equal(searchWithout('?status=failed&call=x', ['call']), '?status=failed')
  assert.equal(searchWithout('?call=x', ['call']), '')
  assert.equal(searchWithout(''), '')
})

test('detailHref puts the id under the list and keeps the search', () => {
  assert.equal(detailHref('/instance/email', 'msg_1', '?status=failed'), '/instance/email/msg_1?status=failed')
  assert.equal(detailHref('/p/a/production/settings/ai/log/', 'aic 1', ''), '/p/a/production/settings/ai/log/aic%201')
})

test('isActivityTab tells the tabs from event ids', () => {
  for (const t of ['events', 'archive', 'settings']) assert.equal(isActivityTab(t), true)
  assert.equal(isActivityTab('aud_01JZX'), false)
  assert.equal(isActivityTab(undefined), false)
})

test('eventChanges reads from/to, before/after and per-field pairs; nothing for plain details', () => {
  assert.deepEqual(eventChanges({ from: 'old@example.com', to: 'new@example.com' }), [{ field: '', before: 'old@example.com', after: 'new@example.com' }])
  assert.deepEqual(eventChanges({ changes: { retentionDays: { before: 90, after: 30 }, note: 'x' } }), [{ field: 'retentionDays', before: 90, after: 30 }])
  assert.deepEqual(eventChanges({ previous: 'a', next: 'b', fields: { title: { old: 'A', new: 'B' } } }), [{ field: '', before: 'a', after: 'b' }, { field: 'title', before: 'A', after: 'B' }])
  // A schema save's "changes" is a count, a document event has none: no pairs.
  assert.deepEqual(eventChanges({ version: 7, changes: 3, breaking: false }), [])
  assert.deepEqual(eventChanges(null), [])
  assert.equal(changeText(null), '')
  assert.equal(changeText(false), 'false')
  assert.equal(changeText({ a: 1 }), '{"a":1}')
})

const msg = (o: Record<string, unknown> = {}) => ({ id: 'm1', createdAt: '2026-11-16T10:00:00Z', sentAt: '2026-11-16T10:00:02Z', status: 'sent', error: null, attempts: 1, nextAttemptAt: null, provider: 'smtp', ...o }) as Parameters<typeof emailTimeline>[0]

test('emailTimeline: logged, sent, then the provider\'s events oldest first', () => {
  const t = emailTimeline(msg({ status: 'delivered' }), [
    { id: 'e2', type: 'opened', provider: 'resend', recipient: 'a@x.test', detail: null, occurredAt: '2026-11-16T10:05:00Z' },
    { id: 'e1', type: 'delivered', provider: 'resend', recipient: 'a@x.test', detail: '250 OK', occurredAt: '2026-11-16T10:00:05Z' },
  ])
  assert.deepEqual(t.map((e) => e.label), ['Logged', 'Handed to the transport', 'Delivered', 'Opened'])
  assert.equal(t[2].tone, 'ok')
  assert.equal(t[2].detail, 'a@x.test · 250 OK')
})

test('emailTimeline: a failure, a bounce, a capture and a queued retry', () => {
  const failed = emailTimeline(msg({ status: 'failed', sentAt: null, error: { code: 'smtp_error', message: '550 no such user' } }), [])
  assert.deepEqual(failed.map((e) => [e.kind, e.tone]), [['created', 'muted'], ['failed', 'bad']])
  assert.equal(failed[1].detail, '550 no such user')
  const bounced = emailTimeline(msg({ status: 'bounced' }), [{ id: 'b', type: 'bounced', provider: 'postmark', recipient: null, detail: null, occurredAt: '2026-11-16T11:00:00Z' }])
  assert.equal(bounced.at(-1)!.tone, 'bad')
  assert.equal(emailTimeline(msg({ status: 'captured' }), [])[1].label, 'Kept in the dev inbox')
  const queued = emailTimeline(msg({ status: 'queued', sentAt: null, attempts: 2, nextAttemptAt: '2026-11-16T10:10:00Z', error: { code: 'timeout', message: 'timed out' } }), [])
  assert.deepEqual(queued.map((e) => e.kind), ['created', 'retry'])
})

test('conversationStats counts turns, tool steps, proposals by status, models and errors', () => {
  const s = conversationStats([
    { role: 'user', steps: [], proposals: [], model: null, error: null, createdAt: '2026-11-16T10:00:00Z' },
    { role: 'assistant', steps: [{ status: 'ok' }, { status: 'error' }], proposals: [{ status: 'applied' }, { status: 'pending' }] as never, model: 'm-1', error: null, createdAt: '2026-11-16T10:00:05Z' },
    { role: 'user', steps: [], proposals: [], model: null, error: null, createdAt: '2026-11-16T10:01:00Z' },
    { role: 'assistant', steps: [], proposals: [{ status: 'applied' }] as never, model: 'm-2', error: { code: 'x', message: 'y' }, createdAt: '2026-11-16T10:01:09Z' },
  ])
  assert.equal(s.turns, 2)
  assert.equal(s.steps, 2)
  assert.equal(s.failedSteps, 1)
  assert.deepEqual(s.proposals, { applied: 2, pending: 1 })
  assert.deepEqual(s.models, ['m-1', 'm-2'])
  assert.equal(s.errors, 1)
  assert.equal(s.firstAt, '2026-11-16T10:00:00Z')
  assert.equal(s.lastAt, '2026-11-16T10:01:09Z')
  assert.deepEqual(conversationStats([]).proposals, {})
})

// 2026-11-16 (owner): the activity event page's one-sentence header and the readable names of its changed fields.
const sentence = (o: Partial<SentenceInput> & { summary: string }) => eventSentence({ actor: 'Demo agent', targetLabel: null, docType: null, tool: null, via: 'mcp', ...o })

test('eventSentence: actor, verb, the linked target (no quotes) and the channel; type and tool left to the chips', () => {
  const parts = sentence({ summary: 'Created “An alt text checklist for editors” (post) with create_document', targetLabel: 'An alt text checklist for editors', docType: 'post', tool: 'create_document' })
  assert.deepEqual(parts, [
    { kind: 'actor', text: 'Demo agent' }, { kind: 'text', text: ' ' }, { kind: 'text', text: 'created ' },
    { kind: 'target', text: 'An alt text checklist for editors' }, { kind: 'text', text: ' ' }, { kind: 'channel', text: 'via MCP' },
  ])
  assert.equal(sentenceText(parts), 'Demo agent created An alt text checklist for editors via MCP')
  assert.equal(sentenceText(sentence({ summary: 'Discarded the draft of “Hello” (post)', targetLabel: 'Hello', docType: 'post', actor: 'Jan', via: 'studio' })), 'Jan discarded the draft of Hello in the Studio')
  assert.equal(sentenceText(sentence({ summary: 'Changed 12 documents with patch_documents', tool: 'patch_documents' })), 'Demo agent changed 12 documents via MCP')
  assert.equal(sentenceText(sentence({ summary: 'Signed in', actor: 'Jan', via: 'studio' })), 'Jan signed in to the Studio')
  // 0.121 (H): an agent for its person; the MCP failure sentences start with a verb.
  assert.equal(sentenceText(sentence({ summary: 'Tried to call PATCH /v1/projects/p/i18n', actor: 'Claude Code', behalf: 'Jan Horecny' })), 'Claude Code for Jan Horecny tried to call PATCH /v1/projects/p/i18n via MCP')
  assert.deepEqual(sentence({ summary: 'Called GET /x', actor: 'Claude Code', behalf: 'Jan' }).slice(0, 3), [{ kind: 'actor', text: 'Claude Code' }, { kind: 'text', text: ' for ' }, { kind: 'person', text: 'Jan' }])
  assert.equal(sentenceText(sentence({ summary: 'Deleted 3 activity events past the retention period (archive off)', actor: 'System', via: 'system' })), 'System deleted 3 activity events past the retention period (archive off)')
})

test('eventSentence: a sentence that does not start with a verb names the actor after it, or not at all', () => {
  assert.equal(sentenceText(sentence({ summary: 'Project archived: Acme', actor: 'Jan', via: 'studio' })), 'Project archived: Acme, by Jan in the Studio')
  assert.equal(sentenceText(sentence({ summary: 'Failed sign-in for a@b.c', actor: 'Anonymous', via: 'api' })), 'Failed sign-in for a@b.c, by Anonymous via the API')
  assert.equal(sentenceText(sentence({ summary: 'Automation “Publish on approve” changed 2 documents', actor: 'Publish on approve', via: 'automation' })), 'Automation “Publish on approve” changed 2 documents via an automation')
  // A target the sentence does not quote (an id) stays plain text; a long label matches its truncated quote.
  assert.ok(!sentence({ summary: 'Edited post-1', targetLabel: 'Other' }).some((p) => p.kind === 'target'))
  const long = 'x'.repeat(130)
  assert.deepEqual(sentence({ summary: `Published “${long.slice(0, 120)}…”`, targetLabel: long }).find((p) => p.kind === 'target'), { kind: 'target', text: `${long.slice(0, 120)}…` })
})

test('fieldLabel: schema titles along the path, readable system fields, the name where the schema is silent', () => {
  const schema: LabelSchema = { types: [
    { name: 'post', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'publishedAt', type: 'datetime', title: 'Published at' }, { name: 'author', type: 'reference' },
      { name: 'seo', type: 'seoMeta', title: 'SEO' }, { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block', fields: [{ name: 'text', type: 'string', title: 'Text' }] }, { type: 'callout' }] }] },
    { name: 'seoMeta', fields: [{ name: 'description', type: 'text', title: 'Meta description' }] },
    { name: 'callout', fields: [{ name: 'tone', type: 'string', title: 'Tone' }] },
  ] }
  assert.equal(fieldLabel('title', 'post', schema), 'Title')
  assert.equal(fieldLabel('publishedAt', 'post', schema), 'Published at')
  assert.equal(fieldLabel('author', 'post', schema), 'Author')
  assert.equal(fieldLabel('seo.description', 'post', schema), 'SEO › Meta description')
  assert.equal(fieldLabel('body[3].text', 'post', schema), 'Body › Text')
  assert.equal(fieldLabel('body[_key=="a1"].tone', 'post', schema), 'Body › Tone')
  assert.equal(fieldLabel('_lang', 'post', schema), 'Language')
  assert.equal(fieldLabel('_sites', 'post', schema), 'Sites')
  assert.equal(fieldLabel('_someNewThing', 'post', schema), 'Some new thing')
  assert.equal(fieldLabel('removedField.inner', 'post', schema), 'Removed field › Inner')
  assert.equal(fieldLabel('seoURL', null), 'Seo URL')
  assert.equal(fieldLabel('excerpt', null), 'Excerpt')
  assert.equal(fieldLabel('', 'post', schema), '')
  // TES-472: validation issues read with the field's title, the language of a localized value and "Document".
  assert.equal(issueFieldLabel('title.sk', 'post', schema, ['en', 'sk']), 'Title (SK)')
  assert.equal(issueFieldLabel('seo.description', 'post', schema, ['en', 'sk']), 'SEO › Meta description')
  // TES-884: a required field in plain words with its title; a rule's own message and other issues stay as they are.
  assert.equal(issueText({ code: 'required', message: 'Required' }, 'Byline'), 'Byline is required')
  assert.equal(issueText({ code: 'required', message: 'Every post needs an author' }, 'Byline'), 'Every post needs an author')
  assert.equal(issueText({ code: 'max', message: 'At most 60 characters' }, 'Title'), 'At most 60 characters')
  assert.equal(issueFieldLabel('body[_key=="a1"].tone', 'post', schema, ['en']), 'Body › Tone')
  assert.equal(issueFieldLabel('', 'post', schema, ['en']), 'Document')
})

test('changedFields: one row per field, the paths of one array field together', () => {
  const rows = changedFields(['title', 'body[_key=="a"]', 'body[_key=="b"]', 'body[2].text', '_lang', 'title'], (p) => fieldLabel(p, null))
  assert.deepEqual(rows, [
    { label: 'Title', path: 'title', paths: ['title', 'title'] },
    { label: 'Body', path: 'body[]', paths: ['body[_key=="a"]', 'body[_key=="b"]'] },
    { label: 'Body › Text', path: 'body[].text', paths: ['body[2].text'] },
    { label: 'Language', path: '_lang', paths: ['_lang'] },
  ])
})

test('AI › Calls: a detail page picks its kind by id prefix; the back link keeps the filters and names the list', () => {
  assert.deepEqual(['run_1', 'aic_2', 'conv_3', 'aud_4', 'prompt'].map(aiActivityKindOf), ['runs', 'calls', 'conversations', null, null])
  assert.equal(aiActivityList('/p/x/production/settings/ai/calls', '?range=7d&show=runs', 'calls'), '/p/x/production/settings/ai/calls?range=7d&show=calls')
  assert.equal(aiActivityList('/instance/ai/calls/', '', 'conversations'), '/instance/ai/calls?show=conversations')
})

test('the former AI › Activity addresses: a detail to Calls, a list to Calls, the report to Usage; days become a preset', () => {
  const ai = '/p/x/production/settings/ai'
  assert.equal(aiActivityRedirect(ai, 'run_1', ''), `${ai}/calls/run_1`)
  assert.equal(aiActivityRedirect('/instance/ai', 'aic_2', '?show=calls&project=p1'), '/instance/ai/calls/aic_2?show=calls&project=p1')
  assert.equal(aiActivityRedirect(ai, '', '?show=conversations&days=7'), `${ai}/calls?show=conversations&range=7d`)
  assert.equal(aiActivityRedirect(ai, '', '?conversation=conv_1&days=90'), `${ai}/calls?conversation=conv_1&range=90d`)
  assert.equal(aiActivityRedirect('/instance/ai/', '', ''), '/instance/ai/usage')
  assert.equal(aiActivityRedirect(ai, '', '?days=30'), `${ai}/usage`, 'thirty days is the default')
  assert.equal(aiActivityRedirect(ai, '', '?days=14'), `${ai}/usage`, 'a length without a preset falls back to the default')
  assert.equal(aiActivityRedirect(ai, '', '?days=7&from=2026-11-01'), `${ai}/usage?from=2026-11-01`)
})
