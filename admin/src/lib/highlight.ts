// TES-384: syntax highlighting for the code field, with highlight.js (already the Help screen's highlighter). The core
// and each language load on first use, so a form without code fields downloads none of it. Plain text is never
// highlighted.
// Schema screen: the one highlighter of the Studio. CodeBlock (components/app/common.tsx), the Help pages, the code field
// and plugins (`CodeBlock` from @separecms/studio) all use it; GROQ goes through the server's tokenizer (below). Colours are
// the Cobalt Room code tokens (--code-* in index.css), the same in CodeEditor's GROQ and JSON tokens.
import { useEffect, useState } from 'react'
import type { HLJSApi, LanguageFn } from 'highlight.js'

type Loader = () => Promise<{ default: LanguageFn }>
/** highlight.js language modules by highlight.js name (each one is its own chunk). */
const LOADERS: Record<string, Loader> = {
  typescript: () => import('highlight.js/lib/languages/typescript'),
  javascript: () => import('highlight.js/lib/languages/javascript'),
  json: () => import('highlight.js/lib/languages/json'),
  xml: () => import('highlight.js/lib/languages/xml'),
  css: () => import('highlight.js/lib/languages/css'),
  scss: () => import('highlight.js/lib/languages/scss'),
  bash: () => import('highlight.js/lib/languages/bash'),
  python: () => import('highlight.js/lib/languages/python'),
  php: () => import('highlight.js/lib/languages/php'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  go: () => import('highlight.js/lib/languages/go'),
  rust: () => import('highlight.js/lib/languages/rust'),
  java: () => import('highlight.js/lib/languages/java'),
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  swift: () => import('highlight.js/lib/languages/swift'),
  csharp: () => import('highlight.js/lib/languages/csharp'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  c: () => import('highlight.js/lib/languages/c'),
  sql: () => import('highlight.js/lib/languages/sql'),
  graphql: () => import('highlight.js/lib/languages/graphql'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  diff: () => import('highlight.js/lib/languages/diff'),
  dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
  ini: () => import('highlight.js/lib/languages/ini'),
  nginx: () => import('highlight.js/lib/languages/nginx'),
  http: () => import('highlight.js/lib/languages/http'),
}

/** GROQ uses the server's tokenizer (lib/highlight-groq.ts), loaded on first use like the highlight.js languages. */
let groq: Promise<(code: string) => string> | null = null

/** Stored language names (the ones @sanity/code-input uses) → highlight.js names. */
const ALIAS: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', html: 'xml', svg: 'xml',
  sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', py: 'python', rb: 'ruby', rs: 'rust', kt: 'kotlin', cs: 'csharp', 'c#': 'csharp',
  'c++': 'cpp', golang: 'go', yml: 'yaml', md: 'markdown', toml: 'ini', env: 'ini', jsonc: 'json', json5: 'json', docker: 'dockerfile', patch: 'diff',
  caddy: 'nginx', dotenv: 'ini', sanity: 'groq',
}

/** Names to show above a block of code ("TypeScript", "Shell"); unknown languages show as written. */
const LABELS: Record<string, string> = {
  typescript: 'TypeScript', javascript: 'JavaScript', json: 'JSON', xml: 'HTML', css: 'CSS', scss: 'SCSS', bash: 'Shell', python: 'Python',
  php: 'PHP', ruby: 'Ruby', go: 'Go', rust: 'Rust', java: 'Java', kotlin: 'Kotlin', swift: 'Swift', csharp: 'C#', cpp: 'C++', c: 'C', sql: 'SQL',
  graphql: 'GraphQL', yaml: 'YAML', markdown: 'Markdown', diff: 'Diff', dockerfile: 'Dockerfile', ini: 'INI', nginx: 'Nginx', http: 'HTTP', groq: 'GROQ',
}
const OWN_LABELS: Record<string, string> = { tsx: 'TSX', jsx: 'JSX', html: 'HTML', svg: 'SVG', env: '.env', toml: 'TOML', text: 'Text', txt: 'Text', mermaid: 'Diagram' }

/** A readable name for a language ("ts" → "TypeScript"), or '' for none. */
export function languageLabel(language: string | undefined): string {
  const l = (language ?? '').trim().toLowerCase()
  if (!l) return ''
  return OWN_LABELS[l] ?? LABELS[ALIAS[l] ?? l] ?? language!.trim()
}

/** Longer code is shown as plain text (highlighting a huge document would block the page). */
export const HIGHLIGHT_LIMIT = 200_000

/** The highlight.js language for a stored language name, or null (plain text, GROQ, unknown languages). */
export function hljsLanguage(language: string | undefined): string | null {
  const l = (language ?? '').trim().toLowerCase()
  const name = ALIAS[l] ?? l
  return LOADERS[name] || name === 'groq' ? name : null
}

let core: Promise<HLJSApi> | null = null
const loaded = new Map<string, Promise<void>>()

/** Loads highlight.js and one language; resolves to a function that turns code into highlighted HTML (escaped). */
export function loadHighlighter(language: string): Promise<(code: string) => string> {
  const name = hljsLanguage(language)
  if (!name) return Promise.reject(new Error(`No highlighter for ${language}`))
  if (name === 'groq') {
    if (!groq) { const g = import('./highlight-groq').then((m) => m.groqHtml); g.catch(() => { if (groq === g) groq = null }); groq = g }
    return groq
  }
  if (!core) {
    const p = import('highlight.js/lib/core').then((m) => m.default)
    p.catch(() => { if (core === p) core = null }) // a failed chunk load is retried next time
    core = p
  }
  const hljs = core
  let ready = loaded.get(name)
  if (!ready) {
    const p = hljs.then(async (h) => { if (!h.getLanguage(name)) h.registerLanguage(name, (await LOADERS[name]()).default) })
    p.catch(() => loaded.delete(name))
    loaded.set(name, p)
    ready = p
  }
  return Promise.all([hljs, ready]).then(([h]) => (code: string) => h.highlight(code, { language: name, ignoreIllegals: true }).value)
}

export type HighlightState =
  | { status: 'none' } // plain text, or a language without a highlighter
  | { status: 'loading' }
  | { status: 'ready'; html: (code: string) => string }
  | { status: 'error' }

/** The highlighter for a language, loaded on demand (status 'none' for plain text and unknown languages). */
export function useHighlighter(language: string | undefined): HighlightState {
  const name = hljsLanguage(language)
  const [state, setState] = useState<{ name: string | null; value: HighlightState }>({ name: null, value: { status: 'none' } })
  useEffect(() => {
    if (!name) return
    let alive = true
    loadHighlighter(name).then(
      (html) => { if (alive) setState({ name, value: { status: 'ready', html } }) },
      () => { if (alive) setState({ name, value: { status: 'error' } }) },
    )
    return () => { alive = false }
  }, [name])
  if (!name) return { status: 'none' }
  return state.name === name ? state.value : { status: 'loading' }
}
