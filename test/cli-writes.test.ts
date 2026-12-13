// TES-705: document and media writes in the client CLI: `separe documents create|patch|publish|unpublish|delete` and
// `separe media upload`, locally (in-process, as the instance admin) and over HTTP with tokens of different permissions.
import '../src/cli/local-server.ts' // commands without --url run the server in-process (sdk/cli/local-backend.ts)
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { documentsCli } from '../sdk/cli/documents.ts'
import { parseAssignment, parseDocuments } from '../sdk/cli/documents-write.ts'
import { mediaCli } from '../sdk/cli/media.ts'
import { CLI_COMMANDS, clientCommands } from '../sdk/cli/commands.ts'
import { flat } from './cli-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const viaHttp = ((url: string, init?: RequestInit) => h.http.request(url, init)) as (url: string, init?: RequestInit) => Promise<Response>

const deployed = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { force: true, schema: { types: [
  { name: 'article', type: 'document', fields: [{ name: 'title', type: 'string', validation: [{ required: true }] }, { name: 'rating', type: 'number' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] }] },
] } } })
assert.ok(deployed.status < 300, deployed.text)

interface Run { code: number; out: string; err: string }
/** One documents command, local unless `remote` gives a token (then over HTTP to http://cms.test). */
async function docs(args: string[], o: { token?: string; stdin?: string } = {}): Promise<Run> {
  const out: string[] = [], err: string[] = []
  const target = o.token ? ['--url', 'http://cms.test', '--token', o.token] : []
  const code = await documentsCli([...args, '--project', h.pid, '--dataset', 'production', ...target], (l) => out.push(l),
    { ...(o.token ? { fetch: viaHttp } : { app: h.app }), cwd: h.dir, error: (l) => err.push(l), ...(o.stdin !== undefined ? { stdin: () => o.stdin! } : {}) })
  return { code, out: out.join('\n'), err: err.join('\n') }
}
const stored = (id: string) => h.app.store.load(h.app.admin.datasets(h.pid).find((d) => d.name === 'production')!).get(id)
const file = (name: string, text: string) => { writeFileSync(join(h.dir, name), text); return name }

test('parseDocuments takes a JSON object, an array or NDJSON; parseAssignment splits outside brackets', () => {
  assert.deepEqual(parseDocuments('{"_type":"a"}', 'x'), [{ _type: 'a' }])
  assert.equal(parseDocuments('[{"_type":"a"},{"_type":"b"}]', 'x').length, 2)
  assert.equal(parseDocuments('{"_type":"a"}\n\n{"_type":"b"}\n', 'x').length, 2)
  assert.throws(() => parseDocuments('{"_type":"a"}\n{nope', 'f.ndjson'), /f\.ndjson line 2 is not valid JSON/)
  assert.throws(() => parseDocuments('[1]', 'x'), /document 1 is not a JSON object/)
  assert.throws(() => parseDocuments('  ', 'x'), /is empty/)
  assert.deepEqual(parseAssignment('title=Hello'), ['title', 'Hello'])
  assert.deepEqual(parseAssignment('rating=4'), ['rating', 4])
  assert.deepEqual(parseAssignment('title="4"'), ['title', '4'])
  assert.deepEqual(parseAssignment('body[_key=="a"].text=a=b'), ['body[_key=="a"].text', 'a=b'])
  assert.throws(() => parseAssignment('=x'), /expected path=value/)
})

