// The Next.js example (examples/next-site) against a freshly seeded server: the real app, built with `next build` and
// served with `next start`, so this checks what the owner's demo and a deployment run. It starts its own CMS (the
// shared e2e server has extra languages and changed preview settings) and needs no network.
// Desktop only (one Next build per run). It packs the client first when dist/separe is older than sdk/, installs the
// example's dependencies when they are missing, and links dist/separe in place of the published `separe` (as
// `npm run dev:local` does), so the build checks this checkout's client.
// It builds a copy of the example (e2e/.tmp/next-site, with the installed node_modules linked), never the example's own
// folder: a developer's `next dev` there (the owner's on :3000) keeps its .next, next-env.d.ts and tsconfig.json, and
// its generated route types, which tsconfig.json includes and which go stale when the app changes, cannot fail the build.
import { test, expect, request, type APIRequestContext } from '@playwright/test'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:net'
import { basename, join } from 'node:path'
import { ROOT, TMP } from '../support/paths.ts'
import type { ServerInfo } from '../support/paths.ts'

const SITE = join(ROOT, 'examples/next-site')
const APP = join(TMP, 'next-site') // the copy that is built and started
const children: ChildProcess[] = []
let cms: ServerInfo
let base = ''
let api: APIRequestContext

test.describe.configure({ mode: 'serial' })

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer().on('error', rej)
    srv.listen(0, '127.0.0.1', () => { const a = srv.address(); srv.close(() => res(typeof a === 'object' && a ? a.port : 0)) })
  })
}

/** A fresh copy of the example's sources: no build output, generated types, env files or dependencies (linked). */
function copySite() {
  rmSync(APP, { recursive: true, force: true })
  const skip = (name: string) => name === 'node_modules' || name.startsWith('.next') || name.startsWith('.env') || name === 'next-env.d.ts' || name.endsWith('.tsbuildinfo')
  cpSync(SITE, APP, { recursive: true, filter: (src) => src === SITE || !skip(basename(src)) })
  symlinkSync(join(SITE, 'node_modules'), join(APP, 'node_modules'), 'dir')
  // TES-555: tsconfig.json maps separe-plugin-blocks-kit/* onto ../plugins/blocks-kit/* (the example plugin's folder
  // next to the example), so the copy gets the same neighbour.
  rmSync(join(TMP, 'plugins'), { recursive: true, force: true })
  symlinkSync(join(ROOT, 'examples/plugins'), join(TMP, 'plugins'), 'dir')
}

/** The newest modification time under a directory (files only). */
function newest(dir: string): number {
  let t = 0
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) if (e.isFile()) t = Math.max(t, statSync(join(e.parentPath, e.name)).mtimeMs)
  return t
}

function sh(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`next-example: ${cmd} ${args.join(' ')} failed:\n${(r.stdout + r.stderr).slice(-3000)}`)
}

async function waitFor(url: string, until: number, log: string) {
  for (;;) {
    try { if ((await fetch(url)).status < 500) return } catch { /* not up yet */ }
    if (Date.now() > until) throw new Error(`next-example: ${url} did not come up; see ${log}:\n${readFileSync(log, 'utf8').slice(-2000)}`)
    await new Promise((r) => setTimeout(r, 300))
  }
}

