// TES-944: what Separe brings to the Instructions screens: "Write like a person" (the built-in instruction, on by
// default, with this level's switch and its whole text) and the gallery of ready-made instructions, which fill the
// editor with an ordinary instruction (server: src/ai/writing-style.ts, src/ai/instructions/templates.ts).
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Accessibility, BookText, ChevronRight, Languages, Loader2, Megaphone, Newspaper, PenLine, Scale, Search, ShoppingBag, Text, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { toastError } from '@/lib/toast'
import { instructionKeys, instructionsApi, type BuiltInInstruction, type InstructionDraft, type InstructionScope } from '@/lib/instructions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Switch } from '@/components/ui/switch'
import { TemplateFact, TemplateGallery } from '@/components/app/TemplateGallery'
import { LEVEL_NAME, OFF_BY, offAbove } from '@/components/ai/personas/parts'
import { cn } from '@/lib/utils'
import type { PickOption } from './parts'

export function BuiltInCard({ scope, i, canWrite }: { scope: InstructionScope; i: BuiltInInstruction; canWrite: boolean }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const above = offAbove(i, scope)
  const toggle = async (on: boolean) => {
    setBusy(true)
    try {
      await instructionsApi(scope).setBuiltIn({ [i.slug]: on ? null : false })
      await qc.invalidateQueries({ queryKey: instructionKeys.all })
      void qc.invalidateQueries({ queryKey: ['ai-prompt-preview'] })
      toast.success(on ? `“${i.title}” is on` : `“${i.title}” is off for ${LEVEL_NAME[scope.kind]}`)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <section className="rounded-xl border bg-card shadow-xs dark:border-input dark:bg-secondary/40" aria-labelledby="built-in-title" data-testid="built-in-instruction" data-enabled={i.enabled}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-start gap-3 px-4 py-3">
          <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand', !i.enabled && 'bg-muted text-muted-foreground')} aria-hidden><PenLine className="size-4" /></span>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 id="built-in-title" className="text-sm font-medium">{i.title}</h3>
              <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">Built in</Badge>
              {!i.enabled && <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal" data-testid="built-in-off">{OFF_BY[i.switchSource]}</Badge>}
            </div>
            <p className="max-w-2xl text-xs text-muted-foreground">Everything AI writes for a site is plain and factual, in any language. Your own instructions and personas come before it. About {i.tokensEst.toLocaleString('en')} tokens with every call.</p>
            <CollapsibleTrigger className="flex items-center gap-1 rounded-sm text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="built-in-read">
              <ChevronRight className={cn('size-3.5 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />{open ? 'Hide the text' : 'Read the text'}
            </CollapsibleTrigger>
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-1">
            {busy && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Saving" />}
            <Switch checked={i.enabled} disabled={!canWrite || busy || above} onCheckedChange={(on) => void toggle(on)} aria-label={i.title} title={above ? `${OFF_BY[i.switchSource]}: switch it on there` : undefined} data-testid="built-in-switch" />
          </div>
        </div>
        <CollapsibleContent><pre className="border-t bg-muted/30 px-4 py-3 font-sans text-xs leading-relaxed break-words whitespace-pre-wrap" data-testid="built-in-text">{i.body}</pre></CollapsibleContent>
      </Collapsible>
    </section>
  )
}

const ICON: Record<string, LucideIcon> = { megaphone: Megaphone, text: Text, search: Search, 'shopping-bag': ShoppingBag, newspaper: Newspaper, languages: Languages, accessibility: Accessibility, scale: Scale }

export function InstructionGallery({ scope, open, onClose, onPick, types }: { scope: InstructionScope; open: boolean; onClose: () => void; onPick: (d: Partial<InstructionDraft>) => void; types?: PickOption[] }) {
  const q = useQuery({ queryKey: instructionKeys.templates(scope), queryFn: () => instructionsApi(scope).templates(), enabled: open, retry: false, staleTime: 60_000 })
  return (
    <TemplateGallery open={open} onOpenChange={(o) => { if (!o) onClose() }} testId="instruction-gallery" title="Ready-made instructions" query={q}
      description="Pick one to start from. You can change every word before you add it, and later."
      groups={q.data && [{ cards: q.data.map((t) => {
        const Icon = ICON[t.icon] ?? BookText
        const on = t.appliesTo.types ?? []
        return {
          id: t.id, title: t.title, description: t.description, icon: <Icon />, testId: 'instruction-template',
          facts: on.length ? <TemplateFact>Only for {on.map((x) => types?.find((o) => o.value === x)?.label ?? x).join(', ')}</TemplateFact> : undefined,
          actions: <Button size="sm" variant="outline" onClick={() => onPick({ title: t.title, body: t.body, activation: t.activation, types: on })} aria-label={`Use ${t.title}`} data-testid="instruction-template-use">Use</Button>,
        }
      }) }]} />
  )
}
