// TES-723: the side-panel inputs of the layout blocks (src/schema/fields/types/notion-layout.ts): columns (how many, and
// each column's rich text with the members the server gave the columns), an equation's LaTeX with a live preview, a
// button's label, link and style, and the breadcrumb, which has nothing to set.
import { useId, useRef, useState } from 'react'
import { ChevronsRight } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { newKey } from '@/lib/pt'
import type { MemberDef } from '@/lib/types'
import type { WidgetProps } from './context'
import { LinkInput } from './LinkInput'
import { PortableTextInput } from './PortableTextInput'
import { BUTTON_STYLES, COLUMNS_MAX, COLUMNS_MIN, buttonStyle, columnsOf } from './pt/notion'
import { MathView } from './pt/NotionLayoutPreviews'

type Obj = Record<string, any>
const patch = (value: Obj | undefined, onChange: (v: Obj | undefined) => void, p: Obj) => {
  const next: Obj = { ...(value ?? {}), ...p }
  for (const [k, v] of Object.entries(p)) if (v === undefined || v === '') delete next[k]
  onChange(next)
}
const column = (key = newKey()) => ({ _type: 'column', _key: key })

/** Columns: their count (fewer columns keep the content: the removed columns' blocks move to the last one), and each body. */
export function ColumnsInput({ field, value, onChange, path, readOnly }: WidgetProps<Obj>) {
  const id = useId()
  const of: MemberDef[] = Array.isArray(field?.of) && field.of.some((m: MemberDef) => m?.type === 'block') ? field.of : [{ type: 'block' }]
  const cols = columnsOf(value)
  const count = Math.min(Math.max(cols.length, COLUMNS_MIN), COLUMNS_MAX)
  // The value as last sent: each column's editor reports its change on its own schedule, and a change built on the value
  // of an older render would put back what another column just wrote.
  const latest = useRef(value)
  latest.current = value
  // Keys for the columns not stored yet (a new block has none): the same key once a column is written, so its editor stays.
  const spare = useRef<string[]>([])
  const spareKey = (i: number) => (spare.current[i] ??= newKey())
  const send = (next: Obj[]) => {
    const v: Obj = { ...(latest.current ?? {}), columns: next }
    latest.current = v
    onChange(v)
  }
  const setCount = (n: number) => {
    const cols = columnsOf(latest.current)
    if (n === cols.length) return
    let next = cols.slice(0, n)
    if (n > cols.length) next = [...cols, ...Array.from({ length: n - cols.length }, (_, j) => column(spareKey(cols.length + j)))]
    else {
      // The blocks of the removed columns go to the end of the last kept column.
      const moved = cols.slice(n).flatMap((c) => (Array.isArray(c.body) ? c.body : []))
      if (moved.length) next[n - 1] = { ...next[n - 1], body: [...(Array.isArray(next[n - 1].body) ? next[n - 1].body : []), ...moved] }
    }
    send(next)
  }
  const setBody = (i: number, body: unknown) => {
    const next = [...columnsOf(latest.current)]
    while (next.length < Math.max(i + 1, COLUMNS_MIN)) next.push(column(spareKey(next.length)))
    const { body: _old, ...rest } = next[i]
    next[i] = Array.isArray(body) && body.length ? { ...rest, body } : rest
    send(next)
  }
  const shown: Obj[] = cols.length >= COLUMNS_MIN ? cols : [...cols, ...Array.from({ length: COLUMNS_MIN - cols.length }, (_, j) => ({ _key: spareKey(cols.length + j) }))]
  return (
    <div className="space-y-4" data-testid="columns-input">
      <div className="space-y-1.5">
        <Label id={`${id}-count`}>Columns</Label>
        <ToggleGroup type="single" variant="outline" size="sm" value={String(count)} disabled={readOnly} aria-labelledby={`${id}-count`}
          onValueChange={(v) => v && setCount(Number(v))}>
          {Array.from({ length: COLUMNS_MAX - COLUMNS_MIN + 1 }, (_, i) => COLUMNS_MIN + i).map((n) => <ToggleGroupItem key={n} value={String(n)} className="px-3" aria-label={`${n} columns`}>{n}</ToggleGroupItem>)}
        </ToggleGroup>
        <p className="text-xs text-muted-foreground">Side by side on wide screens, one below the other on phones. Fewer columns keep the content: it moves to the last column.</p>
      </div>
      {shown.map((c, i) => (
        <div key={c._key || `col-${i}`} className="space-y-1.5">
          <Label>Column {i + 1}</Label>
          <PortableTextInput field={{ name: 'body', type: 'array', title: `Column ${i + 1}`, of }} value={c.body} path={`${path}.columns[${i}].body`} id={`${id}-col-${i}`} readOnly={readOnly}
            onChange={(body) => setBody(i, body)} />
        </div>
      ))}
    </div>
  )
}

