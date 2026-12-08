// SPDX-License-Identifier: MIT

// TES-380: the small HTML page the CLI's loopback sign-in and the server's OAuth errors answer with, in the Cobalt Room
// brand (brand/README.md): the one-colour mark (cobalt on white, white on deep cobalt in dark mode), system fonts, no
// external requests. Shared by sdk/cli/login.ts (the separe package: no server code here) and src/server/routes/oauth.ts.

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

/** The mark path and table from brand/build.mjs (MARK); test/brand.test.ts checks them against brand/mark.svg. */
export const MARK_SVG = '<svg viewBox="0 0 32 32" width="36" height="36" aria-hidden="true"><path d="M7 25V16a9 9 0 0 1 18 0v9" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/><circle cx="16" cy="20" r="4" fill="currentColor"/></svg>'

/** A complete page: the mark, a heading and one paragraph. Title and message are plain text (escaped here). */
export function brandPage(title: string, message: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Separe</title>
<style>:root{color-scheme:light dark;--bg:#FFFFFF;--fg:#0D1026;--muted:#545A70;--mark:#2B3FD8;--line:#E0E3EE}
@media (prefers-color-scheme:dark){:root{--bg:#111113;--fg:#EDEDF0;--muted:#A3A3AD;--mark:#FFFFFF;--line:#2A2A30}}
body{font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg)}
main{max-width:30rem;margin:1rem;padding:2rem;border:1px solid var(--line);border-radius:14px}main>svg{display:block;color:var(--mark);margin-bottom:1rem}
h1{font-size:1.15rem;letter-spacing:-.01em;margin:0 0 .5rem}p{margin:0;color:var(--muted)}</style></head>
<body><main>${MARK_SVG}<h1>${esc(title)}</h1><p>${esc(message)}</p></main></body></html>`
}
