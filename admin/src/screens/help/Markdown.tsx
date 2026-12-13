// Renders a documentation page: GitHub-flavoured Markdown, heading anchors, highlighted code with copy, Mermaid diagrams,
// GitHub alerts (> [!NOTE]) and links rewritten to Help routes.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeSlug from 'rehype-slug'
import { AlertTriangle, Check, Copy, ExternalLink, Info, Lightbulb, Link2, OctagonAlert, MessageSquareWarning, FileCode2 } from 'lucide-react'
import { resolveDocLink, repoPathOf, docSlug } from '@/lib/docs'
import { useTheme } from '@/components/app/theme'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { HIGHLIGHT_LIMIT, languageLabel, useHighlighter } from '@/lib/highlight'
import { copy } from '@/components/app/common'

// ------------------------------------------------------------------ remark: GitHub alerts
type MdNode = { type: string; value?: string; children?: MdNode[]; data?: { hProperties?: Record<string, string> } }
function remarkAlerts() {
  const visit = (node: MdNode) => {
    if (node.type === 'blockquote') {
      const p = node.children?.[0]
      const t = p?.type === 'paragraph' ? p.children?.[0] : undefined
      const m = t?.type === 'text' ? /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/.exec(t.value ?? '') : null
      if (m && t) {
        t.value = t.value!.slice(m[0].length)
        node.data = { ...node.data, hProperties: { 'data-alert': m[1].toLowerCase() } }
      }
    }
    node.children?.forEach(visit)
  }
  return (tree: MdNode) => visit(tree)
}

/**
 * TES-825: a page's own table of contents (the paragraph "**On this page**" and the list after it) is marked, so it
 * hides where the Help page shows its "On this page" rail (from xl up, index.css) instead of listing the headings twice.
 */
function remarkPageToc() {
  return (tree: MdNode) => {
    const nodes = tree.children ?? []
    nodes.forEach((n, i) => {
      const only = n.type === 'paragraph' && n.children?.length === 1 ? n.children[0] : undefined
      const label = only?.type === 'strong' && only.children?.length === 1 ? only.children[0].value : undefined
      if (label !== 'On this page' || nodes[i + 1]?.type !== 'list') return
      for (const m of [n, nodes[i + 1]]) m.data = { ...m.data, hProperties: { ...m.data?.hProperties, 'data-page-toc': '' } }
    })
  }
}

const ALERTS: Record<string, { label: string; icon: typeof Info; cls: string }> = {
  note: { label: 'Note', icon: Info, cls: 'border-sky-500/40 bg-sky-500/5 [&>.alert-title]:text-sky-700 dark:[&>.alert-title]:text-sky-300' },
  tip: { label: 'Tip', icon: Lightbulb, cls: 'border-emerald-500/40 bg-emerald-500/5 [&>.alert-title]:text-emerald-700 dark:[&>.alert-title]:text-emerald-300' },
  important: { label: 'Important', icon: MessageSquareWarning, cls: 'border-violet-500/40 bg-violet-500/5 [&>.alert-title]:text-violet-700 dark:[&>.alert-title]:text-violet-300' },
  warning: { label: 'Warning', icon: AlertTriangle, cls: 'border-amber-500/50 bg-amber-500/5 [&>.alert-title]:text-amber-700 dark:[&>.alert-title]:text-amber-300' },
  caution: { label: 'Caution', icon: OctagonAlert, cls: 'border-red-500/40 bg-red-500/5 [&>.alert-title]:text-red-700 dark:[&>.alert-title]:text-red-300' },
}

// ------------------------------------------------------------------ code
// Schema screen: the Studio's one highlighter (lib/highlight.ts, each language loaded on first use) and its code colours.
function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const hl = useHighlighter(code.length <= HIGHLIGHT_LIMIT ? lang : undefined)
  const html = useMemo(() => (hl.status === 'ready' ? hl.html(code) : null), [hl, code])
  const copyCode = async () => { if (await copy(code, 'Code copied')) { setCopied(true); setTimeout(() => setCopied(false), 1500) } }
  return (
    <div className="group/code relative my-5 overflow-hidden rounded-lg border bg-muted/40" data-slot="code-block" data-lang={lang || undefined} data-highlight={hl.status}>
      <div className="flex h-8 items-center justify-between border-b bg-muted/50 px-3 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        <span>{languageLabel(lang) || 'Code'}</span>
        <button type="button" onClick={copyCode} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 normal-case tracking-normal hover:bg-accent hover:text-foreground" aria-label="Copy code">
          {copied ? <><Check className="size-3.5" />Copied</> : <><Copy className="size-3.5" />Copy</>}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 text-[13px] leading-relaxed"><code className="hljs font-mono">{html === null ? code : <span dangerouslySetInnerHTML={{ __html: html }} />}</code></pre>
    </div>
  )
}

let mermaidSeq = 0
function Mermaid({ code }: { code: string }) {
  const { resolved } = useTheme()
  const [svg, setSvg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    import('mermaid').then(async ({ default: mermaid }) => {
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: resolved === 'dark' ? 'dark' : 'neutral', fontFamily: 'Inter Variable, ui-sans-serif, system-ui, sans-serif' })
      const { svg } = await mermaid.render(`help-mermaid-${++mermaidSeq}`, code)
      if (alive) { setSvg(svg); setError(null) }
    }).catch((e: Error) => { if (alive) setError(e.message) })
    return () => { alive = false }
  }, [code, resolved])
  if (error) return <CodeBlock lang="text" code={code} />
  return (
    <figure className="my-6 overflow-x-auto rounded-lg border bg-card p-4">
      {svg ? <div className="w-full [&_svg]:mx-auto [&_svg]:h-auto" dangerouslySetInnerHTML={{ __html: svg }} /> : <div className="h-40 w-full animate-pulse rounded bg-muted/60" aria-label="Loading diagram" />}
    </figure>
  )
}

