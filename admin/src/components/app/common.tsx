// Small shared building blocks: status badge, copy button, code block, thumbnails.
// Page layout (Page, PageHeader, EmptyState, SectionCard, Toolbar) lives in ./layout and is re-exported here.
import { type ComponentProps, useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Check, Copy, TriangleAlert, type LucideIcon } from 'lucide-react'
import { Notice } from '@/components/app/Notice'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ToneBadge, TONE_DOT, type Tone } from './ToneBadge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { thumb } from '@/lib/schema'
import { useRefUrl } from '@/lib/forms'
import { HIGHLIGHT_LIMIT, languageLabel, useHighlighter } from '@/lib/highlight'
import { highlightedLines } from '@/lib/code-lines'
export { EmptyState, NoMatches, PageHeader, Page, SectionCard, Toolbar, ScreenTitle } from './layout'
// TES-808: the universal in-screen error (ErrorState), the failed action (ActionError, TES-809) and copy() live with the other state screens.
export { ActionError, ErrorState, copy } from './StateScreen'
import { copy } from './StateScreen'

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
/** TES-883: a list row's status in a line of small text: the dot and, for a draft or unpublished changes, the word. */
export function RowStatus({ status, sep }: { status?: string; /** A separator before the text that follows. */ sep?: boolean }) {
  if (!status) return null
  const word = status === 'published' ? null : STATUS[status]?.label ?? status
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" data-testid="row-status">
      <StatusBadge compact status={status} />
      {/* The dot is named for screen readers, so the word is for the eye. */}
      {word && <span className="font-medium text-foreground/80" aria-hidden>{word}</span>}
      {word && sep && <span aria-hidden>·</span>}
    </span>
  )
}
export const statusDot = (status: string) => TONE_DOT[STATUS[status]?.tone ?? 'none']
/** The small dot of a document's status beside its title in a tree, a chip or a picker. Without a `label` it is decoration next to words that say the same. */
export function StatusDot({ status, label, className, ...rest }: Omit<ComponentProps<'span'>, 'children'> & { status: string; label?: string }) {
  return <span role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} {...rest} className={cn('size-1.5 shrink-0 rounded-full', statusDot(status), className)} />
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
    <Notice size={compact ? 'sm' : 'default'} title={title ?? undefined} className={className} data-testid={testId}>
      {description}
      {children && <div className="mt-1.5 min-w-0 text-foreground">{children}</div>}
    </Notice>
  )
}
/**
 * TES-1012: a secret that is shown only now: one line that never wraps (it scrolls inside the field), a clear Copy, and a
 * quiet warning under it. Copy always gives the whole value.
 */
export function SecretField({ label = 'Secret', secret, note, autoFocus, testId }: { label?: string; secret: string; /** After "it is not shown again": what it is good for, where to keep it. */ note?: ReactNode; autoFocus?: boolean; testId?: string }) {
  const id = useId()
  return (
    <div className="min-w-0 space-y-2" data-testid={testId}>
      <Label htmlFor={id}>{label}</Label>
      <div className="flex min-w-0 items-center gap-2">
        <Input id={id} readOnly value={secret} spellCheck={false} autoComplete="off" aria-describedby={`${id}-note`} onFocus={(e) => e.target.select()} className="h-10 bg-muted/40 font-mono text-ellipsis md:text-sm" />
        <CopyButton text={secret} size="lg" variant="default" autoFocus={autoFocus} toast={`${label} copied`} className="h-10 min-w-28 shrink-0" />
      </div>
      <p id={`${id}-note`} className="flex items-start gap-1.5 text-sm text-muted-foreground"><TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden /><span>Copy it now, it is not shown again.{note && <> {note}</>}</span></p>
    </div>
  )
}
/**
 * The one copy-to-clipboard button: copies `text`, toasts `toast` (or "Copied to clipboard") and shows a check for a
 * moment ("Copied" on a button with text). Icon-only sizes (`icon-sm`, `icon-xs`) get a tooltip with `label`, which is
 * also their accessible name; `ariaLabel` names a button with text more precisely ("Copy code" for "Copy").
 */
