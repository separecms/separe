// TES-855: Escape closes the layer on top, never the one below it.
// Radix (dismissable-layer 1.2.x) hands the Escape listener to a new layer only after the layers have re-rendered, so an
// Escape pressed right after a nested dialog, sheet or menu opens reaches the layer below: it closes, and the new layer
// goes with it (the welcome closed and was saved as skipped when Esc closed Connect your agent at once).
// Dialog and Sheet guard against it: their content sees an Escape that belongs to a layer above (the key comes from an
// element in a portal opened after this content), their root ignores the close it would cause, and the key is sent
// again to that element once the layers have settled, where the layer above handles it.
import * as React from 'react'

type Guard = { veto: React.RefObject<boolean> }
const GuardContext = React.createContext<Guard | null>(null)
/** How many times an Escape was sent again (a fresh event each time); a few frames are enough for the layers. */
const resent = new WeakMap<Event, number>()
const MAX_RESENDS = 10

/** Send the Escape again to the element it came from, next frame, while that element is still open. */
function resend(e: KeyboardEvent, target: Element) {
  const n = (resent.get(e) ?? 0) + 1
  if (n > MAX_RESENDS) return
  requestAnimationFrame(() => {
    if (!target.isConnected) return
    const again = new KeyboardEvent('keydown', { key: e.key, code: e.code, bubbles: true, cancelable: true, composed: true })
    resent.set(again, n)
    target.dispatchEvent(again)
  })
}

/** The key came from a portal opened after this content (a nested dialog, sheet, menu or popover), not from inside it. */
function fromLayerAbove(content: HTMLElement, target: EventTarget | null): boolean {
  if (!(target instanceof Element) || content.contains(target)) return false
  if (!(content.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING)) return false
  return !!target.closest('[data-slot$="-content"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')
}

type RootProps = { open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void; children?: React.ReactNode }

/**
 * Wraps a Radix Dialog root (Dialog, Sheet): the root is always controlled here, so a close that the content vetoes
 * keeps it open whether the caller controls `open` or not.
 */
export function EscapeGuardRoot<P extends RootProps>({ Root, props }: { Root: React.ComponentType<P>; props: P }) {
  const { open, defaultOpen, onOpenChange } = props
  const controlled = open !== undefined
  const [inner, setInner] = React.useState(defaultOpen ?? false)
  const veto = React.useRef(false)
  const change = React.useCallback((next: boolean) => {
    if (!next && veto.current) { veto.current = false; return }
    if (!controlled) setInner(next)
    onOpenChange?.(next)
  }, [controlled, onOpenChange])
  const guard = React.useMemo<Guard>(() => ({ veto }), [])
  return (
    <GuardContext.Provider value={guard}>
      <Root {...props} open={controlled ? open : inner} defaultOpen={undefined} onOpenChange={change} />
    </GuardContext.Provider>
  )
}

/** For the content of a guarded root: its ref and an onEscapeKeyDown that leaves another layer's Escape alone. */
export function useEscapeGuard<E extends HTMLElement>(ref: React.Ref<E> | undefined, onEscapeKeyDown?: (e: KeyboardEvent) => void) {
  const guard = React.useContext(GuardContext)
  const own = React.useRef<E | null>(null)
  const setRef = React.useCallback((node: E | null) => {
    own.current = node
    if (typeof ref === 'function') return ref(node)
    if (ref) (ref as React.RefObject<E | null>).current = node
  }, [ref])
  const handle = (e: KeyboardEvent) => {
    const content = own.current
    if (guard && content && fromLayerAbove(content, e.target)) {
      // Radix calls our root's onOpenChange(false) right after this: the root ignores that close.
      guard.veto.current = true
      queueMicrotask(() => { guard.veto.current = false })
      resend(e, e.target as Element)
      return
    }
    onEscapeKeyDown?.(e)
  }
  return { ref: setRef, onEscapeKeyDown: handle }
}
