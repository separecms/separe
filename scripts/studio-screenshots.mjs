#!/usr/bin/env node
// TES-433: screenshots of the Studio for the docs and the README (docs/images/studio-*.png). Usage:
//
//   node scripts/studio-screenshots.mjs [name ...]     all shots, or only the named ones (studio-dashboard, …)
//
// Most shots come from the local demo, as the docs describe it: the server on :4400 (`npm run demo`, then
// `SEPARE_CONFIG=plugins/separe.config.mjs npm start`) and the Next.js example on :3000 (examples/next-site), so the
// Presentation tool shows the real example website. Override the server with SEPARE_SHOTS_URL. The ✨ AI assist shot needs
// a server LLM, which the demo does not set up: it comes from a throwaway seeded server with the e2e plugin config
// (scripts/serve-seeded.ts) and a stand-in model in this process (standInModel; no real model is called), started only when
// that shot runs; the Schema shots and the manual's assistant shot use it too. The Notion-style shots (0.54)
// show the demo's Editorial handbook (src/cli/seed/handbook-pages.ts), so they need a demo seeded with this version.
//
// Signs in as the demo admin in headless Chromium from e2e/node_modules (never the person's own browser), at
// 1440 × 900 with device scale 2, so every file is 2880 × 1800. On the demo it turns on the Presentation and
// Automations modules for the run and adds the "Route big leads" automation from the Lead routing template (the canvas
// shot); afterwards it puts the modules back as they were and deletes the automation again if it made it.
// Needs `npm ci` in e2e (Playwright and its Chromium).
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'

const ROOT = resolve(import.meta.dirname, '..')
const OUT = join(ROOT, 'docs/images')
const DEMO_URL = process.env.SEPARE_SHOTS_URL ?? 'http://localhost:4400'
const ADMIN = { email: 'demo@example.com', password: 'demo' } // the seed's demo login (src/cli/seed.ts DEMO_ADMIN)
const EDITOR = { email: 'mira@example.com', password: 'demo' } // the demo's editor: the user manual shows what an editor sees
const POST = 'type-for-long-articles' // the seeded post with every article block
const NEW_EXCERPT = 'Three small CSS rules turn a wall of text into an article people finish.' // what the stand-in model proposes
const NOTION_PAGE = 'handbook-onboarding' // the handbook page with a cover, properties of each kind and a long text
const only = process.argv.slice(2)
const { chromium } = createRequire(join(ROOT, 'e2e/package.json'))('@playwright/test')

