// Document editor: schema-driven form, autosave, lifecycle footer, issues popover, history view, references.
import { fieldGroups, inGroup } from '@separecms/groups' // TES-859
import { TypeLockNotice } from '@/components/app/TypeLockNotice' // TES-684
import { EmbargoNotice, embargoReason } from '@/components/app/Embargo' // TES-559
import { embargoFieldOf, useEmbargoAhead } from '@/lib/embargo'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Eye, CloudOff, LayoutTemplate, ArrowLeft, Braces, Code2, CalendarClock, MoreHorizontal, ScanSearch, Check, CircleAlert, FilePlus2, History, Languages, Layers2, Loader2, RefreshCw, Upload, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk, useDocInfo } from '@/lib/queries'
import { useMediaQuery, useNow, useShortcut, storage } from '@/lib/hooks'
import { describeError, isOwnTransaction } from '@/lib/api'
import { useReferenceCount } from '@/lib/links'
import { baseId, clone, featuredImageField, fieldTitle, hasLocalizedFields, kindOf, pathSegments } from '@/lib/schema'
import { issueFieldLabel, issueText } from '@/lib/detail-pages'
import { missingInputs, preloadInputs } from '@/fields/registry'
import { indexPath } from '@/lib/presentation' // TES-009
import { display, TITLE_FIELDS } from '@/lib/preview'
import { rememberRecent } from '@/lib/recent' // TES-341
import { takeNew } from '@/lib/new-documents' // TES-884
import { typeIcon } from '@/lib/icons'
import { ago, fullDate } from '@/lib/time'
import type { Doc, DocInfo, TypeDef, ValidationIssue } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DeskBackButton } from '@/components/structure/paneControls' // TES-415
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { EmptyState, ErrorState, StatusBadge, copy } from '@/components/app/common'
import { ShortcutKeys } from '@/components/app/ShortcutKeys' // TES-786
import { ActionItems } from '@/components/app/ActionItems' // TES-785
import { deletedVersions, editorPanels, type PanelId } from '@/lib/content-screens'
import { useScreenActions, type ScreenAction } from '@/lib/actions' // TES-785
import { usePinAction } from '@/lib/pins' // TES-779
import { pinTarget } from '@/lib/nav-rules'
import { confirmDialog } from '@/components/app/confirm'
import { movedToTrash } from '@/lib/trash' // 0.40 (TES-387)
import { DocumentAutomationDialog, DocumentAutomationItems, DocumentTasks, useDocumentAutomationDialog } from '@/components/automations/DocumentAutomations' // TES-281
import { FormCtx, issueIndex, isTranslationIssue, type FormContextValue } from '@/fields/context'
import { FieldGrid } from '@/fields/Field'
import { cn } from '@/lib/utils'
import { createDocument } from '@/screens/desk/actions'
import { useDeskNav } from '@/components/structure/nav'
import { invalidateDesk } from '@/components/structure/api'
import { structureIcon } from '@/components/structure/icons'
import { useAutosave } from './useAutosave'
import { EditorBreadcrumb } from './EditorBreadcrumb'
import { HISTORY_PARAM, HISTORY_REVISIONS, HistoryView, type RestorePart } from './HistoryView'
import { ReferencedBy } from './ReferencedBy'
import { AiProvenanceBadge } from './AiProvenance' // TES-560
import { AgentRunChip } from '@/components/ai/agents/AgentRunChip' // TES-772
import { Backlinks } from './Backlinks' // TES-482
import { DataIntegrityPanel, useDocumentIntegrity } from './DataIntegrity' // TES-514
import { FeaturedImage } from './FeaturedImage' // 0.43 (TES-413)
import { useWhatChanged, correctionsFieldOf, correctionsOf } from '@/components/corrections/Corrections' // TES-567
import { DocumentPage } from './DocumentPage' // 0.54 (TES-443)
import { ArticleCanvas } from './ArticleCanvas' // the article layout (src/editor/layout.ts)
import { EditorSidebar } from './EditorSidebar'
import { FieldPanel } from './FieldPanel'
import { SummaryPanel } from './SummaryPanel'
import { WRITE_TAB, layoutTabs } from './layoutTabs'
import { isDocumentMode } from '@/fields/properties/model'
import { JSON_VIEW, JsonView } from './JsonView' // 0.44 (TES-420)
import { ACCESS_VIEW, DocumentAccessView } from '@/components/access/ContentAccessPanel' // TES-484
import { PageMedia } from './PageMedia'
import { ChildPages, useTreeTrail } from '@/components/tree/EditorTree' // 0.37 (K1): page trees
import { deletePage } from '@/components/tree/actions'
import { invalidatePageTree } from '@/components/tree/api'
import { PluginDocumentActionItems, PluginDocumentBadges, PluginDocumentView, PluginPanelAside, PluginPanelItems, PluginViewTabs, VIEW_TAB, viewKey } from '@/components/plugins/EditorSlots' // WS-A; 0.30 badges, views
import { usePluginDocumentViews } from '@/components/plugins/PluginsProvider'
import { isDocI18n, isPerSite, siteOfId } from '@/lib/sites'
import { DocumentSiteLangControls, PreviewButton, hasSitesPicker, sitesLabel } from '@/components/i18n/EditorControls'
import { PrivateBadge, PrivateIcon, isPrivate } from '@/components/app/Private' // WS-I; 0.54: one lock everywhere; TES-858: private tabs
import { canAddInStudio, documentVisibility, hasDocumentVisibility, inheritsVisibility, isFormType } from '@/lib/forms' // TES-455, TES-477; TES-826
import { SubmissionBar } from '@/components/forms/SubmissionBar' // WS-I
import { SaveAsTemplateDialog, TemplateBanner } from '@/components/templates/SaveAsTemplate' // TES-482 (N1): templates
import { ShareDialog, type ShareTab } from '@/components/sharing/ShareDialog' // TES-888: one Share dialog (people, preview link)
import { usePreviewSharing } from '@/lib/preview-links'
import { templatesFor } from '@/lib/templates'
import { AgentAssistProvider, AgentDocMenu } from '@/components/agent/AgentAssist' // WS-D ✨ assist
import { DocumentAiActions } from '@/components/agent/DocumentAiActions' // TES-785
import { useAssistantDocument } from '@/components/assistant/AssistantHost' // 0.37 (TES-373)
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776
import { AssistantDockButton } from '@/components/assistant/AssistantDock' // 2026-12-10: the docked assistant, next to Publish
import { browserZone, formatInZone, invalidateReleases, releaseKeys, releasesApi, usePerspective, useReleases } from '@/lib/releases' // TES-010
import { DocumentScheduleDialog, ReleasePicker, ScheduleChip, VersionBanner, useDocReleases } from '@/components/releases/EditorReleases' // TES-010
import { onLiveChange, onLiveEvent, type LiveChange } from '@/lib/live' // TES-008
import { presencePath, topField, usePresence } from '@/lib/realtime/presence' // TES-434
import { keyedPath } from '@/lib/realtime/presence-core' // TES-592
import { markLive } from '@/lib/realtime/pt-patches'
import type { TextMode } from '@/lib/realtime/merge'
import { ConflictNotice, PresenceAvatars, PresenceCtx, type FieldChange, type PresenceValue } from '@/components/realtime/Presence'
import { CaretsCtx, type CaretsValue } from '@/components/realtime/Carets' // TES-434: carets and selections in Portable Text
import type { Merged, MergeConflict } from './useAutosave'
import { useAuth } from '@/lib/auth'
import { unsavedEdits, unsavedKey, type UnsavedEdits } from '@/lib/unsaved' // TES-429
import { openItemsExport } from '@/components/items/store' // TT
import { WritingMode } from '@/fields/pt/WritingMode' // 0.28 W1
import { DocumentInfoButton, PublishDateControl, canSchedule, publishDatesOf, publishedInstant } from './PublishDates' // 0.29
import { WRITE_PARAM, WritingModeCtx, ptFieldAt, setAtPath, type WritingModeApi } from '@/fields/pt/WritingModeContext'
import { TimeAgo } from '@/components/app/TimeAgo'
import { LocalePicker, type LocaleState } from '@/components/i18n/LocalePicker'
import { TONE_DOT } from '@/lib/tone'
import { CommentsCtx } from '@/lib/comments' // TES-521
import { CommentsButton, EditorCommentsPanel, useEditorComments } from '@/components/comments/EditorComments' // TES-521
import { LockBadge, RestrictedBadge, ShareButton, useDocumentAccess, useLockActions } from '@/components/sharing/Share' // TES-556, TES-852
import { editorsPhrase, LEVEL_LABEL } from '@/lib/sharing' // TES-852
import { StatePanel } from '@/components/app/StateScreen' // TES-808

