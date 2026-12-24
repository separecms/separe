// TES-431: the Demo site is the one showcase of what Separe does. seed() writes the content model
// and the content; this module adds the parts a real team sets up around them: people with built-in and custom roles,
// a pending invitation, releases and a scheduled publish, German translations (field and document level, SEO per
// language) with a glossary, a draft an agent proposed, automations with an open approval, a webhook, firewall rules,
// a snapshot schedule, media metadata, the llms.txt summaries and a second redirect. Every content write goes through
// ContentService (app.content.actions, the releases service), like the rest of the seed.
// The Notion-style handbook (0.54) is seeded by ./handbook.ts after this module. What the demo shows is listed in docs/getting-started/demo.md ("What the demo shows"); test/demo-showcase.test.ts
// checks one item per feature.
import { readFileSync } from 'node:fs'
import { DEMO_WEBHOOK_SECRET } from '../../../sdk/cli/demo-website.ts'
import sharp from 'sharp'
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import { seedAutomationHistory } from './automations-history.ts' // TES-774
import type { ApiToken, User } from '../../store/types.ts'
import { seedTeam, seedTeamActivity, seedTeamProfiles, seedTeamReview } from './people.ts'
import { resolveAccess } from '../../auth/permissions.ts'
import { releases } from '../../releases/service.ts'
import { translation } from '../../i18n/translation/index.ts'
import { automations } from '../../automations/service.ts'
import { moduleEnabled } from '../../modules.ts'
import { firewall } from '../../firewall/index.ts'
import { applyFirewallPatch, withDefaults } from '../../firewall/settings.ts'
import { dataops } from '../../dataops/service.ts'
import { mediaLibrary } from '../../media/library.ts'
import { editImage } from '../../media/edit.ts' // TES-547
import { agents } from '../../agent/index.ts'
import { ABOUT_TEXT_DE, WEB_DESIGN_TEXT } from './demo-pages.ts'
import { POST_SEO } from './seo.ts'
import { clientLogoSvg } from './images.ts' // TES-545

// TES-492: the people (accounts, roles, invitations) and what they did live in ./people.ts.
/** TES-560: the Demo agent's post that a person reviewed (AI disclosure). */
export const AI_WRITTEN_POST = 'how-we-label-ai-writing'

export { DEMO_TEAM, DEMO_INVITES } from './people.ts'
/** The webhook's signing secret (local demos only): the same value in examples/next-site/.env.local turns revalidation on. */
export { DEMO_WEBHOOK_SECRET } // TES-780: defined with the demo's website (sdk/cli/demo-website.ts); separe demo website writes it into .env.local

interface Input {
  ctx: Ctx
  owner: User
  /** The Demo agent's token (its drafts are proposals for review in Tasks). */
  agentToken: ApiToken
  /** The demo's generated assets: title, description, tags and credit are filled in. */
  assets: { id: string; title: string; description: string; tags: string[] }[]
  /** A drawn picture as an image value, for the team's posts. */
  img: (key: string, extra?: Record<string, unknown>) => Record<string, unknown>
  /** TES-483: the drawn portraits by name (the avatars of the team's profiles). */
  faces: Record<string, Uint8Array>
  /** TES-550: the photo the image editor demo fixes (the Tatras photo of the demo media cache); default: the drawn lake. */
  editorPhoto?: string
}

