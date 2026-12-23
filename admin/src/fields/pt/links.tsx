// TES-482: mentions, internal links and block links inside the Portable Text editor.
//  - PTLinksProvider (inside EditorProvider): what the field allows (the block member's `mention` member and
//    `options.links`), and the documents its mentions and internal links point to, read live in one query;
//  - MentionMenu: the "@" and "[[" menu, built like the slash menu (recent documents, search, "Create page");
//  - MentionChip: a mention as a chip with the target's icon and live title, a hover card, and the link to it;
//  - InternalLink: the look of an internal link annotation; PageSearch: the list behind the link control's Page tab;
//  - LinkShortcuts: "[[" on a selection and a pasted Studio document URL link the selected text;
//  - block links: CopyBlockLink (toolbar), useBlockHighlight (`?block=<key>` scrolls to the block and flashes it).
// A mention stores { _type: "mention", _key, _ref, _weak: true, block? } and never a title. TES-482 (N3): a mention of a
// person stores { _type: "mention", _key, user } and never a name; "@" lists the people who may read the document.
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useHref, useLocation, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEditor, useEditorSelector, type InlineObjectRenderProps } from '@portabletext/editor'
import { defineBehavior, effect, raise, type Behavior } from '@portabletext/editor/behaviors'
import { BehaviorPlugin } from '@portabletext/editor/plugins'
import * as selectors from '@portabletext/editor/selectors'
import { defineTypeaheadPicker, useTypeaheadPicker } from '@portabletext/plugin-typeahead-picker'
import { FileQuestion, FileText, Hash, Link2, Loader2, Plus, Unlink, UserX } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { FORMER_MEMBER, mentionKeys, mentionablePeople, personIds, personMatches, usePersonNames, type MentionablePerson, type PersonLabel } from '@/lib/mentions' // TES-482 (N3)
import { searchExprs, searchTerms } from '@/lib/doclist'
import { useDebounced } from '@/lib/hooks'
import { typeIcon } from '@/lib/icons'
import { BLOCK_PARAM, docPath, docUrl, foldVersions, linksKey, parentTitleProjection, parseDocUrl, useLinkDocs, type LinkDoc } from '@/lib/links'
import { titleSelectExpr } from '@/lib/preview'
import { useOptionalProject, useProject, type ProjectCtxValue } from '@/lib/project'
import { recentDocs } from '@/lib/recent'
import { documentTypes, isObj, namedType } from '@/lib/schema'
import type { MemberDef, TypeDef } from '@/lib/types'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { StatusBadge, copy, modKey } from '@/components/app/common'
import { titleFieldOf } from '@/components/tree/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { createDocument } from '@/screens/desk/actions'
import { useForm } from '../context'
import { usePhone } from '../properties/Picker'
import { Avatar } from '../UserInput'
import { ToolbarButton } from './format'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

// ---------------------------------------------------------------- what the field allows

export interface LinkTargets { to: string[]; filter?: string; filterParams?: Record<string, unknown> }
export interface PTLinkConfig {
  /** The block member has a `mention` member that takes documents: "@" and "[[" insert mentions of documents. */
  mention: LinkTargets | null
  /** TES-482 (N3): the mention member takes people (`people: true`): "@" offers them too. */
  people: boolean
  /** `options.links.internal`: links to documents (`to` empty: any document type). */
  internal: LinkTargets | null
  /** URL links (`options.links.external`, on by default). */
  external: boolean
}

const targetNames = (to: unknown): string[] => (Array.isArray(to) ? to : []).map((t) => (isObj(t) ? t.type : undefined)).filter((t): t is string => typeof t === 'string' && !!t)
const targetsOf = (o: Record<string, any> | undefined, to: unknown): LinkTargets =>
  ({ to: targetNames(to), ...(typeof o?.filter === 'string' && o.filter.trim() ? { filter: o.filter } : {}), ...(isObj(o?.filterParams) ? { filterParams: o!.filterParams } : {}) })

/** The link kinds of a Portable Text field's block member, with the defaults resolved (src/schema/fields/types/richtext.ts). */
export function ptLinkConfig(block: MemberDef | undefined): PTLinkConfig {
  const mention = (Array.isArray(block?.of) ? block!.of! : []).find((m) => isObj(m) && m.type === 'mention' && !m.name)
  const links = isObj(block?.options?.links) ? (block!.options!.links as Record<string, any>) : {}
  const i = links.internal
  // TES-482 (N3): a member with `people: true` and no `to` takes people only.
  const people = mention?.people === true
  const documents = !!mention && (!people || (Array.isArray(mention.to) && mention.to.length > 0))
  return {
    mention: documents ? targetsOf(mention!.options, mention!.to) : null,
    people,
    internal: i === true ? { to: [] } : isObj(i) ? targetsOf(i, i.to) : null,
    external: links.external !== false,
  }
}

/** The ids of every document the text mentions or links to. */
export function linkedIds(blocks: unknown): string[] {
  const ids = new Set<string>()
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (!isObj(b) || b._type !== 'block') continue
    for (const c of Array.isArray(b.children) ? b.children : []) if (isObj(c) && c._type === 'mention' && typeof c._ref === 'string' && c._ref) ids.add(c._ref)
    for (const d of Array.isArray(b.markDefs) ? b.markDefs : []) if (isObj(d) && d._type === 'link' && isObj(d.reference) && typeof d.reference._ref === 'string' && d.reference._ref) ids.add(d.reference._ref)
  }
  return [...ids].sort()
}

