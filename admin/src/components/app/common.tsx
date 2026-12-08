// Small shared building blocks: error state, status badge, copy button, code block, thumbnails.
// Page layout (Page, PageHeader, EmptyState, SectionCard, Toolbar) lives in ./layout and is re-exported here.
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { AlertCircle, Check, Copy, TriangleAlert, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ToneBadge, TONE_DOT, type Tone } from './ToneBadge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { describeError } from '@/lib/api'
import { thumb } from '@/lib/schema'
import { useRefUrl } from '@/lib/forms'
import { HIGHLIGHT_LIMIT, languageLabel, useHighlighter } from '@/lib/highlight'
import { highlightedLines } from '@/lib/code-lines'
export { EmptyState, PageHeader, Page, SectionCard, Toolbar, ScreenTitle } from './layout'

export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  const d = describeError(error)
  return (
    <div role="alert" className={cn('flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm', className)}>
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium text-destructive">{d.title}</p>
        {d.description && <p className="text-muted-foreground">{d.description}</p>}
        {onRetry && <Button size="xs" variant="outline" className="mt-2" onClick={onRetry}>Try again</Button>}
      </div>
    </div>
  )
}

const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'warn' },
  changed: { label: 'Changed', tone: 'info' },
  published: { label: 'Published', tone: 'ok' },
}
const STATUS_MEANING: Record<string, string> = { draft: 'Draft: not published yet', changed: 'Changed: published, with unpublished changes', published: 'Published' }
export function StatusBadge({ status, compact }: { status: string; compact?: boolean }) {
  const s = STATUS[status] ?? { label: status, tone: 'none' as const }
  if (compact) return (
    // TES-748: the tooltip says what the dot means (the accessible name stays the short label, part of a row's name)
    <Tooltip><TooltipTrigger asChild><span role="img" className={cn('inline-block size-2 shrink-0 rounded-full', TONE_DOT[s.tone])} aria-label={s.label} data-testid="status-dot" data-status={status} /></TooltipTrigger><TooltipContent>{STATUS_MEANING[status] ?? s.label}</TooltipContent></Tooltip>
  )
  return <ToneBadge tone={s.tone} className="gap-1.5 font-medium"><span className={cn('size-1.5 rounded-full', TONE_DOT[s.tone])} />{s.label}</ToneBadge>
}
export const statusDot = (status: string) => TONE_DOT[STATUS[status]?.tone ?? 'none']

/** Copies text with a toast either way (the failure says to copy by hand); true when it worked. */
export async function copy(text: string, label = 'Copied to clipboard'): Promise<boolean> {
  let ok = false
  try { await navigator.clipboard.writeText(text); ok = true } catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select()
    try { ok = document.execCommand('copy') } catch { /* unavailable */ }
    ta.remove()
  }
  if (ok) toast.success(label)
  else toast.error('Could not copy', { description: 'Select the text and copy it by hand.' })
  return ok
}
/**
 * The warning above a secret the server shows only once (tokens, signing secrets, feed addresses). `title: null` for a
 * single sentence; `children` go inside the panel below the description (the values themselves, in compact places such
 * as a chat card, with `compact`).
 */
export function SecretOnce({ title = 'Copy the secret now', description = 'It will not be shown again.', children, compact, className, testId }: {
  title?: ReactNode | null; description?: ReactNode; children?: ReactNode; compact?: boolean; className?: string; testId?: string
}) {
  return (
    <Alert className={cn('border-warning/50 bg-warning/5 *:[svg]:text-warning', compact && 'gap-x-2 px-2.5 py-2 text-xs', className)} data-testid={testId}>
      <TriangleAlert aria-hidden />
      {title !== null && <AlertTitle>{title}</AlertTitle>}
      <AlertDescription className={cn('col-start-2', compact && 'text-xs')}>{description}</AlertDescription>
      {children && <div className="col-start-2 mt-1.5 min-w-0">{children}</div>}
    </Alert>
  )
}
export function CopyButton({ text, label = 'Copy', size = 'sm', variant = 'outline', className }: { text: string; label?: string; size?: 'sm' | 'xs' | 'icon-sm'; variant?: 'outline' | 'ghost' | 'secondary'; className?: string }) {
  const [done, setDone] = useState(false)
  return (
    <Button type="button" size={size} variant={variant} className={className} aria-label={label}
      onClick={async () => { if (await copy(text)) { setDone(true); setTimeout(() => setDone(false), 1500) } }}>
      {done ? <Check /> : <Copy />}{size !== 'icon-sm' && label}
    </Button>
  )
}
/**
 * A read-only block of code with a Copy button in a header row above it (the button never sits on top of the text or
 * the scrollbar). `tall` (whole files such as llms.txt or robots.txt): up to 70 % of the window instead of 16 rem.
 * `fill`: grows to its container's height and keeps lines unwrapped (scrolls sideways), for a whole file such as the schema.
 * Schema screen: `lang` highlights it (TypeScript, JavaScript, JSON, GROQ, shell, HTML, CSS, Markdown and the other
 * languages of lib/highlight.ts, loaded on first use) in the Cobalt Room code colours; the label defaults to the
 * language's name. `lineNumbers` adds a gutter; `wrap` overrides the line wrapping. Plugins import it from @separecms/studio.
 */
