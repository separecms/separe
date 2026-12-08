// TES-351: the `table` field type (and Portable Text block), @sanity/table's value plus a caption and a header-row flag:
// { _type: 'table', rows: [{ _key, _type: 'tableRow', cells: [string] }], caption?, headerRow? }.
// A grid of text cells: arrow keys move between cells (left and right at the start and end of the text), Enter goes
// down a row (and adds one at the bottom), rows and columns are added, inserted and removed from their menus, and text
// copied from a spreadsheet (tab-separated) is pasted across the cells from the one in focus, growing the table.
import { Fragment, useRef, type ClipboardEvent, type KeyboardEvent } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Columns3, MoreHorizontal, Plus, Rows3, Table2, Trash2 } from 'lucide-react'
import { newKey } from '@/lib/pt'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import type { WidgetProps } from './context'
import { parseTSV } from './pt/block-preview'
import { EmptyState } from '@/components/app/common'

interface Row { _type: 'tableRow'; _key: string; cells: string[] }
export interface TableValue { _type?: string; _key?: string; rows?: Row[]; caption?: string; headerRow?: boolean; [k: string]: unknown }

const rowsOf = (v: TableValue): Row[] => (Array.isArray(v.rows) ? v.rows : []).map((r: any) => ({ _type: 'tableRow', _key: typeof r?._key === 'string' ? r._key : newKey(), cells: Array.isArray(r?.cells) ? r.cells.map((c: unknown) => (typeof c === 'string' ? c : c == null ? '' : String(c))) : [] }))
const blank = (n: number) => Array.from({ length: n }, () => '')
const newRow = (n: number): Row => ({ _type: 'tableRow', _key: newKey(), cells: blank(n) })