test('documents create, patch, publish, unpublish and delete locally, with dry runs and --json', async () => {
  // A dry run saves nothing and says so.
  const draft = file('draft.json', JSON.stringify({ _id: 'drafts.cli-a', _type: 'article', title: 'First' }))
  const dry = await docs(['create', draft, '--dry-run'])
  assert.equal(dry.code, 0, dry.err)
  assert.match(dry.out, /Would create drafts\.cli-a/)
  assert.match(dry.out, /Dry run on production .*nothing was saved/)
  assert.equal(stored('drafts.cli-a'), undefined)

  const made = await docs(['create', draft])
  assert.equal(made.code, 0, made.err)
  assert.match(made.out, /✓ Created drafts\.cli-a/)
  assert.equal(stored('drafts.cli-a')?.title, 'First')
  // The same id again is the server's 409 with its code; --missing leaves it alone, --replace overwrites it.
  const again = await docs(['create', draft])
  assert.equal(again.code, 1)
  assert.match(again.err, /document_exists · HTTP 409/)
  assert.match((await docs(['create', draft, '--missing'])).out, /Unchanged drafts\.cli-a/)
  file('replace.json', JSON.stringify({ _id: 'drafts.cli-a', _type: 'article', title: 'Replaced' }))
  assert.equal((await docs(['create', 'replace.json', '--replace'])).code, 0)
  assert.equal(stored('drafts.cli-a')?.title, 'Replaced')
  const noId = await docs(['create', file('noid.json', '{"_type":"article","title":"x"}'), '--replace'])
  assert.equal(noId.code, 1)
  assert.match(noId.err, /document 1 has no _id/)

  // NDJSON from standard input, --json: the server's answer.
  const many = await docs(['create', '-', '--json'], { stdin: '{"_id":"drafts.cli-b","_type":"article","title":"B"}\n{"_id":"drafts.cli-c","_type":"article"}\n' })
  assert.equal(many.code, 0, many.err)
  const answer = JSON.parse(many.out)
  assert.deepEqual(answer.results.map((r: { id: string }) => r.id).sort(), ['drafts.cli-b', 'drafts.cli-c'])
  assert.ok(answer.transactionId)
  // An invalid draft is saved (lenient) and reported; --strict refuses it.
  const invalid = await docs(['create', file('bad.json', '{"_id":"drafts.cli-d","_type":"article"}')])
  assert.equal(invalid.code, 0, invalid.err)
  assert.match(invalid.out, /! drafts\.cli-d {2}title {2}required/)
  const strict = await docs(['create', file('bad2.json', '{"_id":"drafts.cli-e","_type":"article"}'), '--strict'])
  assert.equal(strict.code, 1)
  assert.equal(stored('drafts.cli-e'), undefined)

  // patch: --set (JSON or string), --unset, and a patch file; a drafts.<id> is the edit action.
  const patched = await docs(['patch', 'drafts.cli-a', '--set', 'title=Patched', '--set', 'rating=4', '--set', 'tags=["x","y"]'])
  assert.equal(patched.code, 0, patched.err)
  assert.deepEqual([stored('drafts.cli-a')?.title, stored('drafts.cli-a')?.rating, stored('drafts.cli-a')?.tags], ['Patched', 4, ['x', 'y']])
  assert.equal((await docs(['patch', 'drafts.cli-a', file('p.json', '{"inc":{"rating":1}}'), '--unset', 'tags'])).code, 0)
  assert.equal(stored('drafts.cli-a')?.rating, 5)
  assert.equal(stored('drafts.cli-a')?.tags, undefined)
  const stale = await docs(['patch', 'drafts.cli-a', '--set', 'rating=1', '--if-revision', 'not-the-rev', '--json'])
  assert.equal(stale.code, 1)
  assert.equal(JSON.parse(stale.err).error.code, 'revision_mismatch')
  assert.match((await docs(['patch', 'drafts.cli-a'])).err, /Nothing to patch/)
  // 0.121: an exact id that is only a draft so far: the hint names drafts.<id>.
  assert.match(flat((await docs(['patch', 'cli-a', '--set', 'title=x'])).err), /separe documents patch drafts\.cli-a/)
  assert.match((await docs(['patch', 'drafts.cli-a', file('q.json', '{"query":"*","set":{"title":"x"}}')])).err, /the patch names "query"/)

  // publish (a dry run first), unpublish (the content stays as a draft), delete.
  const pubDry = await docs(['publish', 'cli-a', 'cli-b', '--dry-run'])
  assert.equal(pubDry.code, 0, pubDry.err)
  assert.equal(stored('cli-a'), undefined)
  const pub = await docs(['publish', 'cli-a', 'cli-b'])
  assert.equal(pub.code, 0, pub.err)
  assert.match(pub.out, /Created cli-a/)
  assert.equal(stored('cli-a')?.title, 'Patched')
  assert.equal(stored('drafts.cli-a'), undefined)
  // Publishing an invalid draft fails with the server's code and hint; nothing of the transaction is written.
  const refused = await docs(['publish', 'cli-c'])
  assert.equal(refused.code, 1)
  assert.match(refused.err, /^✖ .+\n[\s\S]*\n {2}\w+ · HTTP 4\d\d\n?$/) // TES-818: the code line comes last
  assert.match(refused.err, /Next: /)
  assert.equal(stored('cli-c'), undefined)
  // A published id is patched in place (a mutation).
  assert.equal((await docs(['patch', 'cli-b', '--set', 'title=Live'])).code, 0)
  assert.equal(stored('cli-b')?.title, 'Live')
  assert.equal((await docs(['unpublish', 'cli-a'])).code, 0)
  assert.equal(stored('cli-a'), undefined)
  assert.equal(stored('drafts.cli-a')?.title, 'Patched')
  const del = await docs(['delete', 'cli-a', 'cli-b', '--json'])
  assert.equal(del.code, 0, del.err)
  assert.equal(stored('drafts.cli-a'), undefined)
  assert.equal(stored('cli-b'), undefined)
})

test('documents writes refuse flags of other subcommands and missing input', async () => {
  const wrong = await docs(['publish', 'x', '--replace'])
  assert.equal(wrong.code, 1)
  assert.match(wrong.err, /does not take --replace/)
  assert.match((await docs(['get', 'x', '--dry-run'])).err, /does not take --dry-run/)
  assert.match((await docs(['create'])).err, /No input/)
  assert.match((await docs(['create', 'nope.json'])).err, /Cannot read nope\.json/)
  assert.match((await docs(['create', 'a.json', '--replace', '--missing'])).err, /not both/)
  assert.match((await docs(['delete'])).err, /Usage: separe documents delete/)
  // --json errors are the error envelope.
  const env = JSON.parse((await docs(['publish', 'x', '--replace', '--json'])).err)
  assert.equal(env.error.code, 'bad_flag')
})

