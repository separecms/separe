// docs/self-hosting/known-limits.md states the limits of the running code: every limit on the page is read here from the
// code that sets it, and the capacity table from the measured sizing in performance-and-caching.md. A changed limit fails
// this test until the page says the new value.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ENV } from '../src/config.ts'
import { MAX_QUERY_LENGTH } from '../src/query/index.ts'
import { ANONYMOUS_QUERY_BUDGET } from '../src/server/routes/data.ts'
import { GRAPHQL_LIMITS } from '../src/graphql/limits.ts'
import { MAX_LIST } from '../src/graphql/model.ts'
import { MAX_PAGE_SIZE } from '../src/lib/paging.ts'
import { MAX_REACH } from '../src/search/service.ts'
import { REAUTH_DAYS } from '../src/auth/sso/store.ts'
import { MAIL_LIMITS } from '../src/auth/sso/sign-in.ts'
import { MAX_WRITE_FILTER } from '../src/auth/write-scope.ts'
import { MAX_BULK, MAX_BULK_AI } from '../src/content/bulk.ts'
import { MAX_BULK_VERSIONS } from '../src/releases/service.ts'
import { MAX_DOCUMENT_DEPTH } from '../src/content/write.ts'
import { MAX_TREE_NODES } from '../src/tree/service.ts'
import { MAX_FOLDERS, MAX_FOLDER_DEPTH } from '../src/media/folders.ts'
import { MAX_ZIP_BYTES, MAX_ZIP_ENTRIES } from '../src/media/zip.ts'
import { PREVIEW_LINK_LIMITS } from '../src/preview-links/service.ts'
import { ZIP_LIMITS } from '../src/preview-links/files.ts'
import { LOGGING_LIMIT_DEFAULTS } from '../src/activity/limits.ts'
import { ANALYTICS_TUNING } from '../src/analytics/settings.ts'
import { READER_LIMITS } from '../src/analytics/sqlite/reader.ts'
import { OUTBOX_LIMITS } from '../src/analytics/outbox.ts'
import { SERVER_LIMITS } from '../src/mcp-servers/model.ts'

const { MAX_TEMPLATES } = await import('../plugins/seo/studio/lib/templates.js' as string)
const { RENDER_LIMITS } = await import('../plugins/seo/cards/draw.js' as string)
const { CACHE_LIMITS } = await import('../plugins/seo/cards/cache.js' as string)