test.beforeAll(async () => {
  test.setTimeout(300_000)
  mkdirSync(TMP, { recursive: true })
  // The client the example installs: dist/separe, packed from this checkout when the SDK changed since.
  const packed = join(ROOT, 'dist/separe/package.json')
  if (!existsSync(packed) || Math.max(newest(join(ROOT, 'sdk')), newest(join(ROOT, 'plugins/seo'))) > statSync(packed).mtimeMs) {
    sh(process.execPath, ['scripts/pack.mjs', '--json'], ROOT)
  }
  if (!existsSync(join(SITE, 'node_modules/next/package.json'))) sh('npm', ['ci', '--no-audit', '--no-fund'], SITE)
  // TES-780: the example depends on the published client; build against this checkout's (a symlink to dist/separe).
  if (!lstatSync(join(SITE, 'node_modules/separe'), { throwIfNoEntry: false })?.isSymbolicLink()) sh('npm', ['install', '--no-save', '--no-audit', '--no-fund', '../../dist/separe'], SITE)

  // A seeded CMS of its own.
  const out = join(TMP, 'next-cms.json')
  rmSync(out, { force: true })
  const cmsLog = join(TMP, 'next-cms.log')
  const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--data-dir', join(TMP, 'data-next-cms'), '--out', out], {
    cwd: ROOT, env: { ...process.env, SEPARE_CONFIG: 'plugins/separe.config.mjs' }, stdio: ['ignore', openSync(cmsLog, 'w'), openSync(cmsLog, 'a')],
  })
  children.push(server)
  const until = Date.now() + 120_000
  while (!existsSync(out)) {
    if (server.exitCode !== null || Date.now() > until) throw new Error(`next-example: the CMS did not start; see ${cmsLog}`)
    await new Promise((r) => setTimeout(r, 200))
  }
  cms = JSON.parse(readFileSync(out, 'utf8'))

  // The example's .env.local contract, as process env (the copy has no .env.local).
  const env: NodeJS.ProcessEnv = {
    ...process.env, NEXT_TELEMETRY_DISABLED: '1',
    SEPARE_URL: cms.url, SEPARE_PROJECT_ID: cms.projectId!, SEPARE_DATASET: 'production',
    SEPARE_READ_TOKEN: cms.tokens!.read, SEPARE_BROWSER_TOKEN: cms.tokens!.read, SEPARE_FORMS_TOKEN: cms.tokens!.forms, SEPARE_PREVIEW_SECRET: 'change-me',
  }
  delete env.NEXT_DIST_DIR // the copy builds into its own .next
  copySite()
  const nextBin = join(APP, 'node_modules/next/dist/bin/next')
  sh(process.execPath, [nextBin, 'build'], APP, env)
  const port = await freePort()
  base = `http://localhost:${port}`
  const nextLog = join(TMP, 'next-start.log')
  children.push(spawn(process.execPath, [nextBin, 'start', '-p', String(port)], { cwd: APP, env, stdio: ['ignore', openSync(nextLog, 'w'), openSync(nextLog, 'a')] }))
  await waitFor(base, Date.now() + 60_000, nextLog)
  api = await request.newContext({ baseURL: base, maxRedirects: 0 })
})

test.afterAll(async () => {
  await api?.dispose()
  for (const c of children) c.kill('SIGTERM')
  rmSync(APP, { recursive: true, force: true })
})

test('home: the page builder, structured data, hreflang and the share image', async ({ page }) => {
  await page.goto(base + '/')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Structured content for any website')
  await expect(page.getByRole('heading', { name: 'Why Separe' })).toBeVisible()
  // The section is visible from 2026-12-01 until 2027-01-01 (src/cli/seed/demo-pages.ts): shown in that window only.
  const inWindow = Date.now() >= Date.parse('2026-12-01T00:00:00Z') && Date.now() < Date.parse('2027-01-01T00:00:00Z')
  await expect(page.getByText('Holiday offer')).toHaveCount(inWindow ? 1 : 0)
  await expect(page.getByText('Launch notes')).toHaveCount(0) // a hidden section
  // Exactly one JSON-LD script, inside <main>: a body-level script was kept and duplicated when React rendered the body again (TES-524).
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1)
  expect(await page.locator('main script[type="application/ld+json"]').textContent()).toContain('"@type":"WebSite"')
  await expect(page.locator('link[rel="alternate"][hreflang="de-DE"]')).toHaveAttribute('href', 'http://localhost:3000/de')
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/plugins\/seo\/[^/]+\/card\//)
})

