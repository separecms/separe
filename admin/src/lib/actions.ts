// TES-785: the one registry of the actions a screen offers on what is open or selected: the document in the editor and
// the rows selected in a list. Each action is declared here once (its label, icon, shortcut and the MCP tool an agent
// uses for the same thing); a screen builds the actions it can run now (`ScreenAction`: the registry id, run, and why it
// is disabled) and both its own menus and the ⌘K palette read that one list:
//   the editor's document menu and the list's selection bar render it (components/app/ActionItems.tsx);
//   `useScreenActions` publishes it while the screen is open, and the palette lists those actions first.
// Permissions stay where they were: a screen leaves out what the person may never do and disables what cannot run now
// (with the reason); the palette offers neither. The server checks every write again.
import { useEffect, useRef } from 'react'
import type { LucideIcon } from 'lucide-react'
import { ArrowUpRight, ArrowUpToLine, Bot, CalendarClock, Check, Copy, FileArchive, Globe, Hash, History, Layers2, LayoutTemplate, Link2, Lock, LockKeyhole, LockKeyholeOpen, Maximize2, MessageSquare, PencilLine, Pin, RotateCcw, ScanSearch, Send, Share2, ShieldAlert, Sparkles, Trash2, Undo2, Upload, Waypoints } from 'lucide-react'
import { create } from '@/components/app/store'
import type { ShortcutId } from './shortcuts'

export interface ActionDef {
  label: string
  icon: LucideIcon
  /** More words the palette matches. */
  keywords?: string
  shortcut?: ShortcutId
  destructive?: boolean
  /** The MCP tool that does the same for an agent (none: a view of the Studio only). */
  mcp?: string
}

const defs = <T extends Record<string, ActionDef>>(d: T): { [K in keyof T]: ActionDef } => d