interface PTLinksValue extends PTLinkConfig {
  docs: Map<string, LinkDoc>
  /** The documents were read: a mention whose target is not among them is deleted or not readable. */
  settled: boolean
  /** Open the page list that links the selected text. */
  openPagePicker: () => void
  /** TES-482 (N3): the names of the people the text mentions, as this reader may see them; `namesSettled` once read. */
  names: Record<string, PersonLabel>
  namesSettled: boolean
}
const NONE: PTLinksValue = { mention: null, people: false, internal: null, external: true, docs: new Map(), settled: false, openPagePicker: () => undefined, names: {}, namesSettled: false }
const Ctx = createContext<PTLinksValue>(NONE)
export const usePTLinks = () => useContext(Ctx)

export function PTLinksProvider({ config, readOnly, children }: { config: PTLinkConfig; readOnly?: boolean; children: ReactNode }) {
  const editor = useEditor()
  const f = useForm()
  const ids = useEditorSelector(editor, (s) => linkedIds(s.context.value).join(','))
  const { docs, settled } = useLinkDocs(useMemo(() => (ids ? ids.split(',') : []), [ids]), f?.locale)
  // TES-482 (N3): one request names every person mention of the text (members and organization administrators).
  const userIds = useEditorSelector(editor, (s) => personIds(s.context.value).join(','))
  const { names, settled: namesSettled } = usePersonNames(useMemo(() => (userIds ? userIds.split(',') : []), [userIds]))
  const [pickerOpen, setPickerOpen] = useState(false)
  const value = useMemo<PTLinksValue>(() => ({ ...config, docs, settled: settled || !ids, openPagePicker: () => setPickerOpen(true), names, namesSettled }), [config, docs, settled, ids, names, namesSettled])
  return (
    <Ctx.Provider value={value}>
      {children}
      {!readOnly && config.internal && <LinkShortcuts targets={config.internal} onPick={() => setPickerOpen(true)} />}
      {!readOnly && config.internal && <LinkPageDialog open={pickerOpen} onOpenChange={setPickerOpen} targets={config.internal} />}
    </Ctx.Provider>
  )
}

/** The value of an internal link annotation. */
export const internalLink = (id: string, block?: string | null) => ({ kind: 'internal', reference: { _type: 'reference', _ref: id.replace(/^drafts\./, ''), _weak: true }, ...(block ? { block } : {}) })

// ---------------------------------------------------------------- search

type P = Pick<ProjectCtxValue, 'pid' | 'ds' | 'papi' | 'schema' | 'canReadType'>

/** The document types a mention or an internal link may point to (an empty `to`: every document type but form submissions). */
export function targetTypes(p: Pick<P, 'schema' | 'canReadType'>, targets: LinkTargets): TypeDef[] {
  const all = documentTypes(p.schema)
  return (targets.to.length ? all.filter((t) => targets.to.includes(t.name)) : all.filter((t) => !t.form)).filter((t) => p.canReadType(t.name))
}

const SEARCH_ROWS = 20

/**
 * Documents to mention or link: with a keyword, the matches (title, slug, id; each word a prefix), newest first;
 * without one, the documents this person opened recently, then the most recently edited ones.
 */
export async function searchLinkDocs(p: P, targets: LinkTargets, keyword: string, lang: string, userId?: string): Promise<{ recent: LinkDoc[]; docs: LinkDoc[] }> {
  const types = targetTypes(p, targets)
  if (!types.length) return { recent: [], docs: [] }
  const names = types.map((t) => t.name)
  const title = titleSelectExpr(types)
  const proj = `{_id, _type, _updatedAt, icon, "title": ${title}${types.some((t) => t.tree) ? `, ${parentTitleProjection(title)}` : ''}}`
  const filter = targets.filter ? ` && (${targets.filter})` : ''
  const params = { types: names, lang, ...(targets.filterParams ?? {}) }
  const run = (query: string, extra: Record<string, unknown> = {}) => p.papi.query<any[]>(p.ds, query, { ...params, ...extra }, 'raw', 'studio.editor.link-search')
  const q = searchTerms(keyword)
  if (q) {
    const rows = await run(`*[_type in $types && [${searchExprs(types).join(', ')}] match $q${filter}] | order(_updatedAt desc)[0...${SEARCH_ROWS * 2}]${proj}`, { q })
    return { recent: [], docs: [...foldVersions(rows, lang).values()].slice(0, SEARCH_ROWS) }
  }
  const recentIds = recentDocs(userId, p.pid, p.ds).filter((r) => names.includes(r.type)).map((r) => r.id.replace(/^drafts\./, '')).slice(0, 5)
  const [a, b] = await Promise.all([
    recentIds.length ? run(`*[_id in $ids && _type in $types${filter}]${proj}`, { ids: [...recentIds, ...recentIds.map((id) => `drafts.${id}`)] }) : Promise.resolve([]),
    run(`*[_type in $types${filter}] | order(_updatedAt desc)[0...${SEARCH_ROWS * 2}]${proj}`),
  ])
  const opened = foldVersions(a, lang)
  const recent = recentIds.map((id) => opened.get(id)).filter((d): d is LinkDoc => !!d)
  return { recent, docs: [...foldVersions(b, lang).values()].filter((d) => !opened.has(d.id)).slice(0, SEARCH_ROWS - recent.length) }
}

