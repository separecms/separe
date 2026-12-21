// The project dashboard of the Separe demo project (`npm run demo`), as code. `npm run schema:deploy` deploys it with
// the schema; the Studio then shows it read-only ("Managed in code"). Every viewer still sees only the widgets their
// role allows. Start one from a dashboard arranged in the Studio with `separe schema pull --format dashboard`.
// Guide: docs/guides/dashboards.md#define-the-dashboard-in-code in the Separe repository.
import { defineDashboard, section, tab, widget } from 'separe/dashboard'

const TEAM_NOTE = [
  '**This week:** the spring issue. Posts go out on Tuesday and Thursday mornings.',
  '',
  '- Every post needs a cover image with alt text.',
  '- Ask Mira before you change a published post.',
  '- Check every post on [the website](http://localhost:3000) after it is published.',
].join('\n')

/** The demo's drawn "Studio and website" picture: an image of the media library, by its asset id. */
const INTRO_IMAGE = 'image-08216890711e845b877730eb5509360b30846d4a-1600x1000-jpg'

const INTRO = {
  eyebrow: 'Separe demo',
  title: 'The Demo site: every feature of Separe in one project',
  body: [
    'The website of an invented company, with a blog, pages built from sections, forms, a media library, two languages, scheduled releases and AI agents at work. The Next.js example in `examples/next-site` is its website.',
    '',
    '- **Start here:** open a post to see the writing canvas, then publish a draft.',
    '- **Then:** the [calendar](calendar), the [Inbox](inbox) and [Presentation](presentation), the site with its edit links.',
    '- The other projects of the organization each show one use case.',
  ].join('\n'),
  image: INTRO_IMAGE,
  layout: 'image-right' as const,
  ctas: [{ label: 'Open the posts', url: 'content/post' }, { label: 'Browse the media', url: 'media' }],
}

export default defineDashboard({
  tabs: [
    // TES-817: several dashboards as tabs. Overview is everyone's; Site health is for developers (admins see every tab).
    tab('Overview', [
      // What the Demo site is and where to start: the Intro banner, full width.
      section(null, [widget('intro', { key: 'intro', width: 12, settings: INTRO })], { key: 'welcome' }),
      // Editor first: what waits for you, the newest edits, the team's note and new submissions; then the setup.
      section('Today', [
        widget('tasks', { key: 'tasks', width: 6 }),
        widget('recently-edited', { key: 'recent', width: 6, settings: { limit: 6 } }),
        widget('text', { key: 'note', width: 6, title: 'Team note', settings: { text: TEAM_NOTE } }),
        widget('submissions', { key: 'submissions', width: 6 }),
        widget('upcoming', { key: 'upcoming', width: 6 }),
        widget('comments-for-you', { key: 'comments', width: 6 }),
        widget('getting-started', { key: 'setup', width: 12 }),
        widget('publish-blockers', { key: 'blockers', width: 12 }),
      ], { key: 'today' }),
      // The posts' saved views (Content › Posts › Views) as numbers, a chart, a list and a table, and the calendar.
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
      // Technical widgets show to the people whose permissions allow them; plugin widgets where their plugin is on.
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
