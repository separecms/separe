// TES-391, Schema screen: highlighted code cut into lines (import-free: the shell's CodeBlock, the Portable Text code
// block preview and node tests use it).

/**
 * Highlighted HTML (highlight.js output: escaped text and `<span class="…">` tags) cut into one string per line. A
 * span that runs over a line break (a block comment, a template string) is closed at the end of the line and opened
 * again on the next, so every line is balanced HTML and can be tinted on its own.
 */
export function highlightedLines(html: string): string[] {
  const out: string[] = []
  const open: string[] = []
  let line = ''
  for (const part of html.split(/(<span[^>]*>|<\/span>|\n)/)) {
    if (!part) continue
    if (part === '\n') { out.push(line + '</span>'.repeat(open.length)); line = open.join('') }
    else if (part.startsWith('<span')) { open.push(part); line += part }
    else if (part === '</span>') { open.pop(); line += part }
    else line += part
  }
  out.push(line + '</span>'.repeat(open.length))
  return out
}
