// The assistant's Markdown as the text of a chat that writes *bold* and <url|text> links (Google Chat, Slack). `esc`
// neutralizes the platform's own markup first, so nothing in an answer pings a channel or forges a link.
export function mrkdwn(md: string, esc: (s: string) => string): string {
  return esc(md)
    .replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]{1,2000})\)/g, (_m, t: string, u: string) => `<${u}|${t.replace(/\|/g, '/')}>`)
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
}
