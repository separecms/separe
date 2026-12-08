// TES-351 (0.30): separe/portable-text-blocks, the Markdown and HTML serializers for gallery, code, table, embed and (TES-391) video.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  blockImageUrl, galleryToMarkdown, codeToMarkdown, tableToMarkdown, embedToMarkdown,
  galleryToHTML, codeToHTML, tableToHTML, embedToHTML, markdownSerializers, htmlSerializers, withOptions,
  videoBlockToHTML, videoBlockToMarkdown,
} from '../sdk/portable-text-blocks.js'
import { toHTML, toMarkdown } from '../sdk/portable-text.js'
import type { VideoValue } from '../sdk/video.js'

const REF = 'image-0123456789abcdef0123456789abcdef01234567-800x600-jpg'
const gallery = { _type: 'gallery', display: 'carousel', images: [
  { _type: 'image', _key: 'a', asset: { _ref: REF }, alt: 'A *bold* cat', caption: 'Our cat' },
  { _type: 'image', _key: 'b', asset: { _ref: REF, url: 'https://cdn.example.com/b.jpg' } },
  { _type: 'image', _key: 'c', asset: { _ref: REF }, alt: 'No URL' },
] }

test('image URLs: a callback, the image builder, a dereferenced asset url; unsafe URLs are dropped', () => {
  assert.equal(blockImageUrl(gallery.images[1]), 'https://cdn.example.com/b.jpg')
  assert.equal(blockImageUrl(gallery.images[0]), '')
  assert.match(blockImageUrl(gallery.images[0], { image: { projectId: 'p1', dataset: 'production', baseUrl: 'https://cdn.example.com' } }, 600),
    /^https:\/\/cdn\.example\.com\/images\/p1\/production\/0123456789abcdef0123456789abcdef01234567-800x600\.jpg\?w=600&fit=max&auto=format$/)
  assert.equal(blockImageUrl(gallery.images[0], { imageUrl: () => 'javascript:alert(1)' }), '')
  assert.equal(blockImageUrl(gallery.images[0], { imageUrl: (_img: unknown, w: number) => `/media/a.jpg?w=${w}` }, 300), '/media/a.jpg?w=300')
})

test('Markdown: gallery images with captions, fenced code, GFM tables, embed links', () => {
  const md = galleryToMarkdown(gallery, { imageUrl: (img: any) => (img._key === 'c' ? '' : `https://x.dev/${img._key}.jpg`) })
  assert.equal(md, '![A \\*bold\\* cat](https://x.dev/a.jpg)\n*Our cat*\n\n![](https://x.dev/b.jpg)\n\n*[Image: No URL]*')
  assert.equal(codeToMarkdown({ code: 'const a = `x`\n', language: 'ts', filename: 'a.ts' }), '`a.ts`\n\n```ts\nconst a = `x`\n```')
  assert.equal(codeToMarkdown({ code: 'a ``` b' }), '````\na ``` b\n````')
  const rows = [{ _type: 'tableRow', cells: ['Plan', 'Price'] }, { _type: 'tableRow', cells: ['Pro | Max', '19 €'] }, { _type: 'tableRow', cells: ['Free'] }]
  assert.equal(tableToMarkdown({ rows, headerRow: true, caption: 'Prices' }), '| Plan | Price |\n| --- | --- |\n| Pro \\| Max | 19 € |\n| Free |   |\n\n*Prices*')
  assert.equal(tableToMarkdown({ rows: rows.slice(0, 1) }), '|   |   |\n| --- | --- |\n| Plan | Price |')
  assert.equal(tableToMarkdown({ rows: [] }), '')
  assert.equal(embedToMarkdown({ url: 'https://youtu.be/x', provider: 'youtube', title: 'Launch' }), '[Launch (YouTube)](https://youtu.be/x)')
  assert.equal(embedToMarkdown({ url: 'javascript:alert(1)' }), '')
  assert.deepEqual(Object.keys(markdownSerializers), ['gallery', 'code', 'table', 'embed', 'video'])
})

test('HTML: escaped, with figure/figcaption, thead for header rows, and no untrusted player HTML', () => {
  const html = galleryToHTML(gallery, { imageUrl: (img: any) => `https://x.dev/${img._key}.jpg?a=1&b=2` })
  assert.match(html, /^<div class="pt-gallery" data-display="carousel" data-count="3">/)
  assert.ok(html.includes('<img src="https://x.dev/a.jpg?a=1&amp;b=2" alt="A *bold* cat" loading="lazy" decoding="async"/><figcaption>Our cat</figcaption>'))
  assert.equal(galleryToHTML({ images: [] }), '')
  assert.equal(codeToHTML({ code: '<b>&</b>', language: 'html', highlightedLines: [1] }), '<pre data-highlighted-lines="1"><code class="language-html">&lt;b&gt;&amp;&lt;/b&gt;</code></pre>')
  assert.match(codeToHTML({ code: 'x', filename: 'a<.js' }), /^<figure class="pt-code"><figcaption>a&lt;\.js<\/figcaption><pre>/)
  assert.equal(tableToHTML({ rows: [{ cells: ['A', 'B'] }, { cells: ['<1>'] }], headerRow: true, caption: 'C' }),
    '<table><caption>C</caption><thead><tr><th scope="col">A</th><th scope="col">B</th></tr></thead><tbody><tr><td>&lt;1&gt;</td><td></td></tr></tbody></table>')
  const embed = embedToHTML({ url: 'https://vimeo.com/1', provider: 'vimeo', title: 'Film', thumbnailUrl: 'https://i.vimeocdn.com/1.jpg', html: '<script>alert(1)</script>' })
  assert.ok(!embed.includes('script'))
  assert.match(embed, /<a href="https:\/\/vimeo\.com\/1" rel="noopener noreferrer"><img src="https:\/\/i\.vimeocdn\.com\/1\.jpg" alt="" loading="lazy"\/><span>Film<\/span><\/a><figcaption>Vimeo<\/figcaption>/)
})