/** An equation: its LaTeX source and the equation as it renders. */
export function EquationInput({ value, onChange, readOnly }: WidgetProps<Obj>) {
  const id = useId()
  const latex = typeof value?.latex === 'string' ? value.latex : ''
  const [text, setText] = useState(latex)
  return (
    <div className="space-y-4" data-testid="equation-input">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-latex`}>LaTeX</Label>
        <Textarea id={`${id}-latex`} rows={4} value={text} readOnly={readOnly} placeholder={'e.g. E = mc^2 or \\frac{a}{b}'} spellCheck={false} className="font-mono text-[13px]"
          onChange={(e) => { setText(e.target.value); patch(value, onChange, { latex: e.target.value }) }} data-testid="equation-latex" />
        <p className="text-xs text-muted-foreground">TeX math without the $$. The website gets the source and renders it with KaTeX or MathJax.</p>
      </div>
      <div className="space-y-1.5">
        <Label>Preview</Label>
        <div className="rounded-lg border bg-muted/20 p-3"><MathView latex={text} /></div>
      </div>
    </div>
  )
}

/** A button: its label, its link (any kind of the link field) and its style. */
export function ButtonInput({ value, onChange, path, readOnly }: WidgetProps<Obj>) {
  const id = useId()
  const style = buttonStyle(value?.style)
  return (
    <div className="space-y-4" data-testid="button-input">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-label`}>Label</Label>
        <Input id={`${id}-label`} value={typeof value?.label === 'string' ? value.label : ''} readOnly={readOnly} placeholder="e.g. Get started" maxLength={200}
          onChange={(e) => patch(value, onChange, { label: e.target.value })} data-testid="button-label" />
      </div>
      <div className="space-y-1.5">
        <Label id={`${id}-link`}>Link</Label>
        <LinkInput field={{ name: 'link', type: 'link', title: 'Link', options: { text: 'none' } }} value={value?.link} path={`${path}.link`} id={`${id}-link-input`} readOnly={readOnly}
          onChange={(link) => patch(value, onChange, { link: link ?? undefined })} />
      </div>
      <div className="space-y-1.5">
        <Label id={`${id}-style`}>Style</Label>
        <ToggleGroup type="single" variant="outline" size="sm" value={style.value} disabled={readOnly} aria-labelledby={`${id}-style`}
          onValueChange={(v) => v && patch(value, onChange, { style: v === 'primary' ? undefined : v })}>
          {BUTTON_STYLES.map((s) => <ToggleGroupItem key={s.value} value={s.value} className="px-3">{s.title}</ToggleGroupItem>)}
        </ToggleGroup>
      </div>
    </div>
  )
}

export function BreadcrumbInput() {
  return (
    <div className="flex gap-3 rounded-lg border bg-muted/30 p-3 text-sm" data-testid="breadcrumb-input">
      <ChevronsRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <p>The breadcrumb shows where this page sits in its page tree: the pages above it, then the page. It has nothing to set: move the page in the tree and the breadcrumb follows.</p>
    </div>
  )
}
