// TES-388 (0.40): social embeds. Provider detection and original embeds (separe/embed), the resolver's snapshot per
// network from recorded-shape answers (no network: the transport is stubbed), the Meta app token (project, env and
// instance; sealed, write-only, admins only), the "social" preset in field validation, the MCP tools and the consent card.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-social-embeds-0123456789'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { fieldServices } from '../src/server/routes/fields.ts'
import { EmbedResolver, readMarkup, readJsonLdPost, isoDate, META_GRAPH, UpstreamError } from '../src/media/embed.ts'
import { embedProvider, embedPostId, embedOriginal, expandProviders, embedCard, embedCardHTML, SOCIAL_PROVIDERS, EMBED_FIELDS } from '../sdk/embed.js'
import { embedToHTML } from '../sdk/portable-text-blocks.js'
import { EMBED_PROVIDERS } from '../sdk/embed.js'
import { PROVIDER_NAMES } from '../admin/src/fields/pt/block-preview.ts'

const enc = (v: unknown) => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v))
type Fetch = (url: string, req: { headers: Record<string, string> }) => Promise<{ bytes: Uint8Array; contentType?: string }>

// ---------------------------------------------------------------- recorded answer shapes (trimmed)
const ANSWERS: Record<string, unknown> = {
  'https://publish.x.com/oembed': {
    url: 'https://twitter.com/separe/status/1856000000000000001', author_name: 'Separe CMS', author_url: 'https://twitter.com/separe', provider_name: 'Twitter', type: 'rich', width: 550,
    html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Social embeds &amp; snapshots are here.<br><br>No scripts until you click. <a href="https://t.co/abc">pic.twitter.com/abc</a></p>&mdash; Separe CMS (@separe) <a href="https://twitter.com/separe/status/1856000000000000001?ref_src=twsrc%5Etfw">November 14, 2026</a></blockquote>\n<script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>\n',
  },
  'https://www.tiktok.com/oembed': {
    version: '1.0', type: 'video', title: 'How we test embeds #cms', author_url: 'https://www.tiktok.com/@separe', author_name: 'Separe', author_unique_id: 'separe', provider_name: 'TikTok',
    thumbnail_url: 'https://p16-sign.tiktokcdn.com/thumb.jpeg', thumbnail_width: 576, thumbnail_height: 1024,
    html: '<blockquote class="tiktok-embed" cite="https://www.tiktok.com/@separe/video/7300000000000000001" data-video-id="7300000000000000001" style="max-width: 605px;min-width: 325px;"><section><a target="_blank" title="@separe" href="https://www.tiktok.com/@separe?refer=embed">@separe</a></section></blockquote> <script async src="https://www.tiktok.com/embed.js"></script>',
  },
  'https://graph.threads.com/v1.0/oembed': {
    type: 'rich', version: '1.0', provider_name: 'Threads', provider_url: 'https://www.threads.com/', width: 658,
    html: '<blockquote class="text-post-media" data-text-post-permalink="https://www.threads.com/@separe/post/DAbCdEf" data-text-post-version="0"><a href="https://www.threads.com/@separe/post/DAbCdEf">Post by @separe</a></blockquote><script async src="https://www.threads.com/embed.js"></script>',
  },
  'https://embed.bsky.app/oembed': {
    type: 'rich', version: '1.0', author_name: 'Separe (@separe.dev)', author_url: 'https://bsky.app/profile/separe.dev', provider_name: 'Bluesky Social', width: 600,
    html: '<blockquote class="bluesky-embed" data-bluesky-uri="at://did:plc:abc123/app.bsky.feed.post/3kxyz" data-bluesky-cid="bafyrei"><p lang="en">Cards first, scripts on click.<br><br><a href="https://bsky.app/profile/did:plc:abc123/post/3kxyz?ref_src=embed">[image or embed]</a></p>&mdash; Separe (<a href="https://bsky.app/profile/did:plc:abc123?ref_src=embed">@separe.dev</a>) <a href="https://bsky.app/profile/did:plc:abc123/post/3kxyz?ref_src=embed">November 14, 2026 at 9:30 AM</a></blockquote><script async src="https://embed.bsky.app/static/embed.js" charset="utf-8"></script>',
  },
  'https://www.reddit.com/oembed': {
    type: 'rich', version: '1.0', title: 'Headless CMS with social cards', author_name: 'separe_dev', provider_name: 'reddit',
    html: '<blockquote class="reddit-embed-bq" style="height:500px" data-embed-height="740"><a href="https://www.reddit.com/r/webdev/comments/1abcde/headless_cms/">Headless CMS with social cards</a><br> by<a href="https://www.reddit.com/user/separe_dev/">u/separe_dev</a> in<a href="https://www.reddit.com/r/webdev/">webdev</a></blockquote><script async src="https://embed.reddit.com/widgets.js" charset="UTF-8"></script>',
  },
  [`${META_GRAPH}/instagram_oembed`]: {
    version: '1.0', provider_name: 'Instagram', provider_url: 'https://www.instagram.com/', type: 'rich', width: 658,
    html: '<blockquote class="instagram-media" data-instgrm-captioned data-instgrm-permalink="https://www.instagram.com/p/C1a2b3c4d5e/?utm_source=ig_embed" data-instgrm-version="14"><div><p style="margin:8px 0 0 0;"><a href="https://www.instagram.com/p/C1a2b3c4d5e/?utm_source=ig_embed" target="_blank">A post shared by Separe CMS (@separe.cms)</a></p></div></blockquote>',
  },
  [`${META_GRAPH}/oembed_post`]: {
    version: '1.0', provider_name: 'Facebook', type: 'rich', width: 552,
    html: '<div id="fb-root"></div><div class="fb-post" data-href="https://www.facebook.com/separe/posts/pfbid0abc" data-width="552"><blockquote cite="https://www.facebook.com/separe/posts/pfbid0abc" class="fb-xfbml-parse-ignore"><p>Separe 0.40 brings social embeds.</p>Posted by <a href="https://www.facebook.com/separe">Separe</a> on&nbsp;<a href="https://www.facebook.com/separe/posts/pfbid0abc">Friday, November 13, 2026</a></blockquote></div>',
  },
}
const LINKEDIN_PAGE = '<html><head><meta property="og:title" content="Separe on LinkedIn: Social embeds without tracking scripts"><meta property="og:description" content="Social embeds without tracking scripts. Cards first."><meta property="og:image" content="https://media.licdn.com/dms/image/post.jpg"></head></html>'
const PIN_PAGE = '<html><head><meta property="og:title" content="Moodboard: editorial layouts"><meta property="og:description" content="Editorial layouts for long reads"><meta property="og:image" content="https://i.pinimg.com/736x/aa/bb.jpg"></head></html>'
const MASTODON_STATUS = {
  id: '113500000000000001', created_at: '2026-11-14T08:15:00.000Z', spoiler_text: '', content: '<p>Federated posts &amp; cards.</p><p>Second paragraph <a href="https://example.org">link</a></p>',
  account: { username: 'jan', acct: 'jan', display_name: 'Jan', url: 'https://93.184.216.34/@jan' },
  media_attachments: [{ type: 'image', preview_url: 'https://93.184.216.34/media/small.jpg' }],
}