test('the HTML map plugs into toHTML; withOptions binds image options', () => {
  const body = [
    { _type: 'block', _key: 'p', children: [{ _type: 'span', text: 'Hi' }] },
    { _type: 'code', _key: 'c', code: 'ls' },
    { _type: 'gallery', _key: 'g', images: [{ _key: 'i', asset: { _ref: REF } }] },
  ]
  const out = toHTML(body as never, { components: { types: withOptions(htmlSerializers, { imageUrl: () => 'https://x.dev/i.jpg' }) } })
  assert.equal(out, '<p>Hi</p><pre><code>ls</code></pre><div class="pt-gallery" data-display="grid" data-count="1"><figure><img src="https://x.dev/i.jpg" alt="" loading="lazy" decoding="async"/></figure></div>')
})

test('the Markdown map plugs into toMarkdown (its per-type `types` option)', () => {
  const body = [
    { _type: 'block', _key: 'p', children: [{ _type: 'span', text: 'Hi' }] },
    { _type: 'code', _key: 'c', code: 'ls', language: 'sh' },
    { _type: 'table', _key: 't', headerRow: true, rows: [{ cells: ['A'] }, { cells: ['1'] }] },
  ]
  assert.equal(toMarkdown(body as never, { types: markdownSerializers }), 'Hi\n\n```sh\nls\n```\n\n| A |\n| --- |\n| 1 |')
})

// TES-391: video blocks (the video field type in Portable Text).
test('video blocks: HTML players for uploads, files and YouTube; Markdown links; the maps include them', () => {
  const upload: VideoValue = { _type: 'video', _key: 'v', asset: { _ref: 'file-abc123-mp4' }, alt: 'A <demo>', description: 'Shot on "film"', tracks: [{ kind: 'captions', lang: 'en', asset: { _ref: 'file-def456-vtt' } }] }
  const opts = { apiHost: 'https://cms.example.com', projectId: 'p1', dataset: 'production' }
  const html = videoBlockToHTML(upload, opts)
  assert.match(html, /^<figure class="pt-video"><video [^>]*aria-label="A &lt;demo&gt;"/)
  assert.ok(html.includes('<source src="https://cms.example.com/files/p1/production/abc123.mp4" type="video/mp4">'), html)
  assert.ok(html.includes('<track kind="captions" srclang="en"'), html)
  assert.ok(html.endsWith('</video><figcaption>Shot on &quot;film&quot;</figcaption></figure>'), html)
  assert.equal(videoBlockToHTML(upload), '', 'an upload needs the media host or a dereferenced asset')
  assert.match(videoBlockToHTML({ ...upload, asset: { _ref: 'file-abc123-mp4', url: 'https://cdn.example.com/a.mp4' } }), /<source src="https:\/\/cdn\.example\.com\/a\.mp4"/)
  const yt: VideoValue = { _type: 'video', url: 'https://www.youtube.com/watch?v=abcdefghijk', provider: 'youtube', embed: { title: 'Launch' } }
  assert.match(videoBlockToHTML(yt), /^<figure class="pt-video"><iframe src="https:\/\/www\.youtube-nocookie\.com\/embed\/abcdefghijk/)
  assert.equal(videoBlockToMarkdown(yt), '[Launch](https://www.youtube.com/watch?v=abcdefghijk)')
  assert.equal(videoBlockToHTML({ _type: 'video', url: 'javascript:alert(1)' }), '')
  assert.equal(videoBlockToHTML(null), '')

  const body = [
    { _type: 'block', _key: 'p', children: [{ _type: 'span', text: 'Watch' }] },
    { _type: 'video', _key: 'f', url: 'https://example.com/clip.mp4', alt: 'Clip' },
  ]
  assert.equal(toMarkdown(body as never, { types: markdownSerializers }), 'Watch\n\n[Clip](https://example.com/clip.mp4)', 'toMarkdown\'s context is not taken for options')
  const out = toHTML(body as never, { components: { types: withOptions(htmlSerializers, opts) } })
  assert.equal(out, '<p>Watch</p><figure class="pt-video"><video aria-label="Clip" controls playsinline preload="metadata"><source src="https://example.com/clip.mp4" type="video/mp4"></video></figure>')
})
