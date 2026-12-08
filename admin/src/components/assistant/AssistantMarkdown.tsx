// 0.37 (A1, TES-373): the assistant's answers as Markdown (GFM). Links with the target doc:<dataset>/<id> are citations:
// they open the document in the Studio; other links open in a new tab. Raw HTML is never rendered, and images are
// shown as text, never loaded.
import { memo } from 'react'
import { Link } from 'react-router'
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { FileText } from 'lucide-react'
import { citationPath, type Citation } from '@/lib/assistant'
import { Code } from '@/components/app/common'

const urlTransform = (url: string) => (url.startsWith('doc:') ? url : defaultUrlTransform(url))

function components(pid: string, ds: string, citations: Citation[]): Components {
  return {
    a: ({ href, children }) => {
      if (href?.startsWith('doc:')) {
        const ref = decodeURIComponent(href.slice(4))
        const [dataset, id] = ref.includes('/') ? ref.split('/', 2) : [ds, ref]
        const c = citations.find((x) => x.id === id && x.dataset === dataset)
        if (!c) return <span className="underline decoration-dotted underline-offset-2">{children}</span>
        // 0.37 (K1): a page in a tree names its place (Handbook › Engineering) in the tooltip and for screen readers.
        const where = c.breadcrumb?.length ? `${c.breadcrumb.join(' › ')} › ${c.title}` : undefined
        return <Link to={citationPath(c)} title={where} aria-description={where ? `In ${c.breadcrumb!.join(' › ')}` : undefined} className="inline-flex items-baseline gap-0.5 font-medium text-brand underline-offset-2 hover:underline"><FileText className="size-3 self-center" aria-hidden />{children}</Link>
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
    <div className="text-sm leading-relaxed break-words">
      <Markdown remarkPlugins={[remarkGfm]} urlTransform={urlTransform} components={components(pid, ds, citations)} skipHtml>{text}</Markdown>
    </div>
  )
})
