// 0.37 (A1, TES-373): the assistant's answers as Markdown (GFM). Links with the target doc:<dataset>/<id> are citations:
// they open the document in the Studio; other links open in a new tab. Raw HTML is never rendered, and images are
// shown as text, never loaded.
// TES-770: each citation carries its number (the one in the Sources row) as a small chip after the link; docs:<path>
// links (outside projects) open the page in Help. A citation the person cannot open now shows as unavailable, and the
// server already replaced its link text. On a phone, opening one minimizes the chat (it stays, with the conversation).
import { memo } from 'react'
import { Link } from 'react-router'
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { BookOpen, FileText } from 'lucide-react'
import { assistantStore, citationPath, DOCS_DATASET, type Citation } from '@/lib/assistant'
import { Code } from '@/components/app/common'

const urlTransform = (url: string) => (url.startsWith('doc:') || url.startsWith('docs:') ? url : defaultUrlTransform(url))

/** On a phone the chat covers the screen: opening a source minimizes it (the conversation stays). */
export const keepChat = () => { if (window.matchMedia('(max-width: 639px)').matches) assistantStore.set((s) => ({ ...s, minimized: true })) }

/** The number chip of a citation (its place in the Sources row). */
export const CiteNumber = ({ n }: { n: number }) => <sup className="ml-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-sm bg-brand/10 px-0.5 align-super text-[9px] leading-none font-semibold text-brand tabular-nums no-underline" data-testid="assistant-cite-number">{n}</sup>

function components(pid: string, ds: string, citations: Citation[]): Components {
  return {
    a: ({ href, children }) => {
      if (href === 'doc:unavailable') return <span className="text-muted-foreground italic" title="You cannot open this document now" data-testid="assistant-cite-unavailable">{children}</span>
      if (href?.startsWith('doc:') || href?.startsWith('docs:')) {
        const docs = href.startsWith('docs:')
        const ref = decodeURIComponent(href.slice(docs ? 5 : 4))
        const [dataset, id] = docs ? [DOCS_DATASET, ref] : ref.includes('/') ? ref.split('/', 2) : [ds, ref]
        const i = citations.findIndex((x) => !x.unavailable && (docs ? x.dataset === DOCS_DATASET && x.path === id.split('#')[0] : x.id === id && x.dataset === dataset))
        const c = citations[i]
        if (!c) return <span className="underline decoration-dotted underline-offset-2">{children}</span>
        // 0.37 (K1): a page in a tree names its place (Handbook › Engineering) in the tooltip and for screen readers.
        const where = c.breadcrumb?.length ? `${c.breadcrumb.join(' › ')} › ${c.title}` : undefined
        const Icon = docs ? BookOpen : FileText
        return <Link to={citationPath(c)} onClick={keepChat} title={where} aria-description={where ? `In ${c.breadcrumb!.join(' › ')}` : `Source ${i + 1}`} className="inline-flex items-baseline gap-0.5 font-medium text-brand underline-offset-2 hover:underline" data-testid="assistant-cite-link"><Icon className="size-3 self-center" aria-hidden />{children}<CiteNumber n={i + 1} /></Link>
      }
      return <a href={href} target="_blank" rel="noreferrer noopener" className="text-brand underline underline-offset-2">{children}</a>
    },
    // Never load an image from an answer: a prompt injection (a form submission, a knowledge page) could put private
    // data in an image URL, and loading it would send that data out without a click. The alt text and the address show
    // as text instead.
    img: ({ alt, src }) => <span className="text-muted-foreground">[{alt || 'image'}{typeof src === 'string' && src ? `: ${src}` : ''}]</span>,
    p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
    ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>,
    ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
    h1: ({ children }) => <h3 className="mt-3 mb-1.5 text-sm font-semibold">{children}</h3>,
    h2: ({ children }) => <h3 className="mt-3 mb-1.5 text-sm font-semibold">{children}</h3>,
    h3: ({ children }) => <h4 className="mt-3 mb-1 text-sm font-semibold">{children}</h4>,
    // Schema screen: fenced code is highlighted with the Studio's highlighter and code colours.
    code: ({ children, className }) => className
      ? <Code code={String(children ?? '').replace(/\n$/, '')} lang={/language-([\w-]+)/.exec(className)?.[1]} className="block overflow-x-auto rounded-md bg-muted p-2 text-xs whitespace-pre" />
      : <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{children}</code>,
    pre: ({ children }) => <pre className="my-2 max-w-full overflow-x-auto">{children}</pre>,
    blockquote: ({ children }) => <blockquote className="my-2 border-l-2 pl-3 text-muted-foreground">{children}</blockquote>,
    table: ({ children }) => <div className="my-2 max-w-full overflow-x-auto"><table className="w-full border-collapse text-xs">{children}</table></div>,
    th: ({ children }) => <th className="border-b px-2 py-1 text-left font-medium">{children}</th>,
    td: ({ children }) => <td className="border-b px-2 py-1 align-top">{children}</td>,
  }
}

export const AssistantMarkdown = memo(function AssistantMarkdown({ text, pid, ds, citations }: { text: string; pid: string; ds: string; citations: Citation[] }) {
  return (
    <div className="text-sm leading-relaxed break-words in-data-[chat-page]:text-[15px] in-data-[chat-page]:leading-7">
      <Markdown remarkPlugins={[remarkGfm]} urlTransform={urlTransform} components={components(pid, ds, citations)} skipHtml>{text}</Markdown>
    </div>
  )
})
