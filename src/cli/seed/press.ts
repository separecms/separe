// TES-559: the demo's embargoed type. Press releases (`pressRelease`) name their embargo field in the schema
// (options.embargo: "embargoUntil"): a release whose embargo time is ahead cannot be published before then, by anyone or
// anything, so the editor shows the embargo notice with Publish disabled, the list an "Embargoed" badge and the
// Calendar an "Embargo" entry. The seed publishes one press release whose embargo is over and leaves one under embargo,
// with its publish scheduled for the embargo time (two days after seeding, 08:00 UTC): the schedule publishes it then.
// Mirrored by examples/next-site/separe.schema.ts (schema only: the website does not show press releases).
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { TypeDef } from '../../schema/types.ts'
import { releases } from '../../releases/service.ts'

export const PRESS_RELEASE_TYPE: TypeDef = {
  name: 'pressRelease', type: 'document', title: 'Press release', icon: 'megaphone',
  description: 'Announcements for journalists. A press release under embargo cannot be published before its embargo time: schedule the publish for then.',
  options: { embargo: 'embargoUntil', dates: { published: 'publishedAt' } },
  fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'slug', type: 'slug', options: { source: 'title' } },
    { name: 'embargoUntil', type: 'datetime', title: 'Embargo until', description: 'Not published before this time, by anyone. Empty: no embargo.' },
    { name: 'publishedAt', type: 'datetime', title: 'Published at' },
    { name: 'summary', type: 'text', options: { rows: 3 } },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
    { name: 'contact', type: 'string', title: 'Press contact' },
  ],
} as TypeDef

/** The press release under embargo, and when its embargo ends relative to `now` (two days later, 08:00 UTC). */
export const EMBARGOED_RELEASE = 'separe-studio-launch'
export const embargoTime = (now = Date.now()) => { const d = new Date(now + 2 * 86_400_000); d.setUTCHours(8, 0, 0, 0); return d.toISOString() }

const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

/** One published press release (embargo over) and one under embargo with its publish scheduled at the embargo time. */
export function seedPressReleases(app: App, ctx: Ctx, now = Date.now()) {
  const until = embargoTime(now)
  app.content.actions(ctx, [
    { actionType: 'create', type: 'pressRelease', id: 'separe-demo-opens', attributes: {
      title: 'The Separe Demo opens to visitors', slug: { _type: 'slug', current: 'separe-demo-opens' }, embargoUntil: new Date(now - 7 * 86_400_000).toISOString(),
      summary: 'The demo websites of Separe are open: a company site and a journal, edited in one Studio.', contact: 'press@example.com',
      body: [block('o1', 'The Separe Demo shows a company website and a journal, both edited in one Studio, in English and German.')] } },
    { actionType: 'publish', id: 'separe-demo-opens' },
    { actionType: 'create', type: 'pressRelease', id: EMBARGOED_RELEASE, attributes: {
      title: 'Separe Studio 2 launches on Thursday', slug: { _type: 'slug', current: EMBARGOED_RELEASE }, embargoUntil: until,
      summary: 'Under embargo: the new Studio, its calendar and its agents. Journalists have it in advance.', contact: 'press@example.com',
      body: [block('l1', 'Embargoed until the time above. The publish is scheduled for that moment; before it, nobody can publish this release.')] } },
  ])
  releases(app).scheduleDocument(ctx, { documentId: EMBARGOED_RELEASE, action: 'publish', at: until, timezone: 'Europe/Bratislava' })
}
