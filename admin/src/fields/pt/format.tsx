// 0.28 W1: formatting pieces shared by the Portable Text toolbar (form and writing mode), the floating selection
// toolbar, the slash menu and the typing plugins (Markdown shortcuts, safe typography). The link control is in links.tsx.
import type { ReactNode } from 'react'
import { useEditor, useEditorSelector } from '@portabletext/editor'
import * as selectors from '@portabletext/editor/selectors'
import { MarkdownShortcutsPlugin } from '@portabletext/plugin-markdown-shortcuts'
import { TypographyPlugin, createDecoratorGuard } from '@portabletext/plugin-typography'
import { Bold, Code, Italic, Strikethrough, Underline } from 'lucide-react'
import { Toggle } from '@/components/ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export const STYLE_LABEL: Record<string, string> = { normal: 'Normal text', h1: 'Heading 1', h2: 'Heading 2', h3: 'Heading 3', h4: 'Heading 4', h5: 'Heading 5', h6: 'Heading 6', blockquote: 'Quote' }
export const DECORATORS = [
  { name: 'strong', icon: Bold, label: 'Bold', key: 'B' },
  { name: 'em', icon: Italic, label: 'Italic', key: 'I' },
  { name: 'underline', icon: Underline, label: 'Underline', key: 'U' },
  { name: 'strike-through', icon: Strikethrough, label: 'Strikethrough' },
  { name: 'code', icon: Code, label: 'Inline code' },
] as const

export function ToolbarButton({ label, active, onClick, children, className }: { label: string; active?: boolean; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <Tooltip><TooltipTrigger asChild>
      <Toggle size="sm" pressed={!!active} aria-label={label} onMouseDown={(e) => e.preventDefault()} onPressedChange={() => onClick()} className={cn('size-8 p-0', className)}>{children}</Toggle>
    </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>
  )
}

/** Bold, italic, underline, strikethrough and inline code toggles for the current selection. */
export function DecoratorButtons({ only, className }: { only?: string[]; className?: string }) {
  const editor = useEditor()
  const strong = useEditorSelector(editor, selectors.isActiveDecorator('strong'))
  const em = useEditorSelector(editor, selectors.isActiveDecorator('em'))
  const underline = useEditorSelector(editor, selectors.isActiveDecorator('underline'))
  const strike = useEditorSelector(editor, selectors.isActiveDecorator('strike-through'))
  const code = useEditorSelector(editor, selectors.isActiveDecorator('code'))
  const active: Record<string, boolean> = { strong, em, underline, 'strike-through': strike, code }
  return <>{DECORATORS.filter((d) => !only || only.includes(d.name)).map((d) => (
    <ToolbarButton key={d.name} className={className} label={d.label + ('key' in d ? ` (⌘${d.key})` : '')} active={active[d.name]}
      onClick={() => { editor.send({ type: 'decorator.toggle', decorator: d.name }); editor.send({ type: 'focus' }) }}><d.icon className="size-4" /></ToolbarButton>
  ))}</>
}

/** Typing helpers for both editors: Markdown shortcuts for what the field allows, and language-neutral typography. */
export function TypingPlugins() {
  return (
    <>
      <MarkdownShortcutsPlugin
        boldDecorator={({ context }) => context.schema.decorators.find((d) => d.name === 'strong')?.name}
        italicDecorator={({ context }) => context.schema.decorators.find((d) => d.name === 'em')?.name}
        codeDecorator={({ context }) => context.schema.decorators.find((d) => d.name === 'code')?.name}
        strikeThroughDecorator={({ context }) => context.schema.decorators.find((d) => d.name === 'strike-through')?.name}
        defaultStyle={({ context }) => context.schema.styles.find((s) => s.name === 'normal')?.name}
        headingStyle={({ context, props }) => context.schema.styles.find((s) => s.name === `h${props.level}`)?.name}
        blockquoteStyle={({ context }) => context.schema.styles.find((s) => s.name === 'blockquote')?.name}
        orderedList={({ context }) => context.schema.lists.find((l) => l.name === 'number')?.name}
        unorderedList={({ context }) => context.schema.lists.find((l) => l.name === 'bullet')?.name}
        // TES-722: "---" on a line of its own is a divider where the text has one.
        horizontalRuleObject={({ context }) => (context.schema.blockObjects.some((b) => b.name === 'divider') ? { _type: 'divider' } : undefined)}
        linkObject={({ context, props }) => {
          const link = context.schema.annotations.find((a) => a.name === 'link')
          return link ? { _type: link.name, href: props.href } : undefined
        }}
      />
      {/* Smart quotes stay off: the right quotes depend on the language („…“, «…», “…”). */}
      <TypographyPlugin preset="none" enable={['emDash', 'ellipsis', 'leftArrow', 'rightArrow']} guard={noTypographyInCode} />
    </>
  )
}
const noTypographyInCode = createDecoratorGuard({ decorators: ({ context }) => context.schema.decorators.flatMap((d) => (d.name === 'code' ? [] : [d.name])) })

/** Plain text of a Portable Text text block. */
export const blockText = (b: any): string => (Array.isArray(b?.children) ? b.children.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('') : '')

/** Words, characters and reading time (about 220 words a minute) of the text blocks. */
export function textStats(blocks: unknown): { words: number; characters: number; minutes: number } {
  let words = 0
  let characters = 0
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if ((b as any)?._type !== 'block') continue
    const t = blockText(b)
    characters += t.length
    words += t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
  }
  return { words, characters, minutes: words ? Math.max(1, Math.round(words / 220)) : 0 }
}
