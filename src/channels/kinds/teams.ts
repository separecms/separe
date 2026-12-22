import { mdEsc, OPEN } from '../format.ts'
import { webhookChat } from '../kind.ts'

export const teams = webhookChat({
  kind: 'teams', title: 'Microsoft Teams', hosts: /(\.logic\.azure\.com|\.powerplatform\.com|\.webhook\.office\.com|\.environment\.api\.powerplatform\.com)$/,
  needs: 'url: the URL of the workflow “Post to a channel when a webhook request is received” (Teams › the channel › Workflows)',
  message: (m) => {
    const facts = m.facts ?? []
    const body: Record<string, unknown>[] = [
      { type: 'TextBlock', text: mdEsc(m.title), weight: 'Bolder', size: 'Medium', wrap: true },
      ...(m.subtitle ? [{ type: 'TextBlock', text: mdEsc(m.subtitle), isSubtle: true, spacing: 'None', wrap: true }] : []),
      ...(m.text ? [{ type: 'TextBlock', text: mdEsc(m.text), wrap: true }] : []),
      ...(facts.length ? [{ type: 'FactSet', facts: facts.map((f) => ({ title: f.label, value: mdEsc(f.value) })) }] : []),
      ...m.lines.map((l) => ({ type: 'TextBlock', text: `- ${mdEsc(l.text)}`, wrap: true, spacing: 'Small' })),
      ...(m.more ? [{ type: 'TextBlock', text: `And ${m.more} more.`, wrap: true, isSubtle: true }] : []),
    ]
    return {
      type: 'message',
      attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4', body,
        ...(m.url ? { actions: [{ type: 'Action.OpenUrl', title: OPEN, url: m.url }] } : {}),
      } }],
    }
  },
})