/**
 * The type a "Create page" row makes: a target that is a page tree or a Notion-style type the person may write; the
 * open page's own type (`prefer`) when it is one of them, else the first.
 */
export function creatableType(p: Pick<ProjectCtxValue, 'schema' | 'canReadType' | 'canCreateType' | 'can'>, targets: LinkTargets, prefer?: string): TypeDef | null {
  if (!p.can('content:write')) return null
  const ok = targetTypes(p, targets).filter((t) => !t.singleton && !t.plugin && (!!t.tree || t.editor?.mode === 'document') && p.canCreateType(t.name) && !!titleFieldOf(t))
  return ok.find((t) => t.name === prefer) ?? ok[0] ?? null
}

/** Create a draft page with that title (as the tree picker does); returns its id. */
export async function createLinkedPage(p: Pick<ProjectCtxValue, 'papi' | 'ds' | 'defaultLocale' | 'startValues'>, t: TypeDef, title: string): Promise<string> {
  const tf = titleFieldOf(t)
  return createDocument(p, t.name, tf && title.trim() ? { [tf.name]: tf.localized ? { [p.defaultLocale]: title.trim() } : title.trim() } : undefined)
}

// ---------------------------------------------------------------- rows

function DocIcon({ doc, className }: { doc: Pick<LinkDoc, 'icon' | 'type'>; className?: string }) {
  const p = useProject()
  if (doc.icon) return <span className={cn('flex shrink-0 items-center justify-center leading-none', className)} aria-hidden>{doc.icon}</span>
  const Icon = typeIcon(namedType(p.schema, doc.type)) ?? FileText
  return <Icon className={cn('shrink-0 text-muted-foreground', className)} aria-hidden />
}

/** One document of the menu and the page list: icon, title (with its parent page), type and status. */
function DocRow({ doc }: { doc: LinkDoc }) {
  const p = useProject()
  const t = namedType(p.schema, doc.type)
  return (
    <>
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-background text-[15px]"><DocIcon doc={doc} className="size-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{doc.title}</span>
        <span className="block truncate text-xs text-muted-foreground">{doc.parent ? `${doc.parent} › ` : ''}{t?.title ?? doc.type}</span>
      </span>
      <StatusBadge status={doc.status} compact />
    </>
  )
}

// ---------------------------------------------------------------- the "@" and "[[" menu

type Match = { id: string; kind: 'doc'; doc: LinkDoc; group: string } | { id: string; kind: 'create'; type: TypeDef; title: string; group: string }
  | { id: string; kind: 'person'; person: MentionablePerson; group: string }

/** People shown in the "@" menu before anything is typed (all of them once a name is typed, up to PEOPLE_MAX). */
const PEOPLE_FIRST = 5
const PEOPLE_MAX = 20

/** One person of the menu: avatar, name, email. */
function PersonRow({ person }: { person: MentionablePerson }) {
  return (
    <>
      <Avatar id={person.id} name={person.name} className="size-7 text-[11px]" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{person.name}</span>
        {person.email && person.email !== person.name && <span className="block truncate text-xs text-muted-foreground">{person.email}</span>}
      </span>
    </>
  )
}

/**
 * The mention menu. `trigger`: "@" anywhere in the text, or the second "[" of "[[". Enter or a click inserts the
 * mention; "Create page" makes a draft first; Escape closes the menu and keeps what was typed. TES-482 (N3): with
 * people (`people: true` on the mention member), "@" lists the people who may read this document first.
 */