/** name, server ('demo' or 'mock'), colour scheme, (page, t) => prepares the view, png options; the shot is the whole viewport */
const SHOTS = [
  ['studio-dashboard', 'demo', 'light', async (page, t) => {
    await page.goto(`${t.base}${t.p}/dashboard`)
    await page.getByText('Getting started').first().waitFor()
  }],
  ['studio-content', 'demo', 'light', async (page, t) => {
    await openPost(page, t)
    await scrollField(page, 'title')
  }],
  ['studio-ai-assist', 'mock', 'light', async (page, t) => {
    await openPost(page, t)
    await page.getByRole('tab', { name: 'All fields' }).click() // the Content tab is the article layout, without the fields' labels
    await scrollField(page, 'excerpt')
    await page.getByRole('button', { name: 'AI assist for Excerpt' }).click()
    await page.getByRole('menuitem', { name: 'Shorten' }).waitFor()
  }],
  ['studio-writing-mode', 'demo', 'light', async (page, t) => {
    await openPost(page, t)
    await page.getByRole('tab', { name: 'All fields' }).click()
    await page.locator('[data-path="body"]').getByTestId('pt-expand').click()
    await page.getByTestId('writing-mode').waitFor()
  }],
  ['studio-query', 'demo', 'light', async (page, t) => {
    const builder = {
      type: 'post', filters: [{ field: 'publishedAt', op: '>=', value: '2026-11-01T09:00' }], order: [{ field: 'publishedAt', dir: 'desc' }],
      limit: 10, offset: 0, all: false, pick: [{ field: '_id' }, { field: 'title' }, { field: 'publishedAt' }, { field: 'author' }, { field: '_updatedAt' }], lang: 'en', params: true,
    }
    await page.goto(`${t.base}${t.p}/query?builder=${encodeURIComponent(JSON.stringify(builder))}`)
    await page.getByTestId('query-builder').waitFor()
    await page.getByRole('button', { name: /^Run/ }).click()
    await page.getByText(/^\d+ results?$/).first().waitFor()
  }],
  ['studio-organizations', 'demo', 'light', async (page, t) => {
    await page.goto(`${t.base}/admin/projects`)
    await page.getByRole('heading', { name: 'Demo organization' }).waitFor()
  }],
  ['studio-automation-canvas', 'demo', 'light', async (page, t) => {
    await page.goto(`${t.base}${t.p}/automations/lead-routing`)
    await page.locator('[data-canvas-node="classify"]').waitFor()
  }],
  // 0.54 (TES-447, TES-448): the demo's Notion-style Editorial handbook (a private type in production): its home with the
  // page sidebar and the saved table and board views.
  ['studio-notion-database', 'demo', 'light', async (page, t) => {
    await page.goto(`${t.base}/admin/p/${t.pid}/production/content/handbook?view=all-pages`)
    await page.getByTestId('view-row').first().waitFor()
  }, { dither: 0 }],
  ['studio-notion-board', 'demo', 'light', async (page, t) => {
    await page.goto(`${t.base}/admin/p/${t.pid}/production/content/handbook?view=by-state`)
    await page.getByTestId('board-card').first().waitFor()
  }, { dither: 0 }], // dithering bands the pale board columns
  ['studio-notion-page', 'demo', 'light', notionPage],
  // 0.54 (Schema screen): the type explorer and the Add document type wizard, from the throwaway seeded server (the wizard
  // only checks the type there; it never writes to the demo's schema, which is managed in code anyway).
  ['studio-schema', 'mock', 'light', async (page, t) => {
    await page.goto(`${t.base}${t.p}/schema/post`)
    await page.getByTestId('field-tree').waitFor()
  }],
  ['studio-schema-wizard', 'mock', 'light', async (page, t) => {
    await page.goto(`${t.base}${t.p}/schema/post`)
    await page.getByTestId('add-type').click()
    const wizard = page.getByTestId('new-type-wizard')
    await wizard.getByLabel('Title').fill('Meeting notes')
    await wizard.getByRole('button', { name: 'Next' }).click()
    await wizard.getByText('Notion-style page', { exact: true }).click()
    await wizard.getByRole('button', { name: 'Next' }).click()
    await wizard.getByRole('button', { name: 'Next' }).click()
    await wizard.getByTestId('builder-field').first().waitFor() // TES-480: the wizard's field step is the builder's list
  }],
  // TES-480: the type builder, on the throwaway server's schema taken over for the run (the demo's stays managed in code).
  ['studio-type-builder', 'mock', 'light', async (page, t) => {
    await typeBuilder(page, t)
    await page.locator('[data-testid=builder-field][data-field=excerpt]').getByRole('button', { name: /Open settings$/ }).click()
    await page.getByTestId('field-settings').waitFor()
  }],
  ['studio-type-builder-palette', 'mock', 'light', async (page, t) => {
    await typeBuilder(page, t)
    await page.getByTestId('type-builder').getByRole('button', { name: 'Add field', exact: true }).click()
    await page.getByTestId('field-palette').waitFor()
  }],
  ['studio-presentation', 'demo', 'light', presentation],
  ['studio-presentation-dark', 'demo', 'dark', presentation],
  // TES-517 C1: the one SEO page with the tabs of the four SEO plugins (the Audit tab), for docs/guides/seo.md.
  ['studio-seo', 'demo', 'light', async (page, t) => {
    await page.goto(`${t.base}${t.p}/plugins/seo/seo`)
    await page.getByTestId('tool-tabs').waitFor()
    await page.getByText('Average SEO score').waitFor()
  }],
  // TES-862: the user manual (docs/images/manual/*.webp), as an editor sees the screens, cut to the part a page is about.
  ['manual/more-panel', 'demo', 'light', async (page, t) => {
    await page.goto(`${t.base}${t.p}/dashboard`)
    await page.getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('dialog', { name: 'More tools' }).waitFor()
  }, { manual: { x: 0, y: 0, width: 760, height: 760 } }],
  ['manual/editor', 'demo', 'light', async (page, t) => {
    await openPost(page, t)
    await page.getByRole('button', { name: 'Collapse Blog posts' }).click() // room for the editor
  }, { manual: {} }],
  ['manual/list-filter', 'demo', 'light', async (page, t) => {
    await page.goto(`${t.base}${t.p}/content/post`)
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    await page.getByRole('option', { name: 'Status' }).or(page.getByRole('menuitem', { name: 'Status' })).first().click()
    await page.getByRole('option', { name: 'Draft' }).or(page.getByRole('menuitemcheckbox', { name: 'Draft' })).first().click()
    await page.keyboard.press('Escape')
  }, { manual: {} }],
  ['manual/focal-point', 'demo', 'light', async (page, t) => {
    await page.goto(`${t.base}${t.p}/content/post/hello-world`)
    await page.getByRole('button', { name: 'Collapse Blog posts' }).click()
    await page.locator('main button:visible').filter({ hasText: /crop/i }).first().click()
    await page.getByRole('dialog', { name: 'Focal point and crop' }).waitFor()
  }, { manual: { of: '[role=dialog]' } }],
  ['manual/submissions', 'demo', 'light', async (page, t) => {
    await page.goto(`${t.base}${t.p}/submissions/contact`)
    await page.getByRole('link', { name: /^Jana Novak/ }).click()
    await page.getByRole('link', { name: 'jana.novak@example.com', exact: true }).waitFor()
  }, { manual: {} }],
  ['manual/ai-proposal', 'demo', 'light', async (page, t) => {
    await page.goto(`${t.base}${t.p}/inbox?tab=tasks`)
    await page.getByRole('row', { name: /AI agent proposal/ }).last().click()
    await page.getByRole('button', { name: 'Apply to draft' }).first().waitFor()
  }, { manual: {} }],
  // The assistant with a proposed change, answered by the stand-in model.
  ['manual/assistant', 'mock', 'light', async (page, t) => {
    await openPost(page, t)
    await page.getByRole('button', { name: 'Collapse Blog posts' }).click()
    await page.locator('[data-testid="assistant-open-topbar"]:visible').first().click()
    await page.getByTestId('assistant-input').fill('Make the excerpt more inviting')
    await page.getByTestId('assistant-input').press('Enter')
    await page.getByTestId('proposal-apply').waitFor()
    await page.getByTestId('assistant-cite-link').waitFor()
  }, { manual: {} }],
  // The project's plugin settings pages the guides show: only the page's content, as a tall WebP (docs/images/plugin-settings/).
  ['plugin-settings/seo-project-content', 'demo', 'light', pluginSettings('seo'), { webp: true }],
  ['plugin-settings/seo-project-analysis', 'demo', 'light', pluginSettings('seo/analysis'), { webp: true }],
  ['plugin-settings/seo-insights-project-connection', 'demo', 'light', pluginSettings('seo-insights'), { webp: true }],
].filter(([name]) => !only.length || only.includes(name))

