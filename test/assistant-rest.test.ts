// TES-815: the rest of the assistant, server side, with a scripted model (no network):
//  - a conversation gets a better title after its third turn, once, never after the person renamed it (AI log purpose "title");
//  - PDFs reach a model that does not read PDF files as their text (src/media/pdf-text.ts); one without text is refused
//    at upload, before anything is sent; the status says how PDFs reach the model;
//  - ask_assistant (MCP): a person's own connection asks the assistant (one JSON answer), with media assets as
//    attachments and a run as context; a project token, someone else's conversation and a private file are refused.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import type { ChatEvent, ChatRequest, LlmProvider } from '../src/ai/provider.ts'
import { attachmentSupport } from '../src/ai/provider.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { listAiCalls } from '../src/ai/log.ts'
import { pdfText, parseCMap } from '../src/media/pdf-text.ts'
import { cleanTitle, RETITLE_AFTER_TURNS, TITLE_SYSTEM } from '../src/ai/assistant/service.ts'

type Step = (req: ChatRequest) => string
class FakeChat implements LlmProvider {
  name = 'fake'
  model = 'fake-chat-1'
  canSeeImages: boolean | null = null
  canReadPdf = false
  requests: ChatRequest[] = []
  script: Step[] = []
  async complete(): Promise<never> { throw new Error('not used') }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.requests.push(JSON.parse(JSON.stringify({ ...req, signal: undefined })))
    const text = (this.script.shift() ?? (() => 'Done.'))(req)
    yield { type: 'text', text }
    yield { type: 'done', result: { stopReason: 'end', model: this.model, provider: this.name, message: { role: 'assistant', content: text }, usage: { inputTokens: 100, outputTokens: 20 }, raw: { stopReason: 'stub', usage: {} } } }
  }
}

const h = await securityHarness()
const { app, call, pid } = h
const fake = new FakeChat()
agents(app).setProvider(fake)
after(() => h.cleanup())

type Who = { cookie?: string; csrf?: string; token?: string }
const A = `/p/${pid}/v1/ai/assistant`
const recordedAiCalls = () => listAiCalls(app, { projectId: pid, feature: 'assistant' }, { page: 1, pageSize: 500 }).calls.reverse()
const sse = (text: string) => text.split('\n\n').filter((b) => b.trim()).map((b) => ({ event: /^event: (.*)$/m.exec(b)?.[1] ?? 'message', data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? 'null') }))
const ask = async (who: Who, body: Record<string, unknown>) => {
  const r = await call('POST', `${A}/production`, { body, ...who })
  assert.equal(r.status, 200, r.text)
  const events = sse(r.text)
  assert.deepEqual(events.filter((e) => e.event === 'error'), [], 'no error')
  return { events, id: events.find((e) => e.event === 'conversation')!.data.id as string }
}
let rpcId = 0
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: { project: pid, ...args } } } })
  const text = r.json.result?.content?.[0]?.text as string
  const data = text ? JSON.parse(text) : r.json
  return { ok: !r.json.result?.isError, data: r.json.result?.isError ? data.error ?? data : data }
}

