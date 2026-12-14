// TES-725: the body of a Text widget: Markdown with headings, emphasis, lists, quotes, code and links. Raw HTML is never
// rendered and images are never loaded; links open only for http(s), mailto and Studio paths (a path of this project,
// such as `content/post`, opens in the Studio; on the organization dashboard a path is a Studio path, such as
// `/organizations`).
import { useMemo } from 'react'
import { Link } from 'react-router'
import Markdown, { type Components } from 'react-markdown'
import { useOptionalProject } from '@/lib/project'

const ALLOWED = ['p', 'strong', 'em', 'del', 'code', 'pre', 'a', 'ul', 'ol', 'li', 'blockquote', 'br', 'h1', 'h2', 'h3', 'h4', 'hr']
const EXTERNAL = /^(https?:\/\/|mailto:)/i
const STUDIO = /^\/?[A-Za-z0-9][A-Za-z0-9._~%/?#&=+-]*$/
const urlTransform = (url: string) => (EXTERNAL.test(url) || STUDIO.test(url) ? url : '')

export default function TextMarkdown({ text }: { text: string }) {
  const p = useOptionalProject()
  const components = useMemo<Components>(() => ({
    a: ({ href, children }) => {
      if (!href) return <span>{children}</span>
      if (EXTERNAL.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2 break-all">{children}</a>
      return <Link to={p ? p.to(...href.replace(/^\//, '').split('/')) : `/${href.replace(/^\//, '')}`} className="text-primary underline underline-offset-2">{children}</Link>
    },
    h1: ({ children }) => <h3 className="mt-3 text-base font-semibold first:mt-0">{children}</h3>,
    h2: ({ children }) => <h3 className="mt-3 text-sm font-semibold first:mt-0">{children}</h3>,
    h3: ({ children }) => <h4 className="mt-2 text-sm font-medium first:mt-0">{children}</h4>,
    h4: ({ children }) => <h4 className="mt-2 text-sm font-medium first:mt-0">{children}</h4>,
    p: ({ children }) => <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
    ul: ({ children }) => <ul className="my-1.5 list-disc space-y-0.5 pl-5">{children}</ul>,
    ol: ({ children }) => <ol className="my-1.5 list-decimal space-y-0.5 pl-5">{children}</ol>,
    blockquote: ({ children }) => <blockquote className="my-1.5 border-l-2 pl-3 text-muted-foreground">{children}</blockquote>,
    hr: () => <hr className="my-3" />,
    code: ({ children, className: cls }) => cls
      ? <code className="block font-mono text-xs whitespace-pre">{children}</code>
      : <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{children}</code>,
    pre: ({ children }) => <pre className="my-1.5 max-w-full overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">{children}</pre>,
  }), [p])
  return (
    <div className="text-sm leading-relaxed [overflow-wrap:anywhere]" data-testid="dashboard-text-body">
      <Markdown urlTransform={urlTransform} components={components} allowedElements={ALLOWED} unwrapDisallowed skipHtml>{text}</Markdown>
    </div>
  )
}
