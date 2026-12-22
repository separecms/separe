import { clip } from '../../activity/actions.ts'
import { mdEsc, OPEN } from '../format.ts'
import { webhookChat } from '../kind.ts'

export const discord = webhookChat({
  kind: 'discord', title: 'Discord', hosts: /^(discord|discordapp)\.com$/,
  needs: 'url: the webhook URL (Discord › Edit channel › Integrations › Webhooks)',
  message: (m) => {
    const lines = m.lines.map((l) => `- ${l.url ? `[${mdEsc(l.text)}](<${l.url}>)` : mdEsc(l.text)}`)
    const open = m.url ? `[${OPEN}](<${m.url}>)` : ''
    // A digest's Markdown has its user text escaped and its links checked (src/digest/blocks.ts digestMarkdown).
    const content = m.markdown ? `${m.markdown.trim()}${open ? `\n\n${open}` : ''}`
      : [`**${mdEsc(m.title)}**`, m.subtitle ? `-# ${mdEsc(m.subtitle)}` : '', m.text ? mdEsc(m.text) : '', ...(m.facts ?? []).map((f) => `**${f.label}:** ${mdEsc(f.value)}`), ...lines, m.more ? `And ${m.more} more.` : '', open].filter(Boolean).join('\n')
    return { content: clip(content, 2000), allowed_mentions: { parse: [] } }
  },
})