export function MentionMenu({ trigger }: { trigger: '@' | '[[' }) {
  const editor = useEditor()
  const p = useProject()
  const f = useForm()
  const qc = useQueryClient()
  const { me } = useAuth()
  const { mention, people } = usePTLinks()
  const phone = usePhone()
  const lang = f?.locale ?? p.defaultLocale
  const own = f?.typeDef?.name
  const ownId = typeof f?.doc?._id === 'string' ? f.doc._id.replace(/^drafts\./, '') : ''
  const withPeople = trigger === '@' && people && !!ownId
  const ctx = useRef({ p, mention, withPeople, lang, user: me?.user.id, own, ownId })
  ctx.current = { p, mention, withPeople, lang, user: me?.user.id, own, ownId }
  /** The people who may read the open document (cached for a minute; none when the list is refused). */
  const peopleFor = (keyword: string): Promise<MentionablePerson[]> => {
    const c = ctx.current
    if (!c.withPeople) return Promise.resolve([])
    return qc.fetchQuery({ queryKey: mentionKeys.people(c.p.pid, c.p.ds, c.ownId), staleTime: 60_000, queryFn: () => mentionablePeople(c.p.pid, c.p.ds, c.ownId, c.own) })
      .then((list) => list.filter((x) => personMatches(x, keyword)).slice(0, keyword.trim() ? PEOPLE_MAX : PEOPLE_FIRST), () => [])
  }
  // A space follows the chip, so the caret lands after it and writing goes on.
  const insert = (id: string) => { editor.send({ type: 'insert.inline object', inlineObject: { name: 'mention', value: { _ref: id, _weak: true } } }); editor.send({ type: 'insert.span', text: ' ' }) }
  const create = useRef<(t: TypeDef, title: string) => void>(() => undefined)
  create.current = (t, title) => {
    createLinkedPage(p, t, title)
      .then((id) => { insert(id); editor.send({ type: 'focus' }); toast.success(`${t.title ?? t.name} “${title}” created as a draft`) })
      .catch(toastError)
  }

  const picker = useMemo(() => defineTypeaheadPicker<Match>({
    mode: 'async',
    debounceMs: 150,
    trigger: trigger === '@' ? /@/ : /\[/,
    // Words of a title: a first character that is not a space, then up to 40 more (spaces included).
    keyword: trigger === '@' ? /(?:[^\s@][^@\n]{0,40})?/ : /[^[\]\n]{0,40}/,
    guard: ({ snapshot }) => {
      if (trigger === '@') return !!ctx.current.mention || ctx.current.withPeople
      if (!ctx.current.mention) return false
      // "[[": only when the character before this "[" is a "[" too.
      const span = selectors.getFocusSpan(snapshot)
      const offset = snapshot.context.selection?.focus.offset
      if (!span || typeof offset !== 'number') return false
      return span.node.text.slice(0, offset).endsWith('[[')
    },
    getMatches: async ({ keyword }) => {
      const c = ctx.current
      const [persons, found] = await Promise.all([peopleFor(keyword), c.mention ? searchLinkDocs(c.p, c.mention, keyword, c.lang, c.user) : Promise.resolve(null)])
      const people: Match[] = persons.map((person) => ({ id: `user:${person.id}`, kind: 'person' as const, person, group: 'People' }))
      if (!found || !c.mention) return people
      // The open page is not offered (a page that mentions itself is not a backlink).
      const r = { recent: found.recent.filter((d) => d.id !== c.ownId), docs: found.docs.filter((d) => d.id !== c.ownId) }
      const out: Match[] = [
        ...people,
        ...r.recent.map((doc) => ({ id: doc.id, kind: 'doc' as const, doc, group: 'Recent' })),
        ...r.docs.map((doc) => ({ id: doc.id, kind: 'doc' as const, doc, group: keyword.trim() ? 'Pages' : r.recent.length ? 'Recently edited' : 'Pages' })),
      ]
      const t = keyword.trim() ? creatableType(c.p, c.mention, c.own) : null
      if (t) out.push({ id: '__create__', kind: 'create', type: t, title: keyword.trim(), group: 'New' })
      return out
    },
    onSelect: [({ event }) => {
      const m = event.match
      const sel = event.patternSelection
      // "[[": the pattern starts at the second bracket; the first one goes too.
      const backward = sel.backward === true
      const start = backward ? sel.focus : sel.anchor
      const from = trigger === '[[' ? { ...start, offset: Math.max(0, start.offset - 1) } : start
      const at = backward ? { ...sel, focus: from } : { ...sel, anchor: from }
      const del = raise({ type: 'delete', at })
      if (m.kind === 'create') return [del, effect(() => create.current(m.type, m.title))]
      // TES-482 (N3): a person mention stores the user id only.
      const value = m.kind === 'person' ? { user: m.person.id } : { _ref: m.doc.id, _weak: true }
      return [del, raise({ type: 'insert.inline object', inlineObject: { name: 'mention', value } }), raise({ type: 'insert.span', text: ' ' })]
    }],
  }), [trigger])
  const tp = useTypeaheadPicker(picker)
  const active = !tp.snapshot.matches('idle')
  const loading = tp.snapshot.matches({ active: 'loading' }) || tp.snapshot.matches({ active: { 'no matches': 'loading' } }) || tp.snapshot.matches({ active: { 'showing matches': 'loading' } })
  const { matches, selectedIndex, keyword, error } = tp.snapshot.context
  const [pos, setPos] = useState<{ top: number; left: number; up: boolean } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Under the caret (above it when there is no room), inside the viewport; a sheet at the bottom on phones.
  useLayoutEffect(() => {
    if (!active) { setPos(null); return }
    const sel = window.getSelection()
    if (!sel || !sel.rangeCount) return
    let r = sel.getRangeAt(0).getBoundingClientRect()
    if (!r.width && !r.height) r = (sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement)?.getBoundingClientRect() ?? r
    const up = window.innerHeight - r.bottom < 320 && r.top > 320
    setPos({ top: up ? r.top - 6 : r.bottom + 6, left: Math.max(16, Math.min(r.left, window.innerWidth - 16 - Math.min(352, window.innerWidth - 32))), up })
  }, [active, keyword])
  useEffect(() => { listRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [selectedIndex])

  if (!active || !pos) return null
  const groups = [...new Set(matches.map((m) => m.group))]
  // TES-482 (N3): what "@" mentions here: pages, people, or both.
  const what = withPeople && mention ? 'a person or a page' : withPeople ? 'a person' : 'a page'
  const things = withPeople && mention ? 'people or pages' : withPeople ? 'people' : 'pages'
  return createPortal(
    <div ref={listRef} role="listbox" aria-label={`Mention ${what}`} data-testid="pt-mention-menu" data-trigger={trigger} onMouseDown={(e) => e.preventDefault()}
      className={cn('fixed z-[70] overflow-y-auto border bg-popover p-1 text-popover-foreground shadow-lg motion-reduce:animate-none',
        phone ? 'inset-x-0 bottom-0 max-h-[45dvh] rounded-t-xl border-x-0 border-b-0 pb-[max(0.25rem,env(safe-area-inset-bottom))] animate-in slide-in-from-bottom-4'
          : 'max-h-80 w-[22rem] max-w-[calc(100vw-2rem)] rounded-lg animate-in fade-in-0 zoom-in-95')}
      style={phone ? undefined : { left: pos.left, ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }) }}>
      {phone && <p className="px-2 pt-2 pb-1 text-sm font-medium">Mention {what}</p>}
      {error ? <ErrorState size="compact" framed={false} className="p-2" title={`Could not load the ${things}`} error={error} />
        : matches.length === 0 ? (loading
          ? <p className="flex items-center justify-center gap-2 px-2 py-3 text-sm text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Searching…</p>
          : <p className="px-2 py-3 text-center text-sm text-muted-foreground">{keyword.trim() ? <>No {things} match “{keyword.trim()}”</> : `No ${things} to mention yet.`}</p>)
        : groups.map((g) => (
          <div key={g} role="group" aria-label={g}>
            <p className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">{g}</p>
            {matches.map((m, i) => m.group !== g ? null : (
              <div key={m.id} role="option" aria-selected={i === selectedIndex} data-value={m.id} data-testid={m.kind === 'create' ? 'pt-mention-create' : m.kind === 'person' ? 'pt-mention-person' : 'pt-mention-option'}
                onMouseEnter={() => tp.send({ type: 'navigate to', index: i })} onClick={() => tp.send({ type: 'select' })}
                className={cn('flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm max-sm:py-2', i === selectedIndex && 'bg-accent text-accent-foreground')}>
                {m.kind === 'create'
                  ? <><span className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-background"><Plus className="size-4 text-muted-foreground" /></span>
                      <span className="min-w-0 flex-1"><span className="block truncate">Create page “{m.title}”</span><span className="block truncate text-xs text-muted-foreground">A new {(m.type.title ?? m.type.name).toLowerCase()} draft</span></span></>
                  : m.kind === 'person' ? <PersonRow person={m.person} /> : <DocRow doc={m.doc} />}
              </div>
            ))}
          </div>
        ))}
    </div>,
    document.body,
  )
}

