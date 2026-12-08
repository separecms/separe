// Plain text from the server or a prompt with `code` in backticks (notes, check messages, hints), rendered with <code>
// elements instead of literal backticks (TES-686). Text that goes through a Markdown or code renderer does not need it.
import type { ReactNode } from 'react'

export function withCode(text: string, className = 'rounded bg-muted px-1 font-mono text-[0.92em]'): ReactNode[] {
  return text.split(/(`[^`]+`)/).map((part, i) => (part.length > 2 && part.startsWith('`') && part.endsWith('`') ? <code key={i} className={className}>{part.slice(1, -1)}</code> : part))
}