function docTitle(t: TypeDef, doc: Record<string, any> | null, locale: string) {
  if (!doc) return ''
  const sel = t.preview?.select?.title?.trim()
  if (sel && /^'.*'$|^".*"$/.test(sel)) return sel.slice(1, -1)
  const field = (sel && /^[a-zA-Z_]\w*$/.test(sel) ? sel : sel?.match(/^separe::locale\(\s*([a-zA-Z_]\w*)/)?.[1]) ?? TITLE_FIELDS.find((n) => t.fields.some((f) => f.name === n))
  return field ? display(doc[field], locale) : ''
}
/** What a jump to a field focuses when its label names no control, in this order. */
const FOCUS_TARGETS = ['input:not([type=hidden])', 'textarea', '[contenteditable=true]', 'button[role=combobox]', 'button']
/**
 * The control of a field's element (`[data-path]`): the element its label names (or the first control inside it when
 * that is a wrapper), else the first of each kind in FOCUS_TARGETS order. One combined selector would take whatever
 * comes first in the document, a button of the label row (comments, AI) included.
 */
function fieldControl(el: Element): HTMLElement | null {
  const labelled = el.querySelector('label[for]')?.getAttribute('for')
  const own = labelled ? document.getElementById(labelled) : null
  const scope = own && el.contains(own) ? own : el
  const first = (root: Element) => FOCUS_TARGETS.map((s) => root.querySelector<HTMLElement>(s)).find(Boolean)
  return (own && scope === own && own.matches(FOCUS_TARGETS.join(', ')) ? own : first(scope) ?? first(el)) ?? null
}
/** TES-884: the field a type takes its documents' titles from, as the server reads it (src/schema/title.ts titleField). */
function titleFieldName(t: TypeDef): string | undefined {
  const has = (n: string | null | undefined): n is string => !!n && t.fields.some((f) => f.name === n && f.hidden !== true)
  const ed = t.editor?.title
  if (has(ed)) return ed
  const sel = t.preview?.select?.title?.trim()
  const named = sel && /^[a-zA-Z_]\w*$/.test(sel) ? sel : sel?.match(/^separe::locale\(\s*([a-zA-Z_]\w*)/)?.[1]
  if (has(named)) return named
  return TITLE_FIELDS.find(has)
}
/** An element that takes typing: the person is already writing somewhere, so nothing moves the focus away from it. */
const isTyping = (el: Element | null) => !!el && el !== document.body && (el.matches('input, textarea, select, [contenteditable=true]') || !!el.closest('[role=dialog], [role=alertdialog]'))
const toastError = (e: unknown, prefix = '') => { const d = describeError(e); toast.error(prefix + d.title, { description: d.description }) }

/**
 * `focusRequest` (TES-009, the Presentation tool): open this field, e.g. `body[_key=="a1"].children[_key=="s1"].text`;
 * a new `n` focuses again.
 */
export function Editor({ typeDef, id, focusRequest }: { typeDef: TypeDef; id: string; focusRequest?: { path: string; n: number } | null }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const nav = useDeskNav(typeDef)
  const infoQ = useDocInfo(p.papi, p.pid, p.ds, id)
  // TES-010: the perspective (the draft, or this document's version in a release). In a release that holds the
  // document, the form shows and autosaves the version; the draft and the published document stay untouched.
  const [persp, setPersp] = usePerspective(p.pid, p.ds)
  const docRelQ = useDocReleases(id)
  const relEntry = persp ? docRelQ.data?.releases.find((r) => r.release.id === persp && (r.release.state === 'active' || r.release.state === 'scheduled')) : undefined
  const versionMode = !!relEntry
  const versionQ = useQuery({ queryKey: releaseKeys.version(p.pid, p.ds, persp ?? '', id), queryFn: () => releasesApi(p.pid, p.ds).version(persp!, id), enabled: versionMode, refetchOnWindowFocus: false })
  const releasesQ = useReleases(p.pid, p.ds, !!persp)
  const selectedRelease = persp ? releasesQ.data?.find((r) => r.id === persp) : undefined
  const versionLocked = versionMode && (relEntry!.release.state !== 'active' || relEntry!.action === 'unpublish')
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false) // TES-482
  const [shareOpen, setShareOpen] = useState(false) // TES-556, TES-888: the Share dialog
  const [shareTab, setShareTab] = useState<ShareTab>('people')
  // TES-556, TES-852: who may open and change the document (restricted, locked): its badges, the read-only state and Lock/Unlock.
  const accessQ = useDocumentAccess(baseId(id), !isFormType(typeDef))
  const access = accessQ.data
  const restricted = !!access?.restricted
  const lockedDoc = !!access?.locked
  const locks = useLockActions(baseId(id), typeDef.title ?? typeDef.name)
  const info = useMemo<DocInfo | undefined>(() => {
    if (!versionMode) return infoQ.data
    const v = versionQ.data
    if (!v) return undefined
    const base = infoQ.data ?? { id, status: 'draft' as const, published: null, draft: null, validation: v.validation, referencedBy: [] }
    return { ...base, draft: v.document ?? v.published, validation: v.validation }
  }, [versionMode, versionQ.data, infoQ.data, id])
  const refCount = useReferenceCount(baseId(id), info?.referencedBy ?? []) // TES-820: one number in the button, the menu and the delete dialog
  // TES-477: the parent page a page inherits its visibility from, for "Inherited from …" in the document menu.
  const inheritedFrom = info?.visibilitySource === 'inherited' ? info.inheritedFrom ?? null : null
  const inheritedQ = useQuery({ queryKey: ['visibility-parent', p.pid, p.ds, inheritedFrom], enabled: !!inheritedFrom, refetchOnWindowFocus: false,
    queryFn: () => p.papi.query<Record<string, any> | null>(p.ds, '*[_id == $id][0]', { id: inheritedFrom }, 'drafts').then((r) => r ?? null) })
  const [doc, setDoc] = useState<Record<string, any> | null>(null)
  // TES-472: the inputs this type uses that load on demand (video, map, code …) load with the document, so the form
  // appears complete instead of flashing a skeleton per field.
  const [inputsReady, setInputsReady] = useState(() => missingInputs(typeDef, p.schema).length === 0)
  useEffect(() => {
    if (!missingInputs(typeDef, p.schema).length) { setInputsReady(true); return }
    let on = true
    setInputsReady(false)
    void preloadInputs(typeDef, p.schema).then(() => { if (on) setInputsReady(true) })
    return () => { on = false }
  }, [typeDef, p.schema])
  const replaceNext = useRef(true)
  // TES-369: a new copy of the document is requested (a remote change, a conflict, a perspective switch) before it
  // arrives. Fields edited in between keep their local value when it lands, and for a reload the autosave waits for
  // the new revision, so typing during a slow reload is neither reverted on screen nor refused as a conflict.
  const replacing = useRef<{ fields: Set<string>; saved: boolean; ready: Promise<void>; done: () => void } | null>(null)
  const requestReplace = useCallback((gate = false) => {
    replaceNext.current = true
    if (replacing.current) return
    let resolve = () => {}
    const ready = gate ? new Promise<void>((r) => { resolve = r }) : Promise.resolve()
    const t = gate ? setTimeout(() => resolve(), 10_000) : undefined // a fallback: saves never wait longer
    replacing.current = { fields: new Set(), saved: false, ready, done: () => { clearTimeout(t); resolve() } }
  }, [])
  const settleReplace = useCallback(() => { replaceNext.current = false; const r = replacing.current; replacing.current = null; r?.done() }, [])
  const [locale, setLocaleState] = useState(() => storage.get('locale.' + p.pid, p.defaultLocale))
  const docI18n = isDocI18n(typeDef) // WS-C: one document per language → edit in the document's language
  // TES-162: the locale switcher only makes sense when some field (at any depth) is localized.
  const localizable = useMemo(() => hasLocalizedFields(typeDef, p.schema), [typeDef, p.schema])
  const pickedLocale = p.locales.some((l) => l.id === locale) ? locale : p.defaultLocale
  const setLocale = (l: string) => { setLocaleState(l); storage.set('locale.' + p.pid, l) }
  // 2026-12-11: a group (tab) with no field in it is not shown, as in Sanity: a schema that declares a group and leaves
  // every field ungrouped showed an empty tab. Ungrouped fields are on "All fields"; a built-in featured image counts for
  // the default group, where it is shown.
  // TES-826: the publish date (options.dates.published) is edited in the footer (its date control and Schedule… in ⋯),
  // so the form does not show it twice. A release's version has no such control, and a translation keeps it where the
  // date is a synced copy of the source (its Synced badge and Unlink sit on the field): there it stays a field.
  const publishedField = publishDatesOf(typeDef).published?.name ?? null
  const syncedCopy = !!publishedField && typeof doc?._translationOf === 'string' && !!typeDef.translationSync && docI18n && p.translateModes[typeDef.name]?.[publishedField] === 'copy'
  const footerDate = versionMode || syncedCopy ? null : publishedField
  const groups = useMemo(() => {
    const all = typeDef.groups ?? []
    const featuredIn = featuredImageField(typeDef) ? (fieldGroups(featuredImageField(typeDef))[0] ?? all.find((g) => g.default)?.name ?? all[0]?.name) : undefined
    return all.filter((g) => g.name === featuredIn || typeDef.fields.some((f) => f.hidden !== true && f.name !== footerDate && inGroup(f, g.name))) // TES-859: a field on several tabs
  }, [typeDef, footerDate])
  // 0.54 (TES-443): a Notion-style type opens on its page (the "all" tab, titled Page); its groups stay tabs.
  const pageMode = isDocumentMode(typeDef)
  // The article layout and the panels (`editor.mode: "article"`, `editor.panels`): what each tab shows (layoutTabs.ts).
  const lt = useMemo(() => layoutTabs(typeDef, groups), [typeDef, groups])
  const [group, setGroup] = useState(() => (pageMode ? 'all' : lt.mainTab ?? groups.find((g) => g.default)?.name ?? (groups.length ? groups[0].name : 'all')))
  const [focus, setFocus] = useState<FormContextValue['focus']>(null)
  const [issuesOpen, setIssuesOpen] = useState(false)
  // 2026-11-16: History is a full-width view of the editor, in the URL: ?history=revisions, ?history=<rev> (that revision
  // next to the current one; links from the activity log) or ?history=activity (HistoryView.tsx).
  const [historySp, setHistorySp] = useSearchParams()
  const historyOpen = historySp.has(HISTORY_PARAM)
  const openHistory = () => setHistorySp((sp) => { const n = new URLSearchParams(sp); n.set(HISTORY_PARAM, HISTORY_REVISIONS); return n })
  const closeHistory = () => setHistorySp((sp) => { const n = new URLSearchParams(sp); n.delete(HISTORY_PARAM); return n })
  const runAuto = useDocumentAutomationDialog() // TES-281
  const [busy, setBusy] = useState<string | null>(null)
  const [pluginPanel, setPluginPanelState] = useState<string | null>(null) // WS-A
  // TES-521: comments (the comments module, types with options.comments). One side panel at a time: comments or a plugin's.
  const comments = useEditorComments(typeDef, id, useCallback(() => setPluginPanelState(null), []))
  const setPluginPanel = (v: string | null) => { if (v && comments.open) comments.setOpen(false); setPluginPanelState(v) }
  const views = usePluginDocumentViews(typeDef.name) // 0.30: plugin views next to the form
  const [viewOpen, setViewOpen] = useState<string | null>(null)
  const view = views.find((v) => viewKey(v) === viewOpen) ?? null
  const jsonOpen = viewOpen === JSON_VIEW // 0.44 (TES-420): the built-in JSON tab
  const accessOpen = viewOpen === ACCESS_VIEW // TES-484: the built-in "How to get" tab
  const builtinOpen = jsonOpen || accessOpen
  // TES-517 (A2), TES-730: on a phone, or in an editor column under 35rem (a page next to its page tree on a small
  // laptop), the header keeps to one row: the presence avatars go compact. The panels open from the Document panels
  // menu at every width (TES-792).
  const [column, setColumn] = useState<HTMLDivElement | null>(null)
  const [narrowColumn, setNarrowColumn] = useState(false)
  const [columnWidth, setColumnWidth] = useState(0) // the article layout: a docked sidebar only when the text keeps its room
  useEffect(() => {
    if (!column) return
    const ro = new ResizeObserver(([e]) => { setNarrowColumn(e.contentRect.width < 560); setColumnWidth(Math.round(e.contentRect.width)) })
    ro.observe(column)
    return () => ro.disconnect()
  }, [column])
  const phone = useMediaQuery('(max-width: 639px)') || narrowColumn
  const [releaseOpen, setReleaseOpen] = useState(false)
  const [refsOpen, setRefsOpen] = useState(false)
  const [sitesOpen, setSitesOpen] = useState(false) // TES-792: the sites picker, opened from the Document panels menu
  /** A header panel to open once the document menu has closed (its onCloseAutoFocus): the panel then takes the focus, not the menu's button. */
  const afterMenu = useRef<null | (() => void)>(null)
  const fromMenu = (open: () => void) => { afterMenu.current = open }
  const effLocale = docI18n && typeof doc?._lang === 'string' && p.locales.some((l) => l.id === doc._lang) ? doc._lang as string : pickedLocale
  // 0.37 (K1): breadcrumbs and child pages of tree pages. TES-412: in the tree of the document's own language (null until it loads).
  const treeLang = docI18n ? (doc ? String(doc._lang ?? p.defaultLocale) : null) : undefined
  const trail = useTreeTrail(typeDef, id, treeLang)
  useNow(5_000)

  /** TES-434: a top-level field's label (notices, presence). */
  const fieldLabel = useCallback((f: string) => { const fd = typeDef.fields.find((x) => x.name === f); return fd ? fieldTitle(fd) : f }, [typeDef])
  const invalidateLists = () => {
    qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, typeDef.name] })
    qc.invalidateQueries({ queryKey: qk.overview(p.pid, p.ds) })
    qc.invalidateQueries({ queryKey: qk.issues(p.pid, p.ds) })
    qc.invalidateQueries({ queryKey: qk.history(p.pid, p.ds, id) })
    invalidateDesk(qc, p.pid, p.ds)
  }
  const infoData = useRef(infoQ.data)
  infoData.current = infoQ.data
  const reload = useCallback(async () => {
    const before = infoData.current
    requestReplace(true)
    const r = await infoQ.refetch()
    if (r.data === before) settleReplace() // the same document (or a failed fetch): nothing to replace
  }, [infoQ.refetch, requestReplace, settleReplace])

  const optsVersion = useRef(false)
  optsVersion.current = versionMode
  // TES-008: changes to this document from elsewhere (another tab, user or agent).
  const { me } = useAuth()
  const [remote, setRemote] = useState<RemoteChange | null>(null)
  // TES-434: fields someone else just changed (shown at the field for a few seconds), and a same-field conflict.
  const [changedBy, setChangedBy] = useState<Map<string, FieldChange>>(() => new Map())
  const [conflict, setConflict] = useState<{ who: string; items: MergeConflict[] } | null>(null)
  const lastWho = useRef('Someone else')
  /** TES-434: how a field's strings merge: text fields as text, structures by key (span text inside), the rest atomic. */
  const textMode = useCallback((name: string): TextMode => {
    const f = typeDef.fields.find((x) => x.name === name)
    if (!f) return 'none'
    const k = kindOf(f, p.schema)
    if ((k === 'string' || k === 'text') && !(f.options as { list?: unknown } | undefined)?.list) return 'all'
    return k === 'array' || k === 'object' ? 'spans' : 'none'
  }, [typeDef, p.schema])
  /** TES-434: values a merge or a remote change put into fields: shown at once (inputs that can, apply them live). */
  const applyMerged = useCallback((m: Merged, fresh?: Record<string, any> | null) => {
    setDoc((d) => {
      if (!d) return d
      const n = { ...d }
      if (fresh) for (const k of SYSTEM_FIELDS) { if (fresh[k] === undefined) delete n[k]; else n[k] = fresh[k] }
      for (const [k, v] of m.values) { if (v === undefined) delete n[k]; else { n[k] = v; markLive(v) } }
      return n
    })
  }, [])
  const showConflicts = useCallback((items: MergeConflict[], who: string) => {
    if (items.length) setConflict((c) => ({ who, items: [...(c?.items ?? []).filter((x) => !items.some((y) => y.field === x.field)), ...items] }))
  }, [])

  const autosave = useAutosave({
    papi: p.papi, ds: p.ds, id,
    onSaved: (server) => {
      if (replacing.current) replacing.current.saved = true
      // Adopt values the server filled in on write (e.g. an empty slug from options.source).
      if (server) setDoc((d) => {
        if (!d) return d
        let n = d
        for (const [k, v] of Object.entries(server)) if (!k.startsWith('_') && d[k] === undefined) { if (n === d) n = { ...d }; n[k] = v }
        return n
      })
      qc.invalidateQueries({ queryKey: qk.info(p.pid, p.ds, id) })
      invalidateLists()
      if (optsVersion.current) invalidateReleases(qc, p.pid, p.ds) // TES-010: version validation, release detail
    },
    onConflict: async () => { setRemote(null); if (optsVersion.current) { const before = versionQ.data; requestReplace(true); if ((await versionQ.refetch()).data === before) settleReplace() } else await reload() },
    save: versionMode && !versionLocked ? async ({ ifRevisionID, ...ops }) => {
      const r = await releasesApi(p.pid, p.ds).putVersion(persp!, id, { patch: ops, ifRevisionID })
      return { rev: r.rev, document: r.document ?? undefined }
    } : undefined,
    ready: () => replacing.current?.ready,
    textMode, // TES-434
    onMerged: (m) => { applyMerged(m); showConflicts(m.conflicts, lastWho.current) },
    refetch: versionMode && !versionLocked ? async () => (await releasesApi(p.pid, p.ds).version(persp!, id)).document ?? null : undefined,
    stashKey: me ? unsavedKey({ userId: me.user.id, pid: p.pid, ds: p.ds, id, release: versionMode ? persp : null }) : undefined, // TES-429
  })
  // TES-429: edits kept on this device when the session ended before they were saved: offer them again.
  const stashKey = me ? unsavedKey({ userId: me.user.id, pid: p.pid, ds: p.ds, id, release: versionMode ? persp : null }) : null
  const [kept, setKept] = useState<{ key: string; edits: UnsavedEdits } | null>(null)
  useEffect(() => {
    const edits = stashKey ? unsavedEdits.get(stashKey) : null
    setKept(edits && stashKey ? { key: stashKey, edits } : null)
  }, [stashKey])
  /** Switch perspective: save pending edits where they belong first. */
  const switchPerspective = async (release: string | null) => { await autosave.flush(); requestReplace(); setPersp(release) }
  useEffect(() => { requestReplace() }, [versionMode, persp, requestReplace])

  const onRemote = useRef<(e: LiveChange, restart?: boolean) => void>(() => {})
  const fetchSeq = useRef(0)
  onRemote.current = (e, restart = false) => {
    // TES-010: the form shows a release version. Changes to the draft or the published document never touch it (or its
    // unsaved edits); refresh the document info and the release data (outdated marks, validation) quietly.
    if (optsVersion.current) { qc.invalidateQueries({ queryKey: qk.info(p.pid, p.ds, id) }); invalidateReleases(qc, p.pid, p.ds); return }
    // A save of this tab is in flight: its response names its transaction, which may be this very event.
    if (autosave.saving()) { setTimeout(() => onRemote.current(e, restart), 150); return }
    if (!restart && isOwnTransaction(e.transactionId)) return
    const who = !e.author ? 'Someone' : e.author.id === me?.user.id ? 'You (another tab)' : e.author.name
    if (e.author) lastWho.current = who
    // TES-434: fetch the document and rebase on it: fields without local edits take the new values at once, fields
    // with local edits merge them on top (useAutosave.rebase). A copy fetched before one of our saves finished is old:
    // fetch again.
    const gen = autosave.generation()
    const seq = ++fetchSeq.current
    const kept = autosave.hasPending()
    if (!restart) setRemote({ who, kind: e.author?.kind ?? 'system', at: e.at, kept, fields: [] })
    p.papi.info(p.ds, id).then((fresh) => {
      if (seq !== fetchSeq.current) return // a newer change is being fetched
      if (autosave.saving() || autosave.generation() !== gen) { onRemote.current(e, restart); return }
      if (optsVersion.current) return
      qc.setQueryData(qk.info(p.pid, p.ds, id), fresh)
      const m = autosave.rebase(fresh.draft ?? fresh.published, !!fresh.draft)
      applyMerged(m, (fresh.draft ?? fresh.published) as Record<string, any> | null)
      // The fields the event names (the server's diff; a save of ours may already have brought them) and the ones the copy changed.
      const named = [...(e.fields?.[`drafts.${id}`] ?? []), ...(e.fields?.[id] ?? [])].filter((f) => !f.startsWith('_') && typeDef.fields.some((x) => x.name === f))
      const changed = [...new Set([...named, ...m.changed.filter((f) => !f.startsWith('_'))])]
      if (!restart) setRemote({ who, kind: e.author?.kind ?? 'system', at: e.at, kept: kept || autosave.hasPending(), fields: changed.map((f) => fieldLabel(f)) })
      if (changed.length && !restart) {
        const at = Date.now()
        setChangedBy((cur) => { const n = new Map(cur); for (const f of changed) n.set(f, { who, kind: e.author?.kind ?? 'system', at }); return n })
      }
      showConflicts(m.conflicts, who)
      invalidateLists()
    }).catch(() => {})
  }
  useEffect(() => onLiveChange((e) => {
    if (e.scope === 'dataset' || e.documentIds.some((d) => d === id || d === 'drafts.' + id)) onRemote.current(e)
  }), [id])
  // TES-434: events were missed (the stream restarted, or this tab was offline too long): catch up quietly.
  useEffect(() => onLiveEvent((e) => {
    if (e.type === 'restart') onRemote.current({ type: 'change', id: '', tags: [], documentIds: [id], perspective: 'drafts', at: new Date().toISOString() }, true)
  }), [id])
  useEffect(() => { setRemote(null); setConflict(null); setChangedBy(new Map()) }, [id])
  // TES-434: "changed by" marks fade after ten seconds.
  useEffect(() => {
    if (!changedBy.size) return
    const t = setTimeout(() => setChangedBy((cur) => { const n = new Map([...cur].filter(([, c]) => Date.now() - c.at < 10_000)); return n.size === cur.size ? cur : n }), 10_500)
    return () => clearTimeout(t)
  }, [changedBy])
  // TES-434: presence: the field this person is in (the focused input's closest [data-path]), and who else is here.
  const [focusedPath, setFocusedPath] = useState<string | null>(null)
  // TES-592: others see the field itself, nested ones too (`seo.title`, `body[_key=="a1"].content`), with item keys
  // instead of indexes; the top-level field when the path is too long for presence. The server takes only paths that
  // start with a field of this type.
  const presenceField = useMemo(() => {
    const at = historySp.get(WRITE_PARAM) ?? focusedPath
    const top = topField(at)
    if (!at || !top || !typeDef.fields.some((f) => f.name === top)) return null
    const keyed = keyedPath(doc, at)
    return presencePath(keyed) ? keyed : top
  }, [historySp, focusedPath, typeDef, doc])
  const presenceQ = usePresence(p.pid, p.ds, baseId(id), presenceField, !!doc)
  const presenceValue = useMemo<PresenceValue>(() => ({ byField: presenceQ.byField, changed: changedBy, label: fieldLabel, others: presenceQ.others }), [presenceQ.byField, presenceQ.others, changedBy, fieldLabel])
  const caretsValue = useMemo<CaretsValue>(() => ({ others: presenceQ.others, report: presenceQ.setSelection }), [presenceQ.others, presenceQ.setSelection])
  const onFormFocus = (e: React.FocusEvent<HTMLElement>) => {
    // TES-592: an input may name its own place for presence (a Portable Text editor: its language; a block's side panel).
    const el = (e.target as HTMLElement).closest?.('[data-presence-path],[data-path]')
    const path = el?.getAttribute('data-presence-path') || el?.getAttribute('data-path') || null
    setFocusedPath(path && path.length <= 300 ? path : null)
  }
  const onFormBlur = (e: React.FocusEvent<HTMLElement>) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusedPath(null) }
  useEffect(() => {
    if (!remote || remote.kept) return
    const t = setTimeout(() => setRemote(null), 15_000)
    return () => clearTimeout(t)
  }, [remote])

  useEffect(() => {
    if (!info || !replaceNext.current) return
    const r = replacing.current
    const cur = info.draft ?? info.published
    setDoc((d) => {
      const n = clone(cur) as Record<string, any> | null
      if (!r?.fields.size || !d) return n
      if (!n) return d
      for (const k of r.fields) { if (k in d) n[k] = d[k]; else delete n[k] } // TES-369: keep what was typed meanwhile
      return n
    })
    // A save that finished meanwhile already moved the revision on; this copy may predate it.
    if (!r?.saved) autosave.reset(cur, !!info.draft)
    settleReplace()
  }, [info])

  // TES-468, TES-884 (owner): the fields edited in this visit of a new, blank document (see `fieldErrors` below).
  const [blank, setBlank] = useState<{ id: string | null; on: boolean; touched: Set<string> }>({ id: null, on: false, touched: new Set() })
  const touch = (name: string) => { if (blank.on && !blank.touched.has(name)) setBlank((b) => ({ ...b, touched: new Set(b.touched).add(name) })) }
  const onField = (name: string, v: unknown) => {
    touch(name)
    setDoc((d) => { const n = { ...d }; if (v === undefined) delete n[name]; else n[name] = v; return n })
    replacing.current?.fields.add(name)
    autosave.queue(name, v)
  }
  const restoreKept = () => {
    if (!kept) return
    for (const [k, v] of Object.entries(kept.edits.fields)) onField(k, v === null ? undefined : v)
    unsavedEdits.clear(kept.key)
    setKept(null)
    toast.success('Unsaved changes restored', { description: 'They are being saved now.' })
  }
  const discardKept = () => { if (kept) unsavedEdits.clear(kept.key); setKept(null) }

  // TES-884 (owner): the editor counts what the document list counts as soon as the document loads, a new one included:
  // on each tab, on the collapsed sidebar's rail and on Validation, whose panel lists every error.
  const errors = useMemo(() => info?.validation.errors ?? [], [info?.validation])
  // TES-468 (owner, held in TES-884): a new, blank document stays quiet on its fields: no "Required" under an empty field
  // until it is edited (or jumped to from the panel), and under every field once Publish is tried. Other errors (a value
  // the document was created with) show at once. A document counts as new when it was
  // never published or saved since it was created; any other document shows its errors on its fields at once.
  useEffect(() => {
    if (!info || blank.id === id) return
    const d = info.draft
    const isNew = !versionMode && !info.published && !!d && typeof d._createdAt === 'string' && d._updatedAt === d._createdAt // created and never saved since (one transaction time)
    setBlank({ id, on: isNew, touched: new Set() })
  }, [info, id, versionMode]) // eslint-disable-line react-hooks/exhaustive-deps
  const revealErrors = () => { if (blank.on) setBlank((b) => ({ ...b, on: false })) }
  const fieldErrors = useMemo(() => (blank.on && blank.id === id ? errors.filter((i) => i.code !== 'required' || blank.touched.has(String(pathSegments(i.path)[0] ?? ''))) : errors), [errors, blank, id])
  // TES-164: translation completeness is not a problem to fix before publishing; it has its own signals (locale dots,
  // the popover's Translations section), so it stays out of warning counts and badges everywhere in the form.
  const allWarnings = info?.validation.warnings ?? []
  const warnings = useMemo(() => allWarnings.filter((i) => !isTranslationIssue(i)), [info?.validation])
  const translation = useMemo(() => allWarnings.filter(isTranslationIssue), [info?.validation])
  // TES-852: a locked (or view-only shared) document the person may not change is read-only, whatever the role allows.
  const levelBlocks = !!access && !access.canEdit
  const canWrite = p.can('content:write') && p.canWriteType(typeDef.name) && !levelBlocks // WS-B type scope
  const canPublish = p.can('content:publish') && p.canWriteType(typeDef.name) && !levelBlocks
  const dirty = autosave.state === 'dirty' || autosave.state === 'saving' || autosave.state === 'offline'
  const typeLocked = p.typeLocked(typeDef.name) // TES-684
  // TES-820: a person who may not change this document (a viewer, a type outside their scope, a locked type) gets a
  // read-only editor that says so once: no Publish, release picker or AI panels, and inputs that look read-only.
  const readOnlyView = !canWrite && !versionMode
  // 0.29: the type's publishing dates (options.dates). A published date in the future turns Publish into Schedule.
  const dates = publishDatesOf(typeDef)
  // TES-826: a form submission is private data, never published to a website: no release, schedule, Unpublish or AI.
  // Its edits are a draft like any document's; "Apply changes" (the publish action) makes them the submission.
  const formDoc = isFormType(typeDef)
  const scheduling = canSchedule(typeDef) && !formDoc
  const publishAt = dates.published ? publishedInstant(dates.published, doc?.[dates.published.name]) : null
  const scheduleAt = scheduling && publishAt && Date.parse(publishAt) > Date.now() ? publishAt : null
  // TES-559: the embargo (options.embargo). While the draft's embargo time is ahead, Publish is disabled with the reason
  // (a published date at or after it still schedules), and a notice above the footer offers to schedule at that time.
  const embargoField = embargoFieldOf(typeDef)
  // A published document without changes has nothing to hold back: it stays published (the server's rule).
  const embargoAt = useEmbargoAhead(embargoField && !versionMode && (info?.status !== 'published' || dirty) ? doc?.[embargoField.name] : undefined)
  const embargoBlock = embargoAt && !(scheduleAt && Date.parse(scheduleAt) >= Date.parse(embargoAt)) ? embargoReason(embargoAt) : ''
  const pendingPublish = (docRelQ.data?.schedules ?? []).find((s) => s.action === 'publish' && s.state === 'scheduled' && embargoAt && Date.parse(s.runAt) >= Date.parse(embargoAt))?.runAt ?? null
  const [scheduleInitial, setScheduleInitial] = useState<string | null>(null)
  const openSchedule = (at: string | null) => { setScheduleInitial(at); setScheduleOpen(true) }
  // TES-748: while an edit is saving and the validation after it is on its way, Publish keeps the last known state:
  // the error count of the last settled validation, and "nothing to publish" never while there are unsaved or unread changes.
  const infoStale = !!autosave.savedAt && infoQ.dataUpdatedAt < autosave.savedAt
  const settling = dirty || infoStale
  const settledErrors = useRef(errors.length)
  if (!settling) settledErrors.current = errors.length
  const errorCount = settling ? settledErrors.current : errors.length
  // TES-884: one error is named in plain words: "Byline is required before publishing."
  const oneError = errorCount === 1 && errors.length === 1 ? errors[0] : null
  const oneErrorLabel = oneError ? issueFieldLabel(oneError.path, typeDef.name, p.schema, p.locales.map((l) => l.id)) : ''
  const oneErrorBlock = oneError ? `${oneError.code === 'required' ? issueText(oneError, oneErrorLabel) : `Fix ${oneErrorLabel} (${issueText(oneError, oneErrorLabel)})`} before ${formDoc ? 'applying the changes' : 'publishing'}.` : null
  // TES-748: a pending publish schedule of this document. At the date in the form it is done ("Scheduled", disabled);
  // at another date, the button reschedules it.
  const scheduleChip = (docRelQ.data?.schedules ?? []).find((s) => s.action === 'publish' && s.state === 'scheduled') ?? null
  const scheduledSame = !!scheduleChip && !!scheduleAt && Date.parse(scheduleChip.runAt) === Date.parse(scheduleAt)
  const publishBlock = versionMode ? 'This is a release version: publish the release instead.' : typeLocked ? 'This type is locked: its documents cannot be edited or published.' : !canPublish ? (p.can('content:publish') ? 'Your role cannot publish this document type.' : 'You need the content:publish permission to publish.')
    : embargoBlock ? embargoBlock
    : errorCount ? oneErrorBlock ?? `Fix ${errorCount} validation errors before ${formDoc ? 'applying the changes' : 'publishing'}.`
    : scheduledSame ? `Scheduled: it publishes ${formatInZone(scheduleAt!)}. Change the published date to reschedule it; cancel it on the chip.`
    : info?.status === 'published' && !settling ? (formDoc ? 'No changes to apply.' : 'Already published — there are no unpublished changes.') : ''
  // TES-335: with nothing to publish both halves of the split button turn outline (the menu half stays usable), instead
  // of a pale Publish next to a solid cobalt menu button.
  const publishIdle = !!publishBlock

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label)
    try { await fn() } catch (e) { toastError(e); if ((e as any)?.code === 'validation_failed') { revealErrors(); setIssuesOpen(true); reload() } } finally { setBusy(null) }
  }
  const [minorChange, setMinorChange] = useState(false)
  // TES-567: a type with a corrections log asks "What changed?" when a published document is published again.
  const logField = correctionsFieldOf(typeDef)
  const whatChanged = useWhatChanged()
  const publish = () => run('publish', async () => {
    if (!(await autosave.flush())) return
    const r = await p.papi.info(p.ds, id)
    qc.setQueryData(qk.info(p.pid, p.ds, id), r)
    if (r.validation.errors.length) {
      revealErrors()
      setIssuesOpen(true)
      const n = r.validation.errors.length
      // TES-884: one error is named in plain words ("Byline is required"), with the field's title.
      const what = n === 1 ? issueText(r.validation.errors[0], issueFieldLabel(r.validation.errors[0].path, typeDef.name, p.schema, p.locales.map((l) => l.id))) : `${n} validation errors`
      toast.error(`Cannot ${scheduleAt ? 'schedule' : formDoc ? 'apply the changes' : 'publish'}: ${what}`)
      return
    }
    if (!r.draft) { toast('Nothing to publish'); return }
    if (scheduleAt) {
      // The schedule publishes the draft as it is then; an earlier pending publish of this document is replaced.
      const rapi = releasesApi(p.pid, p.ds)
      const pending = (docRelQ.data?.schedules ?? []).filter((s) => s.action === 'publish' && s.state === 'scheduled')
      if (pending.some((s) => Date.parse(s.runAt) === Date.parse(scheduleAt))) { toast('Already scheduled', { description: formatInZone(scheduleAt) }); return }
      for (const s of pending) await rapi.cancelSchedule(s.id)
      await rapi.scheduleDocument(id, 'publish', scheduleAt, browserZone())
      toast.success(pending.length ? 'Publish rescheduled' : 'Publish scheduled', { description: formatInZone(scheduleAt) })
      invalidateReleases(qc, p.pid, p.ds)
      return
    }
    // TES-567: not asked for the first publish, a minor change, or a draft that already adds a note by hand. "Minor
    // change, no note" publishes as a minor change; a note is added and published in the same transaction.
    let minor = !!dates.updated && minorChange
    let note: { kind: string; text: string } | null = null
    if (logField && r.published && !minorChange && correctionsOf(r.draft[logField]).length <= correctionsOf(r.published[logField]).length) {
      const choice = await whatChanged.ask()
      if (choice === null) return
      if (choice === 'minor') minor = !!dates.updated
      else note = choice
    }
    const w = await p.papi.actions(p.ds, [
      ...(note ? [{ actionType: 'separe.action.document.correction', publishedId: id, kind: note.kind, text: note.text }] : []),
      { actionType: 'sanity.action.document.publish', publishedId: id, ifDraftRevisionId: r.draft._rev, ...(minor ? { minorChange: true } : {}) },
    ])
    toast.success(formDoc ? (r.published ? 'Changes applied' : 'Submission added') : note ? 'Published with a note for readers' : minor ? 'Published as a minor change' : 'Published', { description: docTitle(typeDef, doc, effLocale) || undefined })
    for (const x of w.warnings ?? []) toast.warning(x.message, { description: x.hint })
    setMinorChange(false)
    invalidateLists(); await reload()
  })
  const unpublish = () => run('unpublish', async () => {
    if (!(await confirmDialog({ title: 'Unpublish this document?', description: 'It disappears from the website and the public API. The content stays here as a draft.', confirmLabel: 'Unpublish' }))) return
    await autosave.flush()
    await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.unpublish', publishedId: id }])
    toast.success('Unpublished — kept as a draft'); invalidateLists(); await reload()
  })
  const discard = () => run('discard', async () => {
    if (!(await confirmDialog({ title: 'Discard unpublished changes?', description: 'The draft is deleted and the document reverts to its published version. History keeps a copy.', confirmLabel: 'Discard changes', destructive: true }))) return
    await autosave.cancel()
    await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.discard', draftId: id }])
    toast.success('Changes discarded'); invalidateLists(); await reload()
  })
  const remove = () => run('delete', async () => {
    // 0.37 (K1): a page with child pages moves them up one level in the same transaction.
    if (trail.node && trail.node.children > 0) {
      if (!(await deletePage(p, typeDef.name, { id, title: docTitle(typeDef, doc, effLocale) || id, children: trail.node.children, status: infoQ.data?.status }, () => autosave.cancel()))) return
      toast.success(`Page deleted · ${trail.node.children} page${trail.node.children === 1 ? '' : 's'} moved up`); invalidateLists()
      await invalidatePageTree(qc, p.pid, p.ds, typeDef.name)
      qc.removeQueries({ queryKey: qk.info(p.pid, p.ds, id) })
      navigate(nav.listHref)
      return
    }
    const refs = refCount
    const title = docTitle(typeDef, doc, effLocale) || id
    // 0.40 (TES-387): deleted documents go to the Trash; the toast offers Undo.
    if (!(await confirmDialog({ title: `Delete “${title}”?`, description: <>{deletedVersions(infoQ.data?.status)} You can restore it from the Trash.{refs > 0 && <> <strong>{refs} document{refs === 1 ? '' : 's'} reference it.</strong></>}</>, confirmLabel: 'Delete document', destructive: true }))) return
    await autosave.cancel()
    await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.delete', publishedId: id }])
    movedToTrash({ pid: p.pid, ds: p.ds, id, title, qc, onRestored: () => { invalidateLists(); navigate(nav.docHref(id)) } })
    invalidateLists()
    qc.removeQueries({ queryKey: qk.info(p.pid, p.ds, id) })
    navigate(nav.listHref)
  })
  // TES-455: who may read the document (types with per-document visibility). Every version at once, without a publish.
  // TES-477: `null` takes the setting off the page, so it inherits from its parent pages again. The dialog says what
  // follows: child pages without their own setting, and files (private files become public with their document;
  // files only private documents use become private).
  const changeVisibility = (to: 'public' | 'private' | null) => run('visibility', async () => {
    await autosave.flush()
    const action = { actionType: 'separe.action.document.visibility', publishedId: id, visibility: to }
    const dry = await p.papi.actions(p.ds, [action], { dryRun: true })
    const result = dry.visibility?.[0]?.effectiveVisibility ?? to ?? 'public'
    const ch = dry.visibilityChanges
    const selfChanges = !!ch?.ids.includes(id)
    const pages = ch ? ch.toPrivate + ch.toPublic - (selfChanges ? 1 : 0) : 0
    const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
    const follows = [
      pages > 0 && `${count(pages, 'child page', 'child pages')} without ${pages === 1 ? 'its' : 'their'} own setting ${pages === 1 ? 'follows' : 'follow'}.`,
      ch?.files?.toPublic ? `${count(ch.files.toPublic, 'private file becomes', 'private files become')} public: ${ch.files.toPublic === 1 ? 'it moves' : 'they move'} to the media library.` : '',
      ch?.files?.toPrivate ? `${count(ch.files.toPrivate, 'file becomes', 'files become')} private: ${ch.files.toPrivate === 1 ? 'its public link stops' : 'their public links stop'} working.` : '',
      ch?.files?.stayPublic ? `${count(ch.files.stayPublic, 'file stays', 'files stay')} public, because other public content uses ${ch.files.stayPublic === 1 ? 'it' : 'them'}.` : '',
    ].filter(Boolean) as string[]
    const text = to === null
      ? (selfChanges ? `This page takes the visibility of its parent pages again and becomes ${result}.` : `This page takes the visibility of its parent pages again. It stays ${result}.`)
      : to === 'private'
        ? 'The website gets “not found” for it at once: it leaves the public API, sitemaps, llms.txt, search and feeds. Members and tokens granted this type still read it. Drafts and history are unchanged.'
        : info?.published ? 'Its published version is on the website at once (the public API, sitemaps, llms.txt, search and feeds). The draft stays unpublished.' : 'It goes on the website when you publish it.'
    const description = <span data-testid="visibility-confirm">{text}{follows.map((f) => <span key={f} className="mt-2 block">{f}</span>)}</span>
    const ok = await confirmDialog(to === null ? { title: 'Reset to inherited?', description, confirmLabel: 'Reset to inherited' }
      : to === 'private' ? { title: 'Make this document private?', description, confirmLabel: 'Make private' }
        : { title: 'Make this document public?', description, confirmLabel: 'Make public' })
    if (!ok) return
    const w = await p.papi.actions(p.ds, [action])
    toast.success(result === 'private' ? 'The document is private' : 'The document is public')
    for (const x of w.warnings ?? []) toast.warning(x.message, { description: x.hint })
    invalidateLists(); await reload()
  })
  const duplicate = () => run('duplicate', async () => {
    await autosave.flush()
    // TES-017: the server copies the document (draft, else published) and gives slug fields a unique value.
    const r = await p.papi.actions(p.ds, [{ actionType: 'separe.action.document.duplicate', publishedId: id }])
    const newId = baseId(r.results.find((x) => x.operation === 'create')?.id ?? r.results[0].id)
    toast.success('Duplicated as a new draft'); invalidateLists()
    navigate(nav.docHref(newId))
  })
  const restore = (revision: string) => run('restore', async () => {
    await autosave.cancel()
    await p.papi.actions(p.ds, [{ actionType: 'separe.action.document.restore', publishedId: id, revision: revision }])
    toast.success('Revision restored as a draft'); invalidateLists(); await reload(); closeHistory()
  })
  // TES-482 (N4): one field or one block of a revision into the draft; the history stays open on the comparison.
  const restorePart = (revision: string, part: RestorePart) => run('restore', async () => {
    await autosave.flush()
    await p.papi.actions(p.ds, [{ actionType: 'separe.action.document.restore', publishedId: id, revision, ...part }])
    toast.success('fields' in part ? 'Field restored in the draft' : 'Block restored in the draft'); invalidateLists(); await reload()
  })
  const createSingleton = () => run('create', async () => {
    if (isPerSite(typeDef)) await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.create', site: siteOfId(typeDef.name, id), attributes: { _type: typeDef.name } }]) // WS-C
    else await createDocument(p, typeDef.name)
    invalidateLists(); await reload()
  })

  useShortcut('editor.save', (e) => { e.preventDefault(); autosave.flush().then((ok) => ok && toast.success('Saved')) })
  // 0.44 (TES-420): Ctrl/⌘+Alt+I opens and closes the JSON tab, like Sanity's Inspect.
  useShortcut('editor.inspect', (e) => { e.preventDefault(); setViewOpen((v) => (v === JSON_VIEW ? null : JSON_VIEW)) })
  // 0.28 W1: ⌘↵ in a Portable Text editor opens writing mode instead (the editor stops the event); none while it is open.
  const writePath = useSearchParams()[0].get(WRITE_PARAM)
  useShortcut('editor.publish', (e) => { e.preventDefault(); if (publishBlock) { if (errorCount) revealErrors(); toast.warning(publishBlock) } else if (!busy) publish() }, !writePath)

  const jumpTo = (path: string) => {
    setIssuesOpen(false)
    setViewOpen(null)
    const segs = pathSegments(path)
    touch(String(segs[0] ?? '')) // a field jumped to shows its errors, also in a new document
    // TES-826: the publish date is the footer's control, not a field of the form.
    if (footerDate && segs[0] === footerDate) { document.querySelector<HTMLElement>('[data-testid="publish-date"]')?.click(); return }
    const top = typeDef.fields.find((f) => f.name === segs[0])
    if (pageMode) setGroup('all') // every field is on the page (properties, or "more fields")
    else if (lt.on) { if (top && !lt.shows(group, top.name)) setGroup([lt.mainTab!, ...groups.map((g) => g.name)].find((t) => lt.shows(t, top.name)) ?? 'all') }
    else if (groups.length && group !== 'all' && !inGroup(top, group)) setGroup(fieldGroups(top).find((g) => groups.some((x) => x.name === g)) ?? 'all')
    const loc = segs.find((s) => typeof s === 'string' && p.locales.some((l) => l.id === s)) as string | undefined
    if (loc && loc !== effLocale) setLocale(loc)
    setFocus({ path, n: Date.now() })
    setTimeout(() => {
      let cur = segs
      let el: Element | null = null
      while (cur.length && !el) {
        const ps = cur.reduce<string>((acc, s) => (typeof s === 'number' ? `${acc}[${s}]` : acc ? `${acc}.${s}` : s), '')
        el = document.querySelector(`[data-editor-form] [data-path="${CSS.escape(ps)}"]`)
        cur = cur.slice(0, -1)
      }
      if (!el) return
      el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
      el.animate?.([{ boxShadow: '0 0 0 3px var(--ring)' }, { boxShadow: '0 0 0 3px transparent' }], { duration: 1600, easing: 'ease-out' })
      fieldControl(el)?.focus({ preventScroll: true })
    }, 80)
  }

  // TES-884: a document this tab has just created (+ New in a list, ⌘K, a template: lib/new-documents.ts) opens with the
  // cursor in its title field, wherever the field sits in the form, when the open tab shows it. Once, and never away
  // from a field or a dialog the person is already typing in; a document opened from the list (J and K) keeps the focus.
  const titleName = useMemo(() => titleFieldName(typeDef), [typeDef])
  const focusedNew = useRef<string | null>(null)
  const formShown = !!doc && inputsReady && !historyOpen && !writePath
  useEffect(() => {
    if (focusedNew.current === id || !info || !formShown) return
    focusedNew.current = id
    if (!takeNew(id) || versionMode || !titleName || !canWrite || versionLocked) return
    let frame = 0
    let tries = 0
    let done = false
    const attempt = () => {
      const el = document.querySelector(`[data-editor-form] [data-path="${CSS.escape(titleName)}"]`)
      if (!el && ++tries < 20) { frame = requestAnimationFrame(attempt); return }
      done = true
      if (!el || (isTyping(document.activeElement) && !el.contains(document.activeElement))) return
      fieldControl(el)?.focus({ preventScroll: true })
    }
    frame = requestAnimationFrame(attempt)
    return () => { cancelAnimationFrame(frame); if (!done && focusedNew.current === id) focusedNew.current = null } // cut short: the next run tries again
  }, [id, !!info, formShown]) // eslint-disable-line react-hooks/exhaustive-deps

  // TES-009: a field clicked on the website (Presentation tool). `_key` segments become indexes once the document is here.
  const focusedN = useRef(0)
  useEffect(() => {
    if (!focusRequest || !doc || focusRequest.n === focusedN.current) return
    focusedN.current = focusRequest.n
    jumpTo(indexPath(doc, focusRequest.path))
  }, [focusRequest, doc]) // eslint-disable-line react-hooks/exhaustive-deps

  // TES-247: copy fields of a translation follow its source while linked; unlinking writes `_syncUnlinked`.
  const syncFields = useMemo(() => typeDef.translationSync && docI18n
    ? Object.entries(p.translateModes[typeDef.name] ?? {}).filter(([, m]) => m === 'copy').map(([f]) => f) : [], [typeDef, docI18n, p.translateModes])
  const toggleSync = async (field: string, unlink: boolean) => {
    const cur: string[] = Array.isArray(doc?._syncUnlinked) ? doc!._syncUnlinked : []
    const next = unlink ? [...new Set([...cur, field])] : cur.filter((x) => x !== field)
    onField('_syncUnlinked', next.length ? next : undefined)
    if (!unlink) { await autosave.flush(); await reload() } // the server copies the source value back on save
  }
  // TES-514: what this document holds that the schema does not describe (not for a release's version: its own check).
  const integrity = useDocumentIntegrity(id, doc, info?.draft?._rev ?? info?.published?._rev, !versionMode)
  const formCtx = useMemo<FormContextValue | null>(() => doc && ({
    pid: p.pid, ds: p.ds, papi: p.papi, schema: p.schema, typeDef, locale: effLocale, locales: p.locales, defaultLocale: p.defaultLocale,
    issueMap: issueIndex({ errors: fieldErrors, warnings }), focus, readOnly: !canWrite || versionLocked, doc, to: p.to, oneLanguage: docI18n, setField: onField, editing: autosave.setEditing, integrity: integrity.byPath, published: !!info?.published,
    ...(syncFields.length && typeof doc._translationOf === 'string'
      ? { sync: { fields: syncFields, unlinked: Array.isArray(doc._syncUnlinked) ? doc._syncUnlinked : [], toggle: toggleSync } } : {}),
  }), [p.pid, p.ds, p.schema, effLocale, info?.validation, info?.published, fieldErrors, focus, canWrite, versionLocked, doc, syncFields, docI18n, integrity])

  // ---------------------------------------------------------------- 0.28 W1: writing mode (`?write=<fieldPath>`)
  const [, setSp] = useSearchParams()
  const location = useLocation()
  const pushedWriting = useRef(false)
  pushedWriting.current = !!(location.state as { writing?: boolean } | null)?.writing
  const docRef = useRef(doc)
  docRef.current = doc
  const loc = useMemo(() => ({ ids: p.locales.map((l) => l.id), defaultLocale: p.defaultLocale }), [p.locales, p.defaultLocale])
  const writing = writePath && doc ? ptFieldAt(typeDef, p.schema, doc, writePath, loc) : null
  const openWriting = useCallback((path: string) => {
    const already = !!new URLSearchParams(window.location.search).get(WRITE_PARAM)
    setSp((cur) => { const n = new URLSearchParams(cur); n.set(WRITE_PARAM, path); return n }, { replace: already, state: { writing: already ? pushedWriting.current : true } })
  }, [setSp])
  // Opened from this form: Back returns to it. Opened from a link or a reload: drop the parameter.
  const closeWriting = useCallback(() => {
    if (pushedWriting.current) navigate(-1)
    else setSp((cur) => { const n = new URLSearchParams(cur); n.delete(WRITE_PARAM); return n }, { replace: true })
  }, [navigate, setSp])
  const writingApi = useMemo<WritingModeApi>(() => ({
    canOpen: (path) => !!ptFieldAt(typeDef, p.schema, docRef.current, path, loc), open: openWriting, close: closeWriting,
  }), [typeDef, p.schema, loc, openWriting, closeWriting])
  useEffect(() => {
    if (!writePath || !doc || writing) return
    toast.error('This field cannot open in writing mode', { description: writePath })
    setSp((cur) => { const n = new URLSearchParams(cur); n.delete(WRITE_PARAM); return n }, { replace: true })
  }, [writePath, !!doc, !!writing]) // eslint-disable-line react-hooks/exhaustive-deps
  // Closing returns to the field in the form (its editor gets the focus).
  const lastWrite = useRef<string | null>(null)
  useEffect(() => {
    const was = lastWrite.current
    lastWrite.current = writePath
    if (!was || writePath) return
    const t = setTimeout(() => {
      let segs = pathSegments(was)
      let el: Element | null = null
      while (segs.length && !el) {
        const ps = segs.reduce<string>((acc, s) => (typeof s === 'number' ? `${acc}[${s}]` : acc ? `${acc}.${s}` : s), '')
        el = document.querySelector(`[data-editor-form] [data-path="${CSS.escape(ps)}"]`)
        segs = segs.slice(0, -1)
      }
      if (!el) return
      el.scrollIntoView({ block: 'center' })
      ;(el.querySelector('[contenteditable=true]') as HTMLElement | null)?.focus({ preventScroll: true })
    }, 60)
    return () => clearTimeout(t)
  }, [writePath])

  // TES-341: the ⌘K palette's "Recent" list (this browser, per user + project + dataset; never private types).
  const recentTitle = useRef('')
  recentTitle.current = doc ? docTitle(typeDef, doc, effLocale) : recentTitle.current
  const loaded = !!doc
  const privateDoc = !!doc && documentVisibility(typeDef, doc) === 'private' // TES-455
  const inheritedTitle = inheritedQ.data ? docTitle(typeDef, inheritedQ.data, effLocale) || info?.inheritedFrom : null
  useEffect(() => {
    if (!loaded || typeDef.visibility === 'private' || privateDoc) return
    const remember = () => rememberRecent(me?.user.id, p.pid, p.ds, { id: baseId(id), type: typeDef.name, title: recentTitle.current })
    remember()
    return remember // again on leaving, with the title as edited
  }, [loaded, privateDoc, id, typeDef.name, me?.user.id, p.pid, p.ds])

  // ---------------------------------------------------------------- TES-785: the document's actions
  // One list (lib/actions.ts) for the document menu and the ⌘K palette: the menu renders its groups, the palette lists
  // what is not disabled first. The header's panels are items of the Document panels menu (TES-792). Each keeps the
  // permission check and confirm dialog it had.
  const isTemplateDoc = doc?._template === true // TES-482
  // TES-561: a preview link shows the draft to someone without an account. Not for a version in a release (the release
  // is shared from its own page), a template, or a private type (records, never shared). TES-888: the project's Who can
  // share decides who makes one; both parts are one Share dialog.
  // TES-556: share with chosen people: documents of a type that can be private (private, or per-document visibility).
  // TES-852: any other document can be locked; its Share button shows once it is (to manage who edits).
  const lockable = !versionMode && !isTemplateDoc && !formDoc && !!access && !access.unavailable
  const canShare = !versionMode && !isTemplateDoc && !formDoc && ((typeDef.visibility === 'private' || typeDef.perDocumentVisibility === true) || (lockable && lockedDoc))
  const lockActions: ScreenAction[] = !lockable || !access || access.restricted ? []
    : access.locked ? (access.own && access.canManage ? [{ id: 'document.unlock', testId: 'menu-unlock', afterMenu: true, run: () => void locks.unlock() }] : [])
    : access.canLock ? [{ id: 'document.lock', testId: 'menu-lock', afterMenu: true, run: () => void locks.lock() }] : []
  const previewable = !versionMode && !isTemplateDoc && p.can('preview:share') && !(typeDef.visibility === 'private' && typeDef.perDocumentVisibility !== true)
  const previewSharing = usePreviewSharing(previewable)
  const canSharePreview = previewable && previewSharing.data?.canShare !== false && !!(info?.draft || info?.published)
  const openShare = () => { setShareTab(canShare && (restricted || lockedDoc || !canSharePreview) ? 'people' : 'preview'); setShareOpen(true) }
  const menuTitle = doc ? docTitle(typeDef, doc, effLocale) : ''
  const docLink = `${window.location.origin}/admin${p.to('content', typeDef.name, baseId(id))}`
  const issueCount = errors.length + warnings.length
  // TES-792: which panels keep a header button and which go into the header's Document panels menu (lib/content-screens.ts).
  const inRelease = !!persp || (docRelQ.data?.releases ?? []).some((r) => r.release.state === 'active' || r.release.state === 'scheduled')
  const sitesPicker = hasSitesPicker(typeDef, p.sites, p.project.settings)
  const panels = editorPanels({ inRelease, issues: issueCount, sites: sitesPicker })
  const inHeader = (x: PanelId) => panels.header.includes(x)
  const inspect: ScreenAction = { id: 'document.inspect', testId: 'inspect-item', run: () => setViewOpen(JSON_VIEW) }
  const viewList: ScreenAction[] = [
    ...((readOnlyView && !persp) || formDoc ? [] : [{ id: 'document.addToRelease', menuLabel: 'Release', menuOnly: !canWrite || versionMode, meta: relEntry?.release?.title ?? (info?.status === 'published' ? 'Published' : 'Draft'), testId: 'menu-release', afterMenu: true, run: () => setReleaseOpen(true) } satisfies ScreenAction]),
    { id: 'document.validation', icon: errors.length ? AlertCircle : Check, iconClassName: errors.length ? 'text-destructive' : undefined, meta: issueCount ? String(issueCount) : undefined, testId: 'menu-validation', afterMenu: true, run: () => setIssuesOpen(true) },
    { id: 'document.history', testId: 'menu-history', run: openHistory },
    { id: 'document.references', meta: refCount ? String(refCount) : undefined, testId: 'menu-links', afterMenu: true, run: () => setRefsOpen(true) },
  ]
  const viewActions = viewList.map((a) => ({ ...a, paletteOnly: true }))
  const sitesAction: ScreenAction | null = sitesPicker && doc ? { id: 'document.sites', meta: sitesLabel(doc, p.sites), testId: 'menu-sites', afterMenu: true, run: () => setSitesOpen(true) } : null
  /** The Document panels menu's items, in editorPanels' order (the palette lists them from viewActions). */
  const panelActions = (ids: PanelId[]): ScreenAction[] => ids.flatMap((x): ScreenAction[] => {
    const at = { history: 'document.history', references: 'document.references', validation: 'document.validation', release: 'document.addToRelease' } as const
    if (x in at) { const a = viewList.find((v) => v.id === at[x as keyof typeof at]); return a ? [x === 'validation' && !issueCount ? { ...a, meta: 'No issues' } : a] : [] }
    if (x === 'sites') return sitesAction ? [sitesAction] : []
    if (x === 'inspect') return [inspect]
    return []
  })
  const publishLabel = formDoc ? (info?.published ? 'Apply changes' : 'Add submission') : undefined
  const publishingActions: ScreenAction[] = versionMode ? [] : [
    { id: 'document.publish', label: scheduleAt ? (scheduledSame ? 'Scheduled' : scheduleChip ? 'Reschedule' : 'Schedule') : publishLabel, icon: scheduleAt ? CalendarClock : formDoc ? Check : undefined, disabled: publishBlock || !!busy, paletteOnly: true, run: publish },
    ...(formDoc ? [] : [{ id: 'document.unpublish', disabled: !info?.published || !canPublish, run: unpublish } satisfies ScreenAction]),
    ...(scheduling ? [{ id: 'document.schedule', label: scheduleChip ? 'Reschedule…' : undefined, disabled: (!info?.draft && !info?.published) || !canPublish, testId: 'schedule-item', run: () => openSchedule(embargoAt) } satisfies ScreenAction] : []),
    { id: 'document.discard', disabled: !(info?.draft && info?.published) || !canWrite, run: discard },
  ]
  // TES-779: pin the document to the sidebar (not a version in a release).
  const pinAction = usePinAction(p, 'document.pin', !versionMode && info ? pinTarget.doc(typeDef.name, id) : null, menuTitle)
  const documentActions: ScreenAction[] = [
    ...(pinAction ? [pinAction] : []),
    ...(!versionMode && !typeDef.singleton && canAddInStudio(typeDef, p.can) ? [{ id: 'document.duplicate', disabled: !canWrite, run: duplicate } satisfies ScreenAction] : []),
    ...(!versionMode && !isTemplateDoc && templatesFor(p, typeDef) ? [{ id: 'document.saveTemplate', disabled: !canWrite, testId: 'save-as-template', afterMenu: true, run: () => setSaveTemplateOpen(true) } satisfies ScreenAction] : []),
    ...(canShare || canSharePreview ? [{ id: 'document.share', testId: 'menu-share', afterMenu: true, run: openShare } satisfies ScreenAction] : []),
    ...lockActions,
    { id: 'document.export', testId: 'export-archive', run: async () => { await autosave.flush(); openItemsExport([id], { label: menuTitle ? `“${menuTitle}”` : 'this document', documents: true }) } },
    { id: 'document.copyLink', paletteOnly: true, run: () => void copy(docLink, 'Link copied') },
    { id: 'document.copyId', paletteOnly: true, run: () => void copy(baseId(id), 'Document ID copied') },
    ...(comments.on && !versionMode ? [{ id: 'document.comments', label: comments.open ? 'Close comments' : undefined, paletteOnly: true, run: () => comments.setOpen(!comments.open) } satisfies ScreenAction] : []),
  ]
  const visibilityActions: ScreenAction[] = !versionMode && hasDocumentVisibility(typeDef) ? [
    privateDoc ? { id: 'document.makePublic', disabled: !canPublish, testId: 'make-public', run: () => changeVisibility('public') } : { id: 'document.makePrivate', disabled: !canPublish, testId: 'make-private', run: () => changeVisibility('private') },
    ...(inheritsVisibility(typeDef) && info?.visibilitySource === 'explicit' ? [{ id: 'document.resetVisibility', disabled: !canPublish, testId: 'reset-visibility', run: () => changeVisibility(null) } satisfies ScreenAction] : []),
  ] : []
  const deleteActions: ScreenAction[] = versionMode ? [] : [{ id: 'document.delete', disabled: !canPublish, run: remove }]
  useScreenActions('editor', info && doc ? { kind: 'document', key: baseId(id), title: menuTitle || 'Untitled', actions: [...publishingActions, ...viewActions, inspect, ...(sitesAction ? [sitesAction] : []), ...documentActions, ...visibilityActions, ...deleteActions] } : null)

  // ---------------------------------------------------------------- states
  const TypeIcon = typeIcon(typeDef)
  // 0.37 (TES-373): the AI assistant panel sees the open document (context chip) and reloads it after an applied proposal.
  useAssistantDocument(doc && info && !versionMode ? { id, type: typeDef.name, typeTitle: typeDef.title ?? typeDef.name, title: docTitle(typeDef, doc, effLocale),
    flush: autosave.flush, reload: async () => { invalidateLists(); await reload() } } : null)
  // TES-776: the editor is the screen while it is open (the list beside it keeps its params); the document goes as above.
  useAssistantLocation({ screen: 'editor', label: `${typeDef.title ?? typeDef.name} editor`, params: { type: typeDef.name, locale: effLocale,
    release: relEntry?.release.id, history: historyOpen || undefined } })
  if (infoQ.error && !(versionMode && (infoQ.error as any)?.status === 404)) { // TES-010: a document that exists only in a release
    const notFound = (infoQ.error as any)?.status === 404
    if (notFound && typeDef.singleton) return (
      <EmptyState className="h-full" icon={TypeIcon} title={`${typeDef.title ?? typeDef.name} hasn’t been created in “${p.ds}” yet`}
        action={canWrite && <Button onClick={createSingleton} disabled={!!busy}>{busy ? <Loader2 className="animate-spin" /> : <FilePlus2 />}Create {typeDef.title ?? typeDef.name}</Button>}>{typeDef.description}</EmptyState>
    )
    if (notFound) return <StatePanel framed={false} className="h-full justify-center" data-state="not_found" icon={TypeIcon} title="Document not found" description="It may have been deleted, or the link is outdated." actions={<Button variant="outline" size="sm" asChild><Link to={nav.listHref}>Back to {nav.crumbs?.at(-1)?.title ?? typeDef.title ?? typeDef.name}</Link></Button>} />
    return <div className="p-6"><ErrorState error={infoQ.error} onRetry={() => infoQ.refetch()} /></div>
  }
  if (!info || !doc || !formCtx || !inputsReady) return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 items-center gap-3 border-b px-4"><Skeleton className="h-4 w-48" /></div>
      <div className="mx-auto w-full max-w-3xl space-y-8 p-8">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="space-y-2"><Skeleton className="h-4 w-28" /><Skeleton className="h-9 w-full" /></div>)}</div>
    </div>
  )

  const title = docTitle(typeDef, doc, effLocale)
  const featured = featuredImageField(typeDef) // 0.43 (TES-413): shown above the fields
  // 0.44 (TES-422): on "All fields" and on its own group (a built-in featured image: the default group), not on SEO.
  const featuredGroup = fieldGroups(featured)[0] ?? groups.find((g) => g.default)?.name ?? groups[0]?.name
  // The article layout: the image is the sidebar's (its summary), not the form's.
  const showFeatured = !!featured && featured.hidden !== true && (!groups.length || group === 'all' || group === featuredGroup) && !(group !== 'all' && lt.layout.image === featured)
  const visibleFields = lt.formFields(group, typeDef.fields.filter((f) => f.hidden !== true && f !== featured && f.name !== footerDate && (group === 'all' || lt.on || inGroup(f, group))))
  const groupErrorCount = (g: string) => errors.filter((i) => { const name = pathSegments(i.path)[0]; const top = typeDef.fields.find((f) => f.name === name); return g === 'all' || (lt.on ? !!top && lt.shows(g, top.name) : inGroup(top, g)) }).length // TES-859: on every tab the field shows on
  // The article layout: the canvas on its tab, the panels of the tab below it (or below the form) and in the sidebar.
  const canvasOpen = !!lt.canvasTab && group === lt.canvasTab
  const tabPanels = lt.panelsOn(group).map((x) => ({ ...x, fields: x.fields.filter((f) => f.name !== footerDate) })).filter((x) => x.fields.length > 0) // the publish date is the footer's
  const belowPanels = tabPanels.filter((x) => x.position === 'below')
  const sidebarPanels = tabPanels.filter((x) => x.position === 'sidebar')
  // The fields in the sidebar on this tab (a jump to one shows it): its panels', and the image except on All fields.
  const sidebarFields = new Set([...sidebarPanels.flatMap((x) => x.fields.map((f) => f.name)), ...(group !== 'all' && lt.layout.image ? [lt.layout.image.name] : [])])
  const formBusy = !writing && !view && !builtinOpen
  const sidebarOn = lt.on && (lt.layout.sidebar || sidebarPanels.length > 0) && formBusy && !pageMode
  const panelNode = (x: (typeof tabPanels)[number]) => <FieldPanel key={x.name} typeDef={typeDef} panel={x} doc={doc} onField={onField} />
  const scoreViews = views.filter((v) => typeof v.useBadge === 'function')
  const updatedAt = info.draft?._updatedAt ?? info.published?._updatedAt
  /** A menu's close hands the focus to the panel picked in it (afterMenu): the panel keeps it, not the menu's button. */
  const closeAndOpen = (e: Event) => { const open = afterMenu.current; if (open) { afterMenu.current = null; e.preventDefault(); open() } }
  const releasePicker = (readOnlyView && !persp) || formDoc ? null : <ReleasePicker id={id} type={typeDef.name} release={persp} onRelease={switchPerspective} canWrite={canWrite} flush={autosave.flush} open={releaseOpen} onOpenChange={setReleaseOpen} published={info?.status === 'published'} />
  const issuesPopover = <IssuesPopover type={typeDef.name} open={issuesOpen} onOpenChange={setIssuesOpen} errors={errors} warnings={warnings} translation={translation} onJump={jumpTo} />
  // The Document group, then the visibility and Delete (TES-792: the header's menu, after the panels).
  const documentMenu = <>
    <DropdownMenuLabel className={MENU_GROUP}>Document</DropdownMenuLabel>
    <ActionItems actions={documentActions} afterMenu={fromMenu} />
    {!versionMode && <DocumentAutomationItems type={typeDef.name} disabled={!!busy} onPick={runAuto.open} />}{/* TES-281 */}
    {!versionMode && <PluginDocumentActionItems disabled={!!busy} ctx={{ id, type: typeDef.name, typeDef, document: doc, dataset: p.ds, projectId: p.pid, flush: autosave.flush, reload: async () => { invalidateLists(); await reload() } }} />}
    {!versionMode && hasDocumentVisibility(typeDef) && <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground" data-testid="visibility-source">
        {info.visibilitySource === 'inherited' ? <>Inherited from {inheritedTitle ? `“${inheritedTitle}”` : 'a parent page'}</>
          : info.visibilitySource === 'explicit' ? (inheritsVisibility(typeDef) ? 'Set on this page' : 'Set on this document')
            : `Default of ${typeDef.title ?? typeDef.name}`} ({privateDoc ? 'private' : 'public'})
      </DropdownMenuLabel>
      <ActionItems actions={visibilityActions} />
    </>}
    {!versionMode && <><DropdownMenuSeparator />
    <ActionItems actions={deleteActions} /></>}
  </>
  return (
    <FormCtx.Provider value={formCtx}>
      <PresenceCtx.Provider value={presenceValue}>
      <CaretsCtx.Provider value={caretsValue}>
      <CommentsCtx.Provider value={versionMode ? null : comments.ctx}>
      <WritingModeCtx.Provider value={writingApi}>
      <AgentAssistProvider id={id} typeDef={typeDef} locale={effLocale} readOnly={!canWrite || versionMode} flush={autosave.flush} onApplied={async () => { invalidateLists(); await reload() }} openPanel={setPluginPanel}>
      {!formDoc && <DocumentAiActions id={id} type={typeDef.name} title={title} />}{/* TES-785: AI actions and Delegate in the palette; TES-826: none on a submission */}
      {historyOpen ? <HistoryView id={id} typeDef={typeDef} title={title} currentRev={info.draft?._rev ?? info.published?._rev} current={doc as Doc} canWrite={canWrite} onRestore={restore} onRestorePart={async (r, part) => { await restorePart(r, part) }} /> : (
      <div className="flex h-full min-w-0 flex-col" ref={setColumn}>
        {/* header */}
        {/* TES-335: a container, so the toolbar can drop its text labels in a narrow desk column and stay on one line.
            TES-350: the title block keeps at least 10rem; below that the toolbar wraps to a row of its own. */}
        <header className="@container/editor-header relative flex min-h-12 shrink-0 items-center gap-x-3 gap-y-2 border-b px-3 py-1.5 sm:flex-wrap sm:px-4">
          {(nav.crumbs || !typeDef.singleton) && <Button variant="ghost" size="icon-sm" asChild className="lg:hidden" aria-label="Back to list"><Link to={nav.listHref}><ArrowLeft /></Link></Button>}
          <DeskBackButton />{/* TES-415: show the collapsed pane next to the editor */}
          <EditorBreadcrumb className="min-w-0 flex-1 sm:min-w-40"
            crumbs={[...(nav.crumbs ? nav.crumbs.map((c) => ({ title: c.title, href: c.href, icon: c.icon ? structureIcon(c.icon) : null }))
              : [{ title: 'Content', href: p.to('content') }, { title: typeDef.title ?? typeDef.name, href: typeDef.singleton ? p.to('content') : p.to('content', typeDef.name), icon: TypeIcon }]),
              ...trail.ancestors.map((a) => ({ title: a.title || 'Untitled', href: nav.docHref(a.id, typeDef.name), icon: nav.pageIcon?.(a.id) ?? null }))]}
            page={typeDef.singleton ? undefined : title || <span className="text-muted-foreground italic">Untitled</span>}
            after={<>{isTemplateDoc ? <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md bg-primary/10 px-1.5 text-xs font-medium text-primary" data-testid="template-badge"><LayoutTemplate className="size-3" aria-hidden />Template</span> : isPrivate(typeDef) ? <PrivateBadge /> : privateDoc && <PrivateBadge kind="document" />}{canShare && restricted && <RestrictedBadge />}{lockedDoc && access && <LockBadge info={access} />}<AiProvenanceBadge id={baseId(id)} ai={info.ai} canWrite={canWrite && !versionMode} onReviewed={reload} /><AgentRunChip id={baseId(id)} /><PluginDocumentBadges id={id} type={typeDef.name} typeDef={typeDef} document={doc} locale={effLocale} /></>} />
          <div className="flex min-w-0 shrink-0 items-center gap-0.5 sm:flex-wrap" data-testid="editor-toolbar">{/* TES-517: one row at 375 px */}
            <DocumentSiteLangControls typeDef={typeDef} id={id} doc={doc} canWrite={canWrite} onField={onField} parts="lang" />
            {p.locales.length > 1 && !docI18n && localizable && <LocaleSwitcher value={effLocale} onChange={setLocale} info={{ ...info, validation: { ...info.validation, errors } }} />}
            {!readOnlyView && <AgentDocMenu typeDef={typeDef} openPanel={pluginPanel} onTogglePanel={setPluginPanel} />}{/* TES-335: AI panels live in this menu */}
            {/* The assistant opens from the top bar's Ask on every screen (the open document goes along); no second sparkle here. */}
            {/* TES-792: release and validation keep a button only while they have something to say; the rest of the panels
                open from the Document panels menu, their triggers kept below as the popovers' anchor at the header's edge,
                out of sight and out of the tab order. */}
            {inHeader('release') && releasePicker}
            {inHeader('validation') && issuesPopover}
            <span className="pointer-events-none invisible absolute right-2 bottom-0 flex h-0 w-px justify-end overflow-hidden" inert data-testid="editor-header-panels" data-collapsed="true">
              {!inHeader('release') && releasePicker}
              {!inHeader('validation') && issuesPopover}
              <ReferencedBy id={baseId(id)} ids={info.referencedBy} title={title} open={refsOpen} onOpenChange={setRefsOpen} />
              <DocumentSiteLangControls typeDef={typeDef} id={id} doc={doc} canWrite={canWrite} onField={onField} parts="sites" sites={{ open: sitesOpen, onOpenChange: setSitesOpen }} />
            </span>
            <PresenceAvatars others={presenceQ.others} label={fieldLabel} compact={phone} />{/* TES-434 */}
            {(canShare || canSharePreview) && <ShareButton id={baseId(id)} people={canShare} open={shareOpen} onOpenChange={(o) => (o ? openShare() : setShareOpen(false))} />}{/* TES-556, TES-888 */}
            {comments.on && <CommentsButton count={comments.openCount} open={comments.open} onToggle={() => comments.setOpen(!comments.open)} />}
            <DropdownMenu>
              <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Document panels and actions" data-testid="editor-panels-menu"><MoreHorizontal /></Button>
              </DropdownMenuTrigger></TooltipTrigger><TooltipContent>Document panels and actions</TooltipContent></Tooltip>
              <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-2rem)]" onCloseAutoFocus={closeAndOpen}>
                <DropdownMenuLabel className={MENU_GROUP}>Panels</DropdownMenuLabel>
                <ActionItems actions={panelActions(panels.menu.filter((x) => x !== 'plugins' && x !== 'sites' && x !== 'inspect'))} afterMenu={fromMenu} />
                {panels.menu.includes('plugins') && <PluginPanelItems type={typeDef.name} open={pluginPanel} onToggle={setPluginPanel} badgeProps={{ id, type: typeDef.name, typeDef, document: doc, locale: effLocale }} />}
                <ActionItems actions={panelActions(panels.menu.filter((x) => x === 'sites'))} afterMenu={fromMenu} />
                <DropdownMenuSeparator />
                <ActionItems actions={panelActions(['inspect'])} afterMenu={fromMenu} />
                <DropdownMenuSeparator />
                {documentMenu}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        <TypeLockNotice type={typeDef.name} title={typeDef.title} />{/* TES-684: a locked type's documents are read-only */}
        {readOnlyView && !typeLocked && <ReadOnlyLine reason={levelBlocks && access && p.can('content:write') && p.canWriteType(typeDef.name)
          ? (access.locked ? lockedLine(editorsPhrase(access.people, me?.user.id))
            : `It is shared with you at ${LEVEL_LABEL[access.level ?? 'view']}. Ask someone with full access to give you Can edit.`)
          : p.can('content:write') ? 'Your role cannot change documents of this type.' : 'Your role can read documents, not change them.'} />}
        {persp && <VersionBanner release={relEntry?.release ?? selectedRelease} inRelease={versionMode} action={relEntry?.action} canWrite={canWrite}
          onDraft={() => switchPerspective(null)}
          onAdd={() => run('add', async () => { await autosave.flush(); await releasesApi(p.pid, p.ds).putVersion(persp, id, { type: typeDef.name, from: 'draft' }); requestReplace(); invalidateReleases(qc, p.pid, p.ds) })} />}
        {remote && <RemoteChangeNotice change={remote} onDismiss={() => setRemote(null)} />}
        {conflict && canWrite && <ConflictNotice who={conflict.who} fields={conflict.items.map((c) => ({ field: c.field, label: fieldLabel(c.field) }))} onDismiss={() => setConflict(null)}
          onUseTheirs={() => { for (const c of conflict.items) { markLive(c.theirs); onField(c.field, c.theirs) } setConflict(null) }} />}
        {kept && canWrite && !versionLocked && <KeptEditsNotice edits={kept.edits} typeDef={typeDef} onRestore={restoreKept} onDiscard={discardKept} />}
        <SubmissionBar typeDef={typeDef} id={id} published={info.published} onChanged={() => { invalidateLists(); reload() }} />
        {isTemplateDoc && canWrite && !versionMode && <TemplateBanner typeDef={typeDef} id={baseId(id)} hrefFor={(tid) => nav.docHref(tid, typeDef.name)} flush={autosave.flush} />}
        {!versionMode && <DocumentTasks documentId={id} documentTitle={title} />}{/* TES-281 0.10: approval tasks */}
        {/* Field groups, then the plugins' views. TES-517 (A2): JSON and How to get are Inspect, in the document menu;
            while Inspect is open no tab is current, and any tab leads back to the fields. */}
        <div className="shrink-0 overflow-x-auto border-b px-3 sm:px-4">
            <Tabs value={builtinOpen ? '' : view ? VIEW_TAB + viewKey(view) : group} onValueChange={(v) => {
              if (v.startsWith(VIEW_TAB)) setViewOpen(v.slice(VIEW_TAB.length)); else { setViewOpen(null); setGroup(v) }
            }}>
              <TabsList variant="line" className="border-b-0 pt-1.5">
                {(groups.length ? [{ name: 'all', title: pageMode ? 'Page' : 'All fields' }, ...groups]
                  : lt.on ? [{ name: 'all', title: 'All fields' }, { name: WRITE_TAB, title: lt.canvasTab ? 'Write' : 'Editor' }] : [{ name: group, title: pageMode ? 'Page' : 'Editor' }]).map((g) => (
                  <TabsTrigger key={g.name} value={g.name} className="gap-1.5" aria-description={groupErrorCount(g.name) > 0 ? `${groupErrorCount(g.name)} error${groupErrorCount(g.name) === 1 ? '' : 's'}` : undefined}>{g.title}{'visibility' in g && g.visibility === 'private' && <PrivateIcon kind="field" inline />}{/* TES-884: the count is the tab's description ("2 errors"), so the tab keeps its name */}{groupErrorCount(g.name) > 0 && <span aria-hidden className="flex size-4 items-center justify-center rounded-full bg-destructive text-[10px] text-white" data-testid="tab-errors">{groupErrorCount(g.name)}</span>}</TabsTrigger>
                ))}
                {views.length > 0 && <span aria-hidden className="my-2.5 w-px shrink-0 self-stretch bg-border" />}
                <PluginViewTabs views={views} badgeProps={{ id, type: typeDef.name, typeDef, document: doc, locale: effLocale }} separator={false} />
              </TabsList>
            </Tabs>
          </div>
        {/* form */}
        <div className="relative flex min-h-0 flex-1">
        {/* TES-748: `relative`, so an absolutely placed control inside a field (Radix's hidden input beside a switch) is
            contained and clipped here; otherwise it overflows the panes above, and jumping to a field scrolled them. */}
        <div className={cn('relative min-h-0 flex-1 overflow-y-auto', readOnlyView && READ_ONLY_FORM)} data-editor-form data-read-only={readOnlyView || undefined} onFocusCapture={onFormFocus} onBlurCapture={onFormBlur}>
          {/* 0.28 W1: while writing mode is open it renders these fields itself (one input per field on the page) */}
          {builtinOpen && !writing && (
            <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-background/95 px-4 py-2 backdrop-blur sm:px-8" data-testid="inspect-bar">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold"><ScanSearch className="size-4 text-muted-foreground" aria-hidden />Inspect</h2>
              <Tabs value={viewOpen ?? JSON_VIEW} onValueChange={setViewOpen}>
                <TabsList aria-label="Inspect views">
                  <TabsTrigger value={JSON_VIEW} className="gap-1.5" data-testid="view-tab-json" title="The document as the API returns it"><Braces />JSON</TabsTrigger>
                  <TabsTrigger value={ACCESS_VIEW} className="gap-1.5" data-testid="view-tab-access" title="How a website or an agent reads this document"><Code2 />How to get</TabsTrigger>
                </TabsList>
              </Tabs>
              <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setViewOpen(null)} data-testid="inspect-close"><X />Close</Button>
            </div>
          )}
          {accessOpen && !writing && <DocumentAccessView id={baseId(id)} typeDef={typeDef} info={infoQ.data ?? info} release={versionMode ? persp : null} releases={docRelQ.data?.releases ?? []} />}
          {jsonOpen && !writing && <JsonView id={baseId(id)} typeDef={typeDef} info={infoQ.data ?? info} release={versionMode ? persp : null} releases={docRelQ.data?.releases ?? []} flush={autosave.flush} />}
          {view && !builtinOpen && !writing && <PluginDocumentView view={view} id={id} typeDef={typeDef} document={doc} locale={effLocale} />}
          {!writing && !view && !builtinOpen && pageMode && group === 'all' && <DocumentPage typeDef={typeDef} doc={doc} onField={onField} canWrite={canWrite && !versionLocked} />}
          {formBusy && canvasOpen && <ArticleCanvas title={lt.layout.title} lead={lt.layout.lead} body={lt.layout.body} doc={doc} onField={onField}
            below={<>
              {belowPanels.map(panelNode)}
              {visibleFields.length > 0 && <FieldPanel typeDef={typeDef} panel={{ name: 'moreFields', title: 'More fields', position: 'below', collapsed: false, fields: visibleFields }} doc={doc} onField={onField} testId="editor-panel-more" />}
              <DataIntegrityPanel typeDef={typeDef} doc={doc} integrity={integrity} readOnly={formCtx.readOnly} onField={onField} onJump={jumpTo} />
            </>} />}
          {!writing && !view && !builtinOpen && !(pageMode && group === 'all') && !canvasOpen && <form className={cn('mx-auto w-full max-w-3xl space-y-8 px-4 pt-6 sm:px-8', typeDef.tree ? 'pb-10' : 'pb-24')} onSubmit={(e) => e.preventDefault()} autoComplete="off">
            {typeDef.description && <p className="text-sm text-muted-foreground">{typeDef.description}</p>}
            {showFeatured && <FeaturedImage field={featured!} doc={doc} onField={onField} />}
            {visibleFields.length === 0 ? (showFeatured || belowPanels.length ? null : <EmptyState title="No fields in this group" />)
              : <FieldGrid fields={visibleFields} value={doc} path="" top fieldsets={typeDef.fieldsets} onFieldChange={onField} />}
            {belowPanels.length > 0 && <div className="space-y-3" data-testid="form-below">{belowPanels.map(panelNode)}</div>}
            <DataIntegrityPanel typeDef={typeDef} doc={doc} integrity={integrity} readOnly={formCtx.readOnly} onField={onField} onJump={jumpTo} />
          </form>}
          {!writing && !view && !builtinOpen && pageMode && group === 'all' && <DataIntegrityPanel className="mx-auto w-full max-w-[61rem] px-4 pb-10 sm:px-10" typeDef={typeDef} doc={doc} integrity={integrity} readOnly={formCtx.readOnly} onField={onField} onJump={jumpTo} />}
          {/* The page's images, videos, files and links in one list, right under the page */}
          {!writing && !view && !builtinOpen && pageMode && group === 'all' && <PageMedia doc={doc} />}
          {!writing && !view && !builtinOpen && typeDef.tree && <ChildPages typeDef={typeDef} id={id} lang={treeLang} hrefFor={(cid) => nav.docHref(cid, typeDef.name)} canWrite={canWrite && !versionMode} template={isTemplateDoc} wide={pageMode && group === 'all'} />}
          {/* TES-482, TES-643: a Notion-style page ends with the pages that link to it; other types have the header's Referenced by */}
          {!writing && !view && !builtinOpen && pageMode && group === 'all' && <Backlinks id={baseId(id)} title={title} afterChildren={!!typeDef.tree} />}
        </div>
        {sidebarOn && (
          <EditorSidebar title={typeDef.title ?? typeDef.name} columnWidth={columnWidth} other={!!pluginPanel || comments.open}
            errorCount={errors.filter((i) => sidebarFields.has(String(pathSegments(i.path)[0] ?? ''))).length}
            fields={sidebarFields} formProps={{ 'data-read-only': readOnlyView || undefined, onFocusCapture: onFormFocus, onBlurCapture: onFormBlur }} className={cn(readOnlyView && READ_ONLY_FORM)}>
            <SummaryPanel typeDef={typeDef} id={id} doc={doc} info={info} image={group === 'all' ? null : lt.layout.image} body={lt.layout.body} onField={onField} locale={effLocale}
              scheduledAt={scheduleChip?.runAt ?? null} views={scoreViews} onOpenView={(k) => setViewOpen(k)} />
            {sidebarPanels.map(panelNode)}
          </EditorSidebar>
        )}
        <PluginPanelAside open={pluginPanel} onClose={() => setPluginPanel(null)} id={id} typeDef={typeDef} document={doc} locale={effLocale} />
        <EditorCommentsPanel state={comments} typeDef={typeDef} onJumpField={jumpTo} doc={doc} />
        </div>
        {/* TES-559: near the publish controls while the embargo is ahead */}
        {embargoAt && embargoField && (
          <EmbargoNotice until={embargoAt} field={embargoField.title ?? embargoField.name} scheduledAt={pendingPublish}
            onSchedule={scheduling && canPublish && !typeLocked ? () => openSchedule(embargoAt) : undefined} />
        )}
        {/* footer */}
        <footer data-testid="editor-footer" className="@container/editor-footer flex shrink-0 flex-wrap items-center gap-3 border-t bg-background/95 px-3 py-2 backdrop-blur sm:px-4">
          {/* TES-825: in a release the header's picker and the banner say so; the footer adds no third mark. */}
          {!versionMode && <StatusBadge status={info.status} />}
          <SaveIndicator state={autosave.state} savedAt={autosave.savedAt} updatedAt={updatedAt} compact />
          <DocumentInfoButton id={id} info={info} typeDef={typeDef} doc={doc} />{/* 0.29: in the footer, so the header stays on one line */}
          <ScheduleChip id={id} canPublish={canPublish} />
          <div className="flex-1" />
          <PreviewButton typeDef={typeDef} id={id} doc={doc} locale={effLocale} onInspect={() => setViewOpen(JSON_VIEW)} />
          {!versionMode && dates.published && <PublishDateControl field={dates.published} value={doc?.[dates.published.name]} disabled={!canWrite || !!busy} onChange={(v) => onField(dates.published!.name, v)} />}
          <div className="ml-auto flex items-center">{/* stays at the right edge when a narrow footer wraps it to a second row */}
            <AssistantDockButton />
            {versionMode ? <Button size="sm" variant="outline" asChild><Link to={p.to('releases', persp!)}><Layers2 />Open release</Link></Button> : readOnlyView ? null : (
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={publishBlock ? 0 : -1} onClick={() => { if (publishBlock && errorCount) revealErrors() }} onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && publishBlock && errorCount) { e.preventDefault(); revealErrors() } }} className="rounded-l-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                  <Button size="sm" variant={publishIdle ? 'outline' : 'default'} className="rounded-r-none" onClick={publish} disabled={!!publishBlock || !!busy} data-testid="publish-button" data-mode={scheduleAt ? 'schedule' : 'publish'}>
                    {busy === 'publish' ? <Loader2 className="animate-spin" /> : errors.length ? <CircleAlert /> : scheduleAt ? <CalendarClock /> : formDoc ? <Check /> : <Upload />}{scheduleAt ? (scheduledSame ? 'Scheduled' : scheduleChip ? 'Reschedule' : 'Schedule') : publishLabel ?? 'Publish'}
                    {!scheduleAt && dates.updated && minorChange && <span className="rounded bg-primary-foreground/20 px-1 text-[10px] leading-4 font-normal" data-testid="minor-badge">minor</span>}
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent className="max-w-64">{publishBlock || <span className="flex items-center gap-2">{scheduleAt ? `Publish ${formatInZone(scheduleAt)}` : formDoc ? (info.published ? 'Make your edits the submission' : 'Add it to Submissions') : minorChange && dates.updated ? 'Publish as a minor change (the updated date stays)' : 'Publish changes'} <ShortcutKeys id="editor.publish" /></span>}</TooltipContent>
            </Tooltip>
            )}
            {!versionMode && <DropdownMenu>
              {/* TES-748: the Studio's overflow affordance (⋯), as everywhere else. TES-792: the publishing actions only;
                  the document's own are in the header's menu. */}
              <DropdownMenuTrigger asChild><Button size="icon-sm" variant={publishIdle || versionMode || readOnlyView ? 'outline' : 'default'} className={cn(readOnlyView ? undefined : 'rounded-l-none', readOnlyView ? undefined : publishIdle || versionMode ? '-ml-px' : 'border-l border-primary-foreground/20')} aria-label="More document actions" title="More document actions" disabled={!!busy} data-testid="publish-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" className="w-60" onCloseAutoFocus={closeAndOpen}>
                <DropdownMenuLabel className={MENU_GROUP}>{formDoc ? 'Changes' : 'Publishing'}</DropdownMenuLabel>
                <ActionItems actions={publishingActions} afterMenu={fromMenu} />
                {dates.updated && <DropdownMenuCheckboxItem checked={minorChange} onCheckedChange={(v) => setMinorChange(v === true)} onSelect={(e) => e.preventDefault()} disabled={!canPublish || !!scheduleAt} data-testid="minor-change">Minor change (keep the updated date)</DropdownMenuCheckboxItem>}
              </DropdownMenuContent>
            </DropdownMenu>}
          </div>
        </footer>
      </div>)}
      <ShareDialog open={shareOpen} onOpenChange={setShareOpen} tab={shareTab} onTabChange={setShareTab}
        people={canShare ? { id: baseId(id), typeTitle: typeDef.title ?? typeDef.name } : null}
        preview={canSharePreview ? { target: { kind: 'document', id: baseId(id), title, type: typeDef.name }, before: autosave.flush } : null} />
      {templatesFor(p, typeDef) && <SaveAsTemplateDialog typeDef={typeDef} id={baseId(id)} title={title} open={saveTemplateOpen} onOpenChange={setSaveTemplateOpen} hrefFor={(tid) => nav.docHref(tid, typeDef.name)} flush={autosave.flush} />}
      <DocumentScheduleDialog id={id} open={scheduleOpen} onOpenChange={setScheduleOpen} hasDraft={!!infoQ.data?.draft} published={!!infoQ.data?.published} flush={autosave.flush} initial={scheduleInitial}
        correctionsLog={!!logField} onScheduled={() => void reload()} />
      <DocumentAutomationDialog automation={runAuto.picked} documentId={id} documentTitle={title} onClose={runAuto.close} flush={autosave.flush} />{/* TES-281 */}
      {logField && whatChanged.dialog}{/* TES-567: "What changed?" */}
      {writing && writePath && (
        <WritingMode path={writePath} field={writing.field} value={writing.value} typeDef={typeDef} id={id} doc={doc} onField={onField} onClose={closeWriting}
          readOnly={formCtx.readOnly || writing.field.readOnly === true || (!!formCtx.sync?.fields.includes(String(pathSegments(writePath)[0])) && !formCtx.sync.unlinked.includes(String(pathSegments(writePath)[0])))}
          onChange={(v) => { const r = setAtPath(docRef.current ?? doc, writePath, v, p.defaultLocale); onField(r.name, r.value) }}
          status={<SaveIndicator state={autosave.state} savedAt={autosave.savedAt} updatedAt={updatedAt} />} />
      )}
      </AgentAssistProvider>
      </WritingModeCtx.Provider>
      </CommentsCtx.Provider>
      </CaretsCtx.Provider>
      </PresenceCtx.Provider>
    </FormCtx.Provider>
  )
}