// ------------------------------------------------------------------ renderer
/** Table cells up to this many characters do not wrap; inline code longer than LONG_INLINE_CODE may. */
const SHORT_CELL = 28
const LONG_INLINE_CODE = 32

const text = (children: ReactNode): string => Array.isArray(children) ? children.map(text).join('') : typeof children === 'string' || typeof children === 'number' ? String(children) : (children as { props?: { children?: ReactNode } })?.props ? text((children as { props: { children?: ReactNode } }).props.children) : ''

function heading(Tag: 'h2' | 'h3' | 'h4' | 'h5' | 'h6') {
  return function H({ id, children }: { id?: string; children?: ReactNode }) {
    return (
      <Tag id={id} className="group/h scroll-mt-20">
        {children}
        {id && <a href={`#${id}`} className="ml-2 inline-flex align-middle text-muted-foreground opacity-0 transition-opacity group-hover/h:opacity-100 focus:opacity-100" aria-label="Link to this section"><Link2 className="size-4" /></a>}
      </Tag>
    )
  }
}

export function DocMarkdown({ markdown, path, base }: { markdown: string; path: string; base: string }) {
  const components = useMemo<Components>(() => ({
    h1: ({ children }) => <h1 className="text-3xl font-semibold tracking-tight">{children}</h1>,
    h2: heading('h2'), h3: heading('h3'), h4: heading('h4'), h5: heading('h5'), h6: heading('h6'),
    a: ({ href = '', children }) => {
      if (/^(https?:|mailto:)/.test(href)) return <a href={href} target="_blank" rel="noreferrer">{children}<ExternalLink className="ml-0.5 inline size-3 align-baseline opacity-60" /></a>
      if (href.startsWith('#')) return <a href={href}>{children}</a>
      const doc = resolveDocLink(path, href)
      if (doc) return <Link to={`${base}/${docSlug(doc.path)}`.replace(/\/$/, '') + (doc.anchor ? `#${doc.anchor}` : '')}>{children}</Link>
      // Source files, examples and plugins live in the repository, not in the docs.
      return (
        <Tooltip>
          <TooltipTrigger asChild><span className="cursor-help underline decoration-dotted underline-offset-4">{children}<FileCode2 className="ml-0.5 inline size-3 opacity-60" /></span></TooltipTrigger>
          <TooltipContent>In the repository: <code>{repoPathOf(path, href)}</code></TooltipContent>
        </Tooltip>
      )
    },
    img: ({ src = '', alt }) => {
      const url = typeof src === 'string' && !/^(https?:|data:)/.test(src) ? `/v1/docs/asset?path=${encodeURIComponent(resolveImage(path, src))}` : src
      return <img src={url as string} alt={alt ?? ''} loading="lazy" className="inline-block max-w-full rounded" />
    },
    pre: ({ children }) => <>{children}</>,
    code: ({ className, children }) => {
      const lang = /language-([\w-]+)/.exec(className ?? '')?.[1]
      const value = text(children).replace(/\n$/, '')
      // Long inline code (a request path, a command) may wrap inside table cells; short code stays on one line.
      if (lang === undefined && !value.includes('\n')) return <code className={value.length > LONG_INLINE_CODE ? 'code-long' : undefined}>{children}</code>
      if (lang === 'mermaid') return <Mermaid code={value} />
      return <CodeBlock lang={lang ?? ''} code={value} />
    },
    table: ({ children }) => <div className="my-5 overflow-x-auto rounded-lg border"><table>{children}</table></div>,
    // Short cells (a name, a type, a default) keep their words together, so a narrow table squeezes the prose columns
    // instead of breaking a label into one word per line.
    td: ({ node: _node, children, ...rest }) => <td {...rest} className={text(children).length <= SHORT_CELL ? 'cell-short' : undefined}>{children}</td>,
    blockquote: (props) => {
      const kind = (props as { 'data-alert'?: string })['data-alert']
      const a = kind ? ALERTS[kind] : undefined
      if (!a) return <blockquote>{props.children}</blockquote>
      return (
        <div className={cn('my-5 rounded-lg border-l-4 px-4 py-3 [&>p]:my-1', a.cls)} role="note">
          <div className="alert-title flex items-center gap-1.5 text-sm font-semibold"><a.icon className="size-4" />{a.label}</div>
          {props.children}
        </div>
      )
    },
  }), [path, base])

  return (
    <div className="docs-prose">
      <Markdown remarkPlugins={[remarkGfm, remarkAlerts, remarkPageToc]} rehypePlugins={[rehypeSlug]} components={components}>{markdown}</Markdown>
    </div>
  )
}

function resolveImage(fromPath: string, src: string): string {
  const parts = fromPath.split('/').slice(0, -1)
  for (const seg of src.split('/')) {
    if (seg === '..') { if (parts.length && parts[parts.length - 1] !== '..') parts.pop(); else parts.push('..') }
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}
