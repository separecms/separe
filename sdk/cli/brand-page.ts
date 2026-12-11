// SPDX-License-Identifier: MIT

// TES-380: the small HTML page the CLI's loopback sign-in and the server's OAuth errors answer with, in the Cobalt Room
// brand (brand/README.md): the one-colour mark (cobalt on white, white on deep cobalt in dark mode), system fonts, no
// external requests. Shared by sdk/cli/login.ts (the separe package: no server code here) and src/server/routes/oauth.ts.

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

/** The mark path and table from brand/build.mjs (MARK); test/brand.test.ts checks them against brand/mark.svg. */
export const MARK_SVG = '<svg viewBox="0 0 32 32" width="36" height="36" aria-hidden="true"><path d="M7 25V16a9 9 0 0 1 18 0v9" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/><circle cx="16" cy="20" r="4" fill="currentColor"/></svg>'

/**
 * A complete page: the mark in a quiet top bar and one card with a heading and a paragraph, the frame of the Studio's
 * sign-in pages (TES-804, admin/src/components/app/AuthFrame.tsx). Title and message are plain text (escaped here).
 */
export function brandPage(title: string, message: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Separe</title>
<style>:root{color-scheme:light dark;--page:#F8F9FB;--card:#FFFFFF;--fg:#0D1026;--muted:#545A70;--mark:#2B3FD8;--line:#E0E3EE}
@media (prefers-color-scheme:dark){:root{--page:#111113;--card:#19191C;--fg:#EDEDF0;--muted:#A3A3AD;--mark:#FFFFFF;--line:#2A2A30}}
*{box-sizing:border-box}body{font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;min-height:100vh;display:flex;flex-direction:column;background:var(--page);color:var(--fg)}
header{height:56px;display:flex;align-items:center;padding:0 24px;color:var(--mark)}header svg{width:24px;height:24px}
main{flex:1;display:flex;padding:0 16px 56px}section{margin:auto;width:100%;max-width:26rem;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:32px}
h1{font-size:1.25rem;line-height:1.35;letter-spacing:-.015em;margin:0 0 .4rem}p{margin:0;color:var(--muted);font-size:14px}</style></head>
<body><header>${MARK_SVG}</header><main><section><h1>${esc(title)}</h1><p>${esc(message)}</p></section></main></body></html>`
}