// ---------------------------------------------------------------- mention chips

const CHIP = 'mx-0.5 inline-flex max-w-72 items-center gap-1 rounded-md border bg-muted/60 px-1.5 align-baseline text-[0.9em] leading-6 font-medium select-none'

/** Open on a click; a new tab with ⌘ or Ctrl (and the middle button, which the browser handles). */
function useOpenDoc() {
  const navigate = useNavigate()
  return (e: ReactMouseEvent, path: string, href: string) => {
    if (e.button !== 0 || e.shiftKey || e.altKey) return
    e.preventDefault()
    e.stopPropagation()
    if (e.metaKey || e.ctrlKey) window.open(href, '_blank', 'noopener')
    else navigate(path)
  }
}

/**
 * TES-482 (N3): a person mention: "@" and the person's current name, "Former member" when the id is no member any more.
 * The name is never stored; the hover card says who it is and that they were told once.
 */
function PersonChip({ attributes, children, user, selected }: Pick<InlineObjectRenderProps, 'attributes' | 'children' | 'selected'> & { user: string }) {
  const { names, namesSettled } = usePTLinks()
  const label = names[user]
  // A name the server does not give (the request failed, or the text changed since) reads as "Former member" once settled.
  const name = label?.name ?? (namesSettled ? FORMER_MEMBER : null)
  const gone = !!label?.former || (namesSettled && !label)
  return (
    <span {...(attributes as object)} data-testid="pt-person-mention" data-user={user} data-former={gone ? '' : undefined}>
      {children}
      <HoverCard openDelay={350} closeDelay={80}>
        <HoverCardTrigger asChild>
          <span contentEditable={false} draggable={false} tabIndex={-1}
            className={cn(CHIP, 'rounded-full pl-0.5', gone ? 'border-dashed text-muted-foreground' : 'border-primary/25 bg-primary/10 text-foreground', selected && 'ring-2 ring-ring')}>
            {name === null ? <span className="truncate px-1">…</span> : gone
              ? <><UserX className="ml-1 size-3.5 shrink-0" aria-hidden /><span className="truncate">{name}</span></>
              : <><Avatar id={user} name={name} className="size-4 text-[8px]" /><span className="truncate">@{name}</span></>}
          </span>
        </HoverCardTrigger>
        <HoverCardContent align="start" className="w-64 p-3" data-testid="pt-person-card">
          <div className="flex items-center gap-2.5">
            {gone ? <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-dashed"><UserX className="size-4 text-muted-foreground" aria-hidden /></span>
              : <Avatar id={user} name={name ?? '?'} className="size-8 text-xs" />}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{name ?? '…'}</p>
              <p className="text-xs text-muted-foreground">{gone ? 'No longer a member of this project.' : 'A member of this project.'}</p>
            </div>
          </div>
        </HoverCardContent>
      </HoverCard>
    </span>
  )
}

export function MentionChip(props: InlineObjectRenderProps) {
  const user = (props.node as { user?: unknown }).user
  if (typeof user === 'string' && (props.node as { _ref?: unknown })._ref === undefined) return <PersonChip attributes={props.attributes} children={props.children} selected={props.selected} user={user} />
  return <DocumentChip {...props} />
}