test('page builder: the sections of Home, Services, About and Team, and the theme switch', async ({ page }) => {
  // TES-462: the theme ignores the system preference, and the stored choice is on <html> before <body> is parsed
  // (nothing is painted yet, so a dark page never flashes white).
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.addInitScript(() => {
    const w = window as unknown as { __darkAtBody?: boolean }
    new MutationObserver((_, o) => { if (document.body) { w.__darkAtBody = document.documentElement.classList.contains('dark'); o.disconnect() } })
      .observe(document, { childList: true, subtree: true })
  })
  await page.goto(base + '/')
  await expect(page.locator('.logos img')).toHaveCount(6) // the logo strip (SVG logos)
  await expect(page.locator('.band .stat__v')).toHaveText(['2', '2', '7', '16']) // stats on the cobalt band
  await expect(page.locator('.quote-card')).toHaveCount(3) // testimonials
  await expect(page.locator('.media-text .checks li')).toHaveCount(3) // media and text with a checklist
  await expect(page.locator('.hero--split .frame img')).toBeVisible()
  // Light by default; the switch turns on dark and the choice survives a reload.
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)
  await page.getByRole('button', { name: 'Switch to the dark theme' }).click()
  await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  await page.reload()
  await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  expect(await page.evaluate(() => (window as unknown as { __darkAtBody?: boolean }).__darkAtBody)).toBe(true)
  await page.getByRole('button', { name: 'Switch to the light theme' }).click()
  await page.reload()
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)
  expect(await page.evaluate(() => (window as unknown as { __darkAtBody?: boolean }).__darkAtBody)).toBe(false)
  // Services: pricing with the featured plan and the price list, FAQ with its structured data.
  await page.goto(base + '/services')
  await expect(page.locator('.plan')).toHaveCount(3)
  await expect(page.locator('.plan--featured .plan__name')).toContainText('Growth')
  await expect(page.getByRole('link', { name: 'Price list (PDF)' })).toHaveAttribute('href', /\/files\//)
  await page.getByText('How long does a website take?').click()
  await expect(page.getByText('A starter site takes four to six weeks')).toBeVisible()
  expect(await page.locator('script[type="application/ld+json"]').allTextContents()).toContainEqual(expect.stringContaining('"FAQPage"'))
  // About: stats, a timeline and a video beside text; Team: the authors and the office on a map.
  await page.goto(base + '/about')
  await expect(page.locator('.tl li')).toHaveCount(4)
  await expect(page.locator('.media-text__media--video video')).toHaveCount(1)
  await page.goto(base + '/about/team')
  await expect(page.locator('.person')).toHaveCount(10)
  await expect(page.locator('.location .map-marker')).toHaveCount(1)
  // Careers: a video background hero (its poster image under the clip), numbered steps, a mosaic and FAQ.
  await page.goto(base + '/about/careers')
  await expect(page.locator('.hero--video h1')).toHaveText('Work that takes a closer look')
  await expect(page.locator('.hero--video .hero__media video source')).toHaveAttribute('src', /flower\.mp4$/)
  await expect(page.locator('.steps .card')).toHaveCount(4)
  await expect(page.locator('.mosaic figure')).toHaveCount(4)
})

test('navigation: a new page opens at the top', async ({ page }) => {
  await page.goto(base + '/')
  await expect.poll(() => page.evaluate(() => { window.scrollTo(0, document.body.scrollHeight); return window.scrollY })).toBeGreaterThan(500)
  await page.locator('footer a[href="/about"]').first().click()
  await page.waitForURL(/\/about$/)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
})