const seen: { url: string; headers: Record<string, string> }[] = []
function stub(extra: Record<string, string | { status: number; body?: string } | Error> = {}): Fetch {
  return async (url, req) => {
    seen.push({ url, headers: req.headers })
    for (const [k, v] of Object.entries(extra)) {
      if (!url.startsWith(k)) continue
      if (typeof v === 'string') return { bytes: enc(v), contentType: 'text/html' }
      if (v instanceof Error) throw v
      throw new UpstreamError(v.status, v.body)
    }
    const key = Object.keys(ANSWERS).find((k) => url.startsWith(`${k}?`))
    if (key) return { bytes: enc(ANSWERS[key]), contentType: 'application/json' }
    throw new Error(`unexpected fetch ${url}`)
  }
}

// ---------------------------------------------------------------- detection (separe/embed)

test('provider detection, the social preset and post ids', () => {
  const cases: [string, string, string | undefined][] = [
    ['https://x.com/separe/status/1856000000000000001', 'x', '1856000000000000001'],
    ['https://mobile.twitter.com/separe/status/42', 'x', '42'],
    ['https://www.instagram.com/p/C1a2b3c4d5e/', 'instagram', 'C1a2b3c4d5e'],
    ['https://www.instagram.com/reel/C9x/?igsh=1', 'instagram', 'C9x'],
    ['https://www.facebook.com/separe/posts/pfbid0abc', 'facebook', undefined],
    ['https://fb.watch/abc/', 'facebook', undefined],
    ['https://www.tiktok.com/@separe/video/7300000000000000001', 'tiktok', '7300000000000000001'],
    ['https://www.threads.net/@separe/post/DAbCdEf', 'threads', 'DAbCdEf'],
    ['https://www.threads.com/@separe/post/DAbCdEf', 'threads', 'DAbCdEf'],
    ['https://bsky.app/profile/separe.dev/post/3kxyz', 'bluesky', undefined],
    ['https://www.linkedin.com/posts/separe_cms-activity-7262000000000000000-AbCd', 'linkedin', 'urn:li:activity:7262000000000000000'],
    ['https://www.linkedin.com/feed/update/urn:li:share:7262000000000000001/', 'linkedin', 'urn:li:share:7262000000000000001'],
    ['https://www.pinterest.com/pin/123456789012345678/', 'pinterest', '123456789012345678'],
    ['https://de.pinterest.com/pin/9876/', 'pinterest', '9876'],
    ['https://www.pinterest.co.uk/pin/my-board--555/', 'pinterest', '555'],
    ['https://www.reddit.com/r/webdev/comments/1abcde/headless_cms/', 'reddit', '1abcde'],
    ['https://mastodon.social/@jan/113500000000000001', 'mastodon', '113500000000000001'],
    ['https://fosstodon.org/@jan@mastodon.social/113500000000000002', 'mastodon', '113500000000000002'],
    ['https://social.example/users/jan/statuses/7', 'mastodon', '7'],
    ['https://youtu.be/dQw4w9WgXcQ', 'youtube', 'dQw4w9WgXcQ'],
  ]
  for (const [url, provider, id] of cases) {
    assert.equal(embedProvider(url), provider, url)
    assert.equal(embedPostId(url), id, url)
  }
  assert.equal(embedProvider('https://medium.com/@jan/a-post-1234abcd'), 'medium.com', 'a slug is not a Mastodon status id')
  assert.equal(embedProvider('https://www.example.com/page'), 'example.com')
  assert.equal(embedProvider('javascript:alert(1)'), undefined)
  assert.deepEqual(expandProviders(['social', 'youtube', 'x']), [...SOCIAL_PROVIDERS, 'youtube'])
  assert.equal(SOCIAL_PROVIDERS.length, 10)
  assert.ok(!EMBED_FIELDS.includes('html'))
  // The Studio's import-free block previews keep their own copy of the names.
  assert.deepEqual(PROVIDER_NAMES, Object.fromEntries(Object.entries(EMBED_PROVIDERS).map(([k, v]) => [k, v.name])))
})

