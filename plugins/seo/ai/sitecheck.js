// "Check my site": fetch the website's /llms.txt (or /llms-full.txt) server-side and compare it with what the plugin
// generates. Only the project's own site origins (Settings › Websites) are ever fetched: the URL is built from the
// site's configured URL, never from the request, and ctx.fetch is narrowed to that host. The core outbound guard
// refuses private and loopback addresses unless the operator allows them (SEPARE_ALLOW_PRIVATE_NETWORK).
import { SeoError } from '../server/error.js'
import { siteOf } from './engine.js'
import { buildFull, buildLlms } from './llms.js'
import { diffLines, unifiedDiff } from '../studio/ai/lib/diff.js'

const TIMEOUT_MS = 8000
const UA = 'SepareGeoCheck/1.0 (llms.txt site check)'

const normalize = (s) => String(s ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trim()

/** What each result means and what to do about it. */
const EXPLAIN = {
  match: { title: 'The website serves the current file', fix: [] },
  stale: {
    title: 'The website serves an older copy',
    fix: [
      'The website caches the file (createSeo revalidate, 300 s by default, plus the CDN). It refreshes on its own within that time.',
      'To refresh at once after a publish, revalidate the cache tag separe:<project>:geo (the revalidate webhook of the example site does it), or lower revalidate.',
    ],
  },
  differs: {
    title: 'The website serves a different file',
    fix: [
      'Another file answers at this URL: a static public/llms.txt, another generator or a route that does not proxy the plugin.',
      'Remove it and serve the plugin\'s file (see "Serve on your site"): app/llms.txt/route.ts with export const GET = geo.llmsTxt.',
    ],
  },
  missing: { title: 'The website has no file at this URL', fix: ['Add the route from "Serve on your site" and deploy the website.'] },
  redirect: { title: 'The website redirects this URL', fix: ['Agents follow redirects, but serve the file at the canonical origin you configured for the site (Settings › Websites), or update the site URL to the final origin.'] },
  error: { title: 'The website answered with an error', fix: ['Open the URL in a browser and check the website\'s logs; the route must fetch the plugin\'s file with a read token for a private dataset.'] },
  unreachable: { title: 'The website could not be reached', fix: ['Check that the site URL under Settings › Websites is right and the website is online.'] },
  timeout: { title: 'The website did not answer in time', fix: [`It must answer within ${TIMEOUT_MS / 1000} s. Check the website and its cache.`] },
  blocked: { title: 'The site URL points to a private address', fix: ['The server does not fetch private or local addresses (localhost, 10.x, 192.168.x). Check a deployed site, or let the operator set SEPARE_ALLOW_PRIVATE_NETWORK=1 for local development.'] },
  too_large: { title: 'The file is larger than the check reads', fix: ['Lower the llms-full.txt size cap, or check llms.txt instead.'] },
  off: { title: 'The file is turned off in the plugin', fix: ['Turn it on (AI visibility), or remove the route from the website.'] },
}

/**
 * Check what the website serves at /llms.txt (`file: "llms"`) or /llms-full.txt (`file: "full"`) for a site (and
 * language: `?lang=` for a language other than the site's default). Returns `{ status, ok, url, httpStatus,
 * contentType, contentTypeOk, cacheControl, age, bytes, expectedBytes, similarity, diff, title, fix }`.
 */
export async function checkSite(ctx, ref = {}) {
  const file = ref.file === 'full' ? 'full' : 'llms'
  const site = siteOf(ctx, { site: ref.site, lang: ref.lang })
  if (!site.baseUrl) throw new SeoError(422, 'seo_no_site_url', `The site ${site.id ?? ''} has no URL`.replace('  ', ' '), 'Set the website\'s URL under Settings › Websites; the check fetches <site URL>/llms.txt')
  if (typeof ctx.fetch !== 'function') throw new SeoError(501, 'seo_check_unavailable', 'This server cannot make outbound requests for plugins', 'Update Separe (plugin API 2 provides ctx.fetch)')
  const path = file === 'full' ? '/llms-full.txt' : '/llms.txt'
  const url = `${site.baseUrl}${path}${ref.lang && ref.lang !== site.defaultLanguage ? `?lang=${encodeURIComponent(site.lang)}` : ''}`
  const host = new URL(site.baseUrl).hostname.toLowerCase()

  let expected = null
  try {
    expected = file === 'full' ? (await buildFull(ctx, { site: site.id ?? undefined, lang: site.lang })).text : (await buildLlms(ctx, { site: site.id ?? undefined, lang: site.lang })).text
  } catch (e) {
    if (!(e instanceof SeoError) || !['seo_llms_off', 'seo_llms_full_off'].includes(e.code)) throw e
  }
  const base = { site: site.id, lang: site.lang, file, url, expectedBytes: expected === null ? null : new TextEncoder().encode(expected).length }
  const result = (status, extra = {}) => ({ ...base, status, ok: status === 'match' || (status === 'missing' && expected === null), ...EXPLAIN[status], ...extra })

  const started = Date.now()
  let res
  try {
    res = await ctx.fetch(url, {
      method: 'GET', timeoutMs: TIMEOUT_MS, maxBytes: file === 'full' ? 9 * 1024 * 1024 : 1024 * 1024, allowedHosts: [host],
      headers: { accept: 'text/plain, text/markdown;q=0.9, */*;q=0.1', 'user-agent': UA },
    })
  } catch (e) {
    const code = e?.code
    const map = { private_address: 'blocked', plugin_fetch_timeout: 'timeout', plugin_fetch_failed: 'unreachable', too_large: 'too_large' }
    if (map[code]) return result(map[code], { error: { code, message: e.message } })
    throw e
  }
  const ms = Date.now() - started
  const headers = {
    httpStatus: res.status, contentType: res.headers.get('content-type') ?? null, cacheControl: res.headers.get('cache-control') ?? null,
    age: res.headers.get('age') ?? null, etag: res.headers.get('etag') ?? null, ms,
  }
  if (res.status >= 300 && res.status < 400) return result('redirect', { ...headers, location: res.headers.get('location') ?? null })
  if (res.status === 404 || res.status === 410) return expected === null ? result('off', { ...headers, ok: true }) : result('missing', headers)
  if (res.status >= 400) return result('error', headers)
  const body = await res.text()
  const contentTypeOk = /^text\/(plain|markdown)\b/i.test(headers.contentType ?? '')
  const extra = { ...headers, contentTypeOk, bytes: new TextEncoder().encode(body).length }
  const warnings = contentTypeOk ? [] : [`The content type is ${headers.contentType ?? 'missing'}; serve text/plain; charset=utf-8.`]
  if (/^\s*<(!doctype|html)/i.test(body)) return result('differs', { ...extra, warnings: [...warnings, 'The website answers with an HTML page (a catch-all route?), not the text file.'] })
  if (expected === null) return result('off', { ...extra, warnings: [...warnings, 'The plugin has this file turned off, but the website still serves one.'] })
  const a = normalize(body)
  const b = normalize(expected)
  if (a === b) return result('match', { ...extra, similarity: 1, ...(warnings.length ? { warnings } : {}) })
  const d = diffLines(a, b)
  const similarity = Math.round((d.unchanged / Math.max(1, Math.max(a.split('\n').length, b.split('\n').length))) * 100) / 100
  const sameHead = a.split('\n')[0] === b.split('\n')[0]
  const diff = unifiedDiff(d).split('\n').slice(0, 80).join('\n')
  return result(sameHead && similarity >= 0.5 ? 'stale' : 'differs', { ...extra, similarity, diff, ...(warnings.length ? { warnings } : {}) })
}
