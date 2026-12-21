// TES-518, TES-640, TES-725: the Demo site's project dashboard (a stored definition, src/dashboards/definition.ts).
// Two tabs (TES-817): Overview for everyone with two sections, and Site health for developers (admins see every tab):
//   Today       editor first (TES-801): tasks, the newest edits, a note for the team (Text), submissions, what is
//               coming up in the calendar and the comments for you (TES-817), then what
//               waits (the setup checklist and the documents that cannot be published, while they matter). No Quick
//               links: they are off by default (the edit mode adds them)
//   Blog        Content at a glance (posts, authors, categories: stat tiles with a curve, TES-817), the posts' saved
//               views (src/cli/seed/views.ts) as numbers, a chart and a list (Query), and the
//               publishing calendar in its own layout (View)
//   Site health the API, the activity, health, backups and webhook deliveries (each for whom its permissions allow),
//               the website, the AI agents' runs (TES-817), then the built-in plugins' widgets (SEO score, search
//               insights, AI visibility) where they run
// Every viewer sees only the widgets their role allows: an editor sees the Overview tab without the technical widgets.
// TES-725 (0.135): the dashboard is defined in code, as the demo's schema and Structure are: examples/next-site's
// separe.config.ts deploys the same definition (separe.dashboard.ts, test/demo-showcase.test.ts compares them), and
// the seed deploys it the way `separe schema deploy` does, so the Studio shows it read-only (Managed in code).
import type { App } from '../../server/context.ts'
import type { Project } from '../../store/types.ts'
import type { Access } from '../../auth/permissions.ts'
import type { TabbedDashboard } from '../../../sdk/dashboard.js'
import { Dashboards, projectPlace, type DashboardPlace } from '../../dashboards/service.ts'
import { orgCaller } from '../../organizations/access.ts'
import { defineDashboard, section, tab, widget } from '../../../sdk/dashboard.js'

export const DEMO_TEAM_NOTE = [
  '**This week:** the spring issue. Posts go out on Tuesday and Thursday mornings.',
  '',
  '- Every post needs a cover image with alt text.',
  '- Ask Mira before you change a published post.',
  '- Check every post on [the website](http://localhost:3000) after it is published.',
].join('\n')

/** The Demo site's drawn "Studio and website" picture (src/cli/seed/images.ts: the same bytes on every run, so the same id). */
export const DEMO_INTRO_IMAGE = 'image-08216890711e845b877730eb5509360b30846d4a-1600x1000-jpg'

export const DEMO_INTRO = {
  eyebrow: 'Separe demo',
  title: 'The Demo site: every feature of Separe in one project',
  body: [
    'The website of an invented company, with a blog, pages built from sections, forms, a media library, two languages, scheduled releases and AI agents at work. The Next.js example in `examples/next-site` is its website.',
    '',
    '- **Start here:** open a post to see the writing canvas, then publish a draft.',
    '- **Then:** the [calendar](calendar), the [Inbox](inbox) and [Presentation](presentation), the site with its edit links.',
    '- The other projects of the organization each show one use case.',
  ].join('\n'),
  image: DEMO_INTRO_IMAGE,
  layout: 'image-right' as const,
  ctas: [{ label: 'Open the posts', url: 'content/post' }, { label: 'Browse the media', url: 'media' }],
}

export const DEMO_DASHBOARD: TabbedDashboard = defineDashboard({
  tabs: [
    // TES-817: several dashboards as tabs. Overview is everyone's; Site health is for developers (admins see every tab).
    tab('Overview', [
      // What the Demo site is and where to start, for everyone who opens it.
      section(null, [widget('intro', { key: 'intro', width: 12, settings: DEMO_INTRO })], { key: 'welcome' }),
      section('Today', [
        widget('tasks', { key: 'tasks', width: 6 }),
        widget('recently-edited', { key: 'recent', width: 6, settings: { limit: 6 } }),
        widget('text', { key: 'note', width: 6, title: 'Team note', settings: { text: DEMO_TEAM_NOTE } }),
        widget('submissions', { key: 'submissions', width: 6 }),
        widget('upcoming', { key: 'upcoming', width: 6 }),
        widget('comments-for-you', { key: 'comments', width: 6 }),
        widget('getting-started', { key: 'setup', width: 12 }),
        widget('publish-blockers', { key: 'blockers', width: 12 }),
      ], { key: 'today' }),
      section('Blog', [
        widget('content-stats', { key: 'stats', width: 12, settings: { types: ['post', 'author', 'category'] } }),
        widget('query', { key: 'posts', width: 3, title: 'Posts', settings: { view: 'all-posts', display: 'number' } }),
        widget('query', { key: 'covers', width: 3, title: 'Posts with a cover', settings: { view: 'post-covers', display: 'number' } }),
        widget('query', { key: 'by-category', width: 6, title: 'Posts per category', settings: { view: 'posts-by-category', display: 'chart' } }),
        widget('query', { key: 'reading', width: 6, title: 'Reading list', settings: { view: 'reading-list', display: 'list', limit: 5 } }),
        widget('query', { key: 'latest', width: 6, title: 'Latest posts', settings: { view: 'all-posts', display: 'table', limit: 5 } }),
        widget('view', { key: 'calendar', width: 12, title: 'Publishing calendar', settings: { view: 'post-calendar' } }),
      ], { key: 'blog' }),
    ], { key: 'overview' }),
    tab('Site health', [
      section(null, [
        widget('api', { key: 'api', width: 6 }),
        widget('activity', { key: 'activity', width: 6 }),
        widget('health', { key: 'health', width: 6 }),
        widget('backups', { key: 'backups', width: 6 }),
        widget('webhook-deliveries', { key: 'deliveries', width: 6 }),
        widget('site-status', { key: 'website', width: 6 }),
        widget('agent-activity', { key: 'agents', width: 6 }),
        widget('seo.score', { key: 'seo', width: 6 }),
        widget('seo-insights.search', { key: 'search', width: 6 }),
        widget('geo.ai-visibility', { key: 'ai-visibility', width: 6 }),
      ], { key: 'site' }),
    ], { key: 'site-health', roles: ['developer'] }),
  ],
})