/** Seeds the showcase around the Demo site's content. */
export async function seedShowcase(app: App, { ctx, owner, agentToken, assets, img, faces, editorPhoto }: Input) {
  const pid = ctx.project.id
  const project = app.project(pid)
  const now = Date.now()
  /** An ISO date-time `days` from now at `hour`:00 UTC (schedules must lie in the future). */
  const at = (days: number, hour = 8) => { const d = new Date(now + days * 86_400_000); d.setUTCHours(hour, 0, 0, 0); return d.toISOString() }

  // ---------------------------------------------------------------- people, roles, an invitation
  // TES-492: several people per role, an invitation nobody accepted yet and a disabled account (./people.ts).
  const { people, byKey, translatorRole: translator } = await seedTeam(app, pid, owner)
  seedTeamActivity(app, { ctx, byKey, img })
  await seedTeamProfiles(app, { ctx, byKey, faces }) // TES-483: profiles, avatars and the author documents' link to their person
  const as = (u: User): Ctx => ({ ...ctx, access: resolveAccess({ kind: 'user', user: u }, pid, () => 'owner') }) // history names the person

  // ---------------------------------------------------------------- German: field level, document level, SEO per language
  // German is the websites' second language (/de): untranslated content falls back to English.
  // The other sections of About have their German in src/cli/seed/demo-pages.ts; its first text gets
  // it here, with the page's title. Its SEO texts are in both languages from the start (src/cli/seed/seo.ts).
  const aboutSections = ((app.store.load(ctx.ds).get('about') as unknown as { sections?: Record<string, unknown>[] })?.sections ?? [])
    .map((s) => (s._key === 'about-text' ? { ...s, content: { ...(s.content as object), de: ABOUT_TEXT_DE } } : s))
  app.content.actions(ctx, [
    { actionType: 'edit', id: 'about', patch: { set: { 'title.de': 'Über uns',
      sections: aboutSections } } },
    { actionType: 'edit', id: 'team', patch: { set: { 'title.de': 'Team' } } },
    { actionType: 'publish', id: 'about' }, { actionType: 'publish', id: 'team' },
    // Document level: the post in German, published (its date, author, categories and image follow the English post).
    { actionType: 'translate', id: 'hello-world', lang: 'de', attributes: { title: 'Hallo Welt', slug: 'hallo-welt', excerpt: 'Unser erster Beitrag, geschrieben in Separe.',
      body: HELLO_WORLD_DE, tags: ['einführung', 'separe'], seo: POST_SEO['hello-world--de'] } },
    { actionType: 'publish', id: 'hello-world--de' },
  ])
  // The translator's German draft of another post, waiting for an editor.
  app.content.actions(as(people.translator), [{ actionType: 'translate', id: 'type-for-long-articles', lang: 'de', attributes: { title: 'Gut lesbare Schrift für lange Artikel', slug: 'gut-lesbare-schrift', excerpt: 'Ein paar CSS-Regeln, mit denen sich lange Texte angenehm lesen.' } }])
  // The glossary of the translation workflow: names stay, product terms translate the same way everywhere.
  const tr = translation(app)
  const glossary: Record<string, unknown>[] = [
    { term: 'Separe', doNotTranslate: true, caseSensitive: true, note: 'Product name' },
    { term: 'Separe Journal', doNotTranslate: true, caseSensitive: true, note: 'The blog site' },
    { term: 'page builder', translations: { de: 'Seitenbaukasten' } },
    { term: 'draft', translations: { de: 'Entwurf' } },
    { term: 'release', translations: { de: 'Release' }, note: 'A group of changes published together' },
  ]
  for (const g of glossary) { try { tr.glossaryUpsert(project, g) } catch { /* a second seed run: the term exists */ } }

  // ---------------------------------------------------------------- releases and a scheduled publish
  const rel = releases(app)
  // A release that went live: clearer excerpts on two posts, so Published has one to look at (and to revert).
  const POSTS: [string, string][] = [['hello-world', 'A first post.'], ['type-for-long-articles', 'CSS for long texts.']]
  const excerpts = POSTS.map(([id]) => [id, (app.store.load(ctx.ds).get(id) as unknown as { excerpt?: string }).excerpt] as const)
  app.content.actions(as(people.editor), POSTS.flatMap(([id, excerpt]) => [{ actionType: 'edit' as const, id, patch: { set: { excerpt } } }, { actionType: 'publish' as const, id }]))
  const polish = rel.create(as(people.editor), { title: 'Clearer excerpts', description: 'Excerpts that say what a post is about, for the lists and the search results.' })
  for (const [id, excerpt] of excerpts) rel.putVersion(as(people.editor), polish.id, id, { patch: { set: { excerpt } } })
  rel.publish(as(people.editor), polish.id)
  // A release scheduled two weeks out: a new post, a new hero on the Journal's front page and a changed excerpt.
  const winter = rel.create(ctx, { title: 'Winter edition', description: 'The Journal\'s winter look and its first winter post, live together in the morning.', publishAt: at(14, 8), timezone: 'Europe/Bratislava' })
  rel.putVersion(ctx, winter.id, 'winter-content-plan', { type: 'post', document: { _lang: 'en', title: 'Plan your winter content in one afternoon', slug: { _type: 'slug', current: 'winter-content-plan' },
    publishedAt: at(14, 8), author: { _type: 'reference', _ref: 'ada-lovelace' }, categories: [{ _type: 'reference', _ref: 'guides', _key: 'c0' }], _sites: ['blog'],
    excerpt: 'A simple calendar, three kinds of posts and a release that ships them together.', body: '## One afternoon\n\nList the dates that matter, pick three kinds of posts and put them in a release.' } })
  const journal = app.store.load(ctx.ds).get('home-blog') as unknown as { sections: Record<string, unknown>[] }
  rel.putVersion(ctx, winter.id, 'home-blog', { patch: { set: { sections: journal.sections.map((s, i) => (i === 0 ? { ...s, heading: { en: 'The Separe Journal: winter edition' } } : s)) } } })
  rel.putVersion(ctx, winter.id, 'hello-world', { patch: { set: { excerpt: 'Our first post, written in Separe, now with a winter update.' } } })
  // TES-770: its summary, for reviewers and agents (Write summary drafts one with AI; this one is written by hand).
  rel.update(ctx, winter.id, { summary: 'Adds the post "Plan your winter content in one afternoon", gives the Journal\'s front page a winter heading, and updates the excerpt of "Hello world". Nothing is taken offline.' })
  rel.schedule(ctx, winter.id, { publishAt: at(14, 8), timezone: 'Europe/Bratislava' })
  // An open release without a date: the Services pages are being rewritten.
  const services = rel.create(ctx, { title: 'Services rewrite', description: 'New copy for the Services pages. Publish when Mira has reviewed it.' })
  const webDesign = (app.store.load(ctx.ds).get('web-design') as unknown as { sections: Record<string, unknown>[] }).sections
  rel.putVersion(ctx, services.id, 'web-design', { patch: { set: { sections: webDesign.map((s) => (s._key === 'web-design-text'
    ? { ...s, content: { en: WEB_DESIGN_TEXT.replace('Fast, accessible sites built from structured content.', 'Fast, accessible sites built from structured content, with an editorial workflow your team will actually use.') } } : s)) } } })
  // One document on its own schedule: Leo's post, reviewed, goes out on the next publishing day at 09:00 CET.
  app.content.actions(as(people.contributor), [{ actionType: 'create', type: 'post', id: 'questions-before-a-redesign', attributes: {
    _lang: 'en', title: 'Five questions to ask before a redesign', publishedAt: at(3, 8), author: 'ada-lovelace', categories: ['guides'], topics: ['ux-design', 'content-strategy'], _sites: ['blog'],
    excerpt: 'What to settle with your team before anyone opens a design tool.',
    body: '## Before the first sketch\n\n1. Who is the site for?\n2. What must a visitor be able to do?\n3. Which content exists, and who keeps it up to date?\n4. What do we measure?\n5. What can we stop doing?' } }])
  rel.scheduleDocument(as(people.editor), { documentId: 'questions-before-a-redesign', action: 'publish', at: at(3, 8), timezone: 'Europe/Bratislava' })

  // ---------------------------------------------------------------- the publishing calendar (TES-501)
  // The coming weeks on the calendar: the scheduled post and the Winter edition above, three drafts with a planned
  // date (the post type's `plannedFor`), a release that is planned but not scheduled yet, and a saved view.
  const day = (days: number) => at(days).slice(0, 10)
  const planned: [number, User, string, string, string][] = [
    [5, people.contributor, 'internal-links-that-help', 'Internal links that help readers', 'Where a link earns its place, and where it only interrupts.'],
    [9, people.editor, 'editing-in-two-passes', 'Edit in two passes', 'One pass for the argument, one for the sentences.'],
    [17, people.contributor, 'archive-pages-worth-visiting', 'Archive pages worth visiting', 'Topic and author pages that are more than a list of links.'],
  ]
  for (const [days, who, id, title, excerpt] of planned) {
    app.content.actions(as(who), [{ actionType: 'create', type: 'post', id, attributes: {
      _lang: 'en', title, plannedFor: day(days), author: 'ada-lovelace', categories: ['guides'], _sites: ['blog'], excerpt } }])
  }
  const review = rel.create(as(people.editor), { title: 'Year in review', description: 'The look back at the year, for the first weeks of the new one.', publishAt: at(23, 9), timezone: 'Europe/Bratislava' })
  rel.putVersion(as(people.editor), review.id, 'year-in-review', { type: 'post', document: { _lang: 'en', title: 'The Journal\'s year in review', slug: { _type: 'slug', current: 'year-in-review' },
    publishedAt: at(23, 9), author: { _type: 'reference', _ref: 'ada-lovelace' }, categories: [{ _type: 'reference', _ref: 'guides', _key: 'c0' }], _sites: ['blog'],
    excerpt: 'What we published, what readers came back to, and what we would do differently.', body: '## The short version\n\nFewer, longer guides did better than many short ones.' } })

  // ---------------------------------------------------------------- an agent's draft for review (Tasks)
  agents(app) // its commit listener records token-written drafts as proposals (the server creates it on start; the seed runs before)
  const agent: Ctx = { ...ctx, access: resolveAccess({ kind: 'token', token: agentToken, via: 'mcp' }, pid, () => undefined) }
  app.content.actions(agent, [{ actionType: 'create', type: 'post', id: 'alt-text-checklist', attributes: {
    _lang: 'en', title: 'An alt text checklist for editors', publishedAt: at(7, 8), author: 'ada-lovelace', categories: ['writing'], topics: ['accessibility'], _sites: ['blog'],
    excerpt: 'Five checks that make every image on the site useful to people who cannot see it.',
    body: '## Five checks\n\n- Say what the image shows and why it is there.\n- Keep it under 125 characters.\n- Skip "image of".\n- Describe decorative images by their mood.\n- Never put text that matters inside an image.' } }])
  // TES-560: AI disclosure. Blog posts go live only after a person reviewed what an AI agent wrote (ai.requireHumanReview
  // on the type). The Demo agent wrote this post (it drafts only), Mira read it, marked it reviewed and published it: the
  // post's `_ai` stamp says so (the editor's AI badge; the disclosure line under the post on the website).
  app.content.actions(agent, [{ actionType: 'create', type: 'post', id: AI_WRITTEN_POST, attributes: {
    _lang: 'en', title: 'How we label AI-assisted writing', publishedAt: at(-2, 9), author: 'ada-lovelace', categories: ['guides'], topics: ['content-strategy'], _sites: ['blog'],
    excerpt: 'An agent drafts, a person reviews, and every post says which of the two wrote it.', seo: POST_SEO[AI_WRITTEN_POST],
    body: '## Who wrote this?\n\nOur agent wrote the first draft of this post. An editor read it, checked the facts and marked it reviewed before it went live. The line under the post says so.\n\n' +
      '## The rule\n\nBlog posts need a person\'s review before an AI-written version is published. An agent, an automation or a schedule cannot publish it until then.\n\n' +
      '## Why we tell you\n\nReaders should know where a text comes from. Since August 2026 the EU AI Act asks for a label on AI-written text about matters of public interest, unless a person reviewed it and the publisher takes editorial responsibility. We show the line either way.' } }])
  app.content.actions(as(people.editor), [{ actionType: 'review', id: AI_WRITTEN_POST }])
  app.content.actions(as(people.editor), [{ actionType: 'publish', id: AI_WRITTEN_POST }])

  // ---------------------------------------------------------------- website wiring: redirect, webhook, llms.txt
  app.redirects.create(project, ctx.ds, { from: '/blog/launch-checklist-2025', to: '/blog/readable-type-for-long-articles', status: 301, note: 'The deleted 2025 checklist (in the Trash)' })
  app.admin.createHook({ projectId: pid, datasetId: ctx.ds.id, name: 'Next.js revalidation', url: 'http://localhost:3000/api/revalidate', enabled: false, secret: DEMO_WEBHOOK_SECRET,
    events: ['published', 'unpublished', 'deleted'], filter: '_type in ["post", "page", "siteSettings"]', projection: '{ _id, _type, "slug": slug.current }', headers: {} })
  // C4 (TES-517): a deploy hook is a webhook with a wait (debounceSeconds). Off in the demo (the URL is a sample); two
  // past deliveries fill the dashboard's Webhook deliveries widget.
  const deploy = app.admin.createHook({ projectId: pid, datasetId: ctx.ds.id, name: 'Vercel', url: 'https://api.vercel.com/v1/integrations/deploy/prj_demo/sample', enabled: false,
    events: ['published', 'unpublished', 'deleted'], filter: null, projection: null, headers: {}, debounceSeconds: 30 })
  for (const [i, ok] of [[2, true], [26, false]] as const) {
    const when = new Date(Date.now() - i * 3600_000).toISOString()
    app.admin.db.prepare(`INSERT INTO webhook_deliveries (id, webhook_id, transaction_id, document_id, operation, body, status, attempts, last_status, last_error, created_at, completed_at)
      VALUES (?, ?, ?, ?, 'published', '{}', ?, ?, ?, ?, ?, ?)`).run(`dlv_demo_${deploy.id}_${i}`, deploy.id, `demo-${i}`, 'readable-type-for-long-articles', ok ? 'succeeded' : 'failed', ok ? 1 : 6, ok ? 201 : 404, ok ? null : 'HTTP 404', when, when)
  }

  // ---------------------------------------------------------------- media metadata
  const lib = mediaLibrary(app)
  for (const a of assets) lib.update(ctx, a.id, { title: a.title, description: a.description, tags: a.tags, creditLine: 'Generated by the Separe seed', license: 'CC0-1.0' })
  // TES-545: the versions of a file. Someone replaced the Northwind logo with last year's orange file and restored the
  // right one: its detail lists both under Versions, and the orange one can be restored again.
  const northwind = assets.find((a) => a.title === 'Northwind logo')
  if (northwind) {
    const wrong = await lib.replace(ctx, northwind.id, clientLogoSvg('northwind', '#C2410C'), { filename: 'logo-northwind-2025.svg' })
    await lib.restoreVersion(ctx, wrong.newId, northwind.id)
  }
  // TES-547: the image editor. The lake photo was uploaded sideways and fixed with Rotate right: its Versions show the
  // sideways upload, and the photo story and Careers use the fixed file. TES-550: with the demo media cache, the
  // Tatras photo the content shows (its alt text, credit and folder stay, as for the drawn lake).
  const lake = editorPhoto ? { id: editorPhoto } : assets.find((a) => a.title === 'Lake in the High Tatras')
  if (lake) {
    const stored = lib.get(ctx, lake.id)
    const sideways = new Uint8Array(await sharp(readFileSync(app.blobs.path(app.blobKey(pid, String(stored.path))))).rotate(270).jpeg({ quality: 88 }).toBuffer())
    const up = await lib.replace(ctx, lake.id, sideways, { filename: 'tatras-lake.jpg' })
    await editImage(app, ctx, up.newId, { rotate: 90 })
  }
  // TES-544: a webhook for media changes (off: the URL is a sample), e.g. to purge a CDN when a file is replaced.
  app.admin.createHook({ projectId: pid, datasetId: ctx.ds.id, name: 'Media CDN purge', url: 'https://cdn.example.com/purge', enabled: false,
    events: ['asset.replaced', 'asset.deleted'], filter: null, projection: null, headers: {} })

  // ---------------------------------------------------------------- firewall (monitor mode: logs what it would block)
  const fw = firewall(app)
  fw.saveProjectSettings(pid, { ...applyFirewallPatch(withDefaults(null), {
    mode: 'monitor', presets: ['ai-training', 'protect-forms'],
    rules: [
      { id: 'office', action: 'allow', description: 'The team\'s office network (documentation range)', match: { ip: ['198.51.100.0/24'] } },
      { id: 'preview-rate', action: 'rate_limit', description: 'Anonymous queries: 300 a minute per IP', match: { principal: ['anonymous'], routeGroup: ['query'] }, rateLimit: { requests: 300, windowSeconds: 60, by: 'ip' } },
    ],
  }, { scope: 'project', geoip: false }), updatedAt: new Date(now).toISOString(), updatedBy: owner.email })

  // ---------------------------------------------------------------- snapshots: a weekly schedule, off until someone turns it on
  // One manual snapshot, so Settings › Data › Backups has something to restore from (a dry run shows the changes since).
  // TES-736: then the schedule runs once (Run now): its snapshot adds only its documents, the files are the first one's.
  try { await dataops(app).snapshots.create(pid, { label: 'Before the winter edition', kind: 'manual', actor: owner.email, by: { kind: 'user', id: owner.id, label: owner.name || owner.email }, activity: true }) } catch { /* no local target */ }
  try {
    const weekly = dataops(app).createSchedule(pid, { name: 'Weekly snapshot', cron: '0 3 * * 0', target: 'local', enabled: false, retention: { keepLast: 4, keepWeekly: 4 } })
    await dataops(app).runSchedule(weekly)
  } catch { /* no local target (S3-only installs) */ }

  // ---------------------------------------------------------------- automations (the module may be off)
  let automationTask: string | null = null
  if (moduleEnabled(app, 'automations', pid)) {
    const auto = automations(app)
    // TES-857: values in text are placeholders ({{ … }}, chips in the Studio) and conditions are rules (the condition builder).
    auto.save(ctx, { id: 'email-editors-on-publish', title: 'Email the editors when a post is published', description: 'One email per published post to every editor (the dev inbox on a local server).',
      trigger: { type: 'content.changed', events: ['published'], types: ['post'] },
      steps: [{ id: 'mail', type: 'email.send', title: 'Email the editors', with: { to: { roles: ['editor'] },
        subject: 'Published: {{ $trigger.document.title }}',
        text: 'A post went live on the Separe Journal: {{ $trigger.document.title }}' } }] } as never)
    auto.enable(ctx, 'email-editors-on-publish')
    auto.save(ctx, { id: 'review-before-publishing', title: 'Ask an editor to review', description: 'A Run button on posts: an editor approves the draft in the Inbox, and the approved post is published.',
      trigger: { type: 'manual', on: ['document'], types: ['post'] },
      steps: [
        { id: 'review', type: 'approval', title: 'Ask an editor', with: { title: 'Review “{{ $trigger.document.title }}”', assignees: { roles: ['editor'] }, timeout: 'P7D', onTimeout: 'reject' } },
        { id: 'approved', type: 'if', title: 'Approved?', with: { condition: { all: [{ field: '$steps.review.decision', op: '==', value: 'approved' }] } }, then: ['publish'] },
        { id: 'publish', type: 'content.publish', title: 'Publish the post', with: { id: '{{ $trigger.documentId }}' } },
      ] } as never)
    auto.enable(ctx, 'review-before-publishing')
    // Leo asked for a review of the agent's checklist: an open approval in Tasks.
    const run = await auto.run(as(people.contributor), 'review-before-publishing', { documentId: 'alt-text-checklist' })
    automationTask = (run as { waiting?: { taskId?: string } }).waiting?.taskId ?? null
    // TES-774: a stored test run of the same flow on a post: the approval answers "approved" and the publish is only
    // simulated; its run page shows why "Approved?" took the then branch (the decision it read).
    await auto.dryRun(ctx, 'review-before-publishing', { documentId: 'alt-text-checklist' })
    await seedTeamReview(app, { ctx, byKey })
    // TES-589: Submission triage by an automation (on), alt text for new images and a signed incoming hook (off: they need
    // AI, or a sender that signs). Their dry runs show the cost estimate and the checks.
    if (moduleEnabled(app, 'forms', pid)) {
      auto.save(ctx, { id: 'route-quote-requests', title: 'Route quote requests', description: 'Each new quote request is assigned to the project owner in Submissions, with a follow-up in two days and a note.',
        trigger: { type: 'form.submitted', form: 'quoteRequest' },
        steps: [{ id: 'route', type: 'submission.update', title: 'Assign it to sales', with: { id: '{{ $trigger.documentId }}', status: 'in_progress', assignee: owner.id, followUp: 'P2D',
          note: 'Routed by the automation: {{ coalesce($trigger.submission.company, $trigger.submission.name, "a new request") }}' } }] } as never)
      auto.enable(ctx, 'route-quote-requests')
    }
    auto.save(ctx, { id: 'alt-text-for-new-images', title: 'Alt text for new images', description: 'Off: needs AI. Writes alt text on every uploaded image that has none; a dry run shows what it would cost.',
      trigger: { type: 'asset.uploaded', filter: { all: [{ field: '$trigger.asset.mimeType', op: 'startsWith', value: 'image/' }] } },
      steps: [{ id: 'alt', type: 'ai.action', title: 'Describe the image', with: { action: 'altText', assetId: '{{ $trigger.assetId }}' } }] } as never)
    auto.save(ctx, { id: 'signed-partner-hook', title: 'Draft a post from a signed webhook', description: 'Off: a partner site posts { title } signed like Separe webhooks (separe-signature); unsigned or replayed requests are refused.',
      trigger: { type: 'incoming', signature: { scheme: 'separe' }, input: { type: 'object', required: ['title'], properties: { title: { type: 'string', maxLength: 200 } } } },
      steps: [{ id: 'draft', type: 'content.create', title: 'Draft the post', with: { type: 'post', document: { title: '{{ $trigger.input.title }}' } } }] } as never)
    await seedAutomationHistory(app, ctx) // TES-774: a template's versions with a restore, a fallback and a failed run
  }

  return { people, byKey, translatorRole: translator, releases: { scheduled: winter.id, open: services.id }, automationTask }
}

