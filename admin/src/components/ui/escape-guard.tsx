// TES-855: Escape closes the layer on top, never the one below it.
// Radix (dismissable-layer 1.2.x) hands the Escape listener to a new layer only after the layers have re-rendered, so an
// Escape pressed right after a nested dialog, sheet or menu opens reaches the layer below: it closes, and the new layer
// goes with it (the welcome closed and was saved as skipped when Esc closed Connect your agent at once).
// Dialog and Sheet guard against it: their content sees an Escape that belongs to a layer above (the key comes from an
// element in a portal opened after this content), their root ignores the close it would cause, and the key is sent
// again to that element once the layers have settled, where the layer above handles it.
//
// TES-939: closing gives the focus back to what opened the layer. Radix does it only for its own Trigger; most of our
// dialogs are opened by state, so the root remembers the focused element when it opens. A menu item is gone by then:
// its menu's button gets the focus.
//
// TES-989: a closing layer keeps its place until its exit animation ends, and on a busy machine two of them end in one
// frame: the menu that opened a dialog, and a picker inside that dialog. The menu then finds nothing focused. It must not
// put the focus on its button below the dialog, and focus found there is lost, not placed (beneathModal).
import * as React from 'react'

type Guard = { veto: React.RefObject<boolean>; openers: HTMLElement[] }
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

/** What had the focus when a layer opened, and for a menu item the buttons of its menus. */
function currentOpeners(): HTMLElement[] {
  const out: HTMLElement[] = []
  let el = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
  while (el && !out.includes(el)) {
    out.push(el)
    const button: string | null | undefined = el.closest('[role="menu"]')?.getAttribute('aria-labelledby')
    el = button ? document.getElementById(button) : null
  }
  return out
}

/** Is this element under an open modal layer? Radix hides everything outside the modal on top from assistive technology. */
export const beneathModal = (el: Element) => !!el.closest('[aria-hidden="true"]')

type RootProps = { open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void; children?: React.ReactNode }

/**
 * Wraps a Radix Dialog root (Dialog, Sheet, AlertDialog): the root is always controlled here, so a close that the content vetoes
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
  const isOpen = (controlled ? open : inner) === true
  // Read while rendering the change, before the content (or an autoFocus in it) takes the focus.
  const [was, setWas] = React.useState(isOpen)
  const [openers, setOpeners] = React.useState<HTMLElement[]>(() => (isOpen ? currentOpeners() : []))
  if (was !== isOpen) {
    setWas(isOpen)
    if (isOpen) setOpeners(currentOpeners())
  }
  const guard = React.useMemo<Guard>(() => ({ veto, openers }), [openers])
  return (
    <GuardContext.Provider value={guard}>
      <Root {...props} open={isOpen} defaultOpen={undefined} onOpenChange={change} />
    </GuardContext.Provider>
  )
}

/**
 * For the content of a guarded root: its ref, an onEscapeKeyDown that leaves another layer's Escape alone, and an
 * onCloseAutoFocus that returns the focus to the opener (unless the caller, or another layer, has placed it).
 */
export function useEscapeGuard<E extends HTMLElement>(ref: React.Ref<E> | undefined, onEscapeKeyDown?: (e: KeyboardEvent) => void, onCloseAutoFocus?: (e: Event) => void) {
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
  const returnFocus = (e: Event) => {
    onCloseAutoFocus?.(e)
    if (e.defaultPrevented) return
    const at = document.activeElement
    if (at && at !== document.body && !own.current?.contains(at) && !beneathModal(at)) { e.preventDefault(); return }
    const opener = guard?.openers.find((el) => el.isConnected && !beneathModal(el))
    if (opener) { e.preventDefault(); opener.focus({ preventScroll: true }) }
  }
  return { ref: setRef, onEscapeKeyDown: handle, onCloseAutoFocus: returnFocus }
}