/**
 * Deploy the demo's dashboard from code, as `separe schema deploy` does with examples/next-site's config (owner
 * "code"). A plugin widget whose plugin this server does not load is left out (the deploy refuses unknown widgets).
 */
export function seedDemoDashboard(app: App, project: Project, access: Access) {
  const svc = new Dashboards(app)
  const known = new Set(svc.known('project').map((d) => d.id))
  const def = { tabs: DEMO_DASHBOARD.tabs.map((t) => ({ ...t, sections: t.sections.map((s) => ({ ...s, widgets: s.widgets.filter((w) => known.has(w.widget)) })) })) }
  const r = svc.deploy({ ...projectPlace(app, access), project }, def)
  if (r.error) throw new Error(`The demo dashboard does not deploy: ${r.code}: ${r.error}${r.hint ? ` (${r.hint})` : ''}`)
}

/** TES-817 (K3): the note on the Demo organization's home, for everyone in it. */
export const DEMO_ORG_NOTE = [
  '**Welcome to the Demo organization.** Each project is a website or a workspace of its own.',
  '',
  '- New project: start its dashboard from the **Editorial desk** template.',
  '- Ask an administrator for access to a project you do not see.',
].join('\n')

/** TES-817 (K3): the note on the developers' tab of the Demo organization's home. */
export const DEMO_ORG_DEV_NOTE = [
  '**Before a new project goes live**',
  '',
  '1. Deploy its schema and dashboard from code: `separe schema deploy`.',
  '2. Add the website\'s deploy hook in **Settings › API › Webhooks**.',
  '3. Check **Project health** on its dashboard.',
].join('\n')

/** The Intro banner of the Demo organization's home: what the organization holds and what each project is for. */
export function demoOrgIntro(demoProjectId: string) {
  return {
    eyebrow: 'Demo organization',
    title: 'Nine projects: the full showcase and eight real use cases',
    body: [
      'The **Demo site** shows every feature of Separe in one project. Each other project shows one use case, with the content an invented company would have:',
      '',
      '- **Company website** and **News magazine**: pages in a tree, articles, a newsroom with scheduled stories.',
      '- **Product docs** and **Team wiki**: a help centre in versions, a private wiki with a forum and notes.',
      '- **Agent knowledge base**: private knowledge that AI agents read and answer from.',
      '- **Careers site**, **Shop content** and **Real estate**: jobs with applications, products in two languages, listings with enquiries.',
      '',
      'Open a project below. Each one starts with an intro like this.',
    ].join('\n'),
    tone: 'brand' as const,
    ctas: [{ label: 'Open the Demo site', url: `/p/${demoProjectId}/production` }, { label: 'All projects', url: '/projects' }],
  }
}

/**
 * TES-817 (K3): the Demo organization's dashboard, arranged by its administrators: a Home for everyone (the Intro, the
 * projects, the work, the house rules) and a tab for developers.
 */
export function demoOrgDashboard(demoProjectId: string) {
  return {
    tabs: [
      { key: 'home', title: 'Home', sections: [
        { key: 'welcome', widgets: [{ key: 'intro', widget: 'intro', width: 12, settings: demoOrgIntro(demoProjectId) }] },
        { key: 'work', widgets: [
          { key: 'projects', widget: 'projects', width: 12 },
          { key: 'attention', widget: 'attention', width: 6 },
          { key: 'usage', widget: 'usage', width: 6 },
          { key: 'note', widget: 'text', width: 6, title: 'House rules', settings: { text: DEMO_ORG_NOTE } },
          { key: 'activity', widget: 'activity', width: 6 },
        ] },
      ] },
      { key: 'developers', title: 'Developers', roles: ['developer'], sections: [
        { key: 'checklist', widgets: [{ key: 'go-live', widget: 'text', width: 12, title: 'Go-live checklist', settings: { text: DEMO_ORG_DEV_NOTE } }] },
      ] },
    ],
  }
}

/** The Demo organization's dashboard as an administrator of it saves it (the seed and `demo --refresh`). */
export function saveDemoOrgDashboard(app: App, demoProjectId: string, access: Access) {
  const orgId = app.identity.orgs.ofProject(demoProjectId)
  if (!orgId) return
  const organization = orgCaller(app, access.principal, orgId, 'administrator', { write: true })
  const org: DashboardPlace = { scope: 'organization', id: orgId, principal: access.principal, person: null, superadmin: organization.superadmin, organization }
  new Dashboards(app).saveDefinition(org, demoOrgDashboard(demoProjectId))
}

/**
 * TES-817 (K3): the Demo organization's own dashboard and one template it saved from the demo project's Overview tab
 * (Editorial desk), which every project of the organization offers in Start from a template.
 */
export function seedDemoOrgDashboard(app: App, project: Project, access: Access) {
  if (!app.identity.orgs.ofProject(project.id)) return
  const svc = new Dashboards(app)
  saveDemoOrgDashboard(app, project.id, access)
  svc.saveTemplate({ ...projectPlace(app, access), project }, { title: 'Editorial desk', description: 'The Demo site\'s Overview: today\'s work, a team note and the blog at a glance.', tab: 'overview' })
}
