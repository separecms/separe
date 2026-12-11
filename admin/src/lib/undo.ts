// TES-787: one Undo for every reversible action. A screen that did something it can take back calls `undoable` with
// the inverse: the toast says what happened and offers Undo, and ⌘Z (Ctrl+Z) runs the same inverse while the toast
// shows, outside text fields, the editor's form and dialogs. The stack's rules are in instant-core.ts (tested).
// Not reversible here, on purpose: publishing (it reaches the live site, webhooks and deploy hooks, and unpublishing
// is not its inverse once a version was live), permanent deletes, sending email, and anything that runs an AI model.
import { toast } from 'sonner'
import { errorReason } from './toast'
import { createUndoStack } from './instant-core'
import { singleKeyBlocked, useShortcut } from './hooks'

const stack = createUndoStack()
/** How long the toast, and with it Undo and ⌘Z, stays. */
export const UNDO_MS = 8000

export interface UndoOptions {
  description?: string
  /** The inverse. Throw (or reject) when it cannot run: the toast says what failed and why. */
  undo: () => unknown
  /** The toast after the inverse ran ("Note restored"); false: none (the inverse shows its own). */
  undone?: string | false
  /** A toast of another kind than success (a warning that still offers Undo). */
  tone?: 'success' | 'warning' | 'message'
  duration?: number
}

const toastId = (id: number) => `undo-${id}`
const notes = new Map<number, Pick<UndoOptions, 'undone'> & { label: string }>()

/** "<what happened>" with Undo: the toast's button and ⌘Z run `undo` once. */
export function undoable(message: string, o: UndoOptions): void {
  const duration = o.duration ?? UNDO_MS
  const e = stack.push(message, o.undo, duration)
  notes.set(e.id, { label: message, undone: o.undone })
  const show = o.tone === 'warning' ? toast.warning : o.tone === 'message' ? toast : toast.success
  const forget = () => { stack.drop(e.id); notes.delete(e.id) }
  show(message, {
    id: toastId(e.id), description: o.description, duration,
    action: { label: 'Undo', onClick: () => void runUndo(e.id) },
    onDismiss: forget, onAutoClose: forget,
  })
}

/** Runs the newest reversible action's inverse (or the one with `id`); false when there is none any more. */
export async function runUndo(id?: number): Promise<boolean> {
  const e = stack.take(id)
  if (!e) return false
  const note = notes.get(e.id)
  notes.delete(e.id)
  toast.dismiss(toastId(e.id))
  try {
    await e.run()
    if (note?.undone !== false) toast.success(note?.undone ?? 'Undone', note?.undone ? undefined : { description: e.label })
  } catch (err) {
    toast.error(`Could not undo: ${e.label.replace(/\.$/, '')}`, { description: errorReason(err) })
  }
  return true
}

/** The Undo that ⌘Z runs now, if any (for tests and hints). */
export const latestUndo = () => stack.latest()

/**
 * ⌘Z / Ctrl+Z for the toast's Undo (the registry's `undo`). Text fields, the editor's form and dialogs keep their own
 * ⌘Z; a screen with an undo history of its own (the type builder) handles the key first.
 */
export function UndoShortcut() {
  useShortcut('undo', (e) => {
    if (singleKeyBlocked(e) || !stack.latest()) return
    e.preventDefault()
    void runUndo()
  })
  return null
}