test('original embeds are built from the URL and the post id only, from fixed hosts', () => {
  const x = embedOriginal({ url: 'https://x.com/separe/status/1856000000000000001', html: '<script>alert(1)</script>' })
  assert.equal(x?.type, 'script')
  assert.ok(x?.type === 'script' && x.script === 'https://platform.twitter.com/widgets.js' && x.html.includes('twitter.com/i/status/1856000000000000001') && !x.html.includes('alert'))
  const ig = embedOriginal('https://www.instagram.com/p/C1a2b3c4d5e/?a="><img src=x onerror=alert(1)>')
  assert.ok(ig?.type === 'script' && !ig.html.includes('<img'), 'the URL is escaped')
  assert.equal(embedOriginal('https://bsky.app/profile/separe.dev/post/3kxyz'), null, 'Bluesky needs the at:// URI')
  const bsky = embedOriginal({ url: 'https://bsky.app/profile/separe.dev/post/3kxyz', postId: 'at://did:plc:abc123/app.bsky.feed.post/3kxyz' })
  assert.ok(bsky?.type === 'script' && bsky.html.includes('data-bluesky-uri="at://did:plc:abc123/app.bsky.feed.post/3kxyz"'))
  assert.equal(embedOriginal({ url: 'https://bsky.app/profile/x/post/1', postId: 'at://did:plc:a/app.bsky.feed.post/1" onload="x' }), null)
  const li = embedOriginal('https://www.linkedin.com/posts/separe_cms-activity-7262000000000000000-AbCd')
  assert.deepEqual(li && li.type === 'iframe' && li.src, 'https://www.linkedin.com/embed/feed/update/urn:li:activity:7262000000000000000')
  const ms = embedOriginal('https://mastodon.social/@jan/113500000000000001')
  assert.equal(ms?.type === 'iframe' && ms.src, 'https://mastodon.social/@jan/113500000000000001/embed')
  assert.equal(embedOriginal('http://mastodon.social/@jan/1'), null, 'no plain-http iframes')
  const pin = embedOriginal('https://www.pinterest.com/pin/123/')
  assert.equal(pin?.type === 'iframe' && pin.src, 'https://assets.pinterest.com/ext/embed.html?id=123')
  const fb = embedOriginal('https://www.facebook.com/separe/posts/pfbid0abc')
  assert.ok(fb?.type === 'iframe' && fb.src.startsWith('https://www.facebook.com/plugins/post.php?href=https%3A%2F%2Fwww.facebook.com'))
  // TES-392: TikTok's own player iframe (what its oEmbed answers today), no script.
  const tt = embedOriginal('https://www.tiktok.com/@tiktok/video/7585780733428403486')
  assert.deepEqual(tt && tt.type === 'iframe' && [tt.src, tt.height, tt.width], ['https://www.tiktok.com/player/v1/7585780733428403486?music_info=1&description=1', 578, 325])
  assert.equal(embedOriginal({ url: 'https://vm.tiktok.com/ZMabc/', postId: '1" onload="x' }), null)
  const yt = embedOriginal('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
  assert.equal(yt?.type === 'iframe' && yt.src, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')
  assert.equal(embedOriginal('https://www.example.com/page'), null)
})

test('the consent card: escaped snapshot, no third-party URL before the click unless asked', () => {
  const value = { url: 'https://x.com/separe/status/1', provider: 'x', authorName: 'A <b>', authorHandle: 'separe', text: 'Hi <script>', publishedAt: '2026-11-14T00:00:00.000Z', thumbnailUrl: 'https://pbs.twimg.com/a.jpg', postId: '1' }
  const html = embedCardHTML(value, { locale: 'en-US' })
  assert.ok(html.includes('A &lt;b&gt;') && html.includes('Hi &lt;script&gt;') && !html.includes('<script'))
  assert.ok(html.includes('data-separe-embed') && html.includes('data-separe-embed-load') && html.includes('Show the X post'))
  assert.ok(!html.includes('pbs.twimg.com'), 'no thumbnail by default')
  assert.ok(embedCardHTML(value, { thumbnail: true }).includes('pbs.twimg.com/a.jpg'))
  assert.ok(embedCardHTML(value, { thumbnail: (u) => `https://site.test/img?u=${encodeURIComponent(u)}` }).includes('https://site.test/img?u=https%3A%2F%2Fpbs.twimg.com'))
  assert.ok(!embedCardHTML(value, { consent: false }).includes('data-separe-embed-load'))
  assert.ok(html.includes('Nov 14, 2026'))
  assert.equal(embedCard({ url: 'javascript:alert(1)' }), null)
  assert.equal(embedCard({ url: 'https://x.com/a/status/1', authorUrl: 'javascript:alert(1)' })?.authorUrl, '')
  assert.ok(embedToHTML({ url: 'https://www.instagram.com/p/x/', provider: 'instagram' }).includes('<figcaption>Instagram</figcaption>'))
})

// ---------------------------------------------------------------- the resolver

test('snapshot helpers: markup and dates', () => {
  assert.equal(isoDate('November 14, 2026'), '2026-11-14T00:00:00.000Z')
  assert.equal(isoDate('November 14, 2026 at 9:30 AM'), '2026-11-14T09:30:00.000Z')
  assert.equal(isoDate('pic.twitter.com/abc'), undefined)
  const m = readMarkup((ANSWERS['https://publish.x.com/oembed'] as { html: string }).html)
  assert.equal(m.text, 'Social embeds & snapshots are here.\n\nNo scripts until you click. pic.twitter.com/abc')
  assert.equal(m.handle, 'separe')
})

test('resolver: a snapshot per network', async () => {
  const r = new EmbedResolver(stub({ 'https://www.pinterest.com/oembed.json': { status: 503 }, 'https://www.pinterest.com/pin/': PIN_PAGE, 'https://www.linkedin.com/posts/': LINKEDIN_PAGE }))
  const get = async (url: string) => (await r.resolve(url, { providers: ['social'] })).embed

  const x = await get('https://x.com/separe/status/1856000000000000001')
  assert.equal(x.provider, 'x')
  assert.equal(x.text, 'Social embeds & snapshots are here.\n\nNo scripts until you click. pic.twitter.com/abc')
  assert.equal(x.authorName, 'Separe CMS'); assert.equal(x.authorHandle, 'separe'); assert.equal(x.authorUrl, 'https://twitter.com/separe')
  assert.equal(x.publishedAt, '2026-11-14T00:00:00.000Z'); assert.equal(x.postId, '1856000000000000001'); assert.equal(x.title, 'Separe CMS on X')

  const tt = await get('https://www.tiktok.com/@separe/video/7300000000000000001')
  assert.equal(tt.text, 'How we test embeds #cms'); assert.equal(tt.authorHandle, 'separe'); assert.equal(tt.postId, '7300000000000000001')
  assert.equal(tt.thumbnailUrl, 'https://p16-sign.tiktokcdn.com/thumb.jpeg'); assert.equal(tt.title, 'Separe on TikTok')

  const th = await get('https://www.threads.com/@separe/post/DAbCdEf')
  assert.equal(th.provider, 'threads'); assert.equal(th.authorHandle, 'separe'); assert.equal(th.postId, 'DAbCdEf'); assert.equal(th.title, 'Threads post')

  const bs = await get('https://bsky.app/profile/separe.dev/post/3kxyz')
  assert.equal(bs.text, 'Cards first, scripts on click.'); assert.equal(bs.authorHandle, 'separe.dev')
  assert.equal(bs.postId, 'at://did:plc:abc123/app.bsky.feed.post/3kxyz'); assert.equal(bs.publishedAt, '2026-11-14T09:30:00.000Z')
  assert.equal(embedOriginal(bs)?.type, 'script', 'the stored at:// URI makes the original loadable')

  const rd = await get('https://www.reddit.com/r/webdev/comments/1abcde/headless_cms/')
  assert.equal(rd.title, 'Headless CMS with social cards'); assert.equal(rd.authorName, 'separe_dev'); assert.equal(rd.postId, '1abcde')

  const li = await get('https://www.linkedin.com/posts/separe_cms-activity-7262000000000000000-AbCd')
  assert.equal(li.authorName, 'Separe'); assert.equal(li.text, 'Social embeds without tracking scripts. Cards first.')
  assert.equal(li.thumbnailUrl, 'https://media.licdn.com/dms/image/post.jpg'); assert.equal(li.postId, 'urn:li:activity:7262000000000000000')

  const pin = await get('https://www.pinterest.com/pin/123456789012345678/')
  assert.equal(pin.provider, 'pinterest'); assert.equal(pin.text, 'Editorial layouts for long reads'); assert.equal(pin.thumbnailUrl, 'https://i.pinimg.com/736x/aa/bb.jpg')

  // LinkedIn answers bots with HTTP 999: still a card with the post id (the original embed works), marked partial.
  const blocked = new EmbedResolver(stub({ 'https://www.linkedin.com/': { status: 999 } }))
  const r2 = await blocked.resolve('https://www.linkedin.com/feed/update/urn:li:share:7262000000000000001/')
  const li2 = r2.embed
  assert.equal(li2.provider, 'linkedin'); assert.equal(li2.postId, 'urn:li:share:7262000000000000001'); assert.equal(li2.title, 'LinkedIn post')
  assert.equal(r2.partial, true); assert.equal(r2.warning?.code, 'embed_provider_refused'); assert.equal(li2.fetchedAt, undefined, 'a refresh retries it')

  await assert.rejects(r.resolve('https://www.youtube.com/watch?v=dQw4w9WgXcQ', { providers: ['social'] }), (e: any) => e.code === 'embed_provider_not_allowed' && /tiktok/.test(e.hint))
})

test('resolver: Mastodon on any instance through the status API (SSRF guard first), oEmbed as the fallback', async () => {
  seen.length = 0
  const r = new EmbedResolver(stub({ 'https://93.184.216.34/api/v1/statuses/113500000000000001': JSON.stringify(MASTODON_STATUS) }))
  const m = (await r.resolve('https://93.184.216.34/@jan/113500000000000001')).embed
  assert.equal(seen[0].url, 'https://93.184.216.34/api/v1/statuses/113500000000000001')
  assert.equal(m.provider, 'mastodon'); assert.equal(m.authorName, 'Jan'); assert.equal(m.authorHandle, 'jan@93.184.216.34')
  assert.equal(m.text, 'Federated posts & cards.\n\nSecond paragraph link'); assert.equal(m.publishedAt, '2026-11-14T08:15:00.000Z')
  assert.equal(m.thumbnailUrl, 'https://93.184.216.34/media/small.jpg'); assert.equal(m.title, 'Jan on Mastodon')
  // Private instances are refused before any request.
  seen.length = 0
  await assert.rejects(new EmbedResolver(stub()).resolve('http://127.0.0.1/@jan/1'), (e: any) => e.code === 'private_address')
  await assert.rejects(new EmbedResolver(stub()).resolve('http://169.254.169.254/@jan/1'), (e: any) => e.code === 'private_address')
  assert.equal(seen.length, 0)
  // An instance that refuses the API (authorized fetch) still answers its oEmbed endpoint.
  const fb = new EmbedResolver(stub({ 'https://93.184.216.34/api/v1/': { status: 401 }, 'https://93.184.216.34/api/oembed': JSON.stringify({ author_name: 'Jan', author_url: 'https://93.184.216.34/@jan', html: '<iframe src="https://93.184.216.34/@jan/2/embed"></iframe>' }) }))
  const o = (await fb.resolve('https://93.184.216.34/@jan/2')).embed
  assert.equal(o.authorName, 'Jan'); assert.equal(o.postId, '2')
})

test('resolver: Meta (Instagram, Facebook) tokenless, with a token in the header, and the hint when refused', async () => {
  seen.length = 0
  const r = new EmbedResolver(stub())
  const ig = (await r.resolve('https://www.instagram.com/p/C1a2b3c4d5e/')).embed
  assert.ok(seen[0].url.startsWith(`${META_GRAPH}/instagram_oembed?omitscript=true&url=https%3A%2F%2Fwww.instagram.com`))
  assert.equal(seen[0].headers.authorization, undefined)
  assert.equal(ig.authorName, 'Separe CMS'); assert.equal(ig.authorHandle, 'separe.cms'); assert.equal(ig.postId, 'C1a2b3c4d5e'); assert.equal(ig.text, undefined)
  const fbk = (await r.resolve('https://www.facebook.com/separe/posts/pfbid0abc', { metaToken: '123|secret-client-token' })).embed
  assert.equal(seen[1].headers.authorization, 'Bearer 123|secret-client-token')
  assert.ok(!seen[1].url.includes('secret'), 'the token never goes into a URL')
  assert.equal(fbk.text, 'Separe 0.40 brings social embeds.'); assert.equal(fbk.publishedAt, '2026-11-13T00:00:00.000Z')
  const refused = new EmbedResolver(stub({ [META_GRAPH]: { status: 400 } }))
  await assert.rejects(refused.resolve('https://www.instagram.com/p/X1/'), (e: any) => e.code === 'embed_token_required' && e.status === 422 && /Settings › Media/.test(e.hint))
  await assert.rejects(refused.resolve('https://www.instagram.com/p/X1/', { metaToken: '1|bad-token-123' }), (e: any) => e.code === 'embed_failed' && /app token/.test(e.hint) && !/bad-token/.test(e.message))
})

// ---------------------------------------------------------------- TES-392: recorded live answers

/** Real answers of public brand posts (November 2026), trimmed; requested with the exact URLs the resolver builds. */
const LIVE = (JSON.parse(readFileSync(new URL('./fixtures/social-embeds-live.json', import.meta.url), 'utf8')) as { answers: Record<string, { status: number; contentType: string; body: string }> }).answers
function replay(extra: Record<string, { status: number; body?: string } | Error> = {}): Fetch {
  return async (url, req) => {
    seen.push({ url, headers: req.headers })
    for (const [k, v] of Object.entries(extra)) if (url.startsWith(k)) { if (v instanceof Error) throw v; throw new UpstreamError(v.status, v.body) }
    const a = LIVE[url]
    if (!a) throw new Error(`no recorded answer for ${url}`)
    if (a.status >= 300) throw new UpstreamError(a.status, a.body)
    return { bytes: enc(a.body), contentType: a.contentType }
  }
}

test('live answers: X, Bluesky, Mastodon, Reddit and Pinterest snapshots', async () => {
  const r = new EmbedResolver(replay())
  const get = async (url: string) => (await r.resolve(url, { providers: ['social'] })).embed

  const x = await get('https://x.com/Interior/status/463440424141459456')
  assert.equal(x.authorName, 'U.S. Department of the Interior'); assert.equal(x.authorHandle, 'Interior'); assert.equal(x.authorUrl, 'https://x.com/Interior')
  assert.equal(x.publishedAt, '2014-05-05T00:00:00.000Z'); assert.equal(x.postId, '463440424141459456')
  assert.equal(x.text, "Sunsets don't get much better than this one over @GrandTetonNPS. #nature #sunset pic.twitter.com/YuKy2rcjyU")

  const bs = await get('https://bsky.app/profile/bsky.app/post/3n22yg6lg2k2f')
  assert.equal(bs.authorName, 'Bluesky', 'author_name "Bluesky (@bsky.app)" is split'); assert.equal(bs.authorHandle, 'bsky.app'); assert.equal(bs.title, 'Bluesky on Bluesky')
  assert.equal(bs.publishedAt, '2026-11-11T22:19:56.200Z', 'Bluesky writes the date as ISO')
  assert.equal(bs.postId, 'at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.post/3n22yg6lg2k2f')
  assert.ok(bs.text?.startsWith('Rolling out now: a new notifications screen.\n\nFilter by type') && bs.text.endsWith('Head to Settings > Notifications.'))

  const ms = await get('https://mastodon.social/@Mastodon/117466985005297414')
  assert.equal(ms.authorName, 'Mastodon'); assert.equal(ms.authorHandle, 'Mastodon@mastodon.social'); assert.equal(ms.publishedAt, '2026-10-19T09:59:05.999Z')
  assert.ok(ms.text?.includes('new community forum.\n\nYou can also vote'))

  const rd = await get('https://www.reddit.com/r/reddit/comments/1l9q6d1/your_comments_upgraded_share_more_track_stats/')
  assert.equal(rd.title, 'Your Comments, Upgraded: Share More, Track Stats, Save Drafts'); assert.equal(rd.authorName, 'redditproductteam')
  assert.equal(rd.authorUrl, 'https://www.reddit.com/user/redditproductteam/'); assert.equal(rd.postId, '1l9q6d1'); assert.equal(rd.publishedAt, undefined, 'Reddit sends no date')

  const pin = await get('https://www.pinterest.com/pin/424605071146337183/')
  assert.equal(pin.authorName, 'Pinterest'); assert.equal(pin.text, 'Lacey Watch Locket Keychain'); assert.equal(pin.postId, '424605071146337183')
  assert.ok(pin.thumbnailUrl?.startsWith('https://i.pinimg.com/'))
})

test('live answers: TikTok, Meta and Threads carry ids only; LinkedIn pages carry JSON-LD', async () => {
  seen.length = 0
  const r = new EmbedResolver(replay())
  const get = async (url: string) => (await r.resolve(url, { providers: ['social'] })).embed

  const tt = await get('https://www.tiktok.com/@tiktok/video/7585780733428403486')
  assert.deepEqual([tt.title, tt.authorHandle, tt.postId, tt.text, tt.thumbnailUrl], ['TikTok post', 'tiktok', '7585780733428403486', undefined, undefined])
  assert.equal(embedOriginal(tt)?.type, 'iframe')

  const ig = await get('https://www.instagram.com/p/DdrWSu-G1iQ/')
  assert.ok(seen.some((s) => s.url.startsWith('https://graph.facebook.com/v27.0/instagram_oembed?') && s.headers.authorization === undefined), 'tokenless')
  assert.deepEqual([ig.title, ig.postId, ig.text, ig.authorName, ig.thumbnailUrl], ['Instagram post', 'DdrWSu-G1iQ', undefined, undefined, undefined], '"View this post on Instagram" is not the text')

  const post = await get('https://www.facebook.com/facebook/posts/10153231379946729')
  assert.deepEqual([post.title, post.text, post.authorName], ['Facebook post', undefined, undefined])
  const video = await get('https://www.facebook.com/facebook/videos/10153231379946729/')
  assert.deepEqual([video.authorName, video.text, video.publishedAt, video.title], ['Facebook', 'How to share with just friends.', '2014-12-05T00:00:00.000Z', 'Facebook on Facebook'])

  const th = await get('https://www.threads.com/@meta/post/DDzbnVKx57R')
  assert.deepEqual([th.title, th.authorHandle, th.postId, th.text], ['Threads post', 'meta', 'DDzbnVKx57R', undefined], '"View on Threads" is not the text')

  const li = await get('https://www.linkedin.com/posts/linkedin_%E7%8E%B0%E4%BB%A3%E6%8B%9B%E8%81%98%E4%BA%BA%E5%91%98%E6%8C%87%E5%8D%97%E4%B9%8B%E8%BF%9B%E9%98%B6%E7%AF%87-activity-5911146866497589248-gNtj')
  assert.equal(li.authorName, 'LinkedIn'); assert.equal(li.authorUrl, 'https://www.linkedin.com/company/linkedin'); assert.equal(li.title, 'LinkedIn on LinkedIn')
  assert.equal(li.publishedAt, '2014-08-29T15:47:16.806Z'); assert.equal(li.postId, 'urn:li:activity:5911146866497589248')
  assert.ok(li.text?.startsWith('88% of professionals in China') && !li.text.includes('comments on LinkedIn'), 'the post body, not og:description')
  assert.ok(li.thumbnailUrl?.startsWith('https://media.licdn.com/dms/image/'))
  assert.equal(readJsonLdPost('<script type="application/ld+json">{"@type":"WebPage"}</script>'), undefined)
})

test('live answers: missing posts are embed_not_embeddable; refusals give a link card that is not cached', async () => {
  const r = new EmbedResolver(replay())
  const missing = (e: any) => e.code === 'embed_not_embeddable' && e.status === 422 && /public/.test(e.hint)
  await assert.rejects(r.resolve('https://www.instagram.com/p/ZZZZZZZZZZZ/'), missing, 'Meta code 24, not a token problem')
  await assert.rejects(r.resolve('https://www.instagram.com/p/ZZZZZZZZZZZ/', { metaToken: '1|token' }), missing)
  await assert.rejects(r.resolve('https://www.pinterest.com/pin/1/'), missing, 'Pinterest answers 400 "Url was not found"')
  await assert.rejects(r.resolve('https://www.reddit.com/r/reddit/comments/zzzzzzz/x/'), missing)
  // Meta's rate limit (code 4) without a token still asks for one; its localised user texts are never shown.
  const limited = new EmbedResolver(replay({ [META_GRAPH]: { status: 400, body: '{"error":{"message":"(#4) Application request limit reached","code":4,"error_user_msg":"Lokalizovaný text"}}' } }))
  await assert.rejects(limited.resolve('https://www.instagram.com/p/DdrWSu-G1iQ/'), (e: any) => e.code === 'embed_token_required' && /request limit/.test(e.message) && !/Lokalizovan/.test(e.message))

  seen.length = 0
  const refusing = new EmbedResolver(replay({ 'https://www.reddit.com/oembed': { status: 403, body: '<html>blocked</html>' }, 'https://www.tiktok.com/oembed': new Error('timeout after 5000 ms') }))
  const rd = await refusing.resolve('https://www.reddit.com/r/reddit/comments/1l9q6d1/your_comments_upgraded_share_more_track_stats/')
  assert.equal(rd.partial, true); assert.equal(rd.warning?.code, 'embed_provider_refused'); assert.match(rd.warning!.message, /Reddit refused the request \(HTTP 403\)/)
  assert.deepEqual([rd.embed.provider, rd.embed.postId, rd.embed.title, rd.embed.fetchedAt], ['reddit', '1l9q6d1', 'Reddit post', undefined])
  assert.equal(embedOriginal(rd.embed)?.type, 'script', 'the original still loads on click')
  await refusing.resolve('https://www.reddit.com/r/reddit/comments/1l9q6d1/your_comments_upgraded_share_more_track_stats/')
  assert.equal(seen.length, 2, 'a link card is not cached')
  const tt = await refusing.resolve('https://www.tiktok.com/@tiktok/video/7585780733428403486')
  assert.deepEqual([tt.partial, tt.embed.authorHandle, tt.embed.postId], [true, 'tiktok', '7585780733428403486'])
  // Instagram and Facebook have no link card: an outage is an error (their refusals are the token path).
  const down = new EmbedResolver(replay({ [META_GRAPH]: { status: 503 } }))
  await assert.rejects(down.resolve('https://www.instagram.com/p/DdrWSu-G1iQ/'), (e: any) => e.code === 'embed_failed')
})

// ---------------------------------------------------------------- HTTP, validation and MCP

const dir = mkdtempSync(join(tmpdir(), 'separe-social-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-social'
const http = createHttpApp(app)
let cookie = '', csrf = '', pid = ''
const tokens: Record<string, string> = {}
test.after(() => rmSync(dir, { recursive: true, force: true }))

async function call(method: string, path: string, opts: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
const rpc = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text
  return { error: r.result?.isError ? JSON.parse(text) : r.error, data: text && !r.result?.isError ? JSON.parse(text) : null }
}

test('setup: owner, project, tokens', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-social', email: 'owner@test.dev', password: 'password1234', projectName: 'Social' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  for (const [name, permissions] of Object.entries({ writer: ['content:read', 'content:write'], admin: ['admin', 'content:read', 'content:write'] })) {
    const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: name, permissions } })
    assert.equal(t.status, 201, JSON.stringify(t.json))
    tokens[name] = t.json.secret
  }
})

