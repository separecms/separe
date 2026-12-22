// TES-894: the comments part's dashboard widgets (src/dashboards/registry.ts), people only.
//   comments-for-you   your unread mentions and replies
//   comments-awaiting  open comment threads that wait for your answer
import type { DashboardWidgetDef, WidgetContext } from '../types.ts'
import { docPath, enc, limitOf, nothing, pid, rows, settingsOf, studioLink, withDigest } from './shared.ts'

async function commentsAwaiting(ctx: WidgetContext, s: Record<string, unknown>) {
  const r = await ctx.call<{ threads?: Record<string, any>[]; documents?: Record<string, any>[]; total?: number }>({ method: 'GET', path: `/p/${pid(ctx)}/v1/comments/${enc(ctx.dataset!.name)}`, query: { awaiting: 'me', pageSize: String(limitOf(s, 5)) } })
  return {
    total: r.total ?? (r.threads ?? []).length,
    threads: (r.threads ?? []).map((t) => ({ id: t.id, documentId: t.documentId, documentType: t.documentType, documentTitle: t.documentTitle ?? null, reason: t.waiting?.reason ?? null, author: t.waiting?.author?.name ?? null, excerpt: t.waiting?.excerpt ?? '', at: t.waiting?.at ?? t.lastActivityAt })),
  }
}

export const COMMENT_WIDGETS: DashboardWidgetDef[] = [
  withDigest({
    id: 'comments-for-you', before: 'site-status', scope: 'project', title: 'Comments for you', category: 'editorial', width: 6, inDefault: false,
    description: 'Your unread mentions and replies in this project, newest first, each linking to its document or discussion (the Inbox\'s unread Updates of comments, page mentions, discussions and notes). People only.',
    settings: settingsOf({ limit: rows(5, 3, 15) }),
    visible: (a) => a.moduleOn('workspace.comments') && !!a.person && a.can('content:read'),
    data: async (ctx, s) => {
      // TES-879: the Inbox's unread Updates, without its own notifications (review requests, agents, automations).
      const r = await ctx.call<{ items?: Record<string, any>[] }>({ method: 'GET', path: `/v1/projects/${pid(ctx)}/inbox`, query: { tab: 'updates', unread: 'true', limit: 200 } })
      const list = (r.items ?? []).map((it) => it.notification).filter((n) => n && n.reason !== 'inbox') as Record<string, any>[]
      return { unread: list.length, notifications: list.slice(0, limitOf(s, 5)).map((n) => ({ id: n.id, reason: n.reason, createdAt: n.createdAt, excerpt: n.comment?.excerpt ?? n.note?.excerpt ?? n.mention?.excerpt ?? '', author: n.comment?.author?.name ?? n.mention?.author?.name ?? n.note?.author?.name ?? null, document: n.document ?? null, discussion: n.discussion ?? null })) }
    },
  }, async (ctx, s, _p, data) => {
    const d = await data(s)
    const list = d.notifications as Record<string, any>[]
    if (!list.length) return nothing()
    return {
      empty: false,
      blocks: [{ kind: 'list', items: list.map((n) => ({ label: [n.author, n.reason === 'reply' ? 'replied' : 'mentioned you'].filter(Boolean).join(' '), text: String(n.excerpt || n.document?.title || 'A comment'),
        url: n.document?.type && n.document?.id ? studioLink(ctx, docPath(n.document.type, n.document.id)) : null })), more: Math.max(0, (d.unread ?? 0) - list.length) }],
    }
  }),
  {
    id: 'comments-awaiting', before: 'email-delivery', scope: 'project', title: 'Comments waiting for you', category: 'editorial', width: 6, inDefault: false,
    description: 'Open comment threads in this dataset that wait for your answer: you were mentioned and have not written since, or someone replied to a thread you started. People only.',
    settings: settingsOf({ limit: rows(5, 3, 10) }),
    visible: (a) => a.moduleOn('workspace.comments') && !!a.person && a.can('content:read'),
    data: (ctx, s) => commentsAwaiting(ctx, s),
    digest: async (ctx, s) => {
      const d = await commentsAwaiting(ctx, s)
      if (!d.total) return nothing()
      return {
        empty: false,
        blocks: [{ kind: 'list', items: d.threads.map((t) => ({ label: [t.author, t.reason === 'reply' ? 'replied' : 'mentioned you', t.documentTitle ? `in ${t.documentTitle}` : null].filter(Boolean).join(' '), text: t.excerpt || 'A comment',
          url: t.documentType && t.documentId ? studioLink(ctx, `content/${enc(t.documentType)}/${enc(String(t.documentId).replace(/^drafts\./, ''))}`) : null })), more: Math.max(0, d.total - d.threads.length) }],
      }
    },
  },
]
