// TES-723: equations rendered in the Studio. KaTeX (MIT) loads on demand, the first time an equation shows, so pages
// without one never download it; it writes MathML, which browsers draw without KaTeX's stylesheet or fonts.
import { useEffect, useState } from 'react'

type Katex = typeof import('katex').default
let katexPromise: Promise<Katex> | null = null
const loadKatex = () => (katexPromise ??= import('katex').then((m) => m.default))

export type MathResult = { state: 'empty' } | { state: 'loading' } | { state: 'ok'; html: string } | { state: 'error'; message: string }

/** The equation as MathML markup (KaTeX escapes the source), or why it cannot be read. */
export function useMath(latex: string): MathResult {
  const src = latex.trim()
  const [out, setOut] = useState<MathResult>(src ? { state: 'loading' } : { state: 'empty' })
  useEffect(() => {
    if (!src) { setOut({ state: 'empty' }); return }
    let live = true
    loadKatex().then((k) => {
      if (!live) return
      try { setOut({ state: 'ok', html: k.renderToString(src, { displayMode: true, output: 'mathml', throwOnError: true, strict: 'ignore', trust: false, maxSize: 50, maxExpand: 500 }) }) }
      catch (e) { setOut({ state: 'error', message: (e as Error).message.replace(/^KaTeX parse error:\s*/, '') }) }
    }, () => { if (live) setOut({ state: 'error', message: 'The equation renderer did not load. Check the connection and reload the page.' }) })
    return () => { live = false }
  }, [src])
  return out
}
