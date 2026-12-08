// `defineLive()` from separe/next/live as a Next app loads it: <SepareLive/> must get everything the client half needs
// (a missing `dataset` turns live content off without a word), and nothing more than that reaches the browser.
// `react` and `next/navigation` are peer dependencies of the host app, so the test stands in for them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { createClient } from '../sdk/index.js'
import { liveProps, createFetchHelpers } from '../sdk/next/fetch.js'
import { sleep } from '../sdk/internal/http.js'

const STUBS: Record<string, string> = {
  react: 'export const createElement = (type, props) => ({ type, props }); export const useEffect = () => {}; export const useRef = () => ({ current: null })',
  'next/navigation': 'export const useRouter = () => ({ refresh() {}, push() {} })',
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier in STUBS) return { url: `data:text/javascript,${encodeURIComponent(STUBS[specifier])}`, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})

const config = { apiHost: 'https://cms.example.com/', projectId: 'p1', dataset: 'staging', apiVersion: '2026-11-01', token: 'server-secret', requestTagPrefix: 'website' }

test('defineLive: <SepareLive/> gets the project, dataset, API version and tag prefix; the server token never does', async () => {
  const { defineLive, SepareLiveClient } = await import('../sdk/next/live.js')
  const client = createClient(config)
  const render = async (draft: boolean, extra: Record<string, unknown> = {}, props?: Record<string, unknown>) => {
    const { SepareLive } = defineLive({ client, serverToken: 'server-read', browserToken: 'browser-read', draftMode: async () => ({ isEnabled: draft }), ...extra } as never)
    return (await (SepareLive as (p?: unknown) => Promise<{ type: unknown; props: Record<string, unknown> }>)(props))
  }

  const published = await render(false)
  assert.equal(published.type, SepareLiveClient)
  // The client half starts only with apiHost, projectId and dataset (sdk/next/live-client.js).
  assert.equal(published.props.apiHost, 'https://cms.example.com')
  assert.equal(published.props.projectId, 'p1')
  assert.equal(published.props.dataset, 'staging')
  assert.equal(published.props.apiVersion, '2026-11-01')
  assert.equal(published.props.requestTagPrefix, 'website')
  assert.equal(published.props.includeDrafts, false)
  assert.equal(published.props.token, undefined, 'no token outside draft mode')
  assert.equal(typeof published.props.revalidate, 'function')
  assert.ok(!JSON.stringify(published.props).includes('server-'), 'neither the client token nor serverToken is a prop')

  const draft = await render(true)
  assert.equal(draft.props.includeDrafts, true)
  assert.equal(draft.props.token, 'browser-read', 'draft mode: the browser token only')
  assert.ok(!JSON.stringify(draft.props).includes('server-'))

  // A custom tag prefix reaches the client half (it revalidates under the same prefix as separeFetch tags); props win.
  assert.equal((await render(false, { tagPrefix: 'acme' })).props.tagPrefix, 'acme')
  assert.equal((await render(false, {}, { debounceMs: 500, dataset: 'other' })).props.dataset, 'other')
})

test('liveProps: exactly the fields of the client <SepareLive/>', () => {
  const cfg = createClient({ ...config, useProjectHostname: true, apiHost: 'https://example.com' }).config()
  assert.deepEqual(Object.keys(liveProps(cfg, { draft: false, browserToken: 'b' })).sort(), ['apiHost', 'apiVersion', 'dataset', 'includeDrafts', 'projectId', 'requestTagPrefix', 'tagPrefix', 'token', 'useProjectHostname'])
  assert.equal(liveProps(cfg, { draft: true }).includeDrafts, false, 'draft mode without a browser token listens to published events')
})

test('sleep: the abort listener goes with the timer (a live stream reconnects for days on one signal)', async () => {
  const ac = new AbortController()
  let listeners = 0
  const add = ac.signal.addEventListener.bind(ac.signal), remove = ac.signal.removeEventListener.bind(ac.signal)
  ac.signal.addEventListener = ((...a: Parameters<typeof add>) => { listeners++; add(...a) }) as typeof add
  ac.signal.removeEventListener = ((...a: Parameters<typeof remove>) => { listeners--; remove(...a) }) as typeof remove
  for (let i = 0; i < 5; i++) await sleep(1, ac.signal)
  assert.equal(listeners, 0)
  const pending = sleep(60_000, ac.signal)
  ac.abort()
  await pending // resolves at once
  await sleep(60_000, ac.signal) // an aborted signal never waits
})

test('client: writes and uploads are never cached (cache: no-store), like every other non-read request', async () => {
  const seen: RequestInit[] = []
  const client = createClient({ ...config, fetch: async (_url: string, init: RequestInit) => { seen.push(init); return new Response(JSON.stringify({ transactionId: 't', results: [], document: { _id: 'a' } }), { status: 200 }) } } as never)
  await client.mutate([{ createOrReplace: { _id: 'a', _type: 'post' } }])
  await client.assets.upload('file', new Blob(['x']), { filename: 'x.txt' })
  assert.deepEqual(seen.map((i) => i.cache), ['no-store', 'no-store'])
})

test('TES-601: separeFetch reads published content with the server token; never drafts outside draft mode', async () => {
  const seen: { url: string; init: RequestInit }[] = []
  const client = createClient({ ...config, token: undefined, useCdn: true, fetch: async (url: string, init: RequestInit) => { seen.push({ url, init }); return new Response(JSON.stringify({ result: [] }), { status: 200, headers: url.includes('visibility=public') ? { 'separe-visibility': 'public' } : {} }) } } as never)
  let draft = false
  const { separeFetch } = createFetchHelpers({ client, serverToken: 'server-read', draftMode: async () => ({ isEnabled: draft }) } as never)
  const auth = (i: number) => new Headers(seen[i].init.headers).get('authorization')
  await separeFetch({ query: '*[_type == "post"]' })
  assert.equal(auth(0), 'Bearer server-read')
  assert.match(seen[0].url, /perspective=published/)
  assert.match(seen[0].url, /visibility=public/, 'the public view: what the token reads beyond it never reaches a public page')
  assert.equal(seen[0].init.cache, 'force-cache', 'still in Next\'s data cache, tagged')
  assert.ok((seen[0].init as any).next.tags.some((t: string) => t.endsWith(':type:post')))
  await separeFetch({ query: '*[_type == "post"]', perspective: 'published' })
  assert.equal(auth(1), 'Bearer server-read')
  // Another perspective outside draft mode stays anonymous (the server refuses it): drafts never reach the data cache.
  await separeFetch({ query: '*[_type == "post"]', perspective: 'drafts' })
  assert.equal(auth(2), null)
  assert.match(seen[2].url, /perspective=drafts/)
  assert.doesNotMatch(seen[2].url, /visibility=/)
  // Draft mode as before: the token, the Studio's perspective, no cache.
  draft = true
  await separeFetch({ query: '*[_type == "post"]' })
  assert.equal(auth(3), 'Bearer server-read')
  assert.equal(seen[3].init.cache, 'no-store')
  // Without a server token, published queries stay anonymous.
  const anon = createFetchHelpers({ client, draftMode: async () => ({ isEnabled: false }) } as never)
  await anon.separeFetch({ query: '*[_type == "post"]' })
  assert.equal(auth(4), null)
})