test('Meta token settings: admins only, set in the Studio, sealed and write-only, project before env before instance', async () => {
  const path = `/v1/projects/${pid}/embed/settings`
  assert.equal((await call('GET', path, { token: tokens.writer })).status, 403)
  assert.equal((await call('PATCH', path, { token: tokens.writer, body: { metaToken: '111|abcdefabcdef0123' } })).status, 403)
  assert.ok([401, 403].includes((await call('PATCH', '/v1/instance/embed/settings', { token: tokens.admin, body: { metaToken: '111|abcdefabcdef0123' } })).status), 'a project token is no instance admin')
  const empty = await call('GET', path, { token: tokens.admin })
  assert.equal(empty.status, 200)
  assert.equal(empty.json.meta.effective, 'none')
  // The token is Studio only (TES-856): an admin token reads the settings and cannot change them; the owner does.
  const agent = await call('PATCH', path, { token: tokens.admin, body: { metaToken: '111|abcdefabcdef0123' } })
  assert.equal(agent.status, 403, JSON.stringify(agent.json))
  assert.equal(agent.json.error.code, 'studio_only')
  assert.match(agent.json.error.details.url, new RegExp(`/admin/p/${pid}/production/settings/media/embeds$`))
  assert.equal((await call('PATCH', path, { body: { metaToken: 'has spaces in it' } })).json.error.code, 'invalid_embed_settings')
  assert.equal((await call('PATCH', path, { body: { other: 1 } })).json.error.code, 'invalid_embed_settings')
  const dry = await call('PATCH', path, { body: { metaToken: '111|abcdefabcdef0123', dryRun: true } })
  assert.equal(dry.json.dryRun, true); assert.equal(dry.json.meta.project.set, false)
  const set = await call('PATCH', path, { body: { metaToken: '111|abcdefabcdef0123' } })
  assert.equal(set.status, 200, JSON.stringify(set.json))
  assert.deepEqual([set.json.meta.project.set, set.json.meta.project.hint, set.json.meta.effective], [true, '111|…0123', 'project'])
  assert.ok(!JSON.stringify(set.json).includes('abcdef'), 'never returned')
  const row = app.admin.db.prepare('SELECT value FROM meta WHERE key = ?').get(`project.${pid}.embeds`) as { value: string }
  assert.ok(row.value.includes('enc:v1:') && !row.value.includes('abcdef'), 'sealed at rest')
  assert.ok(!JSON.stringify((await call('GET', `/v1/projects/${pid}`)).json).includes('enc:v1:'), 'not in project settings')

  // The resolve route sends the effective token to Meta.
  seen.length = 0
  fieldServices.embed.fetcher = stub() as typeof fieldServices.embed.fetcher
  fieldServices.embed.clear()
  const ig = await call('POST', `/v1/projects/${pid}/embed/resolve`, { token: tokens.writer, body: { url: 'https://www.instagram.com/p/C1a2b3c4d5e/', providers: ['social'] } })
  assert.equal(ig.status, 200, JSON.stringify(ig.json))
  assert.equal(seen[0].headers.authorization, 'Bearer 111|abcdefabcdef0123')

  // Instance default (the owner is the instance admin) and removal; TES-517: no variable overrides it.
  const inst = await call('PATCH', '/v1/instance/embed/settings', { body: { metaToken: '222|inst-tok' } })
  assert.equal(inst.status, 200, JSON.stringify(inst.json))
  assert.equal(inst.json.meta.instance.hint, null, 'short tokens get no hint')
  assert.equal((await call('PATCH', path, { body: { metaToken: null } })).json.meta.effective, 'instance')
  process.env.SEPARE_META_OEMBED_TOKEN = '333|fromtheenvironment'
  try {
    assert.equal((await call('GET', path, { token: tokens.admin })).json.meta.effective, 'instance')
  } finally { delete process.env.SEPARE_META_OEMBED_TOKEN }
  assert.equal((await call('PATCH', '/v1/instance/embed/settings', { body: { metaToken: null } })).json.meta.instance.set, false)
})