export function CopyButton({ text, label = 'Copy', copiedLabel = 'Copied', ariaLabel, toast: message, size = 'sm', variant = 'outline', className, disabled, autoFocus, testId }: {
  text: string; label?: string; copiedLabel?: string; ariaLabel?: string
  /** The toast after copying (default "Copied to clipboard"). */ toast?: string
  size?: 'sm' | 'xs' | 'lg' | 'icon-sm' | 'icon-xs'; variant?: 'default' | 'outline' | 'ghost' | 'secondary'; className?: string; disabled?: boolean; autoFocus?: boolean; testId?: string
}) {
  const [done, setDone] = useState(false)
  const icon = size === 'icon-sm' || size === 'icon-xs'
  const button = (
    <Button type="button" size={size} variant={variant} className={className} disabled={disabled} autoFocus={autoFocus} data-autofocus={autoFocus || undefined} data-testid={testId}
      aria-label={done ? copiedLabel : icon ? label : ariaLabel ?? label}
      onClick={async () => { if (await copy(text, message)) { setDone(true); setTimeout(() => setDone(false), 1500) } }}>
      {done ? <Check /> : <Copy />}{!icon && (done ? copiedLabel : label)}
    </Button>
  )
  if (!icon) return button
  return <Tooltip><TooltipTrigger asChild>{button}</TooltipTrigger><TooltipContent>{done ? copiedLabel : label}</TooltipContent></Tooltip>
}
/**
 * A read-only block of code with a Copy button in a header row above it (the button never sits on top of the text or
 * the scrollbar). `tall` (whole files such as llms.txt or robots.txt): up to 70 % of the window instead of 16 rem.
 * `fill`: grows to its container's height and keeps lines unwrapped (scrolls sideways), for a whole file such as the schema.
 * Schema screen: `lang` highlights it (TypeScript, JavaScript, JSON, GROQ, shell, HTML, CSS, Markdown and the other
 * languages of lib/highlight.ts, loaded on first use) in the Cobalt Room code colours; the label defaults to the
 * language's name. `lineNumbers` adds a gutter; `wrap` overrides the line wrapping. `size="doc"` is the block of a
 * documentation page: larger text, its full height and unwrapped lines. Plugins import it from @separecms/studio.
 */
export function CodeBlock({ code, label, lang, lineNumbers, wrap, className, tall, fill, size, copyLabel = 'Copy', copyText, testId }: {
  code: string; label?: ReactNode; lang?: string; lineNumbers?: boolean; wrap?: boolean; className?: string; tall?: boolean; fill?: boolean; size?: 'doc'
  /** The Copy button's text (and accessible name). */ copyLabel?: string; /** What Copy gives when it is not the shown code (a secret that is shortened on the screen). */ copyText?: string; testId?: string
}) {
  const hl = useHighlighter(code.length <= HIGHLIGHT_LIMIT ? lang : undefined)
  const html = useMemo(() => (hl.status === 'ready' ? hl.html(code) : null), [hl, code])
  const lines = useMemo(() => (lineNumbers ? (html !== null ? highlightedLines(html) : code.split('\n')) : null), [lineNumbers, html, code])
  const doc = size === 'doc'
  const wrapped = wrap ?? !(fill || doc)
  const heading = label ?? languageLabel(lang)
  return (
    <div data-slot="code-block" data-testid={testId} data-lang={lang || undefined} data-highlight={hl.status}
      className={cn('min-w-0 overflow-hidden rounded-lg border bg-muted/40', fill && 'flex min-h-0 flex-col', className)}>
      <div className="flex min-h-9 items-center justify-between gap-2 border-b bg-muted/40 py-1 pr-1 pl-3">
        <div className="min-w-0 truncate text-xs font-medium text-muted-foreground">{heading}</div>
        <CopyButton text={copyText ?? code} size="xs" variant="ghost" className="shrink-0" label={copyLabel} ariaLabel={doc ? 'Copy code' : undefined} toast={doc ? 'Code copied' : undefined} />
      </div>
      {/* Focusable, so keyboard users can scroll a long block. */}
      <pre tabIndex={0} aria-label={typeof heading === 'string' && heading ? heading : 'Code'}
        className={cn('overflow-auto font-mono leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
          doc ? 'p-4 text-[13px]' : 'p-3 text-xs', wrapped ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre', doc ? '' : fill ? 'min-h-0 flex-1' : tall ? 'max-h-[70vh] min-h-64' : 'max-h-64')}>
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