test('documents writes over HTTP: the token decides, and the server\'s code and hint are shown', async () => {
  const reader = await h.token(['content:read'])
  const writer = await h.token(['content:read', 'content:write'])
  const publisher = await h.token(['content:read', 'content:write', 'content:publish'])
  const doc = file('remote.json', JSON.stringify({ _id: 'drafts.cli-r', _type: 'article', title: 'Remote' }))
  // No token at all: refused before any request, with the CLI's hint.
  const none = await docs(['create', doc, '--url', 'http://cms.test'])
  assert.equal(none.code, 1)
  assert.match(none.err, /No token/)
  const denied = await docs(['create', doc, '--json'], { token: reader })
  assert.equal(denied.code, 1)
  const e = JSON.parse(denied.err).error
  assert.equal(e.code, 'forbidden')
  assert.ok(e.hint, 'the 403 names what is missing')
  assert.equal(stored('drafts.cli-r'), undefined)
  // A writer makes the draft, but publishing needs content:publish.
  assert.equal((await docs(['create', doc], { token: writer })).code, 0)
  assert.equal(stored('drafts.cli-r')?.title, 'Remote')
  const noPublish = await docs(['publish', 'cli-r'], { token: writer })
  assert.equal(noPublish.code, 1)
  assert.match(noPublish.err, /forbidden · HTTP 403/)
  const ok = await docs(['publish', 'cli-r', '--json'], { token: publisher })
  assert.equal(ok.code, 0, ok.err)
  assert.ok(JSON.parse(ok.out).results.some((r: { id: string }) => r.id === 'cli-r'))
  assert.equal((await docs(['delete', 'cli-r'], { token: publisher })).code, 0)
  assert.equal(stored('cli-r'), undefined)
})

test('media upload: images and files, deduplication, alt text, --json, and the permission', async () => {
  const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#2b3fd8' } }).png().toBuffer()
  writeFileSync(join(h.dir, 'hero.png'), png)
  writeFileSync(join(h.dir, 'notes.txt'), 'hello')
  const run = async (args: string[], token?: string) => {
    const out: string[] = [], err: string[] = []
    const target = token ? ['--url', 'http://cms.test', '--token', token] : []
    const code = await mediaCli(['upload', ...args, '--project', h.pid, ...target], (l) => out.push(l), { ...(token ? { fetch: viaHttp } : { app: h.app }), cwd: h.dir, error: (l) => err.push(l) })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }
  const first = await run(['hero.png', 'notes.txt', '--alt', 'Cobalt'])
  assert.equal(first.code, 0, first.err)
  assert.match(first.out, /✓ image-\w+-8x6-png {2}hero\.png/)
  assert.match(first.out, /✓ file-\w+-txt {2}notes\.txt/)
  assert.match(first.out, /2 of 2 uploaded to production/)
  const imageId = /(image-\S+)/.exec(first.out)![1]
  assert.equal(stored(imageId)?.altText, 'Cobalt')
  // The same bytes again: the existing asset. --json lists one entry per file.
  const again = await run(['hero.png', '--json'])
  assert.equal(again.code, 0, again.err)
  const [entry] = JSON.parse(again.out)
  assert.equal(entry.id, imageId)
  assert.equal(entry.deduplicated, true)
  // --kind file stores an image as a file asset; a text file as an image is the server's 415.
  assert.match((await run(['hero.png', '--kind', 'file'])).out, /✓ file-\w+-png/)
  const notImage = await run(['notes.txt', '--kind', 'image'])
  assert.equal(notImage.code, 1)
  assert.match(notImage.err, /✖ notes\.txt: Not an image[^\n]*\n[\s\S]*\n {2}unsupported_media_type · HTTP 415/)
  // A missing file uploads nothing.
  const missing = await run(['hero.png', 'nope.png'])
  assert.equal(missing.code, 1)
  assert.match(missing.err, /Cannot read nope\.png/)
  assert.match((await run(['hero.png', '--dry-run'])).err, /Unknown flag --dry-run/)
  assert.match((await run([])).err, /separe media upload needs one or more files/)
  // Over HTTP: a reader may not upload; an assets:write token may.
  const denied = await run(['hero.png', '--json'], await h.token(['content:read']))
  assert.equal(denied.code, 1)
  assert.equal(JSON.parse(denied.out)[0].error.code, 'forbidden')
  const editor = await run(['notes.txt'], await h.token(['content:read', 'assets:write']))
  assert.equal(editor.code, 0, editor.err)
  assert.match(editor.out, /file-\w+-txt/)
})

test('the write subcommands are client commands of both CLIs', () => {
  const server = CLI_COMMANDS.find((c) => c.name === 'documents')!
  const client = clientCommands().find((c) => c.name === 'documents')!
  for (const sub of ['create', 'patch', 'publish', 'unpublish', 'delete']) {
    assert.ok(server.subcommands?.includes(sub), sub)
    assert.ok(client.subcommands?.includes(sub), sub)
  }
  assert.ok(CLI_COMMANDS.find((c) => c.name === 'media')!.subcommands?.includes('upload'))
})
