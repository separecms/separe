// SPDX-License-Identifier: MIT

// TES-705: `separe documents create | patch | publish | unpublish | delete`, over the existing write routes: create and
// patch send mutations (POST /p/:projectId/v1/data/mutate/:dataset, exact ids, like `sanity documents create`), a patch
// of a drafts.<id> is the edit action (it copies the published document into a new draft), and publish, unpublish and
// delete are document actions (POST /p/:projectId/v1/data/actions/:dataset). One command is one transaction, and
// --dry-run runs everything (validation, integrity) and saves nothing. docs/reference/cli/content.md#documents
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CliError } from './tty.ts'
import { str, list } from './args.ts'
import type { CliApi } from './remote.ts'

export const WRITE_SUBCOMMANDS = ['create', 'patch', 'publish', 'unpublish', 'delete']

/** The flags only some subcommands take; any other subcommand refuses them (a flag that would do nothing). */
export const WRITE_FLAGS: Record<string, string[]> = {
  'dry-run': WRITE_SUBCOMMANDS, strict: ['create', 'patch'], replace: ['create'], missing: ['create'],
  set: ['patch'], unset: ['patch'], 'if-revision': ['patch'], force: ['delete'],
}

export const WRITE_TOKEN_HINT = 'Writing documents needs a token with content:write (drafts) or content:publish (published documents, publish, unpublish, delete): pass --token, or set SEPARE_TOKEN'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

interface WriteResult {
  transactionId?: string
  dryRun?: boolean
  results?: { id: string; operation: string }[]
  validation?: { id: string; valid: boolean; errors?: { path?: string; code?: string; message: string }[]; warnings?: { path?: string; code?: string; message: string; hint?: string }[] }[]
  warnings?: { id?: string; code?: string; message: string; hint?: string }[]
}

export interface WriteInput {
  sub: string
  args: string[]
  values: Record<string, unknown>
  api: CliApi
  /** The dataset name, not encoded. */
  dataset: string
  cwd: string
  stdin: () => string
  print: (line: string) => void
}

/** The text of `<file>` or of standard input (`-`). */
function readInput(arg: string | undefined, cwd: string, stdin: () => string, usage: string): { text: string; from: string } {
  if (!arg) throw new CliError(`No input: ${usage}`, { code: 'bad_request', hint: 'Pass a JSON or NDJSON file, or - to read standard input' })
  if (arg === '-') return { text: stdin(), from: 'standard input' }
  try { return { text: readFileSync(resolve(cwd, arg), 'utf8'), from: arg } } catch (e) {
    throw new CliError(`Cannot read ${arg}: ${(e as Error).message}`, { code: 'bad_request', hint: 'Pass a JSON or NDJSON file, or - to read standard input' })
  }
}

/** Documents from JSON (one object or an array of them) or NDJSON (one object per line). */
export function parseDocuments(text: string, from: string): Obj[] {
  const t = text.trim()
  if (!t) throw new CliError(`${from} is empty`, { code: 'bad_request', hint: 'Pass a JSON object, a JSON array of documents, or NDJSON (one document per line)' })
  let docs: unknown[]
  try {
    const v = JSON.parse(t)
    docs = Array.isArray(v) ? v : [v]
  } catch (whole) {
    const lines = t.split(/\r?\n/).map((l) => l.trim())
    if (lines.length < 2) throw new CliError(`${from} is not valid JSON: ${(whole as Error).message}`, { code: 'bad_request', hint: 'Pass a JSON object, a JSON array of documents, or NDJSON (one document per line)' })
    docs = []
    lines.forEach((l, i) => {
      if (!l) return
      try { docs.push(JSON.parse(l)) } catch (e) { throw new CliError(`${from} line ${i + 1} is not valid JSON: ${(e as Error).message}`, { code: 'bad_request', hint: 'NDJSON has one JSON document per line' }) }
    })
  }
  docs.forEach((d, i) => {
    if (!isObj(d)) throw new CliError(`${from}: document ${i + 1} is not a JSON object`, { code: 'bad_request', hint: 'Each document is an object with _type (and _id to name it)' })
  })
  if (!docs.length) throw new CliError(`${from} holds no documents`, { code: 'bad_request' })
  return docs as Obj[]
}

