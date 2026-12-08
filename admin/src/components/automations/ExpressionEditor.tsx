// TES-281: a GROQ expression field for step values and trigger filters. It reuses the query playground's CodeEditor and
// adds completion: typing "$" (or Ctrl+Space) lists $trigger fields, earlier steps' outputs, $vars and $item; arrows move,
// Enter or Tab accepts, Escape closes. The braces button offers the same list plus GROQ functions for pointer users.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Braces } from 'lucide-react'
import { CodeEditor } from '@/components/app/CodeEditor'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { GROQ_FUNCTIONS } from '@/lib/groq-functions'
import { cn } from '@/lib/utils'
import type { Completion } from './graph'

const TOKEN = /\$[\w.[\]"]*$/
const KIND_LABEL: Record<Completion['kind'], string> = { scope: 'Trigger and run', step: 'Earlier steps', var: 'Variables', item: 'Loop' }

export function ExpressionEditor({ value, onChange, completions, label, id, invalid, describedBy, minHeight = 64, placeholder, className }: {
  value: string; onChange: (v: string) => void; completions: Completion[]; label: string; id?: string; invalid?: boolean; describedBy?: string
  minHeight?: number; placeholder?: string; className?: string
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [token, setToken] = useState('')
  const [active, setActive] = useState(0)
  const textarea = () => wrap.current?.querySelector('textarea') ?? null
  const matches = useMemo(() => {
    if (!open) return []
    const t = token.toLowerCase()
    return completions.filter((c) => c.label.toLowerCase().startsWith(t) && c.label.toLowerCase() !== t).slice(0, 40)
  }, [open, token, completions])

  useEffect(() => { setActive(0) }, [token])
  useEffect(() => {
    const ta = textarea()
    if (!ta) return
    ta.setAttribute('role', 'combobox')
    ta.setAttribute('aria-autocomplete', 'list')
    ta.setAttribute('aria-expanded', String(open && matches.length > 0))
    ta.setAttribute('aria-controls', listId)
    if (open && matches[active]) ta.setAttribute('aria-activedescendant', `${listId}-${active}`)
    else ta.removeAttribute('aria-activedescendant')
  })

  const tokenAt = (text: string, caret: number) => TOKEN.exec(text.slice(0, caret))?.[0] ?? null
  const change = (v: string) => {
    onChange(v)
    requestAnimationFrame(() => {
      const ta = textarea()
      if (!ta) return
      const t = tokenAt(v, ta.selectionStart)
      setOpen(t !== null); setToken(t ?? '')
    })
  }
  /** Replaces the token before the caret (or inserts at the caret) and puts the caret after it. */
  const insert = (text: string, replaceToken = true) => {
    const ta = textarea()
    const caret = ta?.selectionStart ?? value.length
    const end = ta?.selectionEnd ?? caret
    const t = replaceToken ? tokenAt(value, caret) ?? '' : ''
    const next = value.slice(0, caret - t.length) + text + value.slice(end)
    onChange(next)
    setOpen(false)
    // Place the caret after the inserted text, unless the person already typed on: a late frame (a busy main thread)
    // must not move the caret back into the middle of what they typed.
    requestAnimationFrame(() => { const el = textarea(); if (el && el.value === next) { el.focus(); const at = caret - t.length + text.length; el.setSelectionRange(at, at) } })
  }
  const onKeyDownCapture = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === ' ' && e.ctrlKey) {
      e.preventDefault()
      const ta = textarea()
      setToken(tokenAt(value, ta?.selectionStart ?? value.length) ?? '$'); setOpen(true)
      return
    }
    if (!open || !matches.length) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length) }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); insert(matches[active].insert) }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false) }
  }

  return (
    <div ref={wrap} className={cn('relative min-w-0', className)} onKeyDownCapture={onKeyDownCapture} onBlur={(e) => { if (!wrap.current?.contains(e.relatedTarget as Node)) setOpen(false) }}>
      <CodeEditor value={value} onChange={change} label={label} id={id} invalid={invalid} describedBy={describedBy} minHeight={minHeight} placeholder={placeholder} className="pr-9" />
      <InsertPicker completions={completions} onPick={(s) => insert(s, false)} />
      {open && matches.length > 0 && (
        <ul id={listId} role="listbox" aria-label="Completions" data-testid="expr-completions"
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
          {matches.map((c, i) => (
            <li key={c.label} id={`${listId}-${i}`} role="option" aria-selected={i === active}
              onMouseDown={(e) => { e.preventDefault(); insert(c.insert) }} onMouseEnter={() => setActive(i)}
              className={cn('flex cursor-default items-baseline gap-2 rounded-sm px-2 py-1 text-xs', i === active && 'bg-accent text-accent-foreground')}>
              <span className="shrink-0 font-mono">{c.label}</span>
              {c.detail && <span className="min-w-0 truncate text-muted-foreground">{c.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function InsertPicker({ completions, onPick }: { completions: Completion[]; onPick: (s: string) => void }) {
  const [open, setOpen] = useState(false)
  const kinds = [...new Set(completions.map((c) => c.kind))]
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" className="absolute top-1 right-1 size-7 text-muted-foreground" aria-label="Insert a variable or function" title="Insert a variable or function"><Braces /></Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(26rem,calc(100vw-2rem))] p-0">
        <Command>
          <CommandInput placeholder="Search variables and functions…" />
          <CommandList className="max-h-72">
            <CommandEmpty>Nothing matches.</CommandEmpty>
            {kinds.map((k) => (
              <CommandGroup key={k} heading={KIND_LABEL[k]}>
                {completions.filter((c) => c.kind === k).map((c) => (
                  <CommandItem key={c.label} value={c.label} onSelect={() => { setOpen(false); onPick(c.insert) }} className="flex-col items-start gap-0">
                    <span className="font-mono text-xs">{c.label}</span>
                    {c.detail && <span className="text-xs text-muted-foreground">{c.detail}</span>}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
            <CommandGroup heading="GROQ functions">
              {GROQ_FUNCTIONS.filter((f) => !f.note).map((f) => (
                <CommandItem key={f.snippet} value={`fn ${f.snippet}`} onSelect={() => { setOpen(false); onPick(f.snippet) }} className="flex-col items-start gap-0">
                  <span className="font-mono text-xs">{f.snippet}</span>
                  <span className="text-xs text-muted-foreground">{f.description}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
