// TES-722: to-do lists, Notion's checkboxes. A to-do item is a text block with `listItem: "todo"` and `checked: true`
// once done. Typing "[]" or "[x]" and a space starts one; a click on the box, or ⌘↵ (Ctrl+Enter) in the item, ticks
// it; Enter starts the next item unticked; Enter on an empty item ends the list (the editor's own list behaviour).
import { useMemo } from 'react'
import { useEditor } from '@portabletext/editor'
import { defineBehavior, raise, forward, type Behavior } from '@portabletext/editor/behaviors'
import { BehaviorPlugin } from '@portabletext/editor/plugins'
import * as selectors from '@portabletext/editor/selectors'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { blockText } from './format'

type Obj = Record<string, any>
interface EditorLike { send: (e: never) => void; getSnapshot: () => { context: { value: unknown; selection: unknown } } }

const setChecked = (editor: Pick<EditorLike, 'send'>, key: string, checked: boolean) => editor.send((checked
  ? { type: 'block.set', at: [{ _key: key }], props: { checked: true } }
  : { type: 'block.unset', at: [{ _key: key }], props: ['checked'] }) as never)

/** Tick or untick the to-do item with the caret; false when the caret is not in one. */
export function toggleFocusedTodo(editor: EditorLike | null): boolean {
  if (!editor) return false
  const snapshot = editor.getSnapshot() as never
  const block = selectors.getFocusTextBlock(snapshot)?.node as Obj | undefined
  if (!block || block.listItem !== 'todo') return false
  setChecked(editor, block._key, block.checked !== true)
  return true
}

/** The check box of a to-do item, in place of a list marker. */
export function TodoCheck({ checked, blockKey, readOnly, writing }: { checked: boolean; blockKey: string; readOnly?: boolean; writing?: boolean }) {
  const editor = useEditor()
  return (
    <span contentEditable={false} className={cn('absolute top-0 left-0 flex h-[1lh] select-none items-center justify-center', writing ? 'w-5' : 'w-4')}>
      <button type="button" role="checkbox" aria-checked={checked} aria-label={checked ? 'Done: mark as not done' : 'Mark as done'} disabled={readOnly} data-testid="pt-todo-check"
        // The caret stays where it was: a click on the box is not a click in the text.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => { if (!readOnly) setChecked(editor, blockKey, !checked) }}
        className={cn('flex size-4 items-center justify-center rounded-[4px] border transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-default',
          checked ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/50 bg-background hover:border-foreground/70')}>
        {checked && <Check className="size-3" strokeWidth={3} />}
      </button>
    </span>
  )
}

const MARKER = /^\[( |x|X)?\]$/

/** "[]" or "[x]" and a space start a to-do item; Enter after a ticked item starts an unticked one. */
export function TodoBehaviors() {
  const behaviors = useMemo<Behavior[]>(() => [
    defineBehavior({
      on: 'insert.text',
      guard: ({ snapshot, event }) => {
        if (event.text !== ' ' || !selectors.isSelectionCollapsed(snapshot)) return false
        if (!snapshot.context.schema.lists.some((l) => l.name === 'todo')) return false
        const block = selectors.getFocusTextBlock(snapshot)
        const span = selectors.getFocusSpan(snapshot)
        const node = block?.node as Obj | undefined
        if (!block || !span || !node || node.listItem === 'todo') return false
        if ((node.children as Obj[])?.[0]?._key !== span.node._key) return false
        const offset = (snapshot.context.selection as Obj | null)?.focus?.offset ?? 0
        const before = String(span.node.text ?? '').slice(0, offset)
        if (!MARKER.test(before)) return false
        return { key: node._key as string, spanKey: span.node._key as string, offset, level: (node.level as number | undefined) ?? 1, checked: /x/i.test(before) }
      },
      actions: [(_, { key, spanKey, offset, level, checked }) => [
        raise({ type: 'block.set', at: [{ _key: key }], props: { listItem: 'todo', level, ...(checked ? { checked: true } : {}) } } as never),
        ...(checked ? [] : [raise({ type: 'block.unset', at: [{ _key: key }], props: ['checked'] } as never)]),
        raise({ type: 'delete', at: { anchor: { path: [{ _key: key }, 'children', { _key: spanKey }], offset: 0 }, focus: { path: [{ _key: key }, 'children', { _key: spanKey }], offset } } } as never),
      ]],
    }),
    defineBehavior({
      on: 'insert.break',
      guard: ({ snapshot }) => {
        const node = selectors.getFocusTextBlock(snapshot)?.node as Obj | undefined
        // An empty item is left to the editor, which ends the list.
        return node?.listItem === 'todo' && node.checked === true && blockText(node) !== '' ? { key: node._key as string } : false
      },
      actions: [
        ({ event }) => [forward(event)],
        ({ snapshot }, { key }) => {
          // The new block copied the tick. Enter in the middle or at the end: the new item below is not done. Enter at the
          // start moved the text (and the tick) down: the empty item above is the new one.
          const focus = selectors.getFocusTextBlock(snapshot)?.node as Obj | undefined
          const original = (snapshot.context.value as Obj[]).find((b) => b?._key === key)
          if (!focus || focus._key === key) return []
          const target = original && blockText(original) === '' && blockText(focus) !== '' ? key : focus._key as string
          return [raise({ type: 'block.unset', at: [{ _key: target }], props: ['checked'] } as never)]
        },
      ],
    }),
  ], [])
  return <BehaviorPlugin behaviors={behaviors} />
}
