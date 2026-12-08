// TES-722: the side-panel inputs of Notion's basic blocks (src/schema/fields/types/notion-blocks.ts): a callout's tone
// and text, a divider's style, a toggle's title and body (rich text of its own, the members the toggle holds) and the
// table of contents, which has nothing to set. Callouts and toggle titles are also edited in place in the text
// (pt/NotionBlockPreviews.tsx); the panel is the keyboard path and the place for a toggle's body.
import { useId } from 'react'
import { ListTree } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import type { MemberDef } from '@/lib/types'
import type { WidgetProps } from './context'
import { PortableTextInput } from './PortableTextInput'
import { CALLOUT_TONES, DIVIDER_STYLES, calloutTone } from './pt/notion'

type Obj = Record<string, any>
const patch = (value: Obj | undefined, onChange: (v: Obj | undefined) => void, p: Obj) => {
  const next: Obj = { ...(value ?? {}), ...p }
  for (const [k, v] of Object.entries(p)) if (v === undefined || v === '') delete next[k]
  onChange(next)
}

export function CalloutInput({ value, onChange, readOnly }: WidgetProps<Obj>) {
  const id = useId()
  const tone = calloutTone(value?.tone)
  return (
    <div className="space-y-4" data-testid="callout-input">
      <div className="space-y-1.5">
        <Label id={`${id}-tone`}>Tone</Label>
        <ToggleGroup type="single" variant="outline" size="sm" value={tone.value} disabled={readOnly} aria-labelledby={`${id}-tone`}
          onValueChange={(v) => v && patch(value, onChange, { tone: v === 'info' ? undefined : v })} className="flex-wrap">
          {CALLOUT_TONES.map((t) => <ToggleGroupItem key={t.value} value={t.value} aria-label={t.title} className="gap-1.5 px-2.5"><t.icon className={cn('size-4', t.icon_)} />{t.title}</ToggleGroupItem>)}
        </ToggleGroup>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-text`}>Text</Label>
        <Textarea id={`${id}-text`} rows={4} value={typeof value?.text === 'string' ? value.text : ''} readOnly={readOnly} placeholder="What should stand out"
          onChange={(e) => patch(value, onChange, { text: e.target.value })} />
        <p className="text-xs text-muted-foreground">Plain text; line breaks are kept.</p>
      </div>
    </div>
  )
}

export function DividerInput({ value, onChange, readOnly }: WidgetProps<Obj>) {
  const id = useId()
  const style = typeof value?.style === 'string' ? value.style : 'line'
  return (
    <div className="space-y-1.5" data-testid="divider-input">
      <Label id={id}>Style</Label>
      <ToggleGroup type="single" variant="outline" size="sm" value={style} disabled={readOnly} aria-labelledby={id}
        onValueChange={(v) => v && patch(value, onChange, { style: v === 'line' ? undefined : v })}>
        {DIVIDER_STYLES.map((s) => <ToggleGroupItem key={s.value} value={s.value} className="px-3">{s.title}</ToggleGroupItem>)}
      </ToggleGroup>
    </div>
  )
}

/** A toggle: its title, and its body in a rich-text editor of its own (the members the server gave the toggle). */
export function ToggleInput({ field, value, onChange, path, readOnly }: WidgetProps<Obj>) {
  const id = useId()
  const of: MemberDef[] = Array.isArray(field?.of) && field.of.some((m: MemberDef) => m?.type === 'block') ? field.of : [{ type: 'block' }]
  return (
    <div className="space-y-4" data-testid="toggle-input">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-title`}>Title</Label>
        <Input id={`${id}-title`} value={typeof value?.title === 'string' ? value.title : ''} readOnly={readOnly} placeholder="Toggle"
          onChange={(e) => patch(value, onChange, { title: e.target.value })} />
      </div>
      <div className="space-y-1.5">
        <Label>Content</Label>
        <PortableTextInput field={{ name: 'body', type: 'array', title: 'Toggle content', of }} value={value?.body} path={`${path}.body`} id={`${id}-body`} readOnly={readOnly}
          onChange={(body) => patch(value, onChange, { body: Array.isArray(body) && body.length ? body : undefined })} />
        <p className="text-xs text-muted-foreground">Shown when a reader opens the toggle.</p>
      </div>
    </div>
  )
}

export function TableOfContentsInput() {
  return (
    <div className="flex gap-3 rounded-lg border bg-muted/30 p-3 text-sm" data-testid="toc-input">
      <ListTree className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <p>The table of contents lists the headings of this text and links to them. It has nothing to set: add headings and they show in it.</p>
    </div>
  )
}
