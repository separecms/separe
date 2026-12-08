// TES-358: GROQ for reading: syntax highlighting (the Studio's code palette, as in the query playground's editor), a one-line
// preview that keeps the type filter and the projection's start, and the pretty-printed full query. The tokenizer,
// formatter and preview are the server's (src/query/format.ts through the @separecms/groq-format alias), so the Studio,
// the API and MCP show the same text.
import { memo } from 'react'
import { highlightGroq, previewGroq, type GroqTokenKind } from '@separecms/groq-format'
import { cn } from '@/lib/utils'

// Schema screen: the Cobalt Room code tokens (index.css --code-*), shared with every other code view.
const CLS: Partial<Record<GroqTokenKind, string>> = {
  comment: 'text-[var(--code-comment)] italic',
  string: 'text-[var(--code-string)]',
  type: 'font-semibold text-[var(--code-type)]',
  param: 'text-[var(--code-attr)]',
  number: 'text-[var(--code-number)]',
  placeholder: 'text-[var(--code-number)]',
  keyword: 'text-[var(--code-keyword)]',
  function: 'font-medium text-[var(--code-title)]',
  operator: 'text-[var(--code-meta)]',
  everything: 'font-semibold text-[var(--code-keyword)]',
  punct: 'text-[var(--code-punct)]',
  ellipsis: 'text-muted-foreground',
  invalid: 'text-[var(--code-deletion)] underline decoration-wavy decoration-red-500/60',
}

/** Highlighted GROQ (inline; wrap it in <code> or <pre>). */
export const Groq = memo(function Groq({ text }: { text: string }) {
  return <>{highlightGroq(text).map((s, i) => (CLS[s.kind] ? <span key={i} className={CLS[s.kind]}>{s.text}</span> : s.text))}</>
})

/** One line: the query preview, truncated with an ellipsis by CSS too when it still does not fit. */
export function GroqLine({ text, max = 110, className }: { text: string; max?: number; className?: string }) {
  const p = previewGroq(text, max)
  return <code className={cn('block truncate font-mono text-[12.5px] leading-5', className)}><Groq text={p.text} /></code>
}

/** A block of formatted GROQ with line wrapping for very long lines. */
export function GroqBlock({ text, className, label }: { text: string; className?: string; label?: string }) {
  return (
    <pre aria-label={label} className={cn('overflow-auto p-3 font-mono text-[12.5px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere] [tab-size:2]', className)}>
      <code><Groq text={text} /></code>
    </pre>
  )
}
