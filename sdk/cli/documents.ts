// SPDX-License-Identifier: MIT

// 0.17: `separe documents validate | query | get`, like `sanity documents`.
//   validate  every published document of a local data directory, with publish rules (CI check)
//   query     run a GROQ query; get  fetch documents by id. Remote (--url/--project/--token) or local, as the instance admin.
// TES-705: create, patch, publish, unpublish and delete (./documents-write.ts), remote or local the same way.
import { readFileSync } from 'node:fs'
import { parseArgs, refuseFlags, str, jsonArg } from './args.ts'
import type { App } from '../../src/server/context.ts'
import { CliError, FAIL_GLYPH, printError, say, plural, success } from './tty.ts'
import { apiTarget, loadSiteConfig, type CliApi } from './remote.ts'
import { localServer } from './local-backend.ts'
import { WRITE_SUBCOMMANDS, WRITE_FLAGS, WRITE_TOKEN_HINT, runWrite } from './documents-write.ts'
import { helpText } from './help.ts'

export const DOCUMENTS_SUBCOMMANDS = ['validate', 'query', 'get', ...WRITE_SUBCOMMANDS]

export interface DocumentsCliDeps {
  app?: App
  fetch?: (url: string, init?: RequestInit) => Promise<Response>
  cwd?: string
  /** Standard input for `-` (tests). */
  stdin?: () => string
  /** Where errors go (default: standard error, so `separe documents … > out.json` never hides them). */
  error?: (line: string) => void
}

export async function documentsCli(argv: string[], print: (line: string) => void = say, deps: DocumentsCliDeps = {}): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' }, dataset: { type: 'string' },
      params: { type: 'string' }, perspective: { type: 'string' }, help: { type: 'boolean', short: 'h' },
      'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, strict: { type: 'boolean' }, replace: { type: 'boolean' }, missing: { type: 'boolean' },
      set: { type: 'string', multiple: true }, unset: { type: 'string', multiple: true }, 'if-revision': { type: 'string' }, force: { type: 'boolean' },
    } })
  } catch (e) { printError(e, deps.error ? { print: deps.error } : {}); return 1 }
  const { values: v, positionals } = parsed
  const [sub, ...args] = positionals
  if (v.help || !sub) { print(helpText('documents')); return v.help ? 0 : 1 }
  if (!DOCUMENTS_SUBCOMMANDS.includes(sub)) { printError(new CliError(`Unknown command: separe documents ${sub}`, { code: 'unknown_command', hint: `separe documents --help shows the subcommands and options` }), deps.error ? { print: deps.error } : {}); return 1 }
  if (sub === 'validate') return validate(v, print, deps)
  let api: CliApi | undefined
  const fail = (e: unknown) => { printError(e, { ...(deps.error ? { print: deps.error } : {}), json: !!v.json }); return 1 }
  try {
    refuseFlags(v, 'documents', sub, WRITE_FLAGS)
    const cwd = deps.cwd ?? process.cwd()
    if (WRITE_SUBCOMMANDS.includes(sub)) {
      const name = str(v.dataset) ?? process.env.SEPARE_DATASET ?? 'production'
      api = await apiTarget(v, await loadSiteConfig(v, cwd), deps, { tokenHint: WRITE_TOKEN_HINT, command: `separe documents ${sub}` })
      return await runWrite({ sub, args, values: v, api, dataset: name, cwd, stdin: deps.stdin ?? (() => readFileSync(0, 'utf8')), print })
    }
    const dataset = encodeURIComponent(str(v.dataset) ?? process.env.SEPARE_DATASET ?? 'production')
    if (!args.length) throw new CliError(sub === 'query' ? "Usage: separe documents query '<GROQ>'" : 'Usage: separe documents get <id> [<id> …]', { code: 'bad_request' })
    api = await apiTarget(v, await loadSiteConfig(v, cwd), deps, { tokenHint: 'Reading a private dataset or drafts needs a token with content:read: pass --token, or set SEPARE_READ_TOKEN or SEPARE_TOKEN', command: `separe documents ${sub}`, read: true })
    const base = `/p/${encodeURIComponent(api.project)}/v1/data`
    if (sub === 'query') {
      const params = str(v.params) ? jsonArg(str(v.params)!, cwd, '--params') : {}
      const r = await api.request<{ result: unknown }>('POST', `${base}/query/${dataset}`, { query: args.join(' '), params, ...(str(v.perspective) ? { perspective: str(v.perspective) } : {}) })
      print(JSON.stringify(r.result, null, 2))
      return 0
    }
    const r = await api.request<{ documents: unknown[] }>('GET', `${base}/doc/${dataset}/${args.map(encodeURIComponent).join(',')}`)
    const docs = r.documents.filter(Boolean)
    print(JSON.stringify(args.length === 1 ? docs[0] ?? null : docs, null, 2))
    return docs.length === args.length ? 0 : 1
  } catch (e) {
    return fail(e)
  } finally {
    api?.close()
  }
}

/** Validate every published document (drafts and system documents skipped) with publish rules, as the project owner. */
async function validate(v: Record<string, unknown>, print: (line: string) => void, deps: DocumentsCliDeps): Promise<number> {
  try {
    const { App: AppClass, loadConfig, systemCtx, localProjectId } = localServer('separe documents validate')
    const app = deps.app ?? new AppClass(loadConfig())
    await app.plugins.loadFromEnv() // WS-A: plugin validators take part in validation
    const pid = localProjectId(app, str(v.project), 'Pass --project <id> (SEPARE_DATA_DIR selects the data directory)')
    const project = app.project(pid)
    const only = str(v.dataset)
    if (only && !app.admin.datasets(pid).some((d) => d.name === only)) throw new CliError(`Unknown dataset ${only}`, { code: 'not_found', hint: `Datasets: ${app.admin.datasets(pid).map((d) => d.name).join(', ')}` })
    // The CLI reads the data directory directly, so it validates with the server's own admin context: private types
    // (form submissions) are checked like everything else instead of failing as type_not_readable.
    let checked = 0
    const errors: { dataset: string; id: string; path: string; code: string; message: string }[] = []
    for (const ds of app.admin.datasets(pid)) {
      if (only && ds.name !== only) continue
      const ctx = systemCtx(app, project, ds, 'cli')
      const docs = [...app.store.load(ds).values()].filter((d) => !d._id.startsWith('drafts.') && !d._type.startsWith('separe.'))
      checked += docs.length
      for (const r of app.content.validateDocs(ctx, docs, { forPublish: true })) {
        if (!r.valid) errors.push(...r.errors.map((e) => ({ dataset: ds.name, id: r.id, path: e.path, code: e.code, message: e.message })))
      }
    }
    if (v.json) print(JSON.stringify({ valid: !errors.length, documents: checked, errors }, null, 2))
    else {
      if (!checked) print('No published documents to check')
      for (const e of errors) print(`${FAIL_GLYPH} ${e.dataset}/${e.id}  ${e.path || '(root)'}  ${e.code}: ${e.message}`)
      if (checked) print(errors.length ? `\n${plural(errors.length, 'error')} in ${plural(new Set(errors.map((e) => `${e.dataset}/${e.id}`)).size, 'published document')} of ${checked.toLocaleString('en')}` : success(`${checked === 1 ? 'The one published document is' : `All ${checked.toLocaleString('en')} published documents are`} valid`))
    }
    return errors.length ? 1 : 0
  } catch (e) {
    printError(e, { ...(deps.error ? { print: deps.error } : {}), json: !!v.json })
    return 1
  }
}