/** Hello world in German (the English post is in src/cli/seed.ts), long enough for the SEO analysis. */
const HELLO_WORLD_DE = '## Willkommen\n\n' +
  'Diesen Beitrag hat das **Seed-Skript** angelegt, und er ist der erste Beitrag in unserem Headless CMS. Inhalte werden als [Portable Text](https://portabletext.org) gespeichert: als strukturierte Blöcke statt HTML. So erscheint derselbe Beitrag auf zwei Websites, in einem Feed und in einer KI-Antwort.\n\n' +
  '## Was ein Headless CMS ändert\n\n' +
  'Ein klassisches CMS speichert Seiten und Themes zusammen. Ein Headless CMS speichert nur die Inhalte, und jede Website fragt ab, was sie braucht. Deshalb steht dieser Beitrag auf der [Separe Demo](/de) und im Separe Journal zugleich, jeweils im Design der Website.\n\n' +
  '## Warum die Demo zwei Websites hat\n\n' +
  'Die Separe Demo ist die Website eines kleinen Webstudios, und das Separe Journal ist sein Blog. Beide lesen aus einem Projekt. Seiten gehören zu einer Website; Beiträge wie dieser können zu beiden gehören, und das Menü Websites im Editor entscheidet, wo ein Beitrag erscheint. Außerdem ist die Demo zweisprachig. Dieser Beitrag ist die deutsche Fassung von Hello world: ein eigenes Dokument mit eigenem Slug und eigenen SEO-Texten, während Datum, Autorin und Bild dem englischen Beitrag folgen.\n\n' +
  'Dafür braucht das Studio keinen Code. Das Schema legt fest, welche Typen und Felder es gibt, und die Website zeigt, was sie bekommt.\n\n' +
  '## Wie es weitergeht\n\n' +
  'Öffnen Sie den Beitrag im Studio und sehen Sie sich seine Felder an: Titel, Auszug, Themen, die Audioversion und den SEO-Tab. Ändern Sie dann ein Wort und beobachten Sie die Vorschau. Die englische Fassung bleibt dabei unverändert, denn jede Sprache ist ein eigenes Dokument. Mehr steht im [Benutzerhandbuch](/de/guide).'