/** A project plugin settings page (`settings/plugin-settings/<plugin>[/<page>]`), shot at a narrow, tall viewport. */
function pluginSettings(path) {
  return async (page, t) => {
    await page.setViewportSize({ width: 900, height: 1600 })
    await page.goto(`${t.base}${t.p}/settings/plugin-settings/${path}`)
    await page.locator('main h1').first().waitFor()
  }
}

/** TES-480: the builder of the Blog post type, editable (the throwaway server's schema becomes live). */
async function typeBuilder(page, t) {
  await t.call('PUT', `/v1/projects/${t.pid}/schema/owner`, { owner: 'live' })
  await page.goto(`${t.base}${t.p}/schema/post?edit=1`)
  await page.getByTestId('builder-field').first().waitFor()
}

async function openPost(page, t) {
  await page.goto(`${t.base}${t.p}/content/post/${POST}`)
  await page.getByTestId('editor-footer').waitFor()
}

/** Scrolls the editor so the field sits near the top (the post opens on its large main image). */
async function scrollField(page, path) {
  await page.locator(`[data-path="${path}"]`).first().evaluate((el) => el.scrollIntoView({ block: 'start' }))
}

/** 0.54 (TES-443): a page of the demo handbook: cover, icon, properties (schema and per page) and the start of the body. */
async function notionPage(page, t) {
  await page.goto(`${t.base}/admin/p/${t.pid}/production/content/handbook/${NOTION_PAGE}`)
  // The cover's image derivatives are made on the first request of a fresh server, which can take a while.
  await page.getByTestId('page-cover-image').waitFor({ timeout: 60_000 })
  await page.mouse.move(0, 0)
}

async function presentation(page, t) {
  await page.goto(`${t.base}${t.p}/presentation?type=page&id=home&preview=/`)
  const heading = page.frameLocator('iframe').first().getByRole('heading', { level: 1 }).first()
  await heading.waitFor({ timeout: 30_000 })
  await page.getByText(/Visual editing connected/).waitFor({ timeout: 30_000 })
  // The Next.js example runs in dev mode on :3000; its dev indicator is not part of the website.
  for (const f of page.frames()) await f.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((el) => el.remove())).catch(() => {})
  await heading.hover()
}

// ------------------------------------------------------------------ servers
const browser = await chromium.launch()
const cleanups = []