export function TableInput({ field: _field, value, onChange, id, readOnly }: WidgetProps<TableValue>) {
  const v: TableValue = value && typeof value === 'object' ? value : {}
  const rows = rowsOf(v)
  const width = Math.max(0, ...rows.map((r) => r.cells.length))
  const grid = rows.map((r) => ({ ...r, cells: [...r.cells, ...blank(width - r.cells.length)] }))
  const box = useRef<HTMLDivElement>(null)
  const latest = useRef(grid)
  latest.current = grid

  const commit = (next: Row[], patch: Partial<TableValue> = {}) => {
    latest.current = next
    const out: TableValue = { ...v, _type: v._type ?? 'table', ...patch, rows: next }
    if (!out.rows?.length) delete out.rows
    if (!out.caption) delete out.caption
    if (!out.headerRow) delete out.headerRow
    onChange(out.rows || out.caption ? out : undefined)
  }
  const focusCell = (r: number, c: number) => requestAnimationFrame(() => box.current?.querySelector<HTMLInputElement>(`[data-cell="${r}:${c}"]`)?.focus())
  const setCell = (r: number, c: number, text: string) => commit(latest.current.map((row, i) => (i === r ? { ...row, cells: row.cells.map((x, j) => (j === c ? text : x)) } : row)))
  const insertRow = (at: number) => { const n = [...latest.current]; n.splice(at, 0, newRow(Math.max(width, 1))); commit(n); focusCell(at, 0) }
  const removeRow = (at: number) => { commit(latest.current.filter((_, i) => i !== at)); focusCell(Math.max(0, at - 1), 0) }
  const insertCol = (at: number) => { commit(latest.current.map((r) => { const cells = [...r.cells]; cells.splice(at, 0, ''); return { ...r, cells } })); focusCell(0, at) }
  const removeCol = (at: number) => { commit(latest.current.map((r) => ({ ...r, cells: r.cells.filter((_, j) => j !== at) }))); focusCell(0, Math.max(0, at - 1)) }
  const moveRow = (from: number, to: number) => { const n = [...latest.current]; const [x] = n.splice(from, 1); n.splice(to, 0, x); commit(n) }
  const create = () => { commit([newRow(3), newRow(3), newRow(3)], { headerRow: true }); focusCell(0, 0) }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return
    const el = e.currentTarget
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0
    const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length
    const rowsN = latest.current.length
    if (e.key === 'ArrowUp' && r > 0) { e.preventDefault(); focusCell(r - 1, c) }
    else if (e.key === 'ArrowDown' && r < rowsN - 1) { e.preventDefault(); focusCell(r + 1, c) }
    else if (e.key === 'ArrowLeft' && atStart && (c > 0 || r > 0)) { e.preventDefault(); c > 0 ? focusCell(r, c - 1) : focusCell(r - 1, width - 1) }
    else if (e.key === 'ArrowRight' && atEnd && (c < width - 1 || r < rowsN - 1)) { e.preventDefault(); c < width - 1 ? focusCell(r, c + 1) : focusCell(r + 1, 0) }
    else if (e.key === 'Enter') {
      e.preventDefault()
      if (e.shiftKey) { if (r > 0) focusCell(r - 1, c) }
      else if (r < rowsN - 1) focusCell(r + 1, c)
      else { commit([...latest.current, newRow(width)]); focusCell(r + 1, c) }
    }
  }
  const onPaste = (e: ClipboardEvent<HTMLInputElement>, r: number, c: number) => {
    const parsed = parseTSV(e.clipboardData.getData('text/plain'))
    if (!parsed) return // plain text goes into the cell
    e.preventDefault()
    const needW = Math.max(width, c + Math.max(...parsed.map((x) => x.length)))
    const next = latest.current.map((row) => ({ ...row, cells: [...row.cells, ...blank(needW - row.cells.length)] }))
    while (next.length < r + parsed.length) next.push(newRow(needW))
    parsed.forEach((cells, i) => cells.forEach((text, j) => { next[r + i].cells[c + j] = text }))
    commit(next)
    focusCell(r + parsed.length - 1, c + parsed[parsed.length - 1].length - 1)
  }

  if (!grid.length) {
    return (
      <div className="space-y-2" data-testid="table-input">
        <EmptyState icon={Table2} variant="card" size="compact" className="py-8" title={readOnly ? 'No table' : 'No rows yet'}
          action={!readOnly && <Button type="button" size="sm" variant="outline" id={id} onClick={create}><Plus />Create table</Button>}>
          {!readOnly && 'Start with a 3 × 3 table, then paste from a spreadsheet into any cell.'}
        </EmptyState>
      </div>
    )
  }

  const header = v.headerRow === true
  return (
    <div className="space-y-2" data-testid="table-input">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <Switch id={`${id}-header`} checked={header} disabled={readOnly} onCheckedChange={(on) => commit(latest.current, { headerRow: on })} />
          <Label htmlFor={`${id}-header`} className="text-sm font-normal">First row is the header</Label>
        </div>
        <span className="text-xs text-muted-foreground" aria-live="polite" data-testid="table-size">{grid.length} × {width}</span>
        {!readOnly && (
          <div className="ml-auto flex gap-1.5">
            <Button type="button" size="sm" variant="outline" onClick={() => insertRow(latest.current.length)}><Rows3 />Add row</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => insertCol(width)}><Columns3 />Add column</Button>
          </div>
        )}
      </div>
      <div ref={box} className="overflow-x-auto rounded-md border" role="region" aria-label="Table cells" tabIndex={-1}>
        <table className="w-full border-collapse text-sm">
          {!readOnly && (
            <thead>
              <tr>
                <th className="w-8 border-b bg-muted/40" aria-hidden />
                {Array.from({ length: width }, (_, c) => (
                  <th key={c} scope="col" className="border-b border-l bg-muted/40 px-1 py-0.5 text-left font-normal">
                    <AxisMenu label={`Column ${c + 1}`} items={[
                      { label: 'Insert column left', icon: ArrowLeft, run: () => insertCol(c) },
                      { label: 'Insert column right', icon: ArrowRight, run: () => insertCol(c + 1) },
                      { label: 'Delete column', icon: Trash2, run: () => removeCol(c), danger: true, disabled: width <= 1 },
                    ]} />
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {grid.map((row, r) => (
              <tr key={row._key} className={cn(header && r === 0 && 'bg-muted/50 font-medium')}>
                {!readOnly && (
                  <td className="w-8 border-t bg-muted/40 px-0.5 text-center">
                    <AxisMenu label={`Row ${r + 1}`} items={[
                      { label: 'Insert row above', icon: ArrowUp, run: () => insertRow(r) },
                      { label: 'Insert row below', icon: ArrowDown, run: () => insertRow(r + 1) },
                      { label: 'Move up', icon: ArrowUp, run: () => moveRow(r, r - 1), disabled: r === 0 },
                      { label: 'Move down', icon: ArrowDown, run: () => moveRow(r, r + 1), disabled: r === grid.length - 1 },
                      { label: 'Delete row', icon: Trash2, run: () => removeRow(r), danger: true },
                    ]} />
                  </td>
                )}
                {row.cells.map((text, c) => (
                  <td key={c} className="min-w-[8rem] border-t border-l first:border-l-0 p-0">
                    <Input value={text} readOnly={readOnly} data-cell={`${r}:${c}`} id={r === 0 && c === 0 ? id : undefined}
                      aria-label={`Row ${r + 1}, column ${c + 1}${header && r === 0 ? ' (header)' : ''}`}
                      onChange={(e) => setCell(r, c, e.target.value)} onKeyDown={(e) => onKeyDown(e, r, c)} onPaste={(e) => onPaste(e, r, c)}
                      className={cn('h-9 rounded-none border-0 bg-transparent shadow-none focus-visible:ring-2 focus-visible:ring-inset dark:bg-transparent', header && r === 0 && 'font-medium')} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Input aria-label="Table caption" placeholder="Caption (optional)" value={v.caption ?? ''} readOnly={readOnly} className="h-8" onChange={(e) => commit(latest.current, { caption: e.target.value })} />
      {!readOnly && <p className="text-xs text-muted-foreground">Arrow keys and Enter move between cells. Paste cells from a spreadsheet to fill several at once.</p>}
    </div>
  )
}

function AxisMenu({ label, items }: { label: string; items: { label: string; icon: typeof Plus; run: () => void; danger?: boolean; disabled?: boolean }[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={`${label} actions`}><MoreHorizontal /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        {items.map((it, i) => (
          <Fragment key={it.label}>
            {it.danger && i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem disabled={it.disabled} variant={it.danger ? 'destructive' : 'default'} onSelect={it.run}><it.icon />{it.label}</DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