test('media posts: a photo story, a video guide and a podcast episode with chapters', async ({ page }) => {
  await page.goto(base + '/blog/scouting-the-summit-venue')
  await expect(page.locator('.mosaic figure')).toHaveCount(3)
  await expect(page.locator('.carousel figure')).toHaveCount(3)
  await page.goto(base + '/blog/video-on-a-fast-website')
  await expect(page.locator('.video video')).toHaveAttribute('poster', /\/images\//)
  await page.goto(base + '/blog/separe-sessions-1')
  await expect(page.locator('.audio .chapters li')).toHaveCount(3)
  await expect(page.locator('.audio > img')).toHaveAttribute('src', /\/images\//)
  // The Journal's front page plays the episode in an audio section.
  await page.goto(base + '/?site=blog')
  await expect(page.locator('.podcast .audio audio')).toHaveCount(1)
  // TES-462: and an embed section, a link card to the page it names.
  const card = page.locator('.embed-sec .embed a')
  await expect(card).toHaveAttribute('href', 'https://www.w3.org/TR/WCAG22/')
  await expect(card).toContainText('Web Content Accessibility Guidelines (WCAG) 2.2')
})

test('page tree: URL from the parents, breadcrumbs and the form of the page', async ({ page }) => {
  await page.goto(base + '/about/careers/open-positions')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Open positions')
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' })
  await expect(crumbs.getByRole('link')).toHaveText(['About', 'Careers'])
  await expect(page.getByRole('heading', { name: 'Apply for a position' })).toBeVisible()
  await expect(page.getByLabel('CV (optional)')).toHaveAttribute('accept', 'application/pdf')
  expect((await api.get('/no-such-page')).status()).toBe(404)
})

test('a post renders every article block, the author and the topics', async ({ page }) => {
  await page.goto(base + '/blog/readable-type-for-long-articles')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Readable type for long articles')
  await expect(page.locator('.callout')).toContainText('Long lines tire the eye')
  await expect(page.locator('.gallery figure')).toHaveCount(3)
  await expect(page.locator('.code .line[data-highlighted]')).toHaveCount(2)
  await expect(page.locator('.code [style*="--sh-"]').first()).toBeVisible() // syntax colours
  await expect(page.getByRole('table')).toContainText('Body text')
  await expect(page.locator('.video video')).toHaveCount(1)
  await expect(page.locator('.author')).toContainText('Ada Lovelace')
  await expect(page.locator('.post-foot .pill')).toHaveText(['Typography', 'CSS', 'Accessibility'])
  // The audio field: Hello world read aloud (a chime the seed synthesizes).
  await page.goto(base + '/blog/hello-world')
  await expect(page.locator('.audio audio source')).toHaveAttribute('src', /\/files\//)
  // The archive pages, four posts a page: the Journal has eight posts (?site=blog picks the site locally).
  await page.goto(base + '/blog?site=blog')
  await expect(page.locator('.post-card')).toHaveCount(4)
  await page.getByRole('link', { name: /Older posts/ }).click()
  await expect(page).toHaveURL(base + '/blog/page/2')
})

test('TES-555: a plugin\'s section and block (Blocks kit) render with the plugin\'s own components', async ({ page }) => {
  // The pricing table section on Services › Content strategy (blockComponents() and <Sections> from separe/react).
  await page.goto(base + '/services/content-strategy')
  const pricing = page.locator('section.bk-pricing')
  await expect(pricing).toHaveAttribute('data-layout', 'cards')
  await expect(pricing.getByRole('heading', { name: 'Content strategy packages' })).toBeVisible()
  await expect(pricing.locator('.bk-plan')).toHaveCount(3)
  await expect(pricing.locator('.bk-plan--featured .bk-plan__name')).toHaveText('Retainer')
  await expect(pricing.locator('.bk-plan__price').first()).toContainText('1,900')
  // The call to action block at the end of a Journal post (the same map, in @portabletext/react's types).
  await page.goto(base + '/blog/connect-an-ai-agent?site=blog')
  const cta = page.locator('aside.bk-cta')
  await expect(cta).toHaveAttribute('data-tone', 'brand')
  await expect(cta.getByRole('heading', { name: 'Connect your own agent' })).toBeVisible()
  await expect(cta.getByRole('link', { name: 'Get in touch' })).toHaveAttribute('href', '/contact')
})

test('TES-482: mentions and links to documents render with live titles and URLs; a link opens one block', async ({ page }) => {
  // The guide's pages link each other as documents (no URL is stored): the app route gives them their URLs.
  await page.goto(base + '/guide/start')
  const prose = page.locator('.prose')
  await expect(prose.getByRole('link', { name: 'your account' })).toHaveAttribute('href', '/guide/account')
  await expect(prose.getByRole('link', { name: 'your first page' })).toHaveAttribute('href', '/guide/first-page')
  // A link to one block of the target: the heading carries the block's key as its id.
  const block = prose.getByRole('link', { name: 'two-factor authentication' })
  await expect(block).toHaveAttribute('href', '/guide/account#two-factor')
  await block.click()
  await expect(page).toHaveURL(base + '/guide/account#two-factor')
  await expect(page.locator('h2#two-factor')).toHaveText('Two-factor authentication')
  // A mention shows the target's current title.
  await page.goto(base + '/guide/drafts')
  await expect(page.locator('.prose a.mention')).toHaveText('Publishing')
  await expect(page.locator('.prose a.mention')).toHaveAttribute('href', '/guide/publishing')
  // The German pages link the German pages.
  await page.goto(base + '/de/guide/erste-schritte')
  await expect(page.locator('.prose').getByRole('link', { name: 'Ihr Konto' })).toHaveAttribute('href', '/de/guide/ihr-konto')
  // A post mentions another post and an author: links to their pages, by their titles.
  const post = await api.get('/blog/connect-an-ai-agent', { headers: { host: 'blog.localhost:3000' } })
  expect(post.status()).toBe(200)
  const html = await post.text()
  expect(html).toMatch(/<a class="mention" href="[^"]*\/authors\/sam-okafor">Sam Okafor<\/a>/)
  expect(html).toMatch(/<a class="mention" href="[^"]*\/blog\/hello-world">Hello world<\/a>/)
})

test('author pages: the public profile of the author\'s account and their posts; a guest author without one', async ({ page }) => {
  // TES-483: Mira's author document links to her account; the page shows what she made public and nothing else.
  await page.goto(base + '/blog/scouting-the-summit-venue')
  await page.locator('.author-box').getByRole('link', { name: 'More by Mira Novak' }).click()
  await expect(page).toHaveURL(base + '/authors/mira-novak')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Mira Novak')
  const head = page.locator('.author-head')
  await expect(head).toContainText('Managing editor')
  await expect(head).toContainText('Every post gets a second reader.') // a custom profile field, localized
  await expect(head.locator('.pill')).toHaveText(['Editorial workflow', 'Content strategy'])
  await expect(head.getByRole('link', { name: 'Mastodon' })).toHaveAttribute('href', 'https://example.social/@mira')
  await expect(head.locator('img')).toHaveAttribute('src', /\/v1\/profiles\/avatars\/.+\.webp$/)
  await expect(head).not.toContainText('she/her') // pronouns are for the team
  const html = await page.content()
  for (const hidden of ['5550 0101', 'mira@example.com', 'Mon–Fri']) expect(html).not.toContain(hidden)
  await expect(page.locator('.topic-post')).toContainText(['Scouting the summit venue'])
  await page.goto(base + '/de/authors/mira-novak')
  await expect(page.locator('.author-head')).toContainText('Jeder Beitrag bekommt eine zweite Leserin.')
  // A guest author has no account: the author document alone.
  await page.goto(base + '/authors/ada-lovelace')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Ada Lovelace')
  await expect(page.locator('.author-head')).toContainText('Writes about engines and ideas.')
  await expect(page.locator('.topic-post').first()).toBeVisible()
  await page.goto(base + '/authors')
  await expect(page.locator('.author-card').filter({ hasText: 'Mira Novak' })).toContainText('Every post gets a second reader.')
  await expect(page.locator('.author-card')).toHaveCount(10)
})

test('German: field-level and document-level translations, the switcher and the translated contact route', async ({ page }) => {
  await page.goto(base + '/de')
  await expect(page.locator('html')).toHaveAttribute('lang', 'de-DE')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Strukturierte Inhalte für jede Website')
  await expect(page.getByRole('navigation', { name: 'Hauptmenü' }).getByRole('link', { name: 'Über uns' })).toBeVisible()
  await page.goto(base + '/blog/hello-world')
  await page.getByRole('navigation', { name: 'Language' }).getByRole('link', { name: 'Deutsch' }).click()
  await expect(page).toHaveURL(base + '/de/blog/hallo-welt')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hallo Welt')
  await page.goto(base + '/de/kontakt')
  await expect(page.getByRole('heading', { name: 'Schreiben Sie uns' })).toBeVisible()
  await page.goto(base + '/de/guide/ihr-konto')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ihr Konto')
})

test('TES-432: the search page: ranked results with highlights, typos corrected, the type facet, German, and no private post', async ({ page }) => {
  await page.goto(base + '/search')
  await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible()
  const box = page.getByRole('searchbox', { name: 'Search this site' })
  await box.fill('hello world')
  await box.press('Enter')
  await expect(page).toHaveURL(/\/search\?q=hello\+world$/)
  const hit = page.locator('.search-hit').first()
  await expect(hit).toContainText('Hello world')
  await expect(page.locator('.search-count')).toContainText(/\d+ results/)
  await hit.click()
  await expect(page).toHaveURL(base + '/blog/hello-world')
  // A typo is corrected and says so; the type facet narrows the results.
  await page.goto(base + '/search?q=helo+wrld')
  await expect(page.locator('.search-note')).toContainText('Results for')
  await expect(page.locator('.search-hit').first()).toContainText('Hello world')
  await page.goto(base + '/search?q=demo')
  const facets = page.locator('.search-facets')
  if (await facets.count()) {
    await facets.getByRole('link', { name: /Page/ }).click()
    await expect(page).toHaveURL(/type=page/)
    for (const href of await page.locator('.search-hit').evaluateAll((els) => els.map((e) => e.getAttribute('href')))) expect(href).not.toMatch(/^\/blog\//)
  }
  // The document's language: German results link to German URLs.
  await page.goto(base + '/de/search?q=hallo')
  await expect(page.locator('.search-hit').first()).toContainText('Hallo Welt')
  await expect(page.locator('.search-hit').first()).toHaveAttribute('href', '/de/blog/hallo-welt')
  // A private post never shows up for the website, not even its words.
  await page.goto(base + '/search?q=internal+roadmap')
  await expect(page.locator('.search-results')).toBeVisible()
  await expect(page.locator('.search-hit', { hasText: 'Internal roadmap' })).toHaveCount(0)
  // No horizontal scroll at phone width.
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(base + '/search?q=hello')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('the Journal: the second site by its host', async () => {
  const res = await api.get('/', { headers: { host: 'blog.localhost:3000' } })
  expect(res.status()).toBe(200)
  expect(await res.text()).toContain('The Separe Journal')
  // TES-494: a visitor's own X-Forwarded-Host does not pick the site.
  const spoofed = await api.get('/', { headers: { 'x-forwarded-host': 'blog.localhost:3000' } })
  expect(await spoofed.text()).not.toContain('The Separe Journal')
})

test('a form: validation in the page, then a submission that lands in the Submissions screen', async ({ page }) => {
  const email = `e2e-${Date.now()}@example.com`
  await page.goto(base + '/contact')
  const form = page.locator('form.form').first()
  await form.getByRole('button', { name: 'Send' }).click()
  await expect(form.getByRole('alert')).toHaveText('Please check the highlighted fields.')
  await expect(form.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true')
  await form.getByLabel('Name').fill('Next Example')
  await form.getByLabel('Email').fill(email)
  await form.getByLabel('Message').fill('Sent by e2e/tests/next-example.spec.ts')
  await form.getByLabel(/I agree that my details are stored/).check()
  await form.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByRole('status')).toContainText('Thanks!')
  // The agent token may read the form submissions (the site's tokens never can).
  const q = await request.newContext({ baseURL: cms.url, extraHTTPHeaders: { authorization: `Bearer ${cms.tokens!.agent}` } })
  const r = await (await q.get(`/p/${cms.projectId}/v1/data/query/production`, { params: { query: `*[_type == "contact" && email == "${email}"][0]{ name, _sites, "page": _submission.page }` } })).json()
  await q.dispose()
  expect(r.result).toMatchObject({ name: 'Next Example', _sites: ['main'], page: '/contact' })
})

test('a form with an upload: the job application takes a CV', async ({ page }) => {
  await page.goto(base + '/about/careers/open-positions')
  const form = page.locator('form.form').first()
  await form.getByLabel('Name').fill('Next Example')
  await form.getByLabel('Email').fill(`cv-${Date.now()}@example.com`)
  await form.getByLabel('Position').selectOption('Frontend developer')
  await form.getByLabel('Cover letter').fill('Sent by e2e/tests/next-example.spec.ts')
  await form.getByLabel('CV (optional)').setInputFiles({ name: 'cv.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') })
  await form.getByLabel(/kept for six months/).check()
  await form.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByRole('status')).toContainText('Thank you!')
})

test('sitemap, robots.txt, llms.txt, Markdown pages and redirects', async () => {
  const sitemap = await (await api.get('/sitemap.xml')).text()
  expect(sitemap).toContain('hreflang="de-DE" href="http://localhost:3000/de/about"')
  expect(await (await api.get('/robots.txt')).text()).toMatch(/Sitemap: /i)
  expect(await (await api.get('/llms.txt')).text()).toContain('# Separe Demo')
  expect(await (await api.get('/blog/hello-world.md')).text()).toContain('Hello world')
  // An agent gets the Markdown at the page's own URL, and the HTML where there is none; a browser always the HTML.
  const agent = { headers: { accept: 'text/markdown, text/html, */*' } }
  const md = await api.get('/blog/hello-world', agent)
  expect([md.status(), md.headers()['content-type'], md.headers()['cache-control']]).toEqual([200, 'text/markdown; charset=utf-8', 'private, no-store'])
  expect((await api.get('/contact', agent)).headers()['content-type']).toContain('text/html')
  const html = await api.get('/blog/hello-world', { headers: { accept: 'text/html,*/*;q=0.8' } })
  expect(html.headers()['content-type']).toContain('text/html')
  expect(await html.text()).toMatch(/<link rel="alternate" type="text\/markdown" href="[^"]+\/blog\/hello-world\.md"/)
  const news = await api.get('/news')
  expect([news.status(), news.headers().location]).toEqual([301, '/blog'])
  const old = await api.get('/blog/launch-checklist-2025')
  expect([old.status(), old.headers().location]).toEqual([301, '/blog/readable-type-for-long-articles'])
})

test('feeds: /feed.xml, the blog feed with the full text, JSON Feed and Atom under a topic, autodiscovery in the head', async ({ page }) => {
  const rss = await api.get('/feed.xml')
  expect(rss.status()).toBe(200)
  expect(rss.headers()['content-type']).toContain('application/rss+xml')
  const xml = await rss.text()
  expect(xml).toContain('<atom:link href="http://localhost:3000/feed.xml" rel="self"')
  expect(xml).toContain('<link>http://localhost:3000/blog/')
  expect(xml).not.toContain('internal-roadmap')
  expect(await (await api.get('/blog/feed.xml')).text()).toContain('<content:encoded>')
  const json = await (await api.get('/feed.json')).json()
  expect(json.feed_url).toBe('http://localhost:3000/feed.json')
  expect(json.items.length).toBeGreaterThan(2)
  expect((await api.get('/nothing/feed.xml')).status()).toBe(404)
  await page.goto(base + '/blog/hello-world')
  await expect(page.locator('link[rel="alternate"][type="application/rss+xml"][href="http://localhost:3000/blog/feed.xml"]')).toHaveCount(1)
  await expect(page.locator('link[rel="alternate"][type="application/feed+json"][href="http://localhost:3000/feed.json"]')).toHaveCount(1)
})

test('a private post (visibility per document) is not on the website: 404, and no sitemap, llms.txt or blog list entry', async ({ page }) => {
  expect((await api.get('/blog/internal-roadmap')).status()).toBe(404)
  expect(await (await api.get('/feed.xml')).text()).not.toContain('Internal roadmap')
  expect((await api.get('/blog/internal-roadmap.md')).status()).toBe(404)
  const asked = await api.get('/blog/internal-roadmap', { headers: { accept: 'text/markdown' } })
  expect([asked.status(), (await asked.text()).includes('What the team works on next')]).toEqual([404, false])
  expect(await (await api.get('/sitemap.xml')).text()).not.toContain('internal-roadmap')
  expect(await (await api.get('/llms.txt')).text()).not.toContain('Internal roadmap')
  await page.goto(base + '/blog')
  await expect(page.locator('.post-card').first()).toBeVisible()
  await expect(page.getByText('Internal roadmap')).toHaveCount(0)
  // The demo agent is granted private posts; the website's read token is not.
  const q = await request.newContext({ baseURL: cms.url, extraHTTPHeaders: { authorization: `Bearer ${cms.tokens!.agent}` } })
  const r = await (await q.get(`/p/${cms.projectId}/v1/data/query/production`, { params: { query: '*[_id == "internal-roadmap"][0]{ title, _visibility }' } })).json()
  await q.dispose()
  expect(r.result).toEqual({ title: 'Internal roadmap', _visibility: 'private' })
})

test('a private section of the guide: the page below it inherits and is not on the website either', async ({ page }) => {
  expect((await api.get('/guide/internal')).status()).toBe(404)
  expect((await api.get('/guide/launch-checklist')).status()).toBe(404)
  expect(await (await api.get('/sitemap.xml')).text()).not.toContain('launch-checklist')
  await page.goto(base + '/guide')
  await expect(page.getByText('Getting started').first()).toBeVisible()
  await expect(page.getByText('Internal notes')).toHaveCount(0)
  await expect(page.getByText('Launch checklist')).toHaveCount(0)
  // Only the section carries the setting; the demo agent (granted the guide) sees what the page inherits.
  const q = await request.newContext({ baseURL: cms.url, extraHTTPHeaders: { authorization: `Bearer ${cms.tokens!.agent}` } })
  const r = await (await q.get(`/p/${cms.projectId}/v1/data/query/production`, { params: { query: '*[_id in ["guide-internal", "guide-launch-checklist"]] | order(_id asc){ _visibility, _inheritedVisibility }' } })).json()
  await q.dispose()
  expect(r.result).toEqual([{ _visibility: 'private', _inheritedVisibility: null }, { _visibility: null, _inheritedVisibility: 'private' }])
})

test('draft mode shows unpublished changes; a wrong secret is refused', async ({ page }) => {
  expect((await api.get('/api/draft-mode/enable?secret=wrong&redirect=/')).status()).toBe(401)
  await page.goto(base + '/blog/connect-an-ai-agent?site=blog')
  await expect(page.locator('.lead')).toHaveText('Connect Claude Code or any MCP client to your content.')
  await page.goto(base + '/api/draft-mode/enable?secret=change-me&redirect=/blog/connect-an-ai-agent')
  await expect(page.getByRole('status').filter({ hasText: 'Draft preview' })).toBeVisible()
  await expect(page.locator('.lead')).toContainText('Two commands and your agent can edit content.')
})