function DocumentChip({ attributes, children, node, selected }: InlineObjectRenderProps) {
  const p = useProject()
  const { docs, settled } = usePTLinks()
  const value = node as { _ref?: string; block?: string }
  const ref = typeof value._ref === 'string' ? value._ref : ''
  const doc = docs.get(ref)
  const path = doc ? docPath(p.to, doc.type, doc.id, value.block) : ''
  const href = useHref(path || '.')
  const open = useOpenDoc()
  const t = doc ? namedType(p.schema, doc.type) : undefined
  return (
    <span {...(attributes as object)} data-testid="pt-mention" data-ref={ref} data-missing={!doc && settled ? '' : undefined}>
      {children}
      {doc ? (
        <HoverCard openDelay={350} closeDelay={80}>
          <HoverCardTrigger asChild>
            <a href={href} contentEditable={false} draggable={false} onClick={(e) => open(e, path, href)} data-testid="pt-mention-link"
              className={cn(CHIP, 'text-foreground no-underline hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none', selected && 'ring-2 ring-ring')}>
              <DocIcon doc={doc} className="size-3.5 text-[0.95em]" /><span className="truncate">{doc.title}</span>
            </a>
          </HoverCardTrigger>
          <HoverCardContent align="start" className="w-72 p-3" data-testid="pt-mention-card">
            <div className="flex items-start gap-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-background text-base"><DocIcon doc={doc} className="size-4" /></span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{doc.title}</p>
                <p className="truncate text-xs text-muted-foreground">{doc.parent ? `${doc.parent} › ` : ''}{t?.title ?? doc.type}</p>
              </div>
            </div>
            <div className="mt-2.5 flex items-center justify-between gap-2">
              <StatusBadge status={doc.status} />
              <span className="text-xs text-muted-foreground">{value.block ? 'Opens at a block · ' : ''}{modKey}-click: new tab</span>
            </div>
          </HoverCardContent>
        </HoverCard>
      ) : (
        <span contentEditable={false} title={settled ? `The page ${ref} was deleted, or you cannot read it. Select the mention and press Backspace to remove it.` : undefined}
          className={cn(CHIP, 'border-dashed text-muted-foreground', selected && 'ring-2 ring-ring')}>
          {settled ? <><FileQuestion className="size-3.5 shrink-0" aria-hidden /><span className="truncate">No access or deleted</span></> : <span className="truncate">…</span>}
        </span>
      )}
    </span>
  )
}

// ---------------------------------------------------------------- internal links

/** An internal link annotation in the text: the page it points to in its tooltip; ⌘ or Ctrl-click opens it. */
export function InternalLink({ annotation, children }: { annotation: { reference?: { _ref?: string }; block?: string }; children: ReactNode }) {
  const p = useProject()
  const { docs, settled } = usePTLinks()
  const ref = annotation.reference?._ref ?? ''
  const doc = docs.get(ref)
  const path = doc ? docPath(p.to, doc.type, doc.id, annotation.block) : ''
  const href = useHref(path || '.')
  const navigate = useNavigate()
  const missing = !doc && settled
  return (
    <a href={doc ? href : undefined} data-testid="pt-internal-link" data-ref={ref} data-missing={missing ? '' : undefined}
      title={doc ? `Page: ${doc.title} (${modKey}-click to open)` : missing ? 'No access or deleted' : undefined}
      onClick={(e) => { e.preventDefault(); if (doc && (e.metaKey || e.ctrlKey)) { if (e.shiftKey) window.open(href, '_blank', 'noopener'); else navigate(path) } }}
      className={cn('underline underline-offset-2', missing ? 'text-muted-foreground decoration-destructive/60 decoration-dashed' : 'text-primary decoration-primary/40')}>
      {children}
    </a>
  )
}

/** The searchable page list of the link control's Page tab and of the "[[" dialog. */
export function PageSearch({ targets, onPick, autoFocus = true, className }: { targets: LinkTargets; onPick: (doc: LinkDoc) => void; autoFocus?: boolean; className?: string }) {
  const p = useProject()
  const f = useForm()
  const { me } = useAuth()
  const lang = f?.locale ?? p.defaultLocale
  const [text, setText] = useState('')
  const q = useDebounced(text, 180)
  const types = targetTypes(p, targets).map((t) => t.name).join(',')
  const search = useQuery({
    queryKey: [...linksKey(p.pid, p.ds), 'search', types, targets.filter ?? '', q.trim(), lang],
    queryFn: () => searchLinkDocs(p, targets, q, lang, me?.user.id), staleTime: 10_000, placeholderData: (prev) => prev,
  })
  const rows = [...(search.data?.recent ?? []), ...(search.data?.docs ?? [])]
  const label = (targets.to.length && targets.to.length <= 3 ? targetTypes(p, targets).map((t) => (t.title ?? t.name).toLowerCase()).join(' or ') : '') || 'pages'
  return (
    <Command shouldFilter={false} loop label="Search pages" className={className} data-testid="pt-page-search">
      <CommandInput value={text} onValueChange={setText} placeholder={`Search ${label}…`} autoFocus={autoFocus} />
      <CommandList className="max-h-72">
        {search.isLoading ? <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" /></div>
          : search.error ? <ErrorState size="compact" framed={false} className="p-3" title="Could not load the pages" error={search.error} onRetry={() => search.refetch()} />
          : rows.length === 0 ? <p className="px-3 py-6 text-center text-sm text-muted-foreground">{q.trim() ? <>No pages match “{q.trim()}”</> : 'No pages to link yet.'}</p>
          : (
            <CommandGroup heading={q.trim() ? 'Pages' : 'Recent'}>
              {rows.map((d) => <CommandItem key={d.id} value={d.id} onSelect={() => onPick(d)} className="gap-2.5" data-testid="pt-page-option"><DocRow doc={d} /></CommandItem>)}
            </CommandGroup>
          )}
      </CommandList>
    </Command>
  )
}