/** `path=value` of --set: the first `=` outside brackets (a key path like body[_key=="a"].text has some inside). */
export function parseAssignment(s: string): [string, unknown] {
  let depth = 0
  let at = -1
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '[') depth++
    else if (ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === '=' && depth === 0) { at = i; break }
  }
  if (at < 1) throw new CliError(`--set ${s}: expected path=value`, { code: 'bad_flag', hint: 'e.g. --set title="Hello" or --set rating=4 (the value is JSON when it parses as JSON, else a string)' })
  const raw = s.slice(at + 1)
  let value: unknown = raw
  try { value = JSON.parse(raw) } catch { /* a plain string */ }
  return [s.slice(0, at), value]
}

/** The patch operations of `separe documents patch`: the file's, then --set, --unset and --if-revision on top. */
function patchOperations(i: WriteInput): Obj {
  const v = i.values
  const fileArg = i.args[1]
  let ops: Obj = {}
  if (fileArg !== undefined) {
    const { text, from } = readInput(fileArg, i.cwd, i.stdin, 'separe documents patch <id> <file | ->')
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch (e) { throw new CliError(`${from} is not valid JSON: ${(e as Error).message}`, { code: 'bad_request', hint: 'A patch is one JSON object: { "set": { … }, "unset": [ … ], "inc": { … }, "insert": { … } }' }) }
    if (!isObj(parsed)) throw new CliError(`${from}: a patch is one JSON object`, { code: 'bad_request', hint: '{ "set": { "title": "Hello" }, "unset": ["subtitle"] } (docs/reference/mutations-and-actions.md#patch-operations)' })
    for (const k of ['id', 'query', 'params']) {
      if (k in parsed) throw new CliError(`${from}: the patch names "${k}"; the document comes from the command line`, { code: 'bad_request', hint: 'Remove it and pass the id: separe documents patch <id> <file>. To patch by a query, use separe api POST /p/{project}/v1/data/mutate/<dataset>' })
    }
    ops = parsed
  }
  const sets = (v.set as string[] | undefined) ?? []
  if (sets.length) {
    const set = isObj(ops.set) ? { ...ops.set } : {}
    for (const s of sets) { const [path, value] = parseAssignment(s); set[path] = value }
    ops.set = set
  }
  const unset = list(v.unset)
  if (unset) ops.unset = [...(Array.isArray(ops.unset) ? ops.unset : []), ...unset]
  if (str(v['if-revision'])) ops.ifRevisionID = str(v['if-revision'])
  if (!Object.keys(ops).length) throw new CliError('Nothing to patch', { code: 'bad_request', hint: 'Pass a patch file (or - for standard input), or --set path=value / --unset path' })
  return ops
}