test('field validation: the social preset, snapshot keys are strings', async () => {
  const deployed = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'social', type: 'embed', options: { providers: ['social'] } }] }] }, takeover: true } })
  assert.equal(deployed.status, 200, JSON.stringify(deployed.json).slice(0, 1000))
  const create = async (id: string, social: unknown) => {
    const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { token: tokens.admin, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', title: 'P', social } }] } })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    return JSON.stringify(r.json.validation[0].errors)
  }
  assert.equal(await create('p1', { _type: 'embed', url: 'https://mastodon.social/@jan/1', provider: 'mastodon', text: 'Hi', publishedAt: '2026-11-14T00:00:00.000Z', postId: '1', authorHandle: 'jan' }), '[]')
  assert.match(await create('p2', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'), /embed_provider_not_allowed/)
  assert.match(await create('p3', { url: 'https://x.com/a/status/1', text: 5 }), /type_mismatch/)
})

test('MCP: resolve_embed returns the snapshot; agents read the embed settings, never set the token, and never see it', async () => {
  fieldServices.embed.fetcher = stub() as typeof fieldServices.embed.fetcher
  fieldServices.embed.clear()
  const r = await rpc(tokens.writer, 'resolve_embed', { url: 'https://bsky.app/profile/separe.dev/post/3kxyz', providers: ['social'] })
  assert.equal(r.data?.embed.postId, 'at://did:plc:abc123/app.bsky.feed.post/3kxyz', JSON.stringify(r))
  const denied = await rpc(tokens.writer, 'update_settings', { section: 'embeds', value: { metaToken: '444|writer-cannot-set' } })
  assert.ok(denied.error, 'writers cannot set the token')
  // The token is Studio only (TES-856): an admin agent gets studio_only with the Studio address; the owner sets it.
  const setIt = await rpc(tokens.admin, 'update_settings', { section: 'embeds', value: { metaToken: '555|agent-set-token-0001' } })
  assert.equal(setIt.error?.error?.code, 'studio_only', JSON.stringify(setIt))
  assert.match(setIt.error.error.details.url, new RegExp(`/admin/p/${pid}/production/settings/media/embeds$`))
  assert.equal((await call('PATCH', `/v1/projects/${pid}/embed/settings`, { body: { metaToken: '555|person-set-token-0001' } })).status, 200)
  const read = await rpc(tokens.admin, 'get_settings', { section: 'embeds' })
  assert.equal(read.data?.meta.effective, 'project')
  assert.equal(read.data?.meta.project.hint, '555|…0001')
  assert.ok(!JSON.stringify(read).includes('agent-set-token') && !JSON.stringify(read).includes('person-set-token'), 'never echoed')
  const inst = await rpc(tokens.admin, 'update_settings', { section: 'embeds', value: { metaToken: null }, scope: 'instance' })
  assert.ok(inst.error, 'project tokens cannot change the instance default')
})

test('TES-392: a refused refresh keeps the stored snapshot; a refused resolve answers a partial link card (MCP)', async () => {
  const id = 'refresh-1'
  const stored = { _type: 'embed', url: 'https://www.reddit.com/r/reddit/comments/1l9q6d1/your_comments_upgraded_share_more_track_stats/', provider: 'reddit', title: 'Your Comments, Upgraded', authorName: 'redditproductteam', postId: '1l9q6d1', fetchedAt: '2026-01-01T00:00:00.000Z' }
  const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { token: tokens.admin, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', title: 'R', social: stored } }] } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  fieldServices.embed.fetcher = replay({ 'https://www.reddit.com/oembed': { status: 403, body: 'blocked' } }) as typeof fieldServices.embed.fetcher
  fieldServices.embed.clear()
  const refresh = await call('POST', `/v1/projects/${pid}/embeds/refresh`, { token: tokens.admin, body: { ids: [id], olderThanDays: 0 } })
  assert.equal(refresh.status, 200, JSON.stringify(refresh.json))
  assert.equal(refresh.json.failed[0]?.error.code, 'embed_provider_refused', JSON.stringify(refresh.json))
  assert.deepEqual(refresh.json.refreshed, [])
  const doc = await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent(`*[_id == "drafts.${id}"][0].social.title`)}&perspective=raw`, { token: tokens.admin })
  assert.equal(doc.json.result, 'Your Comments, Upgraded', 'the stored snapshot is kept')

  // A network that stopped sending a field (TikTok's caption today) does not erase the stored one.
  const tt = { _type: 'embed', url: 'https://www.tiktok.com/@tiktok/video/7585780733428403486', provider: 'tiktok', title: 'TikTok on TikTok', authorName: 'TikTok', text: 'Old caption', fetchedAt: '2026-01-01T00:00:00.000Z' }
  await call('POST', `/p/${pid}/v1/data/actions/production`, { token: tokens.admin, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'refresh-2', attributes: { _type: 'post', title: 'T', social: tt } }] } })
  fieldServices.embed.fetcher = replay() as typeof fieldServices.embed.fetcher
  const kept = await call('POST', `/v1/projects/${pid}/embeds/refresh`, { token: tokens.admin, body: { ids: ['refresh-2'], olderThanDays: 0 } })
  assert.equal(kept.json.refreshed.length, 1, JSON.stringify(kept.json))
  const tdoc = await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_id == "drafts.refresh-2"][0].social{title, text, authorName, authorHandle, postId}')}&perspective=raw`, { token: tokens.admin })
  assert.deepEqual(tdoc.json.result, { title: 'TikTok on TikTok', text: 'Old caption', authorName: 'TikTok', authorHandle: 'tiktok', postId: '7585780733428403486' })

  fieldServices.embed.fetcher = replay({ 'https://www.reddit.com/oembed': { status: 403, body: 'blocked' } }) as typeof fieldServices.embed.fetcher
  const mcp = await rpc(tokens.writer, 'resolve_embed', { url: stored.url, providers: ['social'] })
  assert.deepEqual([mcp.data?.partial, mcp.data?.warning?.code, mcp.data?.embed.postId], [true, 'embed_provider_refused', '1l9q6d1'], JSON.stringify(mcp))
})

