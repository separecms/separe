// TES-857: automations of the Demo site that show the no-code editor: values as chips ({{ … }} placeholders), conditions
// as rules, and the people steps (Notify people, Post to a channel, Add a comment), Find documents, For each and Wait.
// Listed in docs/getting-started/demo/what-the-demo-shows.md and checked by test/demo-showcase.test.ts. Nothing leaves the
// server: the addresses are example.com (never handed to a provider) and the channel is the seed's email channel.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import { automations } from '../../automations/service.ts'
import { notifications } from '../../notifications/service.ts'
import { moduleEnabled } from '../../modules.ts'

export const DEMO_BIG_QUOTES = 'flag-big-quote-requests'
export const DEMO_THANK_SIGNUPS = 'thank-newsletter-signups'
export const DEMO_MISSING_DESCRIPTIONS = 'posts-missing-description'

export async function seedAutomationRecipes(app: App, ctx: Ctx): Promise<void> {
  const pid = ctx.project.id
  if (!moduleEnabled(app, 'automations', pid)) return
  const auto = automations(app)
  const channel = moduleEnabled(app, 'notifications', pid)
    ? notifications(app).channels({ organizationId: null, projectId: pid }).find((c) => c.name === 'Editorial team inbox')?.id ?? null
    : null

  // A form submission with a condition: big budgets notify the owners in the Studio and post to the team channel.
  if (moduleEnabled(app, 'forms', pid)) {
    auto.save(ctx, {
      id: DEMO_BIG_QUOTES, title: 'Flag big quote requests',
      description: 'A quote request with a budget over €15,000 notifies the owners and admins, and posts to the editorial team\'s channel.',
      trigger: { type: 'form.submitted', form: 'quoteRequest' },
      steps: [
        { id: 'big', type: 'if', title: 'Big budget?', with: { condition: { all: [{ field: '$trigger.submission.budget', op: 'in', value: ['€15,000–50,000', 'Over €50,000'] }] } }, then: ['notify', ...(channel ? ['post'] : [])] },
        { id: 'notify', type: 'notify', title: 'Notify the owners', with: { to: { roles: ['owner', 'admin'] }, title: 'Big quote request from {{ $trigger.submission.company }}',
          message: '{{ $trigger.submission.name }} asks about {{ $trigger.submission.services }}. Budget: {{ $trigger.submission.budget }}.' } },
        ...(channel ? [{ id: 'post', type: 'channel.post', title: 'Tell the team', with: { channel, title: 'Big quote request from {{ $trigger.submission.company }} ({{ $trigger.submission.budget }})' } }] : []),
      ],
    } as never)
    auto.enable(ctx, DEMO_BIG_QUOTES)
    // A test run with a sample request: the run page shows why "Big budget?" took the then branch.
    await auto.dryRun(ctx, DEMO_BIG_QUOTES, { sample: { form: 'quoteRequest', formType: 'quoteRequest', documentId: 'sample-quote', submission: { _id: 'sample-quote', _type: 'quoteRequest', company: 'Northwind Studio', name: 'Ada Brown', budget: 'Over €50,000', services: ['Website', 'Shop'] } } })

    // An email to the person who signed up, then a second one three days later (Wait).
    auto.save(ctx, {
      id: DEMO_THANK_SIGNUPS, title: 'Thank newsletter signups',
      description: 'Everyone who signs up for the newsletter gets a thank-you email at once and the best posts three days later.',
      trigger: { type: 'form.submitted', form: 'newsletter', filter: { all: [{ field: '$trigger.submission.email', op: 'notEmpty' }] } },
      steps: [
        { id: 'thanks', type: 'email.send', title: 'Say thank you', with: { to: { emails: ['{{ $trigger.submission.email }}'] }, subject: 'Thank you for signing up',
          text: 'Hello,\n\nthank you for signing up for the Separe Journal. The next issue comes on Monday.' } },
        { id: 'later', type: 'delay', title: 'Wait three days', with: { duration: 'P3D' } },
        { id: 'best', type: 'email.send', title: 'Send the best posts', with: { to: { emails: ['{{ $trigger.submission.email }}'] }, subject: 'Our most read posts',
          text: 'Three posts our readers liked most are on the blog. Happy reading!' } },
      ],
    } as never)
    auto.enable(ctx, DEMO_THANK_SIGNUPS)
  }

  // A schedule that finds documents, comments on each one and notifies the editors (off; a test run shows the flow).
  auto.save(ctx, {
    id: DEMO_MISSING_DESCRIPTIONS, title: 'Posts without a meta description',
    description: 'Every Monday it finds published posts without a meta description, comments on each one and tells the editors. Off until you turn it on.',
    trigger: { type: 'schedule', cron: '0 9 * * 1', timezone: 'Europe/Bratislava' },
    steps: [
      { id: 'find', type: 'content.find', title: 'Find posts without a description', with: { type: 'post', where: { all: [{ field: 'seo.description', op: 'empty' }] }, orderBy: '_updatedAt', order: 'desc', limit: 20 } },
      { id: 'any', type: 'filter', title: 'Any found?', with: { condition: { all: [{ field: '$steps.find.count', op: '>', value: 0 }] } } },
      { id: 'each', type: 'forEach', title: 'For each post', with: { items: '{{ $steps.find.documents }}' }, body: ['comment'] },
      { id: 'comment', type: 'comment.add', title: 'Ask for a description', with: { document: '{{ $item._id }}', text: 'This post has no meta description. Search engines show the first lines of the text instead.' } },
      { id: 'notify', type: 'notify', title: 'Tell the editors', with: { to: { roles: ['editor'] }, title: '{{ $steps.find.count }} posts need a meta description', message: '{{ $steps.find.documents }}' } },
    ],
  } as never)
  await auto.dryRun(ctx, DEMO_MISSING_DESCRIPTIONS, {})
}