/**
 * Add a link to the selected text, or remove the link under the caret. With internal links on, the popover has a URL
 * and a Page tab (only Page when `options.links.external` is false); a Studio document URL typed as the URL links the
 * page itself.
 */
export function LinkControl({ className, side }: { className?: string; side?: 'top' | 'bottom' }) {
  const editor = useEditor()
  const p = useOptionalProject() // the toolbar also serves editors outside a project (URL links only there)
  const { internal, external } = usePTLinks()
  const link = useEditorSelector(editor, selectors.isActiveAnnotation('link'))
  const [open, setOpen] = useState(false)
  const [href, setHref] = useState('https://')
  const [tab, setTab] = useState<'url' | 'page'>('url')
  const focus = () => editor.send({ type: 'focus' })
  const add = (value: Record<string, unknown>) => { editor.send({ type: 'annotation.add', annotation: { name: 'link', value } }); setOpen(false); setHref('https://'); focus() }
  if (link) return <ToolbarButton className={className} label="Remove link" active onClick={() => { editor.send({ type: 'annotation.remove', annotation: { name: 'link' } }); focus() }}><Unlink className="size-4" /></ToolbarButton>
  const urlForm = (
    <form className="flex gap-2" onSubmit={(e) => {
      e.preventDefault()
      const doc = internal && p ? parseDocUrl(href, p.pid, p.ds, documentTypes(p.schema).map((t) => t.name)) : null
      add(doc?.type && (!internal!.to.length || internal!.to.includes(doc.type)) ? internalLink(doc.id, doc.block) : { href })
    }}>
      <Input value={href} onChange={(e) => setHref(e.target.value)} aria-label="Link URL" placeholder="https://…" className="h-8" autoFocus={side === 'top'} />
      <Button size="sm">Add</Button>
    </form>
  )
  const pages = internal && <PageSearch targets={internal} onPick={(doc) => add(internalLink(doc.id))} />
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" className={className} aria-label="Add link" onMouseDown={(e) => e.preventDefault()}><Link2 /></Button>
      </PopoverTrigger></TooltipTrigger><TooltipContent>Link (select text first)</TooltipContent></Tooltip>
      <PopoverContent className={cn('z-[70] w-80 max-w-[calc(100vw-2rem)]', internal && 'p-0')} align="start" side={side} onOpenAutoFocus={(e) => e.preventDefault()} data-testid="pt-link-popover">
        {internal && external ? (
          <Tabs value={tab} onValueChange={(v) => setTab(v as 'url' | 'page')} className="gap-0">
            <TabsList className="px-3 pt-2" aria-label="Link kind"><TabsTrigger value="url">URL</TabsTrigger><TabsTrigger value="page">Page</TabsTrigger></TabsList>
            <TabsContent value="url" className="p-3">{urlForm}</TabsContent>
            <TabsContent value="page">{tab === 'page' && pages}</TabsContent>
          </Tabs>
        ) : internal ? pages : urlForm}
      </PopoverContent>
    </Popover>
  )
}

/** "Link to a page" for the selected text: a dialog (a bottom sheet on phones). Opened by "[[" on a selection. */
function LinkPageDialog({ open, onOpenChange, targets }: { open: boolean; onOpenChange: (o: boolean) => void; targets: LinkTargets }) {
  const editor = useEditor()
  const phone = usePhone()
  const pick = (doc: LinkDoc) => {
    editor.send({ type: 'annotation.add', annotation: { name: 'link', value: internalLink(doc.id) } })
    onOpenChange(false)
    editor.send({ type: 'focus' })
  }
  const title = 'Link to a page'
  const description = 'The selected text becomes a link to the page you pick.'
  if (phone) return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[85dvh] gap-0 rounded-t-xl p-0" data-testid="pt-link-page-dialog">
        <SheetHeader className="border-b pb-3"><SheetTitle>{title}</SheetTitle><SheetDescription>{description}</SheetDescription></SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">{open && <PageSearch targets={targets} onPick={pick} autoFocus={false} />}</div>
      </SheetContent>
    </Sheet>
  )
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-md" data-testid="pt-link-page-dialog">
        <DialogHeader className="border-b px-4 py-3"><DialogTitle className="text-base">{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
        {open && <PageSearch targets={targets} onPick={pick} />}
      </DialogContent>
    </Dialog>
  )
}

const BRACKET_MS = 600

/**
 * Two shortcuts on a text selection, when the field allows internal links:
 *  - "[[" opens the page list and links the selection (a single "[" still replaces the selection, a moment later);
 *  - pasting a Studio document URL (…/content/<type>/<id>, with or without ?block=) links the selection to that page.
 */