/** Signs in and returns { base, p (the Demo site's Studio path), storage, call } for one server. */
async function target(base) {
  const api = await browser.newContext()
  const login = await api.request.post(`${base}/v1/auth/login`, { data: ADMIN })
  if (!login.ok()) throw new Error(`studio-screenshots: cannot sign in to ${base} as ${ADMIN.email} (${login.status()}). Seed and start the demo first.`)
  const { csrfToken } = await (await api.request.get(`${base}/v1/auth/me`)).json()
  const call = async (method, path, data) => {
    const r = await api.request.fetch(`${base}${path}`, { method, headers: { 'x-csrf-token': csrfToken }, data })
    if (!r.ok()) throw new Error(`studio-screenshots: ${method} ${path} → ${r.status()} ${await r.text()}`)
    return r.json()
  }
  const project = (await call('GET', '/v1/projects')).projects.find((p) => p.name === 'Demo site')
  if (!project) throw new Error(`studio-screenshots: no "Demo site" project on ${base}; run \`npm run demo\` first`)
  const editor = await browser.newContext()
  await editor.request.post(`${base}/v1/auth/login`, { data: EDITOR })
  return { base, pid: project.id, p: `/admin/p/${project.id}/production`, storage: await api.storageState(), editor: await editor.storageState(), call }
}

async function demoTarget() {
  const t = await target(DEMO_URL)
  // The instance level's own switches (B12: `{ name: boolean }`, null = not set at this level), put back afterwards.
  // Only the switch this run changes: the whole map would be refused (a sign-in method such as the magic link is not
  // switched here), and nothing would be put back.
  const automationsBefore = (await t.call('GET', '/v1/instance/modules')).modules.find((m) => m.name === 'automations')
  cleanups.push(() => t.call('PATCH', '/v1/instance/modules', { modules: { automations: automationsBefore?.source === 'instance' ? automationsBefore.enabled : null } }))
  await t.call('PATCH', '/v1/instance/modules', { modules: { automations: true } })
  const automations = (await t.call('GET', `/v1/projects/${t.pid}/automations`)).automations.map((a) => a.id)
  if (SHOTS.some(([n]) => n === 'studio-automation-canvas') && !automations.includes('lead-routing')) {
    // TES-517 C6: the example of the separe-automations skill (there are no built-in templates).
    const examples = readFileSync(join(ROOT, 'skills/separe-automations/references/examples.md'), 'utf8')
    const definition = [...examples.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1])).find((d) => d.id === 'lead-routing')
    await t.call('PUT', `/v1/projects/${t.pid}/automations/lead-routing`, { definition })
    cleanups.push(() => t.call('DELETE', `/v1/projects/${t.pid}/automations/lead-routing`))
    // A placeholder webhook, so the canvas shows a valid automation instead of a missing-secret warning.
    const secrets = (await t.call('GET', `/v1/projects/${t.pid}/automation-secrets`)).secrets.map((x) => x.name)
    if (!secrets.includes('SLACK_WEBHOOK_URL')) {
      await t.call('PUT', `/v1/projects/${t.pid}/automation-secrets/SLACK_WEBHOOK_URL`, { value: 'https://hooks.slack.com/services/EXAMPLE' })
      cleanups.push(() => t.call('DELETE', `/v1/projects/${t.pid}/automation-secrets/SLACK_WEBHOOK_URL`))
    }
  }
  return t
}