// ---------------------------------------------------------------- TES-394: thumbnails stay oEmbed data

test('TES-394: the thumbnail is the provider\'s, with its size; og:image sizes count; a new JSON-LD image drops them', async () => {
  const tt = (await new EmbedResolver(stub()).resolve('https://www.tiktok.com/@separe/video/7300000000000000001')).embed
  assert.deepEqual([tt.thumbnailUrl, tt.thumbnailWidth, tt.thumbnailHeight], ['https://p16-sign.tiktokcdn.com/thumb.jpeg', 576, 1024])
  const page = '<html><head><meta property="og:title" content="A page"><meta property="og:image" content="https://site.test/og.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"></head></html>'
  const og = (await new EmbedResolver(stub({ 'https://site.test/': page })).resolve('https://site.test/article')).embed
  assert.deepEqual([og.thumbnailUrl, og.thumbnailWidth, og.thumbnailHeight, og.width, og.height], ['https://site.test/og.png', 1200, 630, undefined, undefined], 'the image size is the thumbnail\'s, not the embed\'s')
  const m = (await new EmbedResolver(stub({ 'https://93.184.216.34/api/v1/statuses/': JSON.stringify({ ...MASTODON_STATUS, media_attachments: [{ type: 'image', preview_url: 'https://93.184.216.34/media/small.jpg', meta: { small: { width: 400, height: 300 } } }] }) }))
    .resolve('https://93.184.216.34/@jan/113500000000000001')).embed
  assert.deepEqual([m.thumbnailUrl, m.thumbnailWidth, m.thumbnailHeight], ['https://93.184.216.34/media/small.jpg', 400, 300], 'Mastodon: the preview\'s small size')
})

