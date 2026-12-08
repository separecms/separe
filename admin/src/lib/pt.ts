// Port of src/content/markdown.ts: Markdown ⇄ Portable Text (used by "Paste markdown").
export interface PTSpan { _type: 'span'; _key: string; text: string; marks: string[] }
export interface PTBlock { _type: 'block'; _key: string; style: string; markDefs: { _key: string; _type: string; href?: string }[]; children: PTSpan[]; listItem?: 'bullet' | 'number' | 'todo'; level?: number; checked?: boolean }

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
export function newKey(len = 8) {
  const bytes = crypto.getRandomValues(new Uint8Array(len))
  let out = ''
  for (const b of bytes) out += ALPHABET[b % 62]
  return out
}

/** TES-722: `opts.todo`: "- [ ] task" and "- [x] done" are to-do items (where the field's lists allow them). */
export function markdownToBlocks(md: string, opts: { todo?: boolean } = {}): PTBlock[] {
  const blocks: PTBlock[] = []
  let buf: string[] = []
  const flush = () => { if (buf.length) blocks.push(inlineBlock(buf.join(' '), 'normal')); buf = [] }
  for (const raw of md.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trimEnd()
    if (!line.trim()) { flush(); continue }
    let m: RegExpMatchArray | null
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { flush(); blocks.push(inlineBlock(m[2], `h${m[1].length}`)); continue }
    if ((m = line.match(/^>\s?(.*)$/))) { flush(); blocks.push(inlineBlock(m[1], 'blockquote')); continue }
    if ((m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/))) {
      flush()
      const todo = opts.todo && !/\d/.test(m[2]) ? /^\[( |x|X)\]\s+(.*)$/.exec(m[3]) : null
      const b = inlineBlock(todo ? todo[2] : m[3], 'normal')
      b.listItem = todo ? 'todo' : /\d/.test(m[2]) ? 'number' : 'bullet'
      if (todo && todo[1] !== ' ') b.checked = true
      b.level = Math.floor(m[1].replace(/\t/g, '  ').length / 2) + 1
      blocks.push(b)
      continue
    }
    buf.push(line.trim())
  }
  flush()
  return blocks
}

export function inlineBlock(text: string, style = 'normal', key?: string): PTBlock {
  const markDefs: PTBlock['markDefs'] = []
  const children: PTSpan[] = []
  const re = /(\*\*([^*]+)\*\*|__([^_]+)__|\*([^*]+)\*|_([^_]+)_|`([^`]+)`|~~([^~]+)~~|\[([^\]]+)\]\(([^)\s]+)\))/g
  let last = 0
  let m: RegExpExecArray | null
  const push = (t: string, marks: string[]) => { if (t) children.push({ _type: 'span', _key: newKey(), text: t, marks }) }
  while ((m = re.exec(text))) {
    push(text.slice(last, m.index), [])
    if (m[2] ?? m[3]) push((m[2] ?? m[3])!, ['strong'])
    else if (m[4] ?? m[5]) push((m[4] ?? m[5])!, ['em'])
    else if (m[6]) push(m[6], ['code'])
    else if (m[7]) push(m[7], ['strike-through'])
    else if (m[8]) { const k = newKey(); markDefs.push({ _key: k, _type: 'link', href: m[9] }); push(m[8], [k]) }
    last = re.lastIndex
  }
  push(text.slice(last), [])
  if (!children.length) children.push({ _type: 'span', _key: newKey(), text: '', marks: [] })
  return { _type: 'block', _key: key ?? newKey(), style, markDefs, children }
}

export function blockToInlineMarkdown(b: Partial<PTBlock>): string {
  const defs = new Map((b.markDefs ?? []).map((d) => [d._key, d]))
  return (b.children ?? []).map((s) => {
    let t = s.text ?? ''
    for (const mark of s.marks ?? []) {
      if (mark === 'strong') t = `**${t}**`
      else if (mark === 'em') t = `*${t}*`
      else if (mark === 'code') t = '`' + t + '`'
      else if (mark === 'strike-through') t = `~~${t}~~`
      else if (defs.get(mark)?._type === 'link') t = `[${t}](${defs.get(mark)!.href})`
    }
    return t
  }).join('')
}
