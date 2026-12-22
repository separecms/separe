// Google Chat, reached in one of two ways: the space's incoming webhook (a URL), or the project's chat app (a chat
// connection, src/chat/) posting into a space it is a member of. The message is the same card.
import { clip } from '../../activity/actions.ts'
import { SepareError } from '../../lib/errors.ts'
import { chatEsc, htmlEsc, OPEN } from '../format.ts'
import { channelPost, invalidChannel, safeOpen, unreadable, warnHost, type ChannelKindDefinition } from '../kind.ts'
import { errorText } from '../transport.ts'
import type { ChannelConfig, Message } from '../types.ts'

/** Does this channel post through a chat app (not an incoming webhook)? */
export const usesChatApp = (c: Pick<ChannelConfig, 'connectionId'>): boolean => !!c.connectionId

function card(m: Message, imageUrl: string | null, threads: boolean): Record<string, unknown> {
  // A card (header, facts as rows, an Open in Separe button); fallbackText is what a phone's notification shows.
  const lines = m.lines.map((l) => `- ${chatEsc(l.text)}`)
  const fallback = [`${chatEsc(m.title)}`, m.subtitle ? chatEsc(m.subtitle) : '', ...lines.slice(0, 3)].filter(Boolean).join('\n')
  const widgets: Record<string, unknown>[] = [
    ...(m.text ? [{ textParagraph: { text: htmlEsc(clip(m.text, 1000)) } }] : []),
    ...(m.facts ?? []).map((f) => ({ decoratedText: { topLabel: f.label, text: htmlEsc(f.value), wrapText: true } })),
    ...m.lines.map((l) => ({ decoratedText: { text: htmlEsc(l.text), wrapText: true, ...(l.url ? { onClick: { openLink: { url: l.url } } } : {}) } })),
    ...(m.more ? [{ textParagraph: { text: `And ${m.more} more.` } }] : []),
    ...(m.url ? [{ buttonList: { buttons: [{ text: OPEN, onClick: { openLink: { url: m.url } } }] } }] : []),
  ]
  return {
    fallbackText: clip(fallback, 1000),
    cardsV2: [{ cardId: 'separe-notification', card: {
      header: { title: clip(m.title, 200), ...(m.subtitle ? { subtitle: clip(m.subtitle, 200) } : {}), ...(imageUrl ? { imageUrl, imageType: 'CIRCLE', imageAltText: 'Separe' } : {}) },
      ...(widgets.length ? { sections: [{ widgets }] } : {}),
    } }],
    ...(threads && m.thread ? { thread: { threadKey: m.thread } } : {}),
  }
}

export const googleChat: ChannelKindDefinition = {
  kind: 'google_chat', title: 'Google Chat', settings: ['threads'],
  needs: 'url: the space\'s incoming webhook URL (the space › Apps and integrations › Webhooks); or, in a project, connectionId and space to post as its chat app',
  secrets: (c) => ({ required: usesChatApp(c) ? [] : ['url'] }),
  check: (d) => {
    const threads = d.keep('threads') !== false
    if (d.body.url && d.body.connectionId) throw invalidChannel('A Google Chat channel has a webhook URL or a chat app, not both', 'Send url alone, or connectionId with space')
    const connectionId = d.body.url ? null : d.keep('connectionId')
    if (!connectionId) { warnHost(d, 'Google Chat', /^chat\.googleapis\.com$/); return { threads } }
    // The connection is checked against the channel's project by the service (it knows the owner).
    if (!/^chc_[0-9a-z]{20}$/.test(String(connectionId))) throw invalidChannel('connectionId is the id of one of the project\'s chat connections', 'GET /v1/projects/<pid>/chat-connections lists them (call_api over MCP)')
    const space = String(d.keep('space') ?? '').trim()
    if (!/^spaces\/[A-Za-z0-9_-]{1,100}$/.test(space)) throw invalidChannel('space is a Google Chat space name: spaces/<id>', 'In Google Chat, open the space: its URL ends with /room/<id> or /space/<id>, so the space is spaces/<id>. Add the app to the space first')
    return { threads, connectionId: String(connectionId), space }
  },
  target: (c, origin) => (usesChatApp(c) ? `Chat app: ${c.space ?? '?'}` : origin),
  render: (m, meta) => ({ payload: card(m, meta.imageUrl, meta.channel.config.threads !== false) }),
  send: async (ctx, c, _o, r) => {
    const { thread, ...message } = r.payload as { thread?: { threadKey: string } } & Record<string, unknown>
    if (usesChatApp(c.config)) {
      if (!c.projectId || !c.config.space) return { ok: false, error: 'The channel has no chat connection or space', permanent: true }
      try {
        const id = await ctx.postAsApp(c.projectId, c.config.connectionId!, c.config.space, message, thread?.threadKey ?? null)
        return { ok: true, response: id ? `Posted ${id}` : 'Posted' }
      } catch (e) {
        const se = e instanceof SepareError ? e : null
        return { ok: false, error: errorText(se ? `${se.message}${se.hint ? ` (${se.hint})` : ''}` : e), permanent: !!se && se.status !== 502 }
      }
    }
    let url = safeOpen(c.secrets, 'url')
    if (!url) return unreadable('The webhook URL')
    // Google Chat replies in the thread of the key, or starts it (https://developers.google.com/workspace/chat/create-messages#start-or-reply-thread).
    if (thread) { const u = new URL(url); u.searchParams.set('messageReplyOption', 'REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD'); url = u.toString() }
    return channelPost(ctx, url, JSON.stringify(r.payload), { 'content-type': 'application/json; charset=UTF-8' })
  },
}