test('TES-394: refresh replaces the thumbnail and its size; a missing thumbnail keeps the stored one; fresh skips the cache', async () => {
  const url = 'https://www.tiktok.com/@separe/video/7300000000000000002'
  let thumb: Record<string, unknown> = { thumbnail_url: 'https://cdn.test/a.jpg', thumbnail_width: 576, thumbnail_height: 1024 }
  let calls = 0
  const { thumbnail_url: _u, thumbnail_width: _w, thumbnail_height: _h, ...base } = ANSWERS['https://www.tiktok.com/oembed'] as Record<string, unknown>
  fieldServices.embed.fetcher = (async (u: string) => {
    calls++
    if (!u.startsWith('https://www.tiktok.com/oembed?')) throw new Error(`unexpected fetch ${u}`)
    return { bytes: enc({ ...base, ...thumb }), contentType: 'application/json' }
  }) as typeof fieldServices.embed.fetcher
  fieldServices.embed.clear()
  const resolve = (body: Record<string, unknown> = {}) => call('POST', `/v1/projects/${pid}/embed/resolve`, { token: tokens.writer, body: { url, ...body } })
  const first = await resolve()
  assert.equal(first.status, 200, JSON.stringify(first.json))
  assert.deepEqual([first.json.embed.thumbnailUrl, first.json.embed.thumbnailWidth, first.json.embed.thumbnailHeight], ['https://cdn.test/a.jpg', 576, 1024])

  const id = 'thumb-1'
  const social = { ...first.json.embed, fetchedAt: '2026-01-01T00:00:00.000Z' }
  const made = await call('POST', `/p/${pid}/v1/data/actions/production`, { token: tokens.admin, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', title: 'Thumb', social } }] } })
  assert.equal(JSON.stringify(made.json.validation[0].errors), '[]', 'thumbnailWidth and thumbnailHeight are known numbers')
  const stored = async () => (await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent(`*[_id == "drafts.${id}"][0].social{thumbnailUrl, thumbnailWidth, thumbnailHeight}`)}&perspective=raw`, { token: tokens.admin })).json.result
  const refresh = async () => {
    const r = await call('POST', `/v1/projects/${pid}/embeds/refresh`, { token: tokens.admin, body: { ids: [id], olderThanDays: 0 } })
    assert.equal(r.json.refreshed?.length, 1, JSON.stringify(r.json))
  }
  thumb = { thumbnail_url: 'https://cdn.test/b.jpg', thumbnail_width: 300, thumbnail_height: 400 }
  await refresh()
  assert.deepEqual(await stored(), { thumbnailUrl: 'https://cdn.test/b.jpg', thumbnailWidth: 300, thumbnailHeight: 400 }, 'replaced, size included')
  thumb = {}
  await refresh()
  assert.deepEqual(await stored(), { thumbnailUrl: 'https://cdn.test/b.jpg', thumbnailWidth: 300, thumbnailHeight: 400 }, 'an answer without a thumbnail keeps the stored one with its size')
  thumb = { thumbnail_url: 'https://cdn.test/c.jpg' }
  await refresh()
  assert.deepEqual(await stored(), { thumbnailUrl: 'https://cdn.test/c.jpg', thumbnailWidth: null, thumbnailHeight: null }, 'a new URL never keeps the old size')

  // The resolve route caches for a day; fresh: true (the Studio's Refresh, resolve_embed fresh) asks again.
  thumb = { thumbnail_url: 'https://cdn.test/d.jpg', thumbnail_width: 10, thumbnail_height: 20 }
  const before = calls
  const cached = await resolve()
  assert.deepEqual([cached.json.cached, cached.json.embed.thumbnailUrl, calls], [true, 'https://cdn.test/c.jpg', before])
  const fresh = await resolve({ fresh: true })
  assert.deepEqual([fresh.json.cached, fresh.json.embed.thumbnailUrl, fresh.json.embed.thumbnailWidth], [false, 'https://cdn.test/d.jpg', 10])
  thumb = { thumbnail_url: 'https://cdn.test/e.jpg' }
  const viaMcp = await rpc(tokens.writer, 'resolve_embed', { url, fresh: true })
  assert.deepEqual([viaMcp.data?.cached, viaMcp.data?.embed.thumbnailUrl, viaMcp.data?.embed.thumbnailWidth], [false, 'https://cdn.test/e.jpg', undefined], JSON.stringify(viaMcp))
  const reader = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'reader', permissions: ['content:read'] } })
  assert.equal((await call('POST', `/v1/projects/${pid}/embed/resolve`, { token: reader.json.secret, body: { url, fresh: true } })).status, 403, 'resolving needs content:write')
})

test('TES-394: the SDK shows the thumbnail only when asked, with its size, optionally through a proxy', () => {
  const value = { url: 'https://www.pinterest.com/pin/1/', provider: 'pinterest', text: 'Pin', thumbnailUrl: 'https://i.pinimg.com/a.jpg', thumbnailWidth: 236, thumbnailHeight: 354 }
  const card = embedCard(value)!
  assert.deepEqual([card.thumbnailWidth, card.thumbnailHeight], [236, 354])
  assert.ok(!embedCardHTML(value).includes('<img'), 'off by default')
  assert.match(embedCardHTML(value, { thumbnail: true }), /<img src="https:\/\/i\.pinimg\.com\/a\.jpg" width="236" height="354"/)
  assert.match(embedCardHTML(value, { thumbnail: (u: string) => `/img?src=${encodeURIComponent(u)}` }), /<img src="\/img\?src=https%3A%2F%2Fi\.pinimg\.com%2Fa\.jpg"/, 'a root-relative proxy path works')
  assert.ok(!embedCardHTML(value, { thumbnail: () => '//evil.test/x.jpg' }).includes('<img'), 'protocol-relative URLs are refused')
  assert.ok(!embedCardHTML(value, { thumbnail: () => 'javascript:alert(1)' }).includes('<img'))
  let asked = 0
  assert.ok(!embedCardHTML({ ...value, thumbnailUrl: undefined }, { thumbnail: () => { asked++; return '/x' } }).includes('<img'))
  assert.equal(asked, 0, 'the proxy function is only called when there is a thumbnail')
  assert.ok(EMBED_FIELDS.includes('thumbnailWidth, thumbnailHeight'))
})
