// Any URL, as JSON signed like a content webhook (separe-signature). The signing secret is the server's, shown once.
import { channelPost, safeOpen, unreadable, type ChannelKindDefinition } from '../kind.ts'

export const webhook: ChannelKindDefinition = {
  kind: 'webhook', title: 'Signed webhook', settings: [],
  needs: 'url: any https URL; it gets signed JSON, and the signing secret is answered once',
  secrets: () => ({ required: ['url', 'signingSecret'] }),
  check: (d) => { d.url(); d.signing(); return {} },
  target: (_c, origin) => origin,
  render: (m, meta) => ({ payload: {
    type: 'separe.notification', id: meta.id, test: meta.test, channel: { id: meta.channel.id }, rule: meta.rule,
    title: m.title, subtitle: m.subtitle ?? null, text: m.text, url: m.url, facts: m.facts ?? [], count: meta.count, lines: m.lines, more: m.more, thread: m.thread ?? null, events: meta.events,
    ...(m.markdown ? { markdown: m.markdown } : {}),
  } }),
  send: async (ctx, c, o, r) => {
    const url = safeOpen(c.secrets, 'url')
    if (!url) return unreadable('The webhook URL')
    const secret = safeOpen(c.secrets, 'signingSecret')
    if (!secret) return { ok: false, error: 'The signing secret cannot be read: rotate it (rotateSecret: true)', permanent: true }
    return channelPost(ctx, url, JSON.stringify(r.payload), { 'separe-delivery-id': o.id, 'separe-channel-id': c.id, 'separe-event': 'notification' }, secret)
  },
}