/** Runs one write subcommand; resolves with the exit code. Errors throw (the caller prints them). */
export async function runWrite(i: WriteInput): Promise<number> {
  const { sub, args, values: v, api } = i
  const ds = encodeURIComponent(i.dataset)
  const base = `/p/${encodeURIComponent(api.project)}/v1/data`
  const dryRun = v['dry-run'] === true
  const options = { ...(dryRun ? { dryRun: true } : {}), ...(v.strict ? { strict: true } : {}) }
  let r: WriteResult
  if (sub === 'create') {
    if (v.replace && v.missing) throw new CliError('Pass --replace or --missing, not both', { code: 'bad_flag', hint: '--replace overwrites documents with the same _id; --missing leaves them alone' })
    if (args.length > 1) throw new CliError('Usage: separe documents create <file | ->', { code: 'bad_request', hint: 'One file of documents (JSON, a JSON array or NDJSON); put several documents in it' })
    const { text, from } = readInput(args[0], i.cwd, i.stdin, 'separe documents create <file | ->')
    const docs = parseDocuments(text, from)
    const op = v.replace ? 'createOrReplace' : v.missing ? 'createIfNotExists' : 'create'
    if (op !== 'create') {
      const at = docs.findIndex((d) => typeof d._id !== 'string' || !d._id)
      if (at >= 0) throw new CliError(`${from}: document ${at + 1} has no _id; --${v.replace ? 'replace' : 'missing'} matches documents by _id`, { code: 'bad_request', hint: 'Give every document an _id (drafts.<id> for a draft), or leave out the flag to create new documents' })
    }
    r = await api.request<WriteResult>('POST', `${base}/mutate/${ds}`, { mutations: docs.map((d) => ({ [op]: d })), ...options })
  } else if (sub === 'patch') {
    const id = args[0]
    if (!id || args.length > 2) throw new CliError('Usage: separe documents patch <id> [<file> | -] [--set path=value] [--unset path]', { code: 'bad_request' })
    const ops = patchOperations(i)
    // drafts.<id>: the edit action, which makes the draft from the published document when there is none.
    r = id.startsWith('drafts.')
      ? await api.request<WriteResult>('POST', `${base}/actions/${ds}`, { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id.slice(7), patch: ops }], ...options })
      : await api.request<WriteResult>('POST', `${base}/mutate/${ds}`, { mutations: [{ patch: { id, ...ops } }], ...options }).catch((e: CliError) => {
        // An exact id: a document that is only a draft so far is drafts.<id>.
        if (e.status === 404) e.hint ??= `A published id patches the live document. To edit the draft (made from the published one when there is none): separe documents patch drafts.${id} …`
        throw e
      })
  } else {
    if (!args.length) throw new CliError(`Usage: separe documents ${sub} <id> [<id> …]`, { code: 'bad_request', hint: 'Pass the published ids (without drafts.)' })
    const actionType = `sanity.action.document.${sub}`
    r = await api.request<WriteResult>('POST', `${base}/actions/${ds}`, { actions: args.map((id) => ({ actionType, publishedId: id, ...(sub === 'delete' && v.force ? { force: true } : {}) })), ...options })
  }
  if (v.json) { i.print(JSON.stringify(r, null, 2)); return 0 }
  for (const line of summary(r, dryRun, i.dataset, api.label)) i.print(line)
  return 0
}

const VERBS: Record<string, [string, string]> = { create: ['Created', 'Would create'], update: ['Updated', 'Would update'], delete: ['Deleted', 'Would delete'], none: ['Unchanged', 'Unchanged'] }

function summary(r: WriteResult, dryRun: boolean, dataset: string, label: string): string[] {
  const lines: string[] = []
  for (const x of r.results ?? []) {
    const [done, would] = VERBS[x.operation] ?? [x.operation, x.operation]
    lines.push(`${x.operation === 'none' ? '-' : '✓'} ${dryRun ? would : done} ${x.id}`)
  }
  if (!r.results?.length) lines.push('- Nothing changed')
  // Drafts are saved even when invalid (without --strict): say what publishing will refuse.
  for (const v of r.validation ?? []) {
    for (const e of v.errors ?? []) lines.push(`! ${v.id}  ${e.path || '(root)'}  ${e.code ? `${e.code}: ` : ''}${e.message}`)
  }
  if (r.validation?.some((v) => v.errors?.length)) lines.push('  hint: An invalid draft is saved, but cannot be published until it is fixed; --strict refuses it instead')
  // TES-744: Markdown the server stored as text (a table, an image, raw HTML …); TES-750: datetimes it read in its own
  // zone. Each one, with its hint once.
  const hints = new Set<string>()
  for (const v of r.validation ?? []) {
    for (const w of v.warnings ?? []) {
      if (w.code !== 'markdown_flattened' && w.code !== 'datetime_without_zone') continue
      lines.push(`! ${v.id}  ${w.path || '(root)'}  ${w.code}: ${w.message}`)
      if (w.hint && !hints.has(w.hint)) { hints.add(w.hint); lines.push(`  hint: ${w.hint}`) }
    }
  }
  for (const w of r.warnings ?? []) lines.push(`! ${w.id ? `${w.id}  ` : ''}${w.code ? `${w.code}: ` : ''}${w.message}${w.hint ? `\n  hint: ${w.hint}` : ''}`)
  lines.push(dryRun ? `Dry run on ${dataset} (${label}): nothing was saved.` : `Saved to ${dataset} (${label}), transaction ${r.transactionId ?? '-'}`)
  return lines
}
