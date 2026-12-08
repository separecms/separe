// feat/comment-attachments: a comment body as its small Markdown subset (docs/guides/comments.md#formatting): bold,
// italic, inline code, code blocks, links (http, https and mailto only, rel="noopener noreferrer"), bullet and numbered
// lists, quotes, document links ([Title](doc:<type>/<id>), opened in the Studio with the document's live title when the
// reader may read it) and mentions (<@user id>, the person's current name). Raw HTML is never rendered, images are
// never loaded (only their text shows), and anything else (headings, tables) shows as plain text. A single line break
// stays a line break, as people type comments.
import { memo, useMemo } from 'react'
import { Link } from 'react-router'
import Markdown, { type Components } from 'react-markdown'
import { FileText } from 'lucide-react'
import { useOptionalProject } from '@/lib/project'
import { docPath, useLinkDocs } from '@/lib/links'
import { cn } from '@/lib/utils'

const MENTION = /<@([A-Za-z0-9_-]{1,64})>/g
const DOC = /^doc:([A-Za-z_][A-Za-z0-9_.-]{0,127})\/([A-Za-z0-9_.-]{1,200})$/
const ALLOWED = ['p', 'strong', 'em', 'del', 'code', 'pre', 'a', 'ul', 'ol', 'li', 'blockquote', 'br']

/** Only http(s), mailto, document and mention links; anything else (javascript:, data:, relative) becomes no link. */
const urlTransform = (url: string) => (/^(https?:\/\/|mailto:)/i.test(url) || DOC.test(url) || /^mention:[A-Za-z0-9_-]{1,64}$/.test(url) ? url : '')

/** Mentions as links the renderer turns into chips; single line breaks as hard breaks (outside code blocks). */
export function prepareBody(body: string): string {
  const parts = body.split(/(```[\s\S]*?(?:```|$))/g)
  return parts.map((part, i) => (i % 2 === 1 ? part : part
    .replace(MENTION, (_, id: string) => `[@](mention:${id})`)
    .replace(/([^\n])\n(?!\n|\s*(?:[-*+]|\d{1,3}[.)])\s|\s*>)/g, '$1  \n'))).join('')
}

/** The document ids a body links to (doc:<type>/<id>). */
const docIds = (body: string) => [...body.matchAll(/\]\(doc:[A-Za-z_][A-Za-z0-9_.-]{0,127}\/([A-Za-z0-9_.-]{1,200})\)/g)].map((m) => m[1])

export const CommentMarkdown = memo(function CommentMarkdown({ body, mentions, className }: { body: string; mentions: { id: string; name: string; former?: true }[]; className?: string }) {
  const p = useOptionalProject()
  const { docs } = useLinkDocs(useMemo(() => docIds(body), [body]))
  const names = useMemo(() => new Map(mentions.map((m) => [m.id, m])), [mentions])
  const components = useMemo<Components>(() => ({
    a: ({ href, children }) => {
      const m = /^mention:(.+)$/.exec(href ?? '')
      if (m) {
        const who = names.get(m[1])
        return <span className={cn('rounded px-0.5 font-medium', who?.former ? 'bg-muted text-muted-foreground' : 'bg-primary/10 text-primary')} data-testid="comment-mention">@{who?.name ?? 'someone'}</span>
      }
      const d = DOC.exec(href ?? '')
      if (d) {
        const live = docs.get(d[2])
        if (!p || !live) return <span className="text-muted-foreground underline decoration-dotted underline-offset-2" title="A document you cannot open, or one that was deleted">{children}</span>
        return <Link to={docPath(p.to, live.type, live.id)} className="inline-flex items-baseline gap-0.5 font-medium text-primary underline-offset-2 hover:underline" data-testid="comment-doc-link"><FileText className="size-3 self-center" aria-hidden />{live.title || children}</Link>
      }
      if (!href) return <span>{children}</span>
      return <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2 break-all">{children}</a>
    },
    p: ({ children }) => <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
    ul: ({ children }) => <ul className="my-1.5 list-disc space-y-0.5 pl-5">{children}</ul>,
    ol: ({ children }) => <ol className="my-1.5 list-decimal space-y-0.5 pl-5">{children}</ol>,
    blockquote: ({ children }) => <blockquote className="my-1.5 border-l-2 pl-3 text-muted-foreground">{children}</blockquote>,
    code: ({ children, className: cls }) => cls
      ? <code className="block font-mono text-xs whitespace-pre">{children}</code>
      : <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{children}</code>,
    pre: ({ children }) => <pre className="my-1.5 max-w-full overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">{children}</pre>,
  }), [names, docs, p])
  return (
    <div className={cn('text-sm leading-relaxed break-words', className)} data-testid="comment-body">
      <Markdown urlTransform={urlTransform} components={components} allowedElements={ALLOWED} unwrapDisallowed skipHtml>{prepareBody(body)}</Markdown>
    </div>
  )
})
