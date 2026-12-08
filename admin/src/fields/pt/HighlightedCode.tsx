// TES-391: the lines of a code block with syntax highlighting (highlight.js, loaded per language on first use, the code
// field's highlighter) and tinted highlighted lines, for the Portable Text block preview and the writing-mode preview.
// Until the language has loaded, for plain text and for languages without a highlighter the lines show as text.
import { useMemo } from 'react'
import { useHighlighter } from '@/lib/highlight'
import { cn } from '@/lib/utils'
import { highlightedLines } from './block-preview'

export function HighlightedCode({ code, language, highlighted, lineClassName }: { code: string; language?: string; highlighted: ReadonlySet<unknown>; lineClassName: string }) {
  const hl = useHighlighter(language)
  const lines = useMemo(() => code.split('\n'), [code])
  const html = useMemo(() => (hl.status === 'ready' ? highlightedLines(hl.html(code)) : null), [hl, code])
  return (
    <code className="block min-w-max" data-highlight={hl.status}>
      {lines.map((line, i) => {
        const cls = cn('block', lineClassName, highlighted.has(i + 1) && 'bg-amber-500/15')
        // highlight.js escapes the code; its output is only text and <span class="hljs-…"> tags.
        return html?.[i]
          ? <span key={i} className={cls} data-highlighted={highlighted.has(i + 1) || undefined} dangerouslySetInnerHTML={{ __html: html[i] }} />
          : <span key={i} className={cls} data-highlighted={highlighted.has(i + 1) || undefined}>{line || ' '}</span>
      })}
    </code>
  )
}