export const ACTIONS = defs({
  // The order is the palette's: the first ones show while nothing is typed.
  // ---------------------------------------------------------------- one document (the editor, a peek)
  'document.open': { label: 'Open', icon: ArrowUpRight, keywords: 'edit editor go', mcp: 'get_document' },
  'document.publish': { label: 'Publish', icon: Upload, shortcut: 'editor.publish', keywords: 'live release go', mcp: 'publish' },
  'document.publishException': { label: 'Publish without a review…', icon: ShieldAlert, keywords: 'exception approval rule' },
  'document.schedule': { label: 'Schedule…', icon: CalendarClock, keywords: 'publish later date time', mcp: 'schedule_document' },
  'document.addToRelease': { label: 'Add to release…', icon: Layers2, keywords: 'release version bundle', mcp: 'add_to_release' },
  'document.copyLink': { label: 'Copy link', icon: Link2, keywords: 'url address share studio' },
  'document.aiAction': { label: 'Run an AI action', icon: Sparkles, keywords: 'ai action prompt generate', mcp: 'run_ai_action' },
  'document.delegate': { label: 'Delegate to an agent…', icon: Bot, keywords: 'ai agent run background task delegate', mcp: 'start_ai_run' },
  'document.unpublish': { label: 'Unpublish', icon: Undo2, keywords: 'take down offline draft', mcp: 'unpublish' },
  'document.discard': { label: 'Discard changes', icon: RotateCcw, keywords: 'revert draft', mcp: 'discard_draft' },
  'document.duplicate': { label: 'Duplicate', icon: Copy, keywords: 'copy clone', mcp: 'run_document_actions' },
  'document.copyId': { label: 'Copy document ID', icon: Hash, keywords: 'identifier _id' },
  'document.history': { label: 'History', icon: History, keywords: 'revisions versions changes', mcp: 'get_history' },
  'document.validation': { label: 'Validation', icon: Check, keywords: 'errors warnings issues', mcp: 'validate_documents' },
  'document.references': { label: 'Referenced by', icon: Link2, keywords: 'links backlinks incoming references', mcp: 'get_backlinks' },
  'document.relations': { label: 'Relation map', icon: Waypoints, keywords: 'graph network relations around neighbours', mcp: 'get_backlinks' }, // TES-911
  'document.sites': { label: 'Website and sites', icon: Globe, keywords: 'sites site website multi-site where shown', mcp: 'edit_document' }, // TES-792
  'document.inspect': { label: 'Inspect', icon: ScanSearch, shortcut: 'editor.inspect', keywords: 'json raw groq how to get api', mcp: 'get_document' },
  'document.comments': { label: 'Comments', icon: MessageSquare, keywords: 'discuss review feedback' },
  'document.saveTemplate': { label: 'Save as template…', icon: LayoutTemplate, keywords: 'template reuse' },
  // TES-556, TES-888: one Share entry point: People (who opens and changes it) and Preview link (a page without an account).
  'document.share': { label: 'Share…', icon: Share2, keywords: 'share restrict access people private invite permissions preview link draft without account', mcp: 'share_document' },
  'document.lock': { label: 'Lock editing…', icon: LockKeyhole, keywords: 'lock freeze read-only protect editing only me who can edit', mcp: 'share_document' }, // TES-852
  'document.unlock': { label: 'Unlock…', icon: LockKeyholeOpen, keywords: 'unlock editing open everyone edit', mcp: 'unshare_document' },
  'document.export': { label: 'Export…', icon: FileArchive, keywords: 'download archive tar json' },
  'document.makePublic': { label: 'Make public…', icon: Globe, keywords: 'visibility public', mcp: 'run_document_actions' },
  'document.makePrivate': { label: 'Make private…', icon: Lock, keywords: 'visibility private hide', mcp: 'run_document_actions' },
  'document.resetVisibility': { label: 'Reset to inherited…', icon: Undo2, keywords: 'visibility inherit parent', mcp: 'run_document_actions' },
  'document.pin': { label: 'Pin to the sidebar', icon: Pin, keywords: 'pin unpin sidebar favourite favorite bookmark keep', mcp: 'upsert_view' }, // TES-779
  'document.delete': { label: 'Delete', icon: Trash2, destructive: true, keywords: 'remove trash', mcp: 'delete_document' },
  // ---------------------------------------------------------------- the open place of Content: a view, a Structure list (TES-779)
  'view.pin': { label: 'Pin this view', icon: Pin, keywords: 'pin unpin sidebar favourite favorite bookmark database view', mcp: 'upsert_view' },
  'place.pin': { label: 'Pin this place', icon: Pin, keywords: 'pin unpin sidebar favourite favorite bookmark structure folder list', mcp: 'upsert_view' },
  'type.pinTop': { label: 'Pin to the top for everyone', icon: ArrowUpToLine, keywords: 'pin unpin content root type order everyone project', mcp: 'update_settings' }, // TES-883
  'place.openWide': { label: 'Open the list full width', icon: Maximize2, keywords: 'expand wide database view table columns full width close editor' }, // TES-803: the list beside the open document, wide
  // ---------------------------------------------------------------- the rows selected in a list (the selection bar)
  'selection.publish': { label: 'Publish', icon: Send, keywords: 'bulk live', mcp: 'run_bulk_action' },
  'selection.unpublish': { label: 'Unpublish', icon: Undo2, keywords: 'bulk take down', mcp: 'run_bulk_action' },
  'selection.addToRelease': { label: 'Add to release…', icon: Layers2, keywords: 'bulk release', mcp: 'run_bulk_action' },
  'selection.setField': { label: 'Set a field…', icon: PencilLine, keywords: 'bulk edit value change', mcp: 'run_bulk_action' },
  'selection.runAiAction': { label: 'Run AI action…', icon: Sparkles, keywords: 'bulk ai action prompt', mcp: 'run_bulk_action' },
  'selection.delegate': { label: 'Delegate to an agent…', icon: Bot, keywords: 'bulk ai agent run background delegate', mcp: 'start_ai_run' }, // TES-772
  'selection.export': { label: 'Export JSON', icon: FileArchive, keywords: 'bulk download archive' },
  'selection.trash': { label: 'Move to Trash…', icon: Trash2, destructive: true, keywords: 'bulk delete remove', mcp: 'run_bulk_action' },
  // ---------------------------------------------------------------- the list on screen (TES-779: the list header's menu)
  'list.copyLink': { label: 'Copy link to this view', icon: Link2, keywords: 'url address share filters search sort view' },
})

export type ActionId = keyof typeof ACTIONS