function LinkShortcuts({ targets, onPick }: { targets: LinkTargets; onPick: () => void }) {
  const editor = useEditor()
  const p = useProject()
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null)
  const bypass = useRef(false)
  const live = useRef({ onPick, targets, p })
  live.current = { onPick, targets, p }
  const flush = () => {
    if (!pending.current) return
    clearTimeout(pending.current)
    pending.current = null
    bypass.current = true
    try { editor.send({ type: 'insert.text', text: '[' }) } finally { bypass.current = false }
  }
  // Any other key while the first "[" waits: the bracket goes in first, then the key does what it does.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (pending.current && e.key !== '[' && !['Shift', 'Alt', 'Control', 'Meta'].includes(e.key)) flush() }
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('keydown', onKey, true); if (pending.current) clearTimeout(pending.current) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const linkLookedUp = async (doc: { id: string; block?: string }, text: string) => {
    const { p: proj, targets: tg } = live.current
    let type: string | undefined
    try { type = (await proj.papi.query<{ _type?: string } | null>(proj.ds, '*[_id == $id][0]{_type}', { id: doc.id }, 'drafts', 'studio.editor.links'))?._type } catch { /* pasted as text below */ }
    if (type && (!tg.to.length || tg.to.includes(type))) editor.send({ type: 'annotation.add', annotation: { name: 'link', value: internalLink(doc.id, doc.block) } })
    else editor.send({ type: 'insert.text', text })
  }

  const behaviors = useMemo<Behavior[]>(() => [
    defineBehavior({
      on: 'insert.text',
      guard: ({ snapshot, event }) => event.text === '[' && !bypass.current && selectors.isSelectionExpanded(snapshot) && !!selectors.getSelectionText(snapshot).trim(),
      actions: [() => [effect(() => {
        if (pending.current) { clearTimeout(pending.current); pending.current = null; live.current.onPick(); return }
        pending.current = setTimeout(flush, BRACKET_MS)
      })]],
    }),
    defineBehavior({
      on: 'clipboard.paste',
      guard: ({ snapshot, event }) => {
        if (!selectors.isSelectionExpanded(snapshot) || !selectors.getSelectionText(snapshot).trim()) return false
        const { p: proj, targets: tg } = live.current
        const text = event.originEvent.dataTransfer.getData('text/plain')
        const doc = parseDocUrl(text, proj.pid, proj.ds, documentTypes(proj.schema).map((t) => t.name))
        if (!doc || (doc.type && tg.to.length > 0 && !tg.to.includes(doc.type))) return false
        return { doc, text }
      },
      actions: [(_, { doc, text }) => (doc.type
        ? [raise({ type: 'annotation.add', annotation: { name: 'link', value: internalLink(doc.id, doc.block) } })]
        // A structure path names no type: look the document up first; anything else is pasted as the text it is.
        : [effect(() => { void linkLookedUp(doc, text) })])],
    }),
  ], []) // eslint-disable-line react-hooks/exhaustive-deps
  return <BehaviorPlugin behaviors={behaviors} />
}

// ---------------------------------------------------------------- block links

/** Where the editor's document lives, for a block link (nothing outside a saved document: plugin options, dialogs). */
export function useBlockLink(): ((key: string) => void) | null {
  const f = useForm()
  const id = typeof f?.doc?._id === 'string' ? f.doc._id : ''
  const type = typeof f?.doc?._type === 'string' ? f.doc._type : f?.typeDef?.name
  if (!f || !id || !type || !namedType(f.schema, type) || namedType(f.schema, type)?.type !== 'document') return null
  return (key) => { void copy(docUrl(f.to, type, id, key), 'Link to the block copied') }
}

/** "Copy link to block" for the block the caret is in (the toolbar; block objects have it in their own menu). */
export function CopyBlockLink({ className }: { className?: string }) {
  const editor = useEditor()
  const key = useEditorSelector(editor, (s) => (s.context.selection?.focus.path[0] as { _key?: string } | undefined)?._key ?? null)
  const copyLink = useBlockLink()
  if (!copyLink) return null
  return (
    <ToolbarButton className={className} label={key ? 'Copy link to block' : 'Copy link to block (place the caret in a block first)'} onClick={() => {
      const k = key ?? (editor.getSnapshot().context.value as { _key?: string }[] | undefined)?.[0]?._key
      if (k) copyLink(k)
    }}>{/* TES-748: an anchor, not a second chain next to Add link */}<Hash className="size-4" /></ToolbarButton>
  )
}

const HIGHLIGHT_MS = 2600

/**
 * `?block=<key>` in the URL: scroll to that block of this field (a text block or a block object) and flash it once.
 * `root` is the editor's wrapper; `ready` changes when the blocks are (re)rendered.
 */
export function useBlockHighlight(root: React.RefObject<HTMLElement | null>, keys: string[], ready: unknown) {
  const { search } = useLocation()
  const key = useMemo(() => new URLSearchParams(search).get(BLOCK_PARAM), [search])
  const done = useRef<string | null>(null)
  const first = useRef(0)
  const has = !!key && keys.includes(key)
  useEffect(() => {
    // Once per key; again only when the editor re-rendered its blocks right after (the document finished loading).
    if (!key || !has || (done.current === key && Date.now() - first.current > 3000)) return
    let el: HTMLElement | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let tries = 0
    const find = () => {
      el = root.current?.querySelector<HTMLElement>(`[data-block-key="${CSS.escape(key)}"], [data-pt-key="${CSS.escape(key)}"]`) ?? null
      if (!el) { if (++tries < 40) timer = setTimeout(find, 50); return }
      if (done.current !== key) first.current = Date.now()
      done.current = key
      el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
      el.setAttribute('data-block-highlight', '')
      const target = el
      timer = setTimeout(() => target.removeAttribute('data-block-highlight'), HIGHLIGHT_MS)
    }
    timer = setTimeout(find, 60)
    return () => { clearTimeout(timer); el?.removeAttribute('data-block-highlight') }
  }, [key, has, ready]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!key) done.current = null }, [key])
}
