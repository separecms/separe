// WS-K 0.5 MCP tools: the UI dictionary (TES-247), field-level "copy from locale" and translation-sync links (TES-247),
// and the redirect manager (TES-248). Each tool runs the same functions as the HTTP routes (the redirect tools call the
// routes), so validation, dry runs, loop detection and change notifications are identical.
import { SepareError } from '../../lib/errors.ts'
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { dictionaryView, setDictionary, registerMissingKeys } from '../../server/routes/dictionary.ts'
import { extractKeys, DEFAULT_FUNCTIONS } from '../../i18n/extract.ts' // WS-I 0.15
import { redirectReport } from '../../server/routes/redirects.ts'
import { callApi } from '../dispatch.ts'
import type { Ctx } from '../../content/service.ts'
import { copyLocaleValues, setSyncLinks } from '../../i18n/copy.ts'
import { syncedFields } from '../../i18n/sync.ts'
import { isDocI18n } from '../../schema/i18n.ts'

const { obj, dataset, dryRun } = toolHelpers
const redirectsPath = (ctx: Ctx) => `/v1/projects/${ctx.project.id}/redirects/${encodeURIComponent(ctx.ds.name)}`

registerToolProvider(({ app, project }): Tool[] => {
  const i18n = project.settings.i18n!
  const langs = i18n.languages.map((l) => l.id)
  const schema = app.schemas.get(project.id)
  const syncTypes = schema.documentTypes().filter((t) => isDocI18n(t) && syncedFields(t, schema).length).map((t) => `${t.name} (${syncedFields(t, schema).join(', ')})`)
  const redirect = {
    from: { type: 'string', description: 'Exact path ("/old-page") or, with match "regex", an anchored regex ("^/blog/(\\\\d+)/(.*)$")' },
    to: { type: 'string', description: 'Path ("/new-page") or absolute URL; regex targets may use $1 or $<name>' },
    status: { type: 'integer', enum: [301, 302, 307, 308], description: 'Default 308 (permanent)' },
    match: { type: 'string', enum: ['exact', 'regex'] },
    site: { type: 'string', description: 'Only on this site (default: every site)' },
    lang: { type: 'string', description: `Only for this language (default: every language). Languages: ${langs.join(', ')}` },
    enabled: { type: 'boolean' }, note: { type: 'string' },
  }
  return [
    // ---------------------------------------------------------------- dictionary
    {
      name: 'get_dictionary', toolset: 'i18n', title: 'Get the UI dictionary', group: 'content.read', perm: 'content:read', annotations: { title: 'Get the UI dictionary', ...ANN.read },
      description: 'Site UI strings ("Read more", "{count} items") per language. Without locale: every entry with all languages plus issues ' +
        '(missing_translation, placeholder_mismatch). With locale: the resolved messages for that language following the fallback chain. ' +
        `Languages: ${langs.join(', ')} (default ${i18n.defaultLanguage}). Websites read it with getDictionary(locale) from separe/next.`,
      inputSchema: obj({ lang: { type: 'string', enum: langs }, prefix: { type: 'string', description: 'Only keys starting with this, e.g. "nav."' }, q: { type: 'string', description: 'Search keys, descriptions and texts' },
        status: { type: 'string', enum: ['new', 'reviewed'], description: 'Without locale: only keys auto-registered and not yet reviewed ("new"), or only reviewed ones' } }),
      run: (a) => {
        const p = app.project(project.id)
        return a.lang ? app.dictionary.resolve(p, a.lang, { prefix: a.prefix }) : dictionaryView(app, p, { q: a.q, prefix: a.prefix, status: a.status })
      },
    },
    {
      name: 'set_dictionary_entries', toolset: 'i18n', title: 'Set or delete UI dictionary entries', group: 'content.publish', perm: 'content:publish', annotations: { title: 'Set or delete UI dictionary entries', ...ANN.update },
      // 0.121: the one dictionary write (delete_dictionary_entries is gone): a call that deletes keys needs confirm: true.
      confirmFor: (a: { entries?: unknown; replace?: unknown; dryRun?: unknown }) => a.dryRun !== true && (a.replace === true || (!!a.entries && typeof a.entries === 'object' && Object.values(a.entries).some((v) => v === null))),
      description: 'Create, update or delete UI strings; changes are live at once. entries: { "<key>": { "messages": { "<lang>": "text" | { "one": "…", "other": "…" } }, "description"?: "…", "status"?: "reviewed" } }. ' +
        'status "reviewed" clears the "new" mark of an auto-registered key (do it once every language has a text). ' +
        'Messages merge per language (null removes one language). An entry of null deletes the key (websites that still use it show the key itself; missing lists keys that were not there); a call that deletes needs confirm: true. Placeholders are {name}; plural forms use {count} and the CLDR categories ' +
        'zero, one, two, few, many, other ("other" is required). Keep the same placeholders in every language. Call with dryRun:true to see created/updated/deleted/issues first.',
      inputSchema: obj({ entries: { type: 'object', description: 'key → { messages, description? } | null (delete)' }, replace: { type: 'boolean', description: 'Delete keys that are not in entries' }, dryRun }, ['entries']),
      run: (a, ctx) => setDictionary(app, app.project(project.id), a, ctx.access),
    },
    {
      // WS-I 0.15: like `separe i18n extract`: register keys found in a website's source code.
      name: 'register_dictionary_keys', toolset: 'i18n', title: 'Register missing UI dictionary keys', group: 'content.write', perm: 'dictionary:register',
      annotations: { title: 'Register missing UI dictionary keys', ...ANN.update },
      description: 'Add UI strings a website uses but the dictionary lacks. Creates new keys only, marked "new" for editors to translate; never changes an existing key. ' +
        'Pass keys ([{ key, defaultValue?, description?, params? }]) you found, or files ([{ path, content }]) of JS/TS/JSX/TSX/Astro/Svelte/Vue source and the tool finds ' +
        `calls like t('nav.contact', { name }, 'Contact') itself (functions: ${DEFAULT_FUNCTIONS.join(', ')} by default). defaultValue is the text in lang (default ${i18n.defaultLanguage}). ` +
        'Run with dryRun:true first: it lists created (new) and existing keys plus dynamic calls (t(variable)) that cannot be registered. At most 1000 keys per call.',
      inputSchema: obj({
        keys: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, defaultValue: { description: 'Text in lang: a string or plural forms { one, other }' }, description: { type: 'string' }, params: { type: 'array', items: { type: 'string' } } }, required: ['key'] } },
        files: { type: 'array', description: 'Source files to scan (at most 300 files, 4 MB in all)', items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
        functions: { type: 'array', items: { type: 'string' }, description: `Translation function names to look for in files (default ${DEFAULT_FUNCTIONS.join(', ')})` },
        lang: { type: 'string', enum: langs, description: `Language of the default values (default ${i18n.defaultLanguage})` },
        dryRun,
      }),
      run: (a, ctx) => {
        const files = (Array.isArray(a.files) ? a.files : []) as { path: string; content: string }[]
        if (files.length > 300 || files.reduce((n, f) => n + String(f?.content ?? '').length, 0) > 4_000_000) {
          throw new SepareError(413, 'too_large', 'At most 300 files and 4 MB of source per call', { hint: 'Send the files in several calls, or extract the keys yourself and pass keys' })
        }
        const found = files.length ? extractKeys(files.map((f) => ({ path: String(f.path), content: String(f.content ?? '') })), Array.isArray(a.functions) && a.functions.length ? a.functions : DEFAULT_FUNCTIONS) : null
        const keys = [...(Array.isArray(a.keys) ? a.keys : []), ...(found?.keys ?? []).map((k) => ({ key: k.key, ...(k.defaultValue !== undefined ? { defaultValue: k.defaultValue } : {}), ...(k.params.length ? { params: k.params } : {}) }))]
        if (!keys.length) throw new SepareError(400, 'bad_request', 'No keys: pass keys, or files that call t(\'key\')', { hint: found?.dynamic.length ? `${found.dynamic.length} call(s) use a dynamic key, e.g. ${found.dynamic[0].code}` : 'keys: [{ "key": "nav.contact", "defaultValue": "Contact" }]' })
        const seen = new Set<string>()
        const unique = keys.filter((k: { key?: unknown }) => typeof k?.key !== 'string' || !seen.has(k.key) && !!seen.add(k.key))
        const r = registerMissingKeys(app, app.project(project.id), ctx.access, { keys: unique, source: 'extract', lang: a.lang, dryRun: a.dryRun === true }, 1000)
        return found ? { ...r, extracted: { keys: found.keys.length, dynamic: found.dynamic, invalid: found.invalid, conflicts: found.conflicts } } : r
      },
    },
    // ---------------------------------------------------------------- copy between locales / translation sync
    {
      name: 'copy_locale_values', toolset: 'i18n', title: 'Copy localized values between languages', group: 'content.write', perm: 'content:write', annotations: { title: 'Copy localized values between languages', ...ANN.update },
      description: 'Field-level i18n: copy the fromLang value of localized fields into toLang (a draft is created or updated). ' +
        'By default only empty target values are filled; overwrite:true replaces them. fields limits it to some top-level fields; the per-language texts of an object count too ("seo.metaTitle", or "seo" for all of them). Good as a starting point before translating.',
      inputSchema: obj({ id: { type: 'string' }, fromLang: { type: 'string', enum: langs }, toLang: { type: 'string', enum: langs }, fields: { type: 'array', items: { type: 'string' } }, overwrite: { type: 'boolean' }, dataset, dryRun }, ['id', 'fromLang', 'toLang']),
      run: ({ fromLang, toLang, ...a }, ctx) => copyLocaleValues(app, ctx, { ...a, from: fromLang, to: toLang }),
    },
    {
      name: 'set_translation_sync', toolset: 'i18n', title: 'Link or unlink synced translation fields', group: 'content.write', perm: 'content:write', annotations: { title: 'Link or unlink synced translation fields', ...ANN.update },
      description: 'Document-level translations of types with translationSync keep their "copy" fields equal to the source document on every save. ' +
        'unlink: fields this translation keeps its own value for; link: fields that follow the source again (their value is re-copied on save). ' +
        `Synced types: ${syncTypes.join('; ') || '(none)'}.`,
      inputSchema: obj({ id: { type: 'string', description: 'The translation (not the source document)' }, unlink: { type: 'array', items: { type: 'string' } }, link: { type: 'array', items: { type: 'string' } }, dataset, dryRun }, ['id']),
      run: (a, ctx) => setSyncLinks(app, ctx, a),
    },
    // ---------------------------------------------------------------- redirects
    // 0.121: the redirect tools call the HTTP routes (one path: dataset scope, a frozen dataset, change notifications).
    {
      name: 'list_redirects', toolset: 'content', title: 'List redirects', group: 'content.read', perm: 'content:read', annotations: { title: 'List redirects', ...ANN.read },
      description: 'Managed redirects of a dataset (exact or regex, 301/302/307/308, site and language scope, automatic ones from URL changes) with loops, chains and ' +
        'redirects that shadow a published page. Old URLs of moved documents also redirect without an entry (previous paths); resolve_route shows what a path does.',
      inputSchema: obj({ dataset, site: { type: 'string' }, q: { type: 'string', description: 'Search sources, targets and notes' } }),
      run: (a, ctx) => callApi(app, ctx.access.principal, { method: 'GET', path: redirectsPath(ctx), query: { site: a.site, q: a.q } }),
    },
    {
      // 0.121 (FAM-5): one write tool for redirects (upsert_redirect, delete_redirects and import_redirects are gone).
      name: 'update_redirects', toolset: 'content', title: 'Create, change, delete or import redirects', group: 'content.publish', perm: 'content:publish', annotations: { title: 'Create, change, delete or import redirects', ...ANN.destructive },
      confirmFor: (a: { delete?: unknown; import?: { mode?: unknown }; dryRun?: unknown }) => a.dryRun !== true && ((Array.isArray(a.delete) && a.delete.length > 0) || a.import?.mode === 'replace'),
      description: 'Change the redirects of a dataset; live at once (the resolver, and the Next proxy after the routing snapshot refreshes). ' +
        'upsert: [{ id?, from, to, status?, match?, site?, lang?, enabled?, note? }] creates, or changes the redirect with id. delete: [ids]. ' +
        'import: { csv (header from,to,status,match,site,lang,note) | redirects | fromType (published documents of a redirect type with source/destination/permanent; fields maps other names), mode: merge (default, by source) | replace (also deletes manual redirects not in it) }. ' +
        'Every part is checked first (a dry run of each); nothing is written when one fails. Loops are refused (redirect_loop); chains and a source that is a published page (redirect_shadows_page) are warnings. ' +
        'dryRun: true first; delete and import mode replace need confirm: true.',
      inputSchema: obj({
        upsert: { type: 'array', maxItems: 500, items: obj({ id: { type: 'string', description: 'Change this redirect (rdr_…); omit to create' }, ...redirect }, []) },
        delete: { type: 'array', maxItems: 1000, items: { type: 'string' }, description: 'Redirect ids (list_redirects)' },
        import: obj({ csv: { type: 'string' }, redirects: { type: 'array', items: { type: 'object' } }, fromType: { type: 'string' }, fields: { type: 'object' }, mode: { type: 'string', enum: ['merge', 'replace'] } }),
        dataset, dryRun,
      }),
      run: async (a, ctx) => {
        const upsert = Array.isArray(a.upsert) ? a.upsert as Record<string, unknown>[] : []
        const del = Array.isArray(a.delete) ? a.delete as unknown[] : []
        const imp = a.import && typeof a.import === 'object' ? a.import as Record<string, unknown> : null
        if (!upsert.length && !del.length && !imp) throw new SepareError(400, 'bad_request', 'Pass upsert, delete or import', { hint: '{ "upsert": [{ "from": "/old", "to": "/new" }], "dryRun": true }; list_redirects shows the ids to change or delete' })
        if (del.some((x) => typeof x !== 'string' || !x)) throw new SepareError(400, 'bad_request', 'delete must be a list of redirect ids', { hint: 'list_redirects shows the ids' })
        const base = redirectsPath(ctx)
        const as = ctx.access.principal
        const run = async (dryRun: boolean) => {
          const out: Record<string, unknown> = {}
          if (imp) out.import = await callApi(app, as, { method: 'POST', path: `${base}/import`, body: { ...imp, dryRun } })
          if (upsert.length) {
            out.upsert = []
            for (const u of upsert) {
              const { id, ...body } = u
              const r = await callApi(app, as, id ? { method: 'PATCH', path: `${base}/${encodeURIComponent(String(id))}`, body: { ...body, dryRun } } : { method: 'POST', path: base, body: { ...body, dryRun } })
              const shadowed = r?.redirect ? redirectReport(app, ctx.project, ctx.ds, [r.redirect]).shadowed : []
              ;(out.upsert as unknown[]).push(shadowed.length ? { ...r, warnings: [...(r.warnings ?? []), ...shadowed] } : r)
            }
          }
          if (del.length) out.delete = await callApi(app, as, { method: 'POST', path: `${base}/delete`, body: { ids: del, dryRun } })
          return out
        }
        // Check every part before writing any (the routes write one at a time).
        const checked = await run(true)
        return a.dryRun === true ? { dryRun: true, ...checked } : { dryRun: false, ...(await run(false)) }
      },
    },
  ]
})
