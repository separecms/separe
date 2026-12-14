// TES-774: the Demo site's automations with a history: one made from a template whose third version restores the
// first (Versions: the notes and what changed in words), and a manual one whose runs show a failure handled by its
// onError fallback and a failure that ended the run (Activity: "A run of … failed", which the Notifications module can
// send on). No network, no AI: the failures are a page that does not exist.
import type { App } from '../../server/context.ts'
import type { AutomationDefinition } from '../../automations/definition/types.ts'
import { automations } from '../../automations/service.ts'
import { installRecipe } from '../../ai/recipes.ts'
import type { Ctx } from '../../content/service.ts'

/** The automation made from the template, and the one whose runs show a fallback and a failure. */
export const DEMO_TEMPLATE_AUTOMATION = 'take-past-events-offline'
export const DEMO_FALLBACK_AUTOMATION = 'take-a-page-offline'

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
      { id: 'unpublish', type: 'content.unpublish', title: 'Unpublish the page', with: { id: { expr: '$trigger.input.page' } }, onError: 'continue' },
      { id: 'strict', type: 'if', title: 'Strict?', with: { condition: { expr: '$trigger.input.strict == true && defined($steps.unpublish.error)' } }, then: ['stop'] },
      { id: 'stop', type: 'fail', title: 'Fail the run', with: { message: { expr: '"The page " + $trigger.input.page + " does not exist"' } } },
    ],
  } as never)
  auto.enable(ctx, DEMO_FALLBACK_AUTOMATION)
  await auto.run(ctx, DEMO_FALLBACK_AUTOMATION, { input: { page: 'retired-pricing-page', strict: false } })
  await auto.run(ctx, DEMO_FALLBACK_AUTOMATION, { input: { page: 'retired-pricing-page', strict: true } })
  auto.disable(ctx, DEMO_FALLBACK_AUTOMATION)
}
