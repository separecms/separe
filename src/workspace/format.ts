// feat/comment-attachments: comment bodies are a small, safe Markdown subset (docs/guides/comments.md#formatting):
// **bold**, *italic*, `inline code`, fenced code blocks, [links](https://…) (http, https and mailto only), bullet and
// numbered lists, > quotes, document links as [Title](doc:<type>/<id>) (typed with [[ in the Studio), and mentions as
// <@user id>. The body is stored as written (a string); the Studio renders it without raw HTML and never loads images.
// Emails, the bell and excerpts use plainText: the words without the marks.

/** The text of a comment body without its Markdown marks, on one line. Mentions must be replaced before. */
export function plainText(body: string): string {
  return body
    .replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code: string) => code)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\((?:[^()\s]|\([^()\s]*\))+\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[^\w*])[*_](?=\S)([^*_\n]*?\S)[*_](?!\w)/g, '$1$2')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The start of a comment's or a post's text, for a Trash row. */
export const excerpt = (v: { body: string; mentions: { id: string; name: string }[]; attachments: unknown[] }): string => {
  const names = new Map(v.mentions.map((m) => [m.id, m.name]))
  const text = plainText(v.body.replace(/<@([A-Za-z0-9_-]{1,64})>/g, (_, id: string) => `@${names.get(id) ?? 'someone'}`))
  if (text) return text.length > 140 ? `${text.slice(0, 139)}…` : text
  return v.attachments.length ? `${v.attachments.length} file${v.attachments.length === 1 ? '' : 's'}` : ''
}
