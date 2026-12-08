// Schema screen: GROQ for the Studio's highlighter (lib/highlight.ts loads it on first use): the server's tokenizer
// (src/query/format.ts through @separecms/groq-format) mapped to highlight.js classes, so GROQ gets the same code colours.
import { highlightGroq, type GroqTokenKind } from '@separecms/groq-format'

const GROQ_CLASS: Partial<Record<GroqTokenKind, string>> = {
  comment: 'hljs-comment', string: 'hljs-string', type: 'hljs-type', param: 'hljs-variable', number: 'hljs-number', placeholder: 'hljs-number',
  keyword: 'hljs-keyword', function: 'hljs-title function_', operator: 'hljs-operator', everything: 'hljs-keyword', punct: 'hljs-punctuation',
  ellipsis: 'hljs-punctuation', invalid: 'hljs-deletion',
}
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Highlighted GROQ as escaped HTML with highlight.js classes. */
export function groqHtml(code: string): string {
  return highlightGroq(code).map((t) => (GROQ_CLASS[t.kind] ? `<span class="${GROQ_CLASS[t.kind]}">${escapeHtml(t.text)}</span>` : escapeHtml(t.text))).join('')
}
