// TES-357: bodies on the request detail page: pretty JSON as a collapsible tree (the Studio's JsonTree) or the raw text, with copy.
import { useState, type ReactNode } from 'react'
import { CopyButton } from '@/components/app/common'
import { JsonTree } from '@/components/app/JsonTree'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import { pretty } from './request-utils'

/** A body or JSON value: tree view for JSON (collapsible), raw text otherwise; Copy copies the pretty text. */
export function JsonView({ text, label, meta, className, maxHeight = 'max-h-[28rem]' }: { text: string; label: ReactNode; meta?: ReactNode; className?: string; maxHeight?: string }) {
  const p = pretty(text)
  const [mode, setMode] = useState<'tree' | 'raw'>(p.isJson && text.length < 400_000 ? 'tree' : 'raw')
  return (
    <div className={cn('min-w-0 overflow-hidden rounded-lg border bg-muted/30', className)}>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 border-b bg-muted/40 py-1 pr-1 pl-3">
        <div className="flex min-w-0 items-center gap-2 text-xs"><span className="font-medium text-muted-foreground">{label}</span>{meta && <span className="truncate text-muted-foreground">{meta}</span>}</div>
        <div className="flex items-center gap-1">
          {p.isJson && (
            <ToggleGroup type="single" size="sm" value={mode} onValueChange={(v) => v && setMode(v as 'tree' | 'raw')} aria-label="Body view">
              <ToggleGroupItem value="tree" className="h-6 px-2 text-xs">Tree</ToggleGroupItem>
              <ToggleGroupItem value="raw" className="h-6 px-2 text-xs">Raw</ToggleGroupItem>
            </ToggleGroup>
          )}
          <CopyButton text={p.text} size="xs" variant="ghost" label="Copy" />
        </div>
      </div>
      <div className={cn('overflow-auto p-3 font-mono text-xs leading-relaxed', maxHeight)}>
        {mode === 'tree' && p.isJson ? <JsonTree value={p.json} label={typeof label === 'string' ? label : 'Body'} redacted="[redacted]" /> : <pre className="break-all whitespace-pre-wrap">{p.text}</pre>}
      </div>
    </div>
  )
}
