import { clip } from '../../activity/actions.ts'
import { htmlEsc, OPEN } from '../format.ts'
import { webhookChat } from '../kind.ts'

export const slack = webhookChat({
  kind: 'slack', title: 'Slack', hosts: /^hooks\.slack\.com$/,
  needs: 'url: the incoming webhook URL (Slack › the app › Incoming Webhooks)',
  message: (m) => {
    const facts = m.facts ?? []
    const lines = m.lines.map((l) => `• ${l.url ? `<${l.url}|${htmlEsc(l.text)}>` : htmlEsc(l.text)}`)
    const body = [`*${htmlEsc(m.title)}*`, m.text ? htmlEsc(m.text) : '', ...lines, m.more ? `And ${m.more} more.` : ''].filter(Boolean).join('\n')
    return {
      text: htmlEsc(clip(`${m.title}${m.text ? `: ${m.text}` : ''}`, 300)),
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: clip(body, 2900) } },
        ...(m.subtitle ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: htmlEsc(m.subtitle) }] }] : []),
        ...(facts.length ? [{ type: 'section', fields: facts.slice(0, 10).map((f) => ({ type: 'mrkdwn', text: clip(`*${f.label}*\n${htmlEsc(f.value)}`, 2000) })) }] : []),
        ...(m.url ? [{ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: OPEN }, url: m.url }] }] : []),
      ],
    }
  },
})