/** TES-748: the label of a group in the document menu. */
const MENU_GROUP = 'px-2 pt-1.5 pb-0.5 text-xs font-normal text-muted-foreground'

interface RemoteChange { who: string; kind: string; at: string; kept: boolean; /** TES-434: the changed fields' labels */ fields?: string[] }
/** TES-434: the fields every version has (taken from the server as they are; never merged). */
const SYSTEM_FIELDS = ['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_originalId']

/** TES-008: a quiet bar under the header when someone else changed the open document. */
/** TES-429: edits kept on this device when the session ended before they were saved. */
function KeptEditsNotice({ edits, typeDef, onRestore, onDiscard }: { edits: UnsavedEdits; typeDef: TypeDef; onRestore: () => void; onDiscard: () => void }) {
  const names = Object.keys(edits.fields).map((k) => typeDef.fields.find((f) => f.name === k)?.title ?? k)
  const at = new Date(edits.at).toISOString()
  return (
    <div data-testid="kept-edits" role="status" aria-live="polite"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b bg-amber-50 px-3 py-2 text-xs text-amber-950 sm:px-4 dark:bg-amber-950/40 dark:text-amber-100 animate-in fade-in slide-in-from-top-1 motion-reduce:animate-none">
      <History className="size-3.5 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">
        <span className="font-medium">Unsaved changes from before you were signed out</span>{' '}
        ({names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')}, <TimeAgo date={at} />).
      </p>
      <div className="flex shrink-0 gap-1.5">
        <Button variant="ghost" size="sm" className="h-7 text-current hover:bg-amber-100 dark:hover:bg-amber-900/60" onClick={onDiscard}>Discard</Button>
        <Button size="sm" className="h-7" onClick={onRestore} data-testid="kept-edits-restore">Restore</Button>
      </div>
    </div>
  )
}

/** TES-820: inputs of a read-only editor look read-only (muted, no shadow), not like fields waiting for text. */
const READ_ONLY_FORM = '[&_input[readonly]]:bg-muted/40 [&_input[readonly]]:shadow-none [&_textarea[readonly]]:bg-muted/40 [&_textarea[readonly]]:shadow-none [&_[contenteditable=false]]:cursor-default'

/** TES-852: why a locked document is read-only, and how to get access ("Locked: only Mira and 1 other can edit it …"). */
function lockedLine(phrase: string): string {
  const who = phrase.startsWith('Only') ? phrase.charAt(0).toLowerCase() + phrase.slice(1) : `only ${phrase}`
  return `Locked: ${who} it${phrase.includes('project admins') ? '' : ' (and project admins)'}. Ask someone with full access, or a project admin, for Can edit.`
}

/** TES-820: the one line a read-only editor shows, above the fields. */
function ReadOnlyLine({ reason }: { reason: string }) {
  return (
    <div role="status" data-testid="editor-read-only" className="flex shrink-0 items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground sm:px-4">
      <Eye className="size-3.5 shrink-0" aria-hidden /><p className="min-w-0 flex-1"><span className="font-medium text-foreground">Read only.</span> {reason}</p>
    </div>
  )
}

function RemoteChangeNotice({ change, onDismiss }: { change: RemoteChange; onDismiss: () => void }) {
  return (
    <div data-testid="remote-change" data-kept={change.kept || undefined} role="status" aria-live="polite"
      className="flex shrink-0 items-center gap-2 border-b bg-sky-50 px-3 py-1.5 text-xs text-sky-900 sm:px-4 dark:bg-sky-950/40 dark:text-sky-100 animate-in fade-in slide-in-from-top-1 motion-reduce:animate-none">
      <RefreshCw className="size-3.5 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">
        <span className="font-medium">{change.who}</span>{' '}
        {change.kept ? 'changed this document while you were editing. Your edits are kept and saved on top of it.' : <>updated this document · <TimeAgo date={change.at} /></>}
        {!!change.fields?.length && <span className="text-sky-800/80 dark:text-sky-200/80" data-testid="remote-change-fields"> · {change.fields.length > 3 ? `${change.fields.slice(0, 3).join(', ')} and ${change.fields.length - 3} more` : change.fields.join(', ')}</span>}
      </p>
      <Button variant="ghost" size="icon-sm" className="-my-1 size-6 shrink-0 text-current hover:bg-sky-100 dark:hover:bg-sky-900/60" aria-label="Dismiss" onClick={onDismiss}><X className="size-3.5" /></Button>
    </div>
  )
}

/** `compact` (the editor footer): below 576 px of footer width the label is for screen readers only, so the footer keeps one row. */
function SaveIndicator({ state, savedAt, updatedAt, compact }: { state: string; savedAt: number | null; updatedAt?: string; compact?: boolean }) {
  const label = state === 'saving' ? 'Saving…' : state === 'dirty' ? 'Unsaved changes' : state === 'error' ? 'Save failed — retrying on next edit'
    : state === 'offline' ? 'Offline · changes kept, saving when back' // TES-434
    : savedAt ? `Saved · ${ago(new Date(savedAt).toISOString())}` : updatedAt ? `Edited ${ago(updatedAt)}` : ''
  return (
    <span data-testid="save-indicator" data-state={state} className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite" title={updatedAt ? fullDate(updatedAt) : undefined}>
      {state === 'saving' ? <Loader2 className="size-3 animate-spin" /> : state === 'error' ? <AlertCircle className="size-3 text-destructive" /> : state === 'offline' ? <CloudOff className="size-3 text-amber-600" /> : state === 'dirty' ? <span className="size-1.5 rounded-full bg-amber-500" /> : <Check className="size-3" />}
      <span className={compact ? 'sr-only @xl/editor-footer:not-sr-only @xl/editor-footer:truncate' : 'truncate'}>{label}</span>
    </span>
  )
}

/** The editing language of a document with localized fields: the shared LocalePicker, with each language's state. */
function LocaleSwitcher({ value, onChange, info }: { value: string; onChange: (l: string) => void; info: DocInfo }) {
  const p = useProject()
  const state = (loc: string): LocaleState => {
    const all = [...info.validation.errors, ...info.validation.warnings].filter((i) => i.path.split('.').includes(loc))
    const lv = all.some((i) => i.level === 'error') ? 'error' : all.length ? 'warning' : 'ok'
    return lv === 'ok' ? { dot: TONE_DOT.ok, label: 'complete' } : lv === 'warning' ? { dot: TONE_DOT.warn, label: 'missing translations' } : { dot: TONE_DOT.bad, label: 'has errors' }
  }
  return <LocalePicker value={value} onChange={onChange} label="Editing locale" title={`Editing ${p.locales.find((l) => l.id === value)?.title ?? value}`} state={state} />
}

function IssuesPopover({ type, open, onOpenChange, errors, warnings, translation, onJump }: { type: string; open: boolean; onOpenChange: (o: boolean) => void; errors: ValidationIssue[]; warnings: ValidationIssue[]; translation: ValidationIssue[]; onJump: (path: string) => void }) {
  const p = useProject()
  const n = errors.length + warnings.length
  // TES-164: missing translations per locale (the path ends in the locale), in project locale order.
  const missing = p.locales.map((l) => ({ locale: l, issues: translation.filter((i) => i.code === 'missing_translation' && pathSegments(i.path).at(-1) === l.id) })).filter((x) => x.issues.length)
  const reshape = translation.filter((i) => i.code === 'localization_shape')
  const incomplete = missing.map((x) => x.locale.id.toUpperCase()).join(', ')
  const localeIds = p.locales.map((l) => l.id)
  // TES-472: the field's title first (as the form labels it). TES-748: the path only for people who work on the schema;
  // everyone gets it on hover. TES-884: a required field reads "Byline is required" (its title), never the server's
  // hint, which names the field by its path for agents.
  const dev = p.can('schema:write')
  const item = (i: ValidationIssue, k: number) => { const label = issueFieldLabel(i.path, type, p.schema, localeIds); return (
    <li key={k} data-testid="validation-issue">
      <button type="button" onClick={() => onJump(i.path)} title={i.path || undefined} className="flex w-full items-start gap-2.5 rounded-md p-2 text-left hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        {i.level === 'error' ? <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />}
        <span className="min-w-0"><span className="block text-sm font-medium" data-testid="validation-issue-field">{label}</span><span className="block text-sm" data-testid="validation-issue-message">{issueText(i, label)}</span>{i.hint && i.code !== 'required' && <span className="block text-xs text-muted-foreground">{i.hint}</span>}{i.path && dev && <span className="block truncate font-mono text-xs text-muted-foreground/80" data-testid="validation-issue-path">{i.path}</span>}</span>
      </button>
    </li>
  ) }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className={cn('gap-1.5 px-2', errors.length ? 'text-destructive' : warnings.length ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground')} aria-label={`Validation: ${errors.length} errors, ${warnings.length} warnings`}>
          {errors.length ? <AlertCircle /> : warnings.length ? <CircleAlert /> : <Check />}{n > 0 && <span className="tabular-nums">{n}</span>}
        </Button>
      </PopoverTrigger></TooltipTrigger><TooltipContent>Validation{incomplete && ` · ${incomplete} incomplete`}</TooltipContent></Tooltip>
      <PopoverContent align="end" className="w-96 p-0">
        <div className="border-b px-3 py-2.5"><p className="text-sm font-medium">Validation</p><p className="text-xs text-muted-foreground">{n ? 'Click an issue to jump to the field.' : 'No issues — ready to publish.'}</p></div>
        {n > 0 && <ul className="max-h-96 space-y-0.5 overflow-y-auto p-1.5">{errors.map(item)}{warnings.map(item)}</ul>}
        {(missing.length > 0 || reshape.length > 0) && (
          <div className="space-y-1.5 border-t bg-muted/30 px-3 py-2.5">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Languages className="size-3.5" />Translations{incomplete && <span className="font-normal">· {incomplete} incomplete</span>}</p>
            {missing.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {missing.map(({ locale, issues }) => (
                  <Tooltip key={locale.id}><TooltipTrigger asChild>
                    <button type="button" onClick={() => onJump(issues[0].path)} className="inline-flex h-6 items-center gap-1.5 rounded-md border bg-background px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                      <span className="size-1.5 rounded-full bg-amber-500" /><span className="font-semibold uppercase">{locale.id}</span><span className="tabular-nums">{issues.length} missing</span>
                    </button>
                  </TooltipTrigger><TooltipContent>{locale.title}: jump to the first untranslated field</TooltipContent></Tooltip>
                ))}
              </div>
            )}
            {reshape.length > 0 && <button type="button" onClick={() => onJump(reshape[0].path)} className="block text-left text-xs text-muted-foreground hover:text-foreground">{reshape.length} value{reshape.length === 1 ? '' : 's'} stored in the wrong localization shape; normalized on the next save.</button>}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