/** An action a screen can offer now. */
export interface ScreenAction {
  id: ActionId
  run: () => void
  /** Replaces the registry's label ("Reschedule…", "Summarize" for a saved AI action). */
  label?: string
  /** The label in the screen's menu, when it differs from the palette's (the phone menu's "Release" view). */
  menuLabel?: string
  icon?: LucideIcon
  /** The icon's colour in a menu (an error count in red). */
  iconClassName?: string
  /** Why it cannot run now (true: no reason to show). Menus show it disabled; the palette leaves it out. */
  disabled?: boolean | string
  /** Unique among the screen's actions when one id appears more than once (saved AI actions, agents). */
  key?: string
  /** Text at the right of a menu item (a release's title, a count). */
  meta?: string
  /** A menu's own test id. */
  testId?: string
  /** Not in the screen's menus (the palette only: the menu has a button or a section of its own for it). */
  paletteOnly?: boolean
  /** Not in the palette (a menu item that only shows something, e.g. the release a viewer cannot change). */
  menuOnly?: boolean
  /** It opens a panel or a popover: a menu runs it once it has closed, so the panel keeps the focus. */
  afterMenu?: boolean
}

export const actionKey = (a: ScreenAction) => a.key ?? a.id
export const actionLabel = (a: ScreenAction) => a.label ?? ACTIONS[a.id].label
export const actionOffered = (a: ScreenAction) => !a.disabled && !a.menuOnly

/** What a screen offers: the open document, a selection or (TES-779) the list on screen, with its actions. Sources with the same `key` are merged. */
export interface ScreenSource {
  /** TES-779: `place` is the open place of Content (a view of a type, a Structure list): its pin actions. */
  kind: 'document' | 'selection' | 'list' | 'place'
  /** The document's id, or a list's own key: sources of one document (the editor, its AI actions) merge. */
  key: string
  /** The palette's heading: the document's title, "3 selected". */
  title: string
  actions: ScreenAction[]
}

const sources = create<Record<string, ScreenSource>>({})
export const screenSources = sources

const ORDER = new Map(Object.keys(ACTIONS).map((id, i) => [id, i]))
/** The selection first, then the open document, then the list, then the place's pins. */
const KIND_ORDER: Record<ScreenSource['kind'], number> = { selection: 0, document: 1, list: 2, place: 3 }

/**
 * What the palette offers for the screen: the open document and the selections, selection first, sources of one
 * document merged, only the actions that can run now, in the registry's order.
 */
export function currentScreen(all: Record<string, ScreenSource>): ScreenSource[] {
  const merged = new Map<string, ScreenSource>()
  for (const s of Object.values(all)) {
    const k = `${s.kind}:${s.key}`
    const cur = merged.get(k)
    merged.set(k, cur ? { ...cur, title: cur.title || s.title, actions: [...cur.actions, ...s.actions] } : s)
  }
  return [...merged.values()]
    .map((s) => ({ ...s, actions: s.actions.filter(actionOffered).sort((a, b) => (ORDER.get(a.id) ?? 0) - (ORDER.get(b.id) ?? 0)) }))
    .filter((s) => s.actions.length > 0)
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind])
}

/**
 * Publishes a screen's actions while it is mounted (`null`: nothing now). `name` tells several publishers apart (the
 * editor and its AI actions). The actions' callbacks are read when they run, so a new render keeps them current.
 */
export function useScreenActions(name: string, source: ScreenSource | null) {
  const latest = useRef(source)
  latest.current = source
  // Re-publish when what the palette shows changes (ids, labels, disabled); the callbacks go through `latest`.
  const sig = source ? `${source.kind}|${source.key}|${source.title}|${source.actions.map((a) => `${actionKey(a)}:${actionLabel(a)}:${actionOffered(a) ? 1 : 0}`).join(',')}` : ''
  useEffect(() => {
    if (!latest.current) { sources.set((s) => { if (!(name in s)) return s; const n = { ...s }; delete n[name]; return n }); return }
    const cur = latest.current
    const actions = cur.actions.map((a, i) => ({ ...a, run: () => latest.current?.actions[i]?.run() }))
    sources.set((s) => ({ ...s, [name]: { ...cur, actions } }))
  }, [name, sig])
  useEffect(() => () => sources.set((s) => { if (!(name in s)) return s; const n = { ...s }; delete n[name]; return n }), [name])
}