const read = (path: string) => readFileSync(join(import.meta.dirname, '..', path), 'utf8')
const PAGE = 'docs/self-hosting/known-limits.md'
const page = read(PAGE)
const n = (v: number) => v.toLocaleString('en-US')
/** The section of a page under a heading, up to the next heading of any level. */
const section = (text: string, heading: string) => text.split(`\n${heading}\n`)[1]!.split(/\n#{2,} /)[0]!

/** A limit that is no exported constant: the number in the source line that applies it. */
function inSource(path: string, pattern: RegExp): number {
  const m = pattern.exec(read(path))
  assert.ok(m, `${path} has no ${pattern}: the limit moved. Point this test at the code that sets it now`)
  return Number(m[1]!.replaceAll('_', ''))
}
/** The default of a variable, with its name as the page shows it. */
const byEnv = (name: keyof typeof ENV, unit: string) => `${n(ENV[name].default as number)}${unit} (\`${name}\`)`

const LIMITS: Record<string, string> = {
  'Query text': `${n(MAX_QUERY_LENGTH)} characters`,
  'One query parameter': `${inSource('src/content/views.ts', /n > ([\d_]+)\) throw new SepareError\(400, 'param_too_large'/) / 1024} KB`,
  'Work of one query': byEnv('SEPARE_QUERY_BUDGET', ' steps'),
  'Result of one query': byEnv('SEPARE_QUERY_MAX_RESULT_MB', ' MB'),
  'Uncached queries without a token': `${ANONYMOUS_QUERY_BUDGET.burstMs / 1000} s of evaluation per network, refilled at ${ANONYMOUS_QUERY_BUDGET.refillMsPerSecond} ms a second`,
  'Rows of one page in a paged list': n(MAX_PAGE_SIZE),
  'Search results that pages can reach': n(MAX_REACH),
  'Text of a GraphQL operation': `${n(GRAPHQL_LIMITS.document)} characters`,
  'Items of one GraphQL list': n(MAX_LIST),
  'Levels of fields in a GraphQL operation': n(GRAPHQL_LIMITS.depth),
  'Fields of a GraphQL operation': `${n(GRAPHQL_LIMITS.fields)}, and ${GRAPHQL_LIMITS.aliases} aliases`,
  'Cost of a GraphQL operation': `${n(GRAPHQL_LIMITS.cost)} (its fields times the items of their lists)`,
  'Request body': byEnv('SEPARE_MAX_BODY_MB', ' MB'),
  'Actions in one request': n(inSource('src/releases/actions.ts', /list\.length > ([\d_]+)\) throw new SepareError\(413/)),
  'Documents in one bulk action': n(MAX_BULK),
  'Documents in one bulk action that runs an AI action': n(MAX_BULK_AI),
  'Documents added to a release in one call': n(MAX_BULK_VERSIONS),
  'Filter of a write scope': `${n(MAX_WRITE_FILTER)} characters`,
  'Nesting inside a document': `${MAX_DOCUMENT_DEPTH} levels`,
  'Pages in one answer of a page tree': n(MAX_TREE_NODES),
  'Import archive': byEnv('SEPARE_MAX_IMPORT_MB', ' MB'),
  'Image upload': byEnv('SEPARE_MAX_IMAGE_MB', ' MB'),
  'Pixels of an image': `${inSource('src/media/media.ts', /limitInputPixels: ([\de]+)/) / 1e6} megapixels`,
  'File upload and import from a URL': byEnv('SEPARE_MAX_FILE_MB', ' MB'),
  'Output of an image transform': `${n(inSource('src/media/media.ts', /MAX_OUTPUT_SIDE = ([\d_]+)/))} px a side and ${inSource('src/media/media.ts', /MAX_OUTPUT_PIXELS = ([\de]+)/) / 1e6} megapixels`,
  'Share cards drawn at once': String(RENDER_LIMITS.atOnce),
  'Share cards waiting to be drawn': `${RENDER_LIMITS.waiting}, nobody longer than ${RENDER_LIMITS.waitMs / 1000} s`,
  'Share cards kept on the disk': `${n(CACHE_LIMITS.projectFiles)} of a project and ${CACHE_LIMITS.serverBytes / 1024 ** 3} GB on the server`,
  'Share card templates made in the Studio': `${MAX_TEMPLATES} in a project`,
  'Media folders of a dataset': `${n(MAX_FOLDERS)}, up to ${MAX_FOLDER_DEPTH} levels deep`,
  'ZIP download': `${n(MAX_ZIP_ENTRIES)} files and ${MAX_ZIP_BYTES / 1024 ** 3} GB`,
  'Files shared by one preview link': `${PREVIEW_LINK_LIMITS.files}, up to ${ZIP_LIMITS.bytes / 1024 ** 3} GB as one ZIP`,
  'ZIP archives of preview links sent at once': `${ZIP_LIMITS.running}, up to ${ZIP_LIMITS.perLink} of one link`,
  'Open at once on the server': byEnv('SEPARE_LIVE_MAX_CONNECTIONS', ''),
  'Open at once per client': byEnv('SEPARE_LIVE_MAX_PER_CLIENT', ''),
  'Request logs of all projects together': `${LOGGING_LIMIT_DEFAULTS.analytics.maxLogGb} GB, set in Server admin › Activity › Limits`,
  'Requests logged one by one': `${ANALYTICS_TUNING.maxLogRate} a second per project`,
  'Time of one report': `${READER_LIMITS.runMs / 1000} s`,
  'Links to confirm an address, to one address': `${MAIL_LIMITS.address[0].limit} an hour, ${MAIL_LIMITS.address[1].limit} a day`,
  'Links to confirm an address, for one person of the provider': `${MAIL_LIMITS.person[0].limit} an hour, ${MAIL_LIMITS.person[1].limit} a day`,
  'Sign in at the provider again after': `${REAUTH_DAYS.default} days, set per organization from ${REAUTH_DAYS.min} to ${REAUTH_DAYS.max}`,
  'Reports in line': `${READER_LIMITS.queue}, nobody longer than ${READER_LIMITS.waitMs / 1000} s`,
  'Request log kept in memory while Postgres is away': `${OUTBOX_LIMITS.logSize / 1024 ** 2} MB`,
  'Rows of counts kept in memory while Postgres is away': n(OUTBOX_LIMITS.rows),
  'Custom MCP servers of a project': n(SERVER_LIMITS.perProject),
  'Tokens of one custom MCP server': n(SERVER_LIMITS.tokens),
  'Life of a token of a custom MCP server': `${SERVER_LIMITS.tokenDefaultDays} days, set from 1 to ${SERVER_LIMITS.tokenDays}`,
  'Requests of one token or connection to a custom MCP server': `${SERVER_LIMITS.perMinute.default} a minute, set from ${SERVER_LIMITS.perMinute.min} to ${SERVER_LIMITS.perMinute.max}`,
  'Document types of one custom MCP server': n(SERVER_LIMITS.types),
  'Condition on a type of a custom MCP server': `${n(SERVER_LIMITS.filter)} characters`,
  'People named on one custom MCP server': n(SERVER_LIMITS.people),
}

test('known limits: every limit on the page is the one the code applies', () => {
  const stated = Object.fromEntries([...page.matchAll(/^- \*\*([^*]+):\*\* (.+)$/gm)].map((m) => [m[1]!, m[2]!]))
  assert.deepEqual(stated, LIMITS, `${PAGE} and the code differ. Write the value of the code on the page; a new limit there gets its line in LIMITS here`)
})

test('known limits: the capacity table repeats the measured sizing', () => {
  const measured = read('docs/self-hosting/performance-and-caching.md')
  assert.match(measured, /about 4 GB by default on a 64-bit machine with 16 GB or more/, 'the server memory of the first row')
  const sizing = measured.split('\n').filter((l) => /^- \*\*.*heap.*\*\* about [\d,]+ articles/.test(l))
  const rows = [...section(page, '## Capacity').matchAll(/^\| ([\d,]+) \| (\d+ GB)[^|]*\| (\d+ GB) \|$/gm)]
  assert.equal(rows.length, sizing.length, 'one row per line of the sizing for news content')
  for (const [i, [, articles, heap, server]] of rows.entries()) {
    assert.ok(sizing[i]!.includes(`about ${articles} articles`) && sizing[i]!.includes(heap!), `${articles} articles with ${heap}: performance-and-caching.md says "${sizing[i]}"`)
    if (/GB server/.test(sizing[i]!)) assert.ok(sizing[i]!.includes(`a ${server} server`), `${server}: "${sizing[i]}"`)
  }
})