/** A stand-in for the model: an OpenAI-compatible endpoint that proposes a new excerpt for POST, then says so. */
async function standInModel() {
  const reply = (messages) => {
    const step = messages.slice(messages.map((m) => m.role).lastIndexOf('user')).filter((m) => m.role === 'tool').length
    const chunk = (delta, finish) => ({ model: 'studio-shots', choices: [{ index: 0, delta, finish_reason: finish }] })
    const tool = (name, args) => chunk({ tool_calls: [{ index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls')
    if (step === 0) return tool('get_documents', { ids: [POST] })
    if (step === 1) return tool('propose_edit', { documentId: POST, set: { excerpt: NEW_EXCERPT }, summary: 'A more inviting excerpt' })
    return chunk({ content: `Here is a more inviting excerpt for [Readable type for long articles](doc:production/${POST}). It says what the reader gets. Apply it to the draft when you like it.` }, 'stop')
  }
  const model = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const usage = { choices: [], usage: { prompt_tokens: 1200, completion_tokens: 40 } }
      res.setHeader('content-type', 'text/event-stream')
      res.end([reply(raw ? JSON.parse(raw).messages ?? [] : []), usage].map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n')
    })
  })
  await new Promise((r) => model.listen(0, '127.0.0.1', r))
  cleanups.push(() => { model.closeAllConnections(); model.close() })
  return `http://127.0.0.1:${model.address().port}/v1`
}

async function mockTarget() {
  const tmp = mkdtempSync(join(tmpdir(), 'separe-studio-shots-'))
  const out = join(tmp, 'server.json')
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'scripts/serve-seeded.ts'), '--data-dir', join(tmp, 'data'), '--out', out], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, SEPARE_CONFIG: 'e2e/support/separe.config.mjs', SEPARE_UPDATE_CHECK: '0', SEPARE_ENV_FILE: 'none' },
  })
  cleanups.push(() => { child.kill('SIGTERM'); rmSync(tmp, { recursive: true, force: true }) })
  const until = Date.now() + 90_000
  while (!existsSync(out)) {
    if (child.exitCode !== null || Date.now() > until) throw new Error('studio-screenshots: the seeded server did not start (run scripts/serve-seeded.ts by hand to see why)')
    await new Promise((r) => setTimeout(r, 200))
  }
  const t = await target(JSON.parse(readFileSync(out, 'utf8')).url)
  await t.call('PATCH', '/v1/instance/ai', { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: await standInModel() }], models: [{ provider: 'main', model: 'studio-shots' }], secrets: { main: { apiKey: 'sk-studio-shots-0123456789' } } })
  await t.call('PATCH', `/v1/projects/${t.pid}/ai`, { enabled: true })
  return t
}

try {
  const targets = {}
  for (const [name, server, scheme, prepare, png = {}] of SHOTS) {
    targets[server] ??= await (server === 'mock' ? mockTarget() : demoTarget())
    const t = targets[server]
    const ctx = await browser.newContext({ storageState: png.manual ? t.editor : t.storage, viewport: png.manual ? { width: 1280, height: 800 } : { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: scheme, reducedMotion: 'reduce' })
    // The Studio's theme follows the system unless the person picked one (separe.theme in localStorage).
    await ctx.addInitScript((theme) => { try { localStorage.setItem('separe.theme', theme); localStorage.setItem('separe.e2e.noWelcome', '1') } catch {} }, scheme) // no welcome over the screen (admin/src/lib/welcome.ts)
    const page = await ctx.newPage()
    await prepare(page, t)
    await page.evaluate(() => document.fonts.ready)
    if (png.manual) {
      await page.mouse.move(0, 0)
      await page.evaluate(() => document.activeElement?.blur()) // no hover, no focus ring
    }
    await page.waitForTimeout(800) // menus, the canvas fit and image fades settle
    if (png.manual) {
      const { of, ...clip } = png.manual
      const shot = await (of ? page.locator(of).first().screenshot() : page.screenshot(clip.width ? { clip } : {}))
      await sharp(shot).resize({ width: 1536, withoutEnlargement: true }).webp({ quality: 80 }).toFile(join(OUT, `${name}.webp`)) // twice the text column of Help
      await ctx.close()
      console.log(`studio-screenshots: docs/images/${name}.webp`)
      continue
    }
    if (png.webp) {
      // Plugin settings: the page's own content (without the Studio's sidebar and header), at half size as before.
      // Clipped below the page's last element, so the tall viewport leaves no empty band at the bottom.
      const box = await page.locator('main').first().evaluate((main) => {
        const r = main.getBoundingClientRect()
        let bottom = r.top
        for (const el of main.querySelectorAll('*')) { const b = el.getBoundingClientRect(); if (b.height > 0 && b.height < r.height) bottom = Math.max(bottom, b.bottom) }
        return { x: r.left, y: r.top, width: r.width, height: Math.min(r.height, bottom - r.top + 32) }
      })
      const shot = await page.screenshot({ clip: box })
      const { width } = await sharp(shot).metadata()
      await sharp(shot).resize({ width: Math.round(width / 2) }).webp({ quality: 82 }).toFile(join(OUT, `${name}.webp`))
      await ctx.close()
      console.log(`studio-screenshots: docs/images/${name}.webp`)
      continue
    }
    // A 256-colour palette keeps the files near the old hand-made ones (about a third of a plain PNG).
    await sharp(await page.screenshot()).png({ palette: true, quality: 90, effort: 10, compressionLevel: 9, ...png }).toFile(join(OUT, `${name}.png`))
    await ctx.close()
    console.log(`studio-screenshots: docs/images/${name}.png`)
  }
} finally {
  for (const undo of cleanups.reverse()) await Promise.resolve().then(undo).catch((e) => console.error(e.message))
  await browser.close()
}
