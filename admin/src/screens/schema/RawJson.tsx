// Monospace JSON editor with a line-number gutter and live parse/shape errors (0.17: the Schema screen's live editor,
// shown only while the schema is edited live).
import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, CircleAlert, WandSparkles } from 'lucide-react'
import type { SchemaDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Minimal JSON scanner that returns the offset of the first syntax error (V8 messages don't always include one). */
function errorOffset(src: string): number {
  let i = 0
  const ws = () => { while (i < src.length && /\s/.test(src[i])) i++ }
  const fail = (): never => { throw i }
  const str = () => {
    i++
    while (i < src.length && src[i] !== '"') { if (src[i] === '\\') i++; else if (src[i] < ' ') fail(); i++ }
    if (i >= src.length) fail()
    i++
  }
  const lit = (w: string) => { if (src.startsWith(w, i)) i += w.length; else fail() }
  const num = () => { const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i)); if (!m) fail(); i += m![0].length }
  const val = (): void => {
    ws()
    const c = src[i]
    if (c === '{') {
      i++; ws()
      if (src[i] === '}') { i++; return }
      for (;;) { ws(); if (src[i] !== '"') fail(); str(); ws(); if (src[i] !== ':') fail(); i++; val(); ws(); if (src[i] === ',') { i++; continue } if (src[i] === '}') { i++; return } fail() }
    }
    if (c === '[') {
      i++; ws()
      if (src[i] === ']') { i++; return }
      for (;;) { val(); ws(); if (src[i] === ',') { i++; continue } if (src[i] === ']') { i++; return } fail() }
    }
    if (c === '"') return str()
    if (c === 't') return lit('true')
    if (c === 'f') return lit('false')
    if (c === 'n') return lit('null')
    return num()
  }
  try { val(); ws(); return i < src.length ? i : -1 } catch (pos) { return typeof pos === 'number' ? pos : -1 }
}

function validate(text: string): { value?: SchemaDef; error?: string; line?: number } {
  try {
    const v = JSON.parse(text)
    if (!v || !Array.isArray(v.types)) return { error: 'Top level must be { "types": [ … ] }' }
    const bad = v.types.findIndex((x: any) => !x || typeof x.name !== 'string' || !['document', 'object'].includes(x.type) || !Array.isArray(x.fields))
    if (bad >= 0) return { error: `types[${bad}] needs name, type ("document" | "object") and fields[]` }
    return { value: v }
  } catch (e) {
    const msg = (e as Error).message
    let line: number | undefined
    const lm = /line (\d+)/.exec(msg)
    const pm = /position (\d+)/.exec(msg)
    const off = pm ? Number(pm[1]) : errorOffset(text)
    if (lm) line = Number(lm[1])
    else if (off >= 0) line = text.slice(0, off).split('\n').length
    return { error: msg.replace(/^JSON\.parse: /, '').replace(/,\s*(\.\.\.)?"[\s\S]*is not valid JSON$/, '').replace(/\s+/g, ' '), line }
  }
}

export function RawJson({ value, onChange, readOnly }: { value: SchemaDef; onChange: (v: SchemaDef) => void; readOnly?: boolean }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2))
  const [state, setState] = useState<ReturnType<typeof validate>>({})
  const gutter = useRef<HTMLDivElement>(null)
  useEffect(() => {
    try { if (sameJson(JSON.parse(text), value)) return } catch { /* local text invalid: keep it unless value changed externally */ }
    if (!state.error) setText(JSON.stringify(value, null, 2))
  }, [value])
  const update = (t: string) => {
    setText(t)
    const r = validate(t)
    setState(r)
    if (r.value && !sameJson(r.value, value)) onChange(r.value)
  }
  const lines = text.split('\n').length
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div role="status" className={cn('flex min-w-0 items-center gap-1.5 text-xs', state.error ? 'text-destructive' : 'text-muted-foreground')}>
          {state.error ? <CircleAlert className="size-3.5 shrink-0" /> : <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" />}
          <span className="truncate">{state.error ? `${state.line ? `Line ${state.line}: ` : ''}${state.error}` : 'Valid JSON · edits sync with the visual editor'}</span>
        </div>
        {!readOnly && <Button size="xs" variant="outline" disabled={!!state.error} onClick={() => setText(JSON.stringify(JSON.parse(text), null, 2))}><WandSparkles />Format</Button>}
      </div>
      <div className={cn('flex min-h-0 flex-1 overflow-hidden rounded-lg border bg-muted/30 font-mono text-xs leading-5 focus-within:ring-3 focus-within:ring-ring/50', state.error && 'border-destructive/60')}>
        <div ref={gutter} aria-hidden="true" className="w-12 shrink-0 overflow-hidden border-r bg-muted/50 py-2 pr-2 text-right text-muted-foreground/70 select-none">
          {Array.from({ length: lines }, (_, i) => <div key={i} className={cn(state.line === i + 1 && 'bg-destructive/15 text-destructive')}>{i + 1}</div>)}
        </div>
        <textarea aria-label="Schema JSON" spellCheck={false} readOnly={readOnly} value={text} wrap="off"
          className="min-h-0 flex-1 resize-none bg-transparent px-3 py-2 outline-none [tab-size:2]"
          onScroll={(e) => { if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop }}
          onChange={(e) => update(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Tab' || readOnly) return
            e.preventDefault()
            const el = e.currentTarget
            const s = el.selectionStart
            const next = text.slice(0, s) + '  ' + text.slice(el.selectionEnd)
            update(next)
            requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2))
          }} />
      </div>
    </div>
  )
}
