// WS-A (TES-254): a small code editor: a native textarea (selection, undo, IME, screen readers and mobile keyboards keep
// working) over a syntax-highlighted copy of the text. GROQ-lite and JSON tokens; Ctrl/⌘ + Enter calls onRun. Tab keeps
// its usual meaning (move focus), so the editor never traps the keyboard.
// TES-384: optional line numbers, tinted lines and a custom highlighter (the code field's highlight.js languages).
import { useRef, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref, type TextareaHTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

export type Lang = 'groq' | 'json'
const TOKEN = /(\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)|(\$[A-Za-z_][\w]*)|(-?\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b)|(\b(?:true|false|null|asc|desc|in|match)\b)|([A-Za-z_][\w]*(?:::[A-Za-z_][\w]*)?(?=\s*\())|(->|\.\.\.?|==|!=|<=|>=|&&|\|\||[|=<>!*+\-/%])|([{}[\]()])/g
// Schema screen: the Cobalt Room code tokens (index.css --code-*), shared with highlight.js in CodeBlock and Help.
const CLS = {
  comment: 'text-[var(--code-comment)] italic',
  string: 'text-[var(--code-string)]',
  param: 'text-[var(--code-attr)]',
  number: 'text-[var(--code-number)]',
  keyword: 'text-[var(--code-keyword)]',
  func: 'text-[var(--code-title)] font-medium',
  op: 'text-[var(--code-meta)]',
  punct: 'text-[var(--code-punct)]',
  key: 'text-[var(--code-attr)]',
}

/** Syntax-highlighted tokens of GROQ-lite or JSON (also good enough for builder code); read-only code blocks use it too. */
export function highlight(text: string, lang: Lang): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let i = 0
  for (const m of text.matchAll(TOKEN)) {
    const at = m.index ?? 0
    if (at > last) out.push(text.slice(last, at))
    const [s, comment, str, param, num, kw, fn, op, punct] = m
    const isKey = lang === 'json' && !!str && /^\s*:/.test(text.slice(at + s.length))
    const cls = comment && lang === 'groq' ? CLS.comment : str ? (isKey ? CLS.key : CLS.string) : param && lang === 'groq' ? CLS.param : num ? CLS.number : kw ? CLS.keyword
      : fn && lang === 'groq' ? CLS.func : op && lang === 'groq' ? CLS.op : punct ? CLS.punct : ''
    out.push(cls ? <span key={i++} className={cls}>{s}</span> : s)
    last = at + s.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/** Line height and padding of the editor text (px), shared by the gutter and the line highlights. */
export const EDITOR_LINE_PX = 20
export const EDITOR_PAD_PX = 12

export function CodeEditor({ value, onChange, onRun, lang = 'groq', id, label, describedBy, invalid, minHeight = 160, placeholder, className, readOnly,
  highlighter, wrap = true, lineNumbers, highlightedLines, onLineClick, onKeyDown: onKeyDownProp, textareaRef, textareaProps }: {
  value: string; onChange: (v: string) => void; onRun?: () => void; lang?: Lang; id?: string; label: string; describedBy?: string; invalid?: boolean
  minHeight?: number; placeholder?: string; className?: string; /** VV: shown (selectable, ⌘↵ still runs) but not editable */ readOnly?: boolean
  /** TES-384: render the highlighted copy yourself (another language); `lang` is ignored then. */
  highlighter?: (text: string) => ReactNode
  /** Soft-wrap long lines (default). Off: lines scroll sideways, which keeps line numbers aligned. */
  wrap?: boolean
  /** A line-number gutter (use with `wrap={false}`). */
  lineNumbers?: boolean
  /** Lines (1-based) tinted behind the text and in the gutter. */
  highlightedLines?: ReadonlySet<number>
  /** A click on a line number (mouse only; keep a keyboard path next to the editor). */
  onLineClick?: (line: number, e: MouseEvent) => void
  /** Runs before the editor's own keys (call preventDefault to take a key). */
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void
  textareaRef?: Ref<HTMLTextAreaElement>
  textareaProps?: TextareaHTMLAttributes<HTMLTextAreaElement> & { 'data-testid'?: string }
}) {
  const pre = useRef<HTMLPreElement>(null)
  const gutter = useRef<HTMLDivElement>(null)
  const marks = useRef<HTMLDivElement>(null)
  const sync = (e: { currentTarget: HTMLTextAreaElement }) => {
    const { scrollTop, scrollLeft } = e.currentTarget
    if (pre.current) { pre.current.scrollTop = scrollTop; pre.current.scrollLeft = scrollLeft }
    if (gutter.current) gutter.current.style.transform = `translateY(${-scrollTop}px)`
    if (marks.current) marks.current.style.transform = `translateY(${-scrollTop}px)`
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDownProp?.(e)
    if (e.defaultPrevented) return
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && onRun) { e.preventDefault(); onRun() }
  }
  const shared = cn('m-0 p-3 font-mono text-[13px] leading-5 [tab-size:2]', wrap ? 'whitespace-pre-wrap break-words [overflow-wrap:anywhere]' : 'whitespace-pre')
  const lineCount = value.split('\n').length
  const marked = highlightedLines && highlightedLines.size ? [...highlightedLines].filter((n) => n <= lineCount) : []
  return (
    <div className={cn('relative flex min-w-0 overflow-hidden rounded-md border bg-background shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
      invalid && 'border-destructive focus-within:border-destructive focus-within:ring-destructive/20', readOnly && 'bg-muted/40', className)}>
      {lineNumbers && (
        <div aria-hidden className="relative shrink-0 overflow-hidden border-r bg-muted/50 font-mono text-[13px] leading-5 text-muted-foreground tabular-nums select-none">
          <div ref={gutter} className="py-3" data-testid="code-gutter">
            {Array.from({ length: lineCount }, (_, i) => (
              <div key={i} data-line={i + 1} data-highlighted={highlightedLines?.has(i + 1) || undefined}
                onMouseDown={onLineClick ? (e) => e.preventDefault() : undefined} onClick={onLineClick ? (e) => onLineClick(i + 1, e) : undefined}
                className={cn('px-2 text-right', onLineClick && !readOnly && 'cursor-pointer hover:text-foreground', highlightedLines?.has(i + 1) && 'bg-amber-500/25 text-foreground')}>{i + 1}</div>
            ))}
          </div>
        </div>
      )}
      <div className="relative min-w-0 flex-1">
        {marked.length > 0 && (
          <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
            <div ref={marks}>{marked.map((n) => <div key={n} className="absolute inset-x-0 bg-amber-500/15" style={{ top: EDITOR_PAD_PX + (n - 1) * EDITOR_LINE_PX, height: EDITOR_LINE_PX }} />)}</div>
          </div>
        )}
        <pre ref={pre} aria-hidden className={cn(shared, 'pointer-events-none absolute inset-0 overflow-hidden')}>{value ? (highlighter ? highlighter(value) : highlight(value, lang)) : null}{'\n'}</pre>
        <textarea id={id} ref={textareaRef} wrap={wrap ? undefined : 'off'} {...textareaProps} value={value} onChange={(e) => onChange(e.target.value)} onScroll={sync} onKeyDown={onKeyDown} spellCheck={false} autoCapitalize="off" autoComplete="off" autoCorrect="off"
          aria-label={label} aria-describedby={describedBy} aria-invalid={invalid || undefined} placeholder={placeholder} readOnly={readOnly}
          className={cn(shared, 'relative block w-full resize-y bg-transparent text-transparent caret-foreground outline-none placeholder:text-muted-foreground selection:bg-sky-500/25 selection:text-transparent', !wrap && 'overflow-x-auto')}
          style={{ minHeight }} />
      </div>
    </div>
  )
}
