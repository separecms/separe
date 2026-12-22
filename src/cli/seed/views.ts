// C14, TES-522: the demo's saved views of blog posts. Every type's document list shows its views as tabs: the posts
// open on "All posts" (a table, compact rows in the desk pane), next to "Covers" (a
// gallery of the post images), "Reading list" (a list: the title, the author and the date), "Calendar" (the posts on
// their publish date) and "By category" (a chart: posts per category). The field showcase gets a table and "Venues" (a
// map of its venue field). The handbook's views, with its review timeline, are in seed/handbook-pages.ts.
// TES-522 (0.77): the posts' database header (a description above every view of the type) belongs to the type.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import { ViewService, type ViewInput } from '../../views/service.ts'

export const DEMO_VIEWS: Record<string, ViewInput> = {
  'all-posts': { type: 'post', name: 'All posts', kind: 'table', columns: ['status', 'author', 'publishedAt', 'categories', 'tags', '_lang', '_sites'], sort: [{ field: '_updatedAt', dir: 'desc' }] },
  'post-covers': { type: 'post', name: 'Covers', kind: 'gallery', cover: 'mainImage', cardSize: 'medium', columns: ['author', 'publishedAt'], sort: [{ field: 'publishedAt', dir: 'desc' }],
    filter: [{ field: 'mainImage', op: 'defined' }] }, // only posts with a cover: the gallery shows the images, not placeholders
  'reading-list': { type: 'post', name: 'Reading list', kind: 'list', columns: ['author', 'publishedAt'], sort: [{ field: 'publishedAt', dir: 'desc' }],
    filter: [{ field: 'publishedAt', op: 'defined' }] },
  // TES-522: the posts on their publish date (drag a post to another day to move it), and how many posts each category has.
  'post-calendar': { type: 'post', name: 'Calendar', kind: 'calendar', date: 'publishedAt', columns: ['author'] },
  'posts-by-category': { type: 'post', name: 'By category', kind: 'chart', chart: { by: 'categories' } },
  'showcase-all': { type: 'fieldShowcase', name: 'All', kind: 'table', columns: ['summary', 'eventDate', 'format', 'country'] },
  'showcase-venues': { type: 'fieldShowcase', name: 'Venues', kind: 'map', geo: 'venue', columns: ['format', 'eventDate'] },
}

/** TES-522 (0.77): the database headers of the demo's types (the same in every view of the type). */
export const DEMO_HEADERS: Record<string, { cover?: string; description?: string }> = {
  post: { description: 'Every post of the blog. The tabs show the same posts as a table, cards, a reading list, a calendar and a chart.' },
}

export function seedDemoViews(app: App, ctx: Ctx) {
  const views = new ViewService(app)
  for (const [id, v] of Object.entries(DEMO_VIEWS)) views.put(ctx, id, v)
  for (const [type, h] of Object.entries(DEMO_HEADERS)) views.headers.set(ctx, type, h)
}