/** A PDF of the given page contents, with a WinAnsi Helvetica font (`F1`) and, when `cmap`, a Type0 font (`F2`) whose ToUnicode map is compressed. */
function pdf(pages: string[], opts: { cmap?: string; encrypt?: boolean } = {}): Uint8Array {
  const objs: (string | Buffer)[] = []
  const add = (o: string | Buffer) => { objs.push(o); return objs.length }
  const stream = (data: Buffer, dict = '') => Buffer.concat([Buffer.from(`<< /Length ${data.length}${dict} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')])
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const fonts = [`/F1 ${f1} 0 R`]
  if (opts.cmap) {
    const cm = add(stream(deflateSync(Buffer.from(opts.cmap, 'latin1')), ' /Filter /FlateDecode'))
    fonts.push(`/F2 ${add(`<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /ToUnicode ${cm} 0 R /DescendantFonts [] >>`)} 0 R`)
  }
  const pagesId = objs.length + 1 + pages.length * 2
  const kids: number[] = []
  for (const content of pages) {
    const c = add(stream(deflateSync(Buffer.from(content, 'latin1')), ' /Filter /FlateDecode'))
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << ${fonts.join(' ')} >> >> /Contents ${c} 0 R >>`))
  }
  assert.equal(add(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`), pagesId)
  const root = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`)
  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
  const offsets: number[] = []
  let at = parts[0].length
  objs.forEach((o, i) => {
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), typeof o === 'string' ? Buffer.from(o, 'latin1') : o, Buffer.from('\nendobj\n', 'latin1')])
    offsets.push(at); parts.push(b); at += b.length
  })
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${root} 0 R${opts.encrypt ? ' /Encrypt 99 0 R' : ''} >>\nstartxref\n${at}\n%%EOF\n`, 'latin1'))
  return new Uint8Array(Buffer.concat(parts))
}
const textPdf = (words: string) => pdf([`BT /F1 12 Tf 72 720 Td (${words}) Tj ET`])
/** A PDF whose page draws no text (a scanned page). */
const scanPdf = () => pdf(['q 100 0 0 100 0 0 cm 0.5 g 0 0 1 1 re f Q'])

let editor: Awaited<ReturnType<typeof h.member>>, editor2: Awaited<ReturnType<typeof h.member>>
let editorPat = ''
before(async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'developer', 'editor', 'viewer'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
  const schema = { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }] }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  editor = await h.member('editor@rest.test', 'editor')
  editor2 = await h.member('editor2@rest.test', 'editor')
  const pat = await call('POST', '/v1/auth/agent-tokens', { cookie: editor.cookie, csrf: editor.csrf, body: { label: 'editor agent', permissions: ['content:read', 'content:write', 'assets:write', 'ai:use'] } })
  assert.equal(pat.status, 201, pat.text)
  editorPat = pat.json.secret
})

// ------------------------------------------------------------------------------------------------ 1. the title

test('pdfText: WinAnsi text, a compressed ToUnicode map (Type0, two-byte codes), several pages; null for encrypted and textless PDFs', () => {
  const t = pdfText(pdf(['BT /F1 12 Tf 72 720 Td (Price list \\(2026\\)) Tj 0 -14 Td [(Tea) -250 (4) ] TJ ET', 'BT /F1 12 Tf 72 720 Td (Second page) Tj ET']))!
  assert.equal(t.pages, 2)
  assert.match(t.text, /Price list \(2026\)/)
  assert.match(t.text, /Tea ?4/)
  assert.match(t.text, /Second page/)
  assert.equal(t.truncated, false)
  const cmap = '/CIDInit /ProcSet findresource begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n2 beginbfchar\n<0001> <010D>\n<0002> <0061>\nendbfchar\n1 beginbfrange\n<0010> <0012> <0078>\nendbfrange\nendcmap'
  assert.equal(parseCMap(cmap)!.map.get(1), 'č')
  const u = pdfText(pdf(['BT /F2 12 Tf 72 720 Td <00010002001000110012> Tj /F1 12 Tf ( and plain words here) Tj ET'], { cmap }))
  assert.ok(u, 'a Type0 font with a ToUnicode map is read')
  assert.match(u!.text, /čaxyz/)
  assert.equal(pdfText(textPdf('A secret letter with enough words to cut'), { maxChars: 25 })!.truncated, true)
  assert.equal(pdfText(pdf(['BT /F1 12 Tf (Locked document with words) Tj ET'], { encrypt: true })), null)
  assert.equal(pdfText(scanPdf()), null)
  assert.equal(pdfText(new TextEncoder().encode('not a pdf at all')), null)
})

test('cleanTitle: one short line without quotes, Markdown or a final period', () => {
  assert.equal(cleanTitle('Title: "Spring campaign plan."\nmore'), 'Spring campaign plan')
  assert.equal(cleanTitle('**Tea prices**'), 'Tea prices')
  assert.equal(cleanTitle('   '), null)
  assert.ok(cleanTitle('x'.repeat(300))!.length <= 80)
})

test('a conversation is retitled once after its third turn, by the same model, logged with purpose "title"', async () => {
  const first = await ask(editor, { message: 'help me with the spring newsletter please' })
  const id = first.id
  assert.equal(RETITLE_AFTER_TURNS, 3)
  await ask(editor, { message: 'add the tea offer', conversationId: id })
  const n = fake.requests.length
  fake.script.push(() => 'Here is the third answer.', () => 'Title: "Spring newsletter with tea offer."')
  const third = await ask(editor, { message: 'and a closing line', conversationId: id })
  assert.equal(fake.requests.length - n, 2, 'the turn and one title call')
  const titleReq = fake.requests.at(-1)!
  assert.equal(titleReq.system?.[0]?.text, TITLE_SYSTEM)
  assert.ok(!titleReq.tools?.length, 'the title call has no tools')
  assert.match(titleReq.messages[0].content as string, /separe_data[\s\S]*spring newsletter[\s\S]*Here is the third answer/)
  const ev = third.events.find((e) => e.event === 'title')
  assert.deepEqual(ev?.data, { id, title: 'Spring newsletter with tea offer' })
  const conv = (await call('GET', `${A}/conversations/${id}`, editor)).json.conversation
  assert.equal(conv.title, 'Spring newsletter with tea offer')
  const logged = recordedAiCalls().filter((c) => c.conversationId === id)
  assert.equal((logged.at(-1)!.details as any).purpose, 'title')
  // Once: the fourth turn makes no title call.
  const m = fake.requests.length
  await ask(editor, { message: 'thanks', conversationId: id })
  assert.equal(fake.requests.length - m, 1)
  // Over MCP the person's own connection sees the new title.
  const listed = await tool(editorPat, 'list_ai_runs', { kind: 'conversation', mine: true, q: 'tea offer' })
  assert.ok(listed.data.conversations.some((c: any) => c.id === id && c.title === 'Spring newsletter with tea offer'), JSON.stringify(listed.data))
})

test('a title the person set is kept; a failed title call keeps the first title and is not retried', async () => {
  const renamed = (await ask(editor, { message: 'one' })).id
  assert.equal((await call('PATCH', `${A}/conversations/${renamed}`, { body: { title: 'My own name' }, ...editor })).status, 200)
  await ask(editor, { message: 'two', conversationId: renamed })
  const n = fake.requests.length
  await ask(editor, { message: 'three', conversationId: renamed })
  assert.equal(fake.requests.length - n, 1, 'no title call')
  assert.equal((await call('GET', `${A}/conversations/${renamed}`, editor)).json.conversation.title, 'My own name')

  const failing = (await ask(editor, { message: 'first words here' })).id
  await ask(editor, { message: 'two', conversationId: failing })
  fake.script.push(() => 'Answer.', () => '   ')
  const r = await ask(editor, { message: 'three', conversationId: failing })
  assert.ok(!r.events.some((e) => e.event === 'title'))
  assert.equal((await call('GET', `${A}/conversations/${failing}`, editor)).json.conversation.title, 'first words here')
  const m = fake.requests.length
  await ask(editor, { message: 'four', conversationId: failing })
  assert.equal(fake.requests.length - m, 1, 'not retried')
})

// ------------------------------------------------------------------------------------------------ 3. PDFs as text

test('a PDF for a model that does not read PDF files goes in as its text; a PDF without text is refused at upload', async () => {
  assert.deepEqual(attachmentSupport({ canSeeImages: null, canReadPdf: true }), { images: true, pdf: 'native' })
  assert.deepEqual(attachmentSupport({ canSeeImages: false, canReadPdf: true }), { images: false, pdf: 'text' })
  assert.deepEqual(attachmentSupport({ canSeeImages: null, canReadPdf: false }), { images: true, pdf: 'text' })
  const st = (await call('GET', `${A}/status`, editor)).json.attachments
  assert.deepEqual([st.pdf, st.pdfAs], [true, 'text'])
  const up = (bytes: Uint8Array, name: string) => call('POST', `${A}/production/attachments?filename=${name}`, { raw: bytes as BodyInit, headers: { 'content-type': 'application/octet-stream' }, ...editor })
  const scan = await up(scanPdf(), 'scan.pdf')
  assert.equal(scan.status, 422)
  assert.equal(scan.json.error.code, 'llm_pdf_unavailable')
  assert.match(scan.json.error.hint, /Paste the text/)
  const ok = await up(textPdf('Opening hours Monday to Friday'), 'hours.pdf')
  assert.equal(ok.status, 201, ok.text)
  assert.equal(ok.json.attachment.readAs, 'text')
  const n = fake.requests.length
  const r = await ask(editor, { message: 'When are we open?', attachments: [ok.json.attachment.id] })
  const sent = fake.requests[n].messages.at(-1) as { content: string; attachments?: unknown[] }
  assert.match(sent.content, /attached the PDF "hours\.pdf" \(1 page\)[\s\S]*<separe_data source="attachment:hours\.pdf">[\s\S]*Opening hours Monday to Friday/)
  assert.equal(sent.attachments, undefined, 'no file part')
  // A later turn reads the text again (kept in the history like a text file), not a note.
  const m = fake.requests.length
  await ask(editor, { message: 'And on Saturday?', conversationId: r.id })
  assert.match(JSON.stringify(fake.requests[m].messages), /Opening hours Monday to Friday/)
  // A model that reads PDF files gets the file itself.
  fake.canReadPdf = true
  const native = await up(textPdf('Native file words'), 'native.pdf')
  assert.equal(native.json.attachment.readAs, undefined)
  const k = fake.requests.length
  await ask(editor, { message: 'Read it', attachments: [native.json.attachment.id] })
  assert.deepEqual((fake.requests[k].messages.at(-1) as any).attachments.map((x: any) => x.mediaType), ['application/pdf'])
  fake.canReadPdf = false
})

// ------------------------------------------------------------------------------------------------ 4. ask_assistant (MCP)

test('ask_assistant: a person\'s own connection asks, continues and attaches media assets; the conversation is theirs in the Studio', async () => {
  fake.script.push(() => 'Hello from the assistant.')
  const r = await tool(editorPat, 'ask_assistant', { message: 'What is in the project?' })
  assert.ok(r.ok, JSON.stringify(r.data))
  assert.equal(r.data.answer, 'Hello from the assistant.')
  assert.equal(r.data.error, null)
  assert.match(r.data.conversationId, /^conv_/)
  assert.equal(r.data.created, true)
  assert.ok(r.data.usage.inputTokens > 0)
  // The conversation is the person's: the Studio lists it.
  const mine = (await call('GET', `${A}/conversations`, editor)).json.conversations.map((c: any) => c.id)
  assert.ok(mine.includes(r.data.conversationId))
  // Continue it with a PDF from the media library (read as text for this model).
  const asset = await call('POST', `/p/${pid}/v1/assets/files/production?filename=menu.pdf`, { raw: textPdf('Green tea costs four euros a cup') as never, headers: { 'content-type': 'application/pdf' } })
  assert.equal(asset.status, 201, asset.text)
  const n = fake.requests.length
  const r2 = await tool(editorPat, 'ask_assistant', { message: 'What does tea cost?', conversationId: r.data.conversationId, attachments: [asset.json.document._id] })
  assert.ok(r2.ok, JSON.stringify(r2.data))
  assert.equal(r2.data.created, false)
  assert.match(fake.requests[n].messages.at(-1)!.content as string, /Green tea costs four euros a cup/)
  assert.equal(r2.data.tainted, true, 'an attachment is untrusted input')
  // Someone else's conversation does not exist for this connection.
  const other = (await ask(editor2, { message: 'Mine only' })).id
  const theirs = await tool(editorPat, 'ask_assistant', { message: 'Hi', conversationId: other })
  assert.equal(theirs.ok, false)
  assert.equal(theirs.data.code, 'not_found')
  // A refused turn leaves no waiting uploads: four refusals with four files each stay under the ten waiting.
  for (let i = 0; i < 4; i++) {
    const again = await tool(editorPat, 'ask_assistant', { message: 'Hi', conversationId: other, attachments: [asset.json.document._id, asset.json.document._id, asset.json.document._id, asset.json.document._id] })
    assert.equal(again.data.code, 'not_found')
  }
})

test('ask_assistant refusals: a project token (403 with a hint), unknown and private assets, a PDF without text, more than four files', async () => {
  const token = await h.token(['content:read', 'ai:use'])
  const denied = await tool(token, 'ask_assistant', { message: 'Hi' })
  assert.equal(denied.ok, false)
  assert.equal(denied.data.code, 'forbidden')
  assert.match(denied.data.hint, /personal agent token|OAuth/)
  const direct = await call('POST', `${A}/production?format=json`, { body: { message: 'Hi' }, token })
  assert.equal(direct.status, 403)
  const missing = await tool(editorPat, 'ask_assistant', { message: 'Hi', attachments: ['file-nope'] })
  assert.equal(missing.data.code, 'not_found')
  const priv = await call('POST', `/p/${pid}/v1/assets/files/production?filename=private.pdf&private=true`, { raw: textPdf('Private words in a file') as never, headers: { 'content-type': 'application/pdf' } })
  assert.equal(priv.status, 201, priv.text)
  const p = await tool(editorPat, 'ask_assistant', { message: 'Hi', attachments: [priv.json.document._id] })
  assert.equal(p.ok, false)
  assert.equal(p.data.code, 'ai_private_media')
  const scan = await call('POST', `/p/${pid}/v1/assets/files/production?filename=scan.pdf`, { raw: scanPdf() as never, headers: { 'content-type': 'application/pdf' } })
  const s = await tool(editorPat, 'ask_assistant', { message: 'Hi', attachments: [scan.json.document._id] })
  assert.equal(s.data.code, 'llm_pdf_unavailable')
  const five = await tool(editorPat, 'ask_assistant', { message: 'Hi', attachments: ['a', 'b', 'c', 'd', 'e'] })
  assert.equal(five.data.code, 'ai_attachment_limit')
  assert.equal((await call('POST', `${A}/production?format=xml`, { body: { message: 'Hi' }, ...editor })).status, 400)
})

test('ask_assistant with a run: the run is the context; a run the connection may not read is 404', async () => {
  // A run this connection started: its own assistant turn above (the run of a turn, by the token).
  const first = await tool(editorPat, 'ask_assistant', { message: 'Count the posts' })
  assert.ok(first.ok)
  const n = fake.requests.length
  const r = await tool(editorPat, 'ask_assistant', { message: 'What went wrong in that run?', run: { kind: 'agent', id: first.data.runId } })
  assert.ok(r.ok, JSON.stringify(r.data))
  assert.match(JSON.stringify(fake.requests[n]), /Count the posts/)
  // The Studio run of another person is not this connection's.
  const theirs = await ask(editor2, { message: 'Private run' })
  const runId = theirs.events.find((e) => e.event === 'done')!.data.runId
  const no = await tool(editorPat, 'ask_assistant', { message: 'Explain', run: { kind: 'agent', id: runId } })
  assert.equal(no.ok, false)
  assert.equal(no.data.code, 'not_found')
  const bad = await tool(editorPat, 'ask_assistant', { message: 'Explain', run: { kind: 'nope', id: 'x' } })
  assert.equal(bad.ok, false)
})