export function CodeBlock({ code, label, lang, lineNumbers, wrap, className, tall, fill, copyLabel = 'Copy', testId }: {
  code: string; label?: ReactNode; lang?: string; lineNumbers?: boolean; wrap?: boolean; className?: string; tall?: boolean; fill?: boolean
  /** The Copy button's text (and accessible name). */ copyLabel?: string; testId?: string
}) {
  const hl = useHighlighter(code.length <= HIGHLIGHT_LIMIT ? lang : undefined)
  const html = useMemo(() => (hl.status === 'ready' ? hl.html(code) : null), [hl, code])
  const lines = useMemo(() => (lineNumbers ? (html !== null ? highlightedLines(html) : code.split('\n')) : null), [lineNumbers, html, code])
  const wrapped = wrap ?? !fill
  const heading = label ?? languageLabel(lang)
  return (
    <div data-slot="code-block" data-testid={testId} data-lang={lang || undefined} data-highlight={hl.status}
      className={cn('min-w-0 overflow-hidden rounded-lg border bg-muted/40', fill && 'flex min-h-0 flex-col', className)}>
      <div className="flex min-h-9 items-center justify-between gap-2 border-b bg-muted/40 py-1 pr-1 pl-3">
        <div className="min-w-0 truncate text-xs font-medium text-muted-foreground">{heading}</div>
        <CopyButton text={code} size="xs" variant="ghost" className="shrink-0" label={copyLabel} />
      </div>
      {/* Focusable, so keyboard users can scroll a long block. */}
      <pre tabIndex={0} aria-label={typeof heading === 'string' && heading ? heading : 'Code'}
        className={cn('overflow-auto p-3 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
          wrapped ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre', fill ? 'min-h-0 flex-1' : tall ? 'max-h-[70vh] min-h-64' : 'max-h-64')}>
        {lines ? (
          // The numbers are CSS counters (index.css .code-lines): they never end up in a selection or in the text.
          <code className={cn('hljs code-lines block', !wrapped && 'min-w-max')} style={{ '--code-gutter': `${String(lines.length).length}ch` } as CSSProperties}>
            {lines.map((line, i) => html !== null
              ? <span key={i} className="code-line" dangerouslySetInnerHTML={{ __html: line || ' ' }} />
              : <span key={i} className="code-line">{line || ' '}</span>)}
          </code>
        ) : (
          // highlight.js escapes the code; its output is only text and <span class="hljs-…"> tags.
          <code className="hljs">{html !== null ? <span dangerouslySetInnerHTML={{ __html: html }} /> : code}</code>
        )}
      </pre>
    </div>
  )
}

/** Inline highlighted code (a type name, a short expression) in the Studio's code colours. */
export function Code({ code, lang, className }: { code: string; lang?: string; className?: string }) {
  const hl = useHighlighter(lang)
  const html = hl.status === 'ready' ? hl.html(code) : null
  return html !== null
    ? <code className={cn('hljs font-mono', className)} dangerouslySetInnerHTML={{ __html: html }} />
    : <code className={cn('font-mono', className)}>{code}</code>
}

export function Thumb({ media, icon: Icon, pid, ds, size = 36, className }: { media?: { ref?: string; url?: string } | null; icon?: LucideIcon; pid: string; ds: string; size?: number; className?: string }) {
  const signed = useRefUrl(pid, ds, media?.url ? undefined : media?.ref) // TES-452: private refs are signed
  const url = media?.url || signed
  return (
    <span className={cn('flex shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/50 text-muted-foreground', className)} style={{ width: size, height: size }}>
      {url ? <img src={thumb(url, size * 2)} alt="" loading="lazy" className="size-full object-cover" /> : Icon ? <Icon className="size-4" /> : null}
    </span>
  )
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cn('pointer-events-none inline-flex h-5 items-center gap-0.5 rounded border bg-muted px-1.5 font-sans text-[10px] font-medium text-muted-foreground', className)}>{children}</kbd>
}
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
export const modKey = isMac ? '⌘' : 'Ctrl'
