// TES-774: the Demo site's automations with a history: one made from a template whose third version restores the
// first (Versions: the notes and what changed in words), and a manual one whose runs show a failure handled by its
// onError fallback and a failure that ended the run (Activity: "A run of … failed", which the Notifications module can
// send on). No network, no AI: the failures are a page that does not exist.
// TES-845: version 2 of the second one records a missing page instead of failing, and the failed run is retried from that
// step inside the if branch (the retry keeps the if's decision; the run page marks the steps kept from the first run).
// A third automation waits for a translation agency's hook; the agency reported another page, so the wait goes on and
// its run says why (a missed event with the filter's checks).
import type { App } from '../../server/context.ts'
import type { AutomationDefinition } from '../../automations/definition/types.ts'
import { automations } from '../../automations/service.ts'
import { installRecipe } from '../../ai/recipes.ts'
import type { Ctx } from '../../content/service.ts'

/** The automation made from the template, and the one whose runs show a fallback and a failure. */
export const DEMO_TEMPLATE_AUTOMATION = 'take-past-events-offline'
export const DEMO_FALLBACK_AUTOMATION = 'take-a-page-offline'
/** TES-845: the automation whose run waits for a hook that reported another page. */
export const DEMO_WAITING_AUTOMATION = 'publish-when-translated'

export async function seedAutomationHistory(app: App, ctx: Ctx): Promise<void> {
  const auto = automations(app)
  // From the template: v1 one day after the date, v2 a week after, v3 restores v1 (the week was too long).
  installRecipe(app, ctx.access, 'unpublish-after-date', { id: DEMO_TEMPLATE_AUTOMATION, title: 'Take past events offline', params: { type: 'fieldShowcase', field: 'eventDate', offset: 'P1D' } }) // the summit page of the field showcase
  const v1 = auto.get(ctx, DEMO_TEMPLATE_AUTOMATION) as { draft: AutomationDefinition; draftVersion: number }
  auto.save(ctx, { ...v1.draft, trigger: { ...v1.draft.trigger, offset: 'P7D' } as AutomationDefinition['trigger'],
    steps: v1.draft.steps.map((s) => ({ ...s, title: 'Unpublish the event a week later' })) }, { ifVersion: v1.draftVersion })
  auto.restore(ctx, DEMO_TEMPLATE_AUTOMATION, 1)

  // A page that does not exist: the first run's onError goes on (a fallback), the second one is told to fail.
  auto.save(ctx, {
    id: DEMO_FALLBACK_AUTOMATION, title: 'Take a page offline', description: 'Run it with { "page": "<id>", "strict": true|false }. A page that does not exist is skipped, or with strict the run fails.',
    trigger: { type: 'manual' },
    steps: [
      { id: 'unpublish', type: 'content.unpublish', title: 'Unpublish the page', with: { id: '{{ $trigger.input.page }}' }, onError: 'continue' },
      { id: 'strict', type: 'if', title: 'Strict?', with: { condition: { all: [{ field: '$trigger.input.strict', op: '==', value: true }, { field: '$steps.unpublish.error', op: 'notEmpty' }] } }, then: ['stop'] },
      { id: 'stop', type: 'fail', title: 'Fail the run', with: { message: 'The page {{ $trigger.input.page }} does not exist' } },
    ],
  } as never)
  auto.enable(ctx, DEMO_FALLBACK_AUTOMATION)
  await auto.run(ctx, DEMO_FALLBACK_AUTOMATION, { input: { page: 'retired-pricing-page', strict: false } })
  const failed = await auto.run(ctx, DEMO_FALLBACK_AUTOMATION, { input: { page: 'retired-pricing-page', strict: true } })
  // Version 2: a strict run records the missing page instead of failing; the failed run is retried from that step.
  const v = auto.get(ctx, DEMO_FALLBACK_AUTOMATION) as { draft: AutomationDefinition; draftVersion: number }
  auto.save(ctx, { ...v.draft, description: 'Run it with { "page": "<id>", "strict": true|false }. A page that does not exist is skipped, or with strict recorded in the run.',
    steps: v.draft.steps.map((s) => s.id === 'stop' ? { id: 'stop', type: 'set', title: 'Record the missing page', with: { missingPage: '{{ $trigger.input.page }}' } } : s) } as never,
  { ifVersion: v.draftVersion, note: 'Strict runs record the missing page instead of failing' })
  auto.enable(ctx, DEMO_FALLBACK_AUTOMATION)
  await auto.retry(ctx, failed.id, { fromStep: 'stop' })
  auto.disable(ctx, DEMO_FALLBACK_AUTOMATION)

  // A run that waits for the translation agency's hook about one page; the agency reported another page (a miss).
  auto.save(ctx, {
    id: DEMO_WAITING_AUTOMATION, title: 'Publish when the translation arrives',
    description: 'Run it with { "page": "<id>" }: it waits up to a week for the translation agency\'s hook to report that page done ({ "page": "<id>", "status": "done" }), then publishes the page.',
    trigger: { type: 'manual' },
    steps: [
      { id: 'translated', type: 'waitFor', title: 'Wait for the agency', with: { event: { type: 'incoming' }, filter: { all: [{ field: '$event.body.page', op: '==', value: '{{ $trigger.input.page }}' }, { field: '$event.body.status', op: '==', value: 'done' }] }, timeout: 'P7D' } },
      { id: 'publish', type: 'content.publish', title: 'Publish the page', with: { id: '{{ $trigger.input.page }}' } },
    ],
  } as never)
  const on = auto.enable(ctx, DEMO_WAITING_AUTOMATION)
  await auto.run(ctx, DEMO_WAITING_AUTOMATION, { input: { page: 'content-strategy' } })
  const key = on.incoming?.key
  if (key) await auto.incoming(ctx.project.id, DEMO_WAITING_AUTOMATION, key, { page: 'web-design', status: 'done' })
}
