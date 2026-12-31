// separe/studio: typings for Studio plugin modules (TES-071, apiVersion 1).
// At runtime a plugin imports `@separecms/studio` (resolved by the Studio's import map, sharing the Studio's React);
// for type checking add `/// <reference types="separe/studio-env" />` or import types from 'separe/studio'.
import type { ComponentType, ReactNode } from 'react'
import type { FieldDef, TypeDef } from './schema.js'

export const apiVersion: 1

export interface WidgetProps<T = any> {
  field: FieldDef & Record<string, any>
  value: T
  onChange(value: T | undefined): void
  /** Path of the value in the document, e.g. `seo.title` or `title.en`. */
  path: string
  /** DOM id for the input (the field label points at it). */
  id: string
  readOnly?: boolean
  level?: number
}

export interface FieldComponentProps<T = any> extends WidgetProps<T> {
  /** Render the built-in input, optionally with overridden props (wrap instead of replace). */
  renderDefault(overrides?: Partial<WidgetProps<T>>): ReactNode
}

export type IconRef = string | ComponentType<{ className?: string }>

export interface DocumentActionContext {
  id: string
  type: string
  typeDef: TypeDef
  document: Record<string, any>
  dataset: string
  projectId: string
  flush(): Promise<boolean>
  reload(): Promise<void>
}

/**
 * Which document types an editor entry shows on: type names (empty or absent: every type), or (0.54) a function of the
 * expanded type, the plugin's effective options and the project (its settings hold the permalinks). Keep it cheap.
 */
export type TypesFilter = string[] | ((typeDef: TypeDef, ctx: { options: Record<string, unknown>; project: { id: string; name: string; settings: Record<string, any> } }) => boolean)

export interface DocumentAction {
  name: string
  title: string
  icon?: IconRef
  types?: TypesFilter
  tone?: 'default' | 'destructive'
  disabled?(ctx: DocumentActionContext): boolean
  run(ctx: DocumentActionContext): void | Promise<void>
}

export interface DocumentPanelProps { id: string; document: Record<string, any>; typeDef: TypeDef; locale: string }
export interface DocumentPanel {
  name: string; title: string; icon?: IconRef; types?: TypesFilter; component: ComponentType<DocumentPanelProps>
  /** A count beside the panel's item in the editor's Document panels menu, e.g. open issues (a React hook like DocumentBadge.useBadge; null shows nothing). */
  useBadge?(props: DocumentBadgeProps): DocumentBadgeDescription | null
}
/** The project sidebar's sections (2026-11-16). A tool without one, or with another value, sits in Developer. */
export type NavSection = 'content' | 'work' | 'insights' | 'developer'
export interface Tool {
  name: string; title: string; icon?: IconRef; component: ComponentType<{ plugin: string }>
  /** The sidebar section the tool's entry sits in; default 'developer'. Ignored while the tool is a tab of its parent. */
  section?: NavSection
  /**
   * "<plugin>/<tool>" of another tool: this tool becomes a tab of that tool's page instead of a sidebar entry, while
   * that tool's plugin is on (otherwise it keeps its own entry). One level: a parent cannot itself be a tab.
   */
  parent?: string
  /** The label of this tool's own tab when other tools are tabs of it (default: `title`). */
  tabTitle?: string
}
/**
 * TES-518: the Studio side of a plugin's dashboard widget. The server definition (`dashboardWidgets` on definePlugin)
 * gives its scope, title, width, settings and data; this draws it. `name` matches the server widget's name (its id is
 * `<plugin>.<name>`); `scope` narrows the entry to one dashboard when the plugin has widgets of the same name in several.
 * The host loads `data` (the server provider's answer) and draws the card with the widget's title.
 */
export interface DashboardWidgetProps {
  plugin: string
  /** `<plugin>.<name>` */
  id: string
  scope: 'instance' | 'organization' | 'project'
  /** The organization or project id; null on the instance dashboard. */
  scopeId: string | null
  /** The placed widget's settings: the schema's defaults with what a project admin set on top (TES-725). */
  settings: Record<string, unknown>
  /** What the server's data provider returned (undefined for a widget without one). */
  data: unknown
  /** Load the data again. */
  refresh: () => void
}
export interface DashboardWidget {
  name: string; scope?: 'instance' | 'organization' | 'project'; component: ComponentType<DashboardWidgetProps>
  /** An icon name from `icons` (`'Search'`) or a component, for the card's title row (default: the plugin icon). */
  icon?: string | ComponentType<{ className?: string }>
  /** On the project dashboard: a link in the card's title row to one of the plugin's Studio tools (`tool`: its name; `label` defaults to "Open"). */
  link?: { tool: string; label?: string }
}

// 0.20: ✨ assist actions (items in the AI assist menus of fields and documents, reviewed as a diff).
export interface AssistTarget {
  kind: 'field' | 'document'
  documentId: string
  type: string
  typeDef: TypeDef
  /** The document as the editor shows it (unsaved edits included). */
  document: Record<string, any>
  /** The locale to write: the field's locale for localized fields, else the editor's locale. */
  locale: string
  /** Field menus: the path without the locale (`seo.metaDescription`), the field and its widget kind. */
  path?: string
  field?: FieldDef
  fieldKind?: string
  localized?: boolean
  /** Open one of this plugin's document panels by name. */
  openPanel(name: string): void
  /** The server's LLM: whether one is configured, and its model. */
  llm: { available: boolean; model: string | null }
  /** This plugin's effective options (secrets masked). */
  options: Record<string, unknown>
}
export interface AssistChange { path: string; label: string; before: unknown; after: unknown; documentId?: string; created?: boolean }
export interface AssistProposal {
  changes: AssistChange[]
  model?: string | null
  usage?: { inputTokens?: number; outputTokens?: number }
  /** One line under the diff. */
  note?: string
  /** Write the proposal to the draft; the Studio reloads the document afterwards. */
  accept(): Promise<unknown>
  /** Forget it (Reject, or the dialog closed). */
  discard?(): void | Promise<void>
}
export interface AssistItem {
  key: string
  title: string
  icon?: IconRef
  hint?: string
  disabled?: boolean
  /** Ask for text first; the answer is passed to run(). */
  input?: { label?: string; placeholder?: string }
  /** Produce a proposal (after the Studio saved pending edits). */
  run?(input?: string): Promise<AssistProposal>
  /** Instead of run (e.g. open a panel). */
  onSelect?(): void
  /** A submenu. */
  children?: AssistItem[]
}
export interface AssistAction {
  name: string
  types?: TypesFilter
  /** Synchronous and cheap: does the plugin have items for this target? Decides whether the ✨ button shows. */
  appliesTo?(target: AssistTarget): boolean
  /** A React hook, called while the menu is open. */
  useItems(target: AssistTarget): { items: AssistItem[]; loading?: boolean; error?: unknown; label?: string }
}

/** 0.28: props of a plugin's Portable Text block preview. */
export interface PortableTextBlockPreviewProps {
  /** The block object as stored (`_type`, `_key` and its fields). */
  value: Record<string, any>
  /** The member's schema: name, type, title and resolved fields. */
  schemaType: { name: string; type: string; title: string; description?: string; fields: FieldDef[]; options?: Record<string, any> }
  /** The block is selected in the editor. */
  focused: boolean
  readOnly: boolean
  /** Open the block's form in the side sheet. */
  onEdit(): void
  /** The built-in preview, to wrap or fall back to. */
  renderDefault(): ReactNode
}
/** 0.28: how the editor shows and offers a Portable Text block type. The type itself comes from the schema. */
export interface PortableTextBlock {
  /** The member type name (`_type`), e.g. `youtube`. */
  type: string
  icon?: IconRef
  /** Replaces the built-in preview inside the block's frame; a crash falls back to the built-in preview. */
  preview?: ComponentType<PortableTextBlockPreviewProps>
  /** A default insert-menu group (when the field declares no `options.insertMenu.groups`) and a grid-view picture URL. */
  insertMenu?: { group?: string; image?: string }
}

// 2026-11-22: previews of array items outside rich text.

/** Props of a plugin's preview of an array item: a page-builder section card, or a row of any list of objects. */
export interface ArrayItemPreviewProps {
  /** The item as stored (`_type`, `_key` and its fields). */
  value: Record<string, any>
  /** The member's schema: name, type, title and resolved fields. */
  schemaType: { name: string; type: string; title: string; description?: string; fields: FieldDef[]; options?: Record<string, any> }
  /** The item's layout variant (its `variant` field with a list), or null. */
  variant: { value: string; title: string } | null
  /** Hidden from the site: `_hidden === true` (a schedule window does not count). */
  hidden: boolean
  /** Its position in the list (0-based) and the list's length. */
  index: number
  count: number
  readOnly: boolean
  /** Open the item's form (expands the card). */
  onEdit(): void
  /** The built-in summary (icon, title and the first fields), to wrap or fall back to. */
  renderDefault(): ReactNode
}
/** 2026-11-22: how a list of objects (a page builder) shows an item of a type. The type itself comes from the schema. */
export interface ArrayItemPreview {
  /** The member type name (`_type`), e.g. `pricingTable`. */
  type: string
  /** The card header's icon. */
  icon?: IconRef
  /** Shown inside the collapsed card, under the Studio's header; a crash falls back to the built-in summary. */
  preview?: ComponentType<ArrayItemPreviewProps>
}

// 0.30: media library and document extension points.

/** The media library's asset kinds. */
export type MediaAssetKind = 'image' | 'vector' | 'pdf' | 'document' | 'video' | 'audio' | 'archive' | 'other'
/** An asset document as the media library lists it (`_id`, `_type`, `url`, `kind`, `mimeType`, `altText`, `source`, …). */
export type StudioAsset = Record<string, any> & { _id: string; _type: string; url: string | null; kind?: MediaAssetKind; mimeType?: string }

export interface MediaActionContext {
  projectId: string
  dataset: string
  /** Toolbar actions: empty. Selection actions: the selected assets of the action's `kinds`. */
  assets: StudioAsset[]
  /** Refresh the media library (lists, the open asset, image fields that show it). */
  reload(): Promise<void>
}
export interface MediaActionDialogProps extends MediaActionContext { onClose(): void }
/** 0.30: an action in Media: a button next to Upload (`toolbar`) or an item in the ⋯ menu of the bar shown while assets are selected (`selection`). */
export interface MediaAction {
  name: string
  title: string
  icon?: IconRef
  placement: 'toolbar' | 'selection'
  /** Selection actions: the asset kinds it applies to (default: all); hidden when no selected asset matches. */
  kinds?: MediaAssetKind[]
  disabled?(ctx: MediaActionContext): boolean
  /** Do the work; a rejected promise shows an error toast naming the plugin. */
  run?(ctx: MediaActionContext): void | Promise<void>
  /** Or a dialog: rendered (render an open `Dialog`) until it calls `onClose()`. */
  dialog?: ComponentType<MediaActionDialogProps>
}

export interface AssetPanelProps {
  asset: StudioAsset
  /** The detail is read-only here (a picker, or no `assets:write`). */
  readOnly: boolean
  reload(): Promise<void>
  /**
   * TES-547: tell the detail that the file was saved as a new version (a new asset id, e.g. after ctx.assets.replace),
   * so it opens that version.
   */
  replaced(newId: string): void
  /**
   * TES-837: join the page's one Save. Side sections (`placement: 'side'`) get it where the person may change the file;
   * tabs and read-only views do not. Call it with the section's unsaved changes whenever they change, and with `null`
   * when there are none. While a section has changes, **Save changes**, ⌘S, Reset and the unsaved-changes guard cover
   * them. A section that saves on its own ignores it.
   */
  setPending?(pending: AssetPanelPending | null): void
  /** The page is saving (disable the section's inputs). */
  saving?: boolean
}
/**
 * TES-837: a side section's unsaved changes, given to `setPending`. Save calls `save()` after the core details are
 * written; when it resolves the section counts as clean (update your own baseline inside `save`). A rejection keeps the
 * changes pending and shows the error with the section's name. Reset calls `reset()`.
 */
export interface AssetPanelPending {
  save(): Promise<void>
  reset(): void
}
/**
 * A section of a media file's details (Media › file, the quick look of image fields and pickers). TES-837: core
 * sections and plugin panels share one registry: `placement` `tab` (default) is a tab under the preview, `side` a card
 * in the side column with the metadata; `order` sorts within the placement (core sections use 10 to 60, plugins
 * default to 100); `kinds` limits it to asset kinds; `permission` hides it from people without that permission.
 */
export interface AssetPanel {
  name: string; title: string; icon?: IconRef; kinds?: MediaAssetKind[]; component: ComponentType<AssetPanelProps>
  placement?: 'tab' | 'side'
  order?: number
  permission?: string
}

/** TES-837: the metadata fields of a media file that an AI action fills (`altText`: every language; `source`: its name and URL). */
export type AssetMetadataField = 'altText' | 'title' | 'description' | 'tags' | 'creditLine' | 'source' | 'license' | 'hotspot'

/** What an AI action works on: the file, the person's current (maybe unsaved) values and what to fill. */
export interface AssetAiTarget {
  projectId: string
  dataset: string
  asset: StudioAsset
  kind: MediaAssetKind
  /** The project's locales, default first. */
  locales: string[]
  /** `altText`: the languages to write (all, one from a field's ✨ menu, or the empty ones for "Fill missing metadata"). */
  altTextLocales: string[]
  /** The fields asked for (a subset of the action's `fills`). */
  fields: AssetMetadataField[]
  /** The values in the form now, unsaved edits included. */
  values: AssetAiValues
  /** True for "Fill missing metadata": fill empty fields only. */
  missingOnly: boolean
}

/** Proposed or current values: `altText` per language (locale → text); `hotspot` as fractions. */
export interface AssetAiValues {
  altText?: Record<string, string>
  title?: string
  description?: string
  tags?: string[]
  creditLine?: string
  source?: { name?: string; url?: string }
  license?: string
  hotspot?: { x: number; y: number; width: number; height: number } | null
}

/** What `run` resolves with: a proposal per field, nothing saved; the person accepts or rejects each field. */
export interface AssetAiProposal { values: AssetAiValues; model?: string | null; note?: string }

/**
 * TES-837: an AI action on a media file, in the file's ✨ menus (the AI menu of the details, and the ✨ of each field it
 * fills). Its proposal is shown as a diff per field; accepted values go into the form and Save writes them. Hidden while
 * the AI module is off (`module`, default `ai`), from people without `permission` (default `ai:use`) and for other kinds.
 */
export interface AssetAiAction {
  name: string
  title: string
  icon?: IconRef
  /** Asset kinds it applies to (default: all). */
  kinds?: MediaAssetKind[]
  /** The fields it fills. */
  fills: AssetMetadataField[]
  permission?: string
  module?: string
  /** Sorts the actions (core: 10 to 50; plugins default to 100). "Fill missing metadata" uses the first action per field. */
  order?: number
  /** Make the proposal; nothing may be saved. A rejection shows its error and hint. */
  run(target: AssetAiTarget): Promise<AssetAiProposal>
}

export interface AssetSourceProps {
  /** `image` for image fields and galleries, `file` for file and link fields. */
  kind: 'image' | 'file'
  /** The field's `options.accept`, if any. */
  accept?: string
  /** The picker takes several assets (galleries): call `onSelect` once per asset; each joins the selection. */
  multiple: boolean
  /** Hand an asset that is in the media library to the field (the picker closes, or a gallery adds it to its selection). */
  onSelect(asset: StudioAsset): void
  onClose(): void
}
/** 0.30: a tab in the asset picker of image, file and gallery fields (Sanity's asset sources). */
export interface AssetSource { name: string; title: string; icon?: IconRef; kinds: ('image' | 'file')[]; component: ComponentType<AssetSourceProps> }

/** The document as the editor shows it (unsaved edits included). */
export interface DocumentBadgeProps { id: string; type: string; typeDef: TypeDef; document: Record<string, any>; locale: string }
export interface DocumentBadgeDescription { label: string; /** Tooltip text. */ title?: string; tone?: 'default' | 'success' | 'warning' | 'danger' }
/** 0.30: a badge after the document title in the editor header (Sanity's document badges). */
export interface DocumentBadge {
  name: string
  types?: TypesFilter
  /** A React hook (it may call useQuery); return null to show nothing. */
  useBadge(props: DocumentBadgeProps): DocumentBadgeDescription | null
}

export interface DocumentViewProps {
  id: string; document: Record<string, any>; typeDef: TypeDef; locale: string
  /** Set a top-level field of the open document, saved into the draft like an edit in the form (undefined removes it). Missing when the person cannot change the document. */
  setField?(field: string, value: unknown): void
}
/** 0.30: a full-width tab next to the editor form (Sanity's `S.view.component`). */
export interface DocumentView {
  name: string; title: string; icon?: IconRef; types?: TypesFilter; component: ComponentType<DocumentViewProps>
  /** 0.43: a small badge in the view's tab, e.g. a score (a React hook like DocumentBadge.useBadge). */
  useBadge?(props: DocumentBadgeProps): DocumentBadgeDescription | null
}

/** An entry that may belong to a part of the plugin (the manifest's `parts`): it shows while that part is on in the project. */
export type OfPart<T> = T & { part?: string }

export interface StudioPluginDefinition {
  /** Must equal the server plugin name. */
  name: string
  apiVersion?: 1
  /** Inputs picked by `options: { component: '<key>' }` on a field. */
  fieldComponents?: Record<string, ComponentType<FieldComponentProps>>
  /** Inputs replacing the built-in widget for every field of a type. */
  fieldTypes?: Record<string, ComponentType<FieldComponentProps>>
  documentActions?: OfPart<DocumentAction>[]
  documentPanels?: OfPart<DocumentPanel>[]
  tools?: OfPart<Tool>[]
  dashboardWidgets?: OfPart<DashboardWidget>[]
  /** 0.20: items in the ✨ AI assist menus of fields and documents. */
  assistActions?: OfPart<AssistAction>[]
  /** 0.28: previews and insert-menu entries for Portable Text block types. */
  portableTextBlocks?: OfPart<PortableTextBlock>[]
  /** 2026-11-22: previews of array items outside rich text (page-builder section cards). */
  arrayItemPreviews?: OfPart<ArrayItemPreview>[]
  /** 0.30: buttons in the media library's toolbar and items in the ⋯ menu of its selection bar. */
  mediaActions?: OfPart<MediaAction>[]
  /** 0.30: sections of the asset detail (TES-837: tabs or side cards). */
  assetPanels?: OfPart<AssetPanel>[]
  /** TES-837: AI actions on a media file (the ✨ menus of the file's details). */
  assetAiActions?: OfPart<AssetAiAction>[]
  /** 0.30: tabs in the asset picker of image, file and gallery fields. */
  assetSources?: OfPart<AssetSource>[]
  /** 0.30: badges after the document title in the editor header. */
  documentBadges?: OfPart<DocumentBadge>[]
  /** 0.30: full-width tabs next to the editor form. */
  documentViews?: OfPart<DocumentView>[]
  /** CSS files (relative to the module) loaded once; the Studio's Tailwind build only contains classes it uses itself. */
  stylesheets?: string[]
  /**
   * 2026-11-17: settings components by name, for project settings pages that declare `component` in the manifest's
   * `settings` (Settings › Plugin settings › <plugin> › <page>).
   */
  settings?: Record<string, ComponentType<SettingsComponentProps>>
}

/** 2026-11-17: props of a settings component. Read options with usePluginOptions(); save through your own routes (usePluginApi). */
export interface SettingsComponentProps { plugin: string; page: string; readOnly: boolean }

export function defineStudioPlugin(def: StudioPluginDefinition): StudioPluginDefinition

export interface RequestOptions { method?: string; body?: unknown; headers?: Record<string, string>; query?: Record<string, unknown>; text?: boolean; raw?: boolean }

export interface ProjectContext {
  pid: string
  ds: string
  project: { id: string; name: string; settings: Record<string, any> }
  /** The project's own Brand (Settings › General): its name and pictures, null where none is set. */
  brand?: { name: string | null; logo: { url: string; png: string } | null; logoDark: { url: string; png: string } | null; mark: { url: string; png: string } | null }
  role: string
  can(permission: string): boolean
  datasets: { name: string; visibility: 'public' | 'private' }[]
  schema: { types: TypeDef[] }
  schemaVersion: number
  locales: { id: string; title: string }[]
  defaultLocale: string
  /** Build an in-Studio path inside the current project/dataset, e.g. `to('content', 'post')`. */
  to(...segments: (string | undefined)[]): string
}

export function useProject(): ProjectContext
/** react-router's Link and useNavigate, bound to the Studio router (use paths from `useProject().to(...)`). */
export const Link: ComponentType<{ to: string; className?: string; children?: ReactNode; [k: string]: unknown }>
export function useNavigate(): (to: string) => void
/** 0.32: the URL's query parameters (keep a filter or an open detail in the URL, so it can be shared). An updater gets the URL as it is at the call, so two updates in one event both count. */
export function useSearchParams(): [URLSearchParams, (next: URLSearchParams | ((prev: URLSearchParams) => URLSearchParams), opts?: { replace?: boolean }) => void]
/** The document being edited (in field inputs, panels and actions), or null elsewhere. */
export function useDocument(): { document: Record<string, any>; typeDef: TypeDef; locale: string; locales: { id: string; title: string }[]; defaultLocale: string; readOnly: boolean; /** When the last edit here was saved (ms), null before the first: a key for what the server computes from the stored draft. */ savedAt: number | null } | null
export function usePluginOptions<T = Record<string, unknown>>(plugin: string): T
/**
 * 2026-11-17: the path of the plugin's settings screen in this project (optionally one page), or null when the plugin
 * is off here or has no project settings. `<Link to={path}>Settings</Link>` from a tool or panel.
 */
export function useSettingsPath(plugin: string, page?: string): string | null
/** 0.20: in the editor, run an assist item with the Studio's review dialog (null elsewhere or without write access). */
export function useAssist(): { run(item: AssistItem): void } | null
/** Calls `/plugins/<plugin>/<projectId><path>?dataset=<current>` with the session cookie and CSRF header. */
export function usePluginApi(plugin: string): {
  get<T = any>(path: string, opts?: RequestOptions): Promise<T>
  post<T = any>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>
  put<T = any>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>
  del<T = any>(path: string, opts?: RequestOptions): Promise<T>
}
export function pluginFetch<T = any>(plugin: string, path: string, opts?: RequestOptions): Promise<T>
export function api<T = any>(path: string, opts?: RequestOptions): Promise<T>
export class ApiError extends Error {
  status: number; code: string; hint?: string; details?: any
  constructor(status: number, error?: { code?: string; message?: string; hint?: string; details?: any })
}
export function describeError(err: unknown): { title: string; description?: string }

// TanStack Query v5 (the Studio's instance and cache).
export const useQuery: any
export const useMutation: any
export const useQueryClient: any

export const toast: ((message: ReactNode, data?: Record<string, unknown>) => string | number) & {
  success: (message: ReactNode, data?: Record<string, unknown>) => string | number
  error: (message: ReactNode, data?: Record<string, unknown>) => string | number
  warning: (message: ReactNode, data?: Record<string, unknown>) => string | number
  info: (message: ReactNode, data?: Record<string, unknown>) => string | number
}
export function confirmDialog(opts: { title: ReactNode; description?: ReactNode; confirmLabel?: string; destructive?: boolean }): Promise<boolean>
export function cn(...classes: unknown[]): string
export function ago(iso?: string | null): string
export function fullDate(iso?: string | null): string
/** "Dec 8" ("8 Dec" in the person's date format), with the year when it is not this year; `time` adds the time. A
 *  calendar day ("2026-12-08") stays that day in every time zone. */
export function shortDate(iso?: string | null, o?: { time?: boolean; year?: boolean }): string
export const icons: Record<
  'AlertTriangle' | 'ArrowRight' | 'Check' | 'CheckCircle2' | 'ChevronDown' | 'ChevronRight' | 'Clock' | 'Copy' | 'ExternalLink' | 'Eye' | 'FileText' |
  'Gauge' | 'Globe' | 'Image' | 'Info' | 'Link' | 'Loader2' | 'Palette' | 'Pencil' | 'Play' | 'Plus' | 'Puzzle' | 'RefreshCw' | 'Rocket' | 'Search' |
  'Send' | 'Settings' | 'Sparkles' | 'Star' | 'Tag' | 'Trash2' | 'Upload' | 'Wand' | 'X' | 'XCircle' | 'Zap' |
  'Code' | 'Megaphone' | 'Quote' | 'Table' | 'Video' | 'Youtube' | 'History' | 'MinusCircle'
  | 'ArrowUp' | 'ArrowDown' | 'GripVertical' | 'Pin' | 'PinOff' | 'EyeOff' | 'MoreHorizontal' | 'Building2' | 'Mail' | 'Scale' | 'Type' | 'Server' | 'Lock'
  | 'TrendingUp' | 'TrendingDown' // 0.44
  | 'RotateCcw' | 'BookOpen' // 0.50
  | 'Menu' | 'ListTree' | 'IndentIncrease' | 'IndentDecrease' | 'PanelTop' // TES-727
  | 'Maximize2' | 'Download' | 'ImageOff', // a picture and what can be done with it
  ComponentType<{ className?: string }>
>

// shadcn/ui primitives with the Studio's styling (props follow shadcn/ui + Radix).
type C = ComponentType<any>
export const Button: C, Badge: C, Input: C, Textarea: C, Label: C, Switch: C, Checkbox: C, Separator: C, Skeleton: C
export const Card: C, CardHeader: C, CardTitle: C, CardDescription: C, CardContent: C, CardFooter: C
export const Alert: C, AlertTitle: C, AlertDescription: C, Tooltip: C, TooltipTrigger: C, TooltipContent: C, Popover: C, PopoverTrigger: C, PopoverContent: C
export const Select: C, SelectTrigger: C, SelectValue: C, SelectContent: C, SelectItem: C, Tabs: C, TabsList: C, TabsTrigger: C, TabsContent: C
export const Table: C, TableHeader: C, TableBody: C, TableRow: C, TableHead: C, TableCell: C
export const EmptyState: C, ErrorState: C, PageHeader: C, StatusBadge: C, CopyButton: C, Kbd: C
// 0.30: dialogs (focus trap, Escape, focus return), menus and a progress bar.
export const Dialog: C, DialogTrigger: C, DialogContent: C, DialogHeader: C, DialogTitle: C, DialogDescription: C, DialogFooter: C, DialogClose: C
export const DropdownMenu: C, DropdownMenuTrigger: C, DropdownMenuContent: C, DropdownMenuItem: C, DropdownMenuCheckboxItem: C, DropdownMenuRadioGroup: C, DropdownMenuRadioItem: C
export const DropdownMenuLabel: C, DropdownMenuSeparator: C, DropdownMenuGroup: C, DropdownMenuSub: C, DropdownMenuSubTrigger: C, DropdownMenuSubContent: C
export const Progress: C
// 0.32: side sheets (shadcn Sheet: focus trap, Escape, focus return; SheetContent takes `side`).
export const Sheet: C, SheetTrigger: C, SheetContent: C, SheetHeader: C, SheetTitle: C, SheetDescription: C, SheetFooter: C, SheetClose: C

// 0.32: the Studio's paged table (the same component as Analytics, Members and Webhooks).
export type SortOrder = 'asc' | 'desc'
export interface TableState {
  page: number
  pageSize: number
  sort: string | undefined
  order: SortOrder
  pageSizes: number[]
  setPage(page: number): void
  setPageSize(size: number): void
  setSort(sort: string | undefined, order?: SortOrder): void
  toggleSort(sort: string, first?: SortOrder): void
  /** The paging part of an API query: `{ page, pageSize, sort?, order }`. */
  query: { page: number; pageSize: number; sort?: string; order: SortOrder }
}
export interface TableStateOptions {
  /** URL parameter prefix for a second table on the page (`tools.` gives `tools.page`, …). */
  key?: string
  /** Keep the state in memory instead of the URL (tables in sheets, dialogs and cards). */
  local?: boolean
  defaultSort?: string
  defaultOrder?: SortOrder
  /** Default 50. */
  defaultPageSize?: number
  /** Default [25, 50, 100, 250, 500]. */
  pageSizes?: number[]
  /** When this value changes (compared as JSON), the table returns to page 1: pass the filters. */
  resetOn?: unknown
}
/** Paging and sort state, in the URL (shareable) unless `local`. */
export function useTableState(options?: TableStateOptions): TableState
/** Page and sort a whole list on the client. */
export function pageRows<T>(rows: T[] | undefined, state: Pick<TableState, 'page' | 'pageSize' | 'sort' | 'order'>, sortValue?: (row: T, sort: string) => unknown): { rows: T[] | undefined; total: number | undefined }
export type ShowFrom = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl'
export interface Column<T> {
  id: string
  header: ReactNode
  cell(row: T, index: number): ReactNode
  sortable?: boolean
  /** Server sort key (default `id`). */
  sortKey?: string
  firstOrder?: SortOrder
  align?: 'left' | 'right' | 'center'
  /** Hide the column while the table is narrower than this container width (phones see the key columns). */
  showFrom?: ShowFrom
  width?: string
  /** Header tooltip. */
  title?: string
  /** The cell that holds the row's link (default: the first column). */
  primary?: boolean
  className?: string
  headerClassName?: string
}
export interface DataTableProps<T> {
  /** Accessible name of the table. */
  label: string
  columns: Column<T>[]
  /** The current page's rows; undefined while the first load runs. */
  rows: T[] | undefined
  rowKey(row: T): string
  /** Rows on all pages; omit when unknown. */
  total?: number
  state?: TableState
  loading?: boolean
  fetching?: boolean
  error?: unknown
  onRetry?(): void
  /** Shown when there are no rows (an EmptyState). */
  empty?: ReactNode
  /** Rows are links to this Studio path (Enter and click open it; Cmd/Ctrl-click a new tab). */
  rowHref?(row: T): string | { pathname?: string; search?: string; hash?: string }
  rowLabel?(row: T): string
  /** Rows act instead of navigating (ignored with rowHref). */
  onRowClick?(row: T): void
  rowProps?(row: T, index: number): Record<string, unknown>
  selectedKey?: string | null
  onRowFocus?(row: T): void
  renderExpanded?(row: T): ReactNode
  isExpanded?(row: T): boolean
  /** j / k anywhere on the page move between rows. */
  pageKeys?: boolean
  /** Sticky header in a box this tall from `sm` up (default '70svh'; null for none). */
  maxHeight?: string | null
  /** "1–50 of 230 <itemLabel>". */
  itemLabel?: string
  hidePager?: boolean
  dense?: boolean
  className?: string
  footer?: ReactNode
}
export function DataTable<T>(props: DataTableProps<T>): ReactNode
/** 0.54: the Studio's lock for private document types: the lock with the word "Private", and the lock alone (`inline` inside links and buttons). */
export function PrivateBadge(props: { kind?: 'type' | 'dataset'; className?: string }): ReactNode
export function PrivateIcon(props: { kind?: 'type' | 'dataset'; inline?: boolean; className?: string }): ReactNode
/**
 * A read-only block of code with a Copy button. 0.54: `lang` highlights it in the Studio's code colours (ts, tsx, js,
 * json, groq, bash/sh, html, css, md, yaml, sql, python, php, … loaded on first use); the header shows `label`, else the
 * language. `lineNumbers` adds a gutter; `fill` grows to the container's height (unwrapped lines); `tall` allows 70 % of
 * the window; `wrap` overrides the line wrapping.
 */
export function CodeBlock(props: { code: string; lang?: string; label?: ReactNode; lineNumbers?: boolean; wrap?: boolean; fill?: boolean; tall?: boolean; copyLabel?: string; className?: string }): ReactNode
/** 0.54: inline highlighted code (a type name, a short expression) in the Studio's code colours. */
export function Code(props: { code: string; lang?: string; className?: string }): ReactNode
/** The pager alone (first, previous, page numbers, next, last, page size); `total` undefined shows previous / next only. */
export function Pagination(props: { page: number; pageSize: number; total: number | undefined; pageSizes?: number[]; onPage(page: number): void; onPageSize?(size: number): void; itemLabel?: string; className?: string; busy?: boolean }): ReactNode

// Document types grouped by the project's Content structure, the hierarchy editors see in Content.
/** One document type, where the structure first shows it. */
export interface TypeTreeTypeNode {
  kind: 'type'
  key: string
  /** The type name. */
  type: string
  /** The structure's title for the item ("Blog posts"), else the type's title. */
  title: string
  /** The type's own title ("Blog post"), else its name. */
  typeTitle: string
  icon?: string
  private: boolean
  /** Indent level (0 = top level, at most 3). */
  depth: number
}
/** A folder of the structure, or the last "Other types" group (`other: true`). Collapsible. */
export interface TypeTreeGroupNode {
  kind: 'group'
  key: string
  title: string
  icon?: string
  depth: number
  children: TypeTreeNode[]
  /** Every type inside, at any depth, in order. */
  types: string[]
  /** Every type inside is private: the group shows the lock and starts collapsed. */
  private: boolean
  other?: true
}
/** A titled divider: a small sub-heading over the items after it. */
export interface TypeTreeSectionNode { kind: 'section'; key: string; title: string; depth: number; children: TypeTreeNode[]; types: string[] }
export type TypeTreeNode = TypeTreeTypeNode | TypeTreeGroupNode | TypeTreeSectionNode
export interface StructureTypes {
  /** The types grouped like Content; empty while the structure loads; the flat list by title when it failed. */
  tree: TypeTreeNode[]
  /** "custom" (the project's structure), "default" (generated from the schema), null while loading or after an error. */
  source: 'custom' | 'default' | null
  isLoading: boolean
  error: unknown
  refetch(): void
}
/**
 * The document types grouped by the Content structure: its folders, order, titles and icons; titled dividers become
 * sub-headings; a type shows once (first place); types the structure does not reach go into "Other types". `types`:
 * the names a screen lists (default: every document type).
 */
export function useStructureTypes(types?: string[]): StructureTypes
export interface TypeTreeListProps<T extends { type: string }> {
  /** One row per document type (`type` is the type name). */
  rows: T[]
  /** Accessible name of the list. */
  label: string
  /** Remembers collapsed groups for this screen (local storage, per project). */
  storageKey: string
  /** The row's control (a switch, a select…); it wraps below the title on narrow screens. */
  renderControl?(row: T, node: TypeTreeTypeNode): ReactNode
  /** Why the row is on or off, after the type name. */
  renderDetail?(row: T, node: TypeTreeTypeNode): ReactNode
  /** Badges after the title (private types get the lock already), e.g. "Set in code". */
  renderBadges?(row: T, node: TypeTreeTypeNode): ReactNode
  /** Whether a row is on, for each group's summary. */
  isOn?(row: T): boolean
  /** The group summary ("2 of 3 get SEO"); default "2 of 3 on", or "3 types" without isOn. */
  summary?(on: number, total: number): string
  /** Extra attributes of the row's <li> (data-testid, data-on…). */
  rowProps?(row: T): Record<string, unknown>
  /** Shown when there are no rows. */
  empty?: ReactNode
  testId?: string
  className?: string
}
/** A list of document types grouped like Content, with each row's control. Groups collapse (aria-expanded) and summarise. */
export function TypeTreeList<T extends { type: string }>(props: TypeTreeListProps<T>): ReactNode

/** 2026-11-17: one choice of a settings picker (`options.list` / `options.suggestions` entries). `preview` is an image URL. */
export interface SettingChoice { value: string | number; title: string; description?: string; preview?: string }
/**
 * The settings form's picker for one value: picture cards, a segmented control, radios with descriptions or a select
 * (docs/reference/plugin-api/options-and-hooks.md#field-hints). Use it in a field component to offer choices the manifest cannot list
 * (a project's own templates).
 */
export function SettingsChoices(props: {
  choices: SettingChoice[]; value: unknown; onChange(v: string | number | undefined): void
  layout?: 'cards' | 'segmented' | 'radio' | 'dropdown'; label: string; id?: string; readOnly?: boolean
  /** The value used when nothing is chosen (marked Default). */ fallback?: unknown
  /** The pictures' aspect ratio, e.g. "1200 / 630". */ aspect?: string
  renderBadge?(c: SettingChoice): ReactNode
}): ReactNode
/**
 * TES-547: which documents a new version of a file updates: "all" (drafts and published, now; disabled without the
 * publish permission when published documents use it) or "drafts" (they change when published). `drafts` and
 * `published` count the document versions that use the file, from a dry run (ctx.assets.replace with dryRun).
 */
export function AssetScopeChoice(props: { drafts: number; published: number; value: 'all' | 'drafts'; onChange(v: 'all' | 'drafts'): void }): ReactNode
/**
 * TES-688: who wrote a document, read the way the server reads it (ctx.schema.authorsOf, src/schema/byline.ts): the type's
 * byline (`options.byline`, else its first byline field), else `fallback`, else a reference named `author` or `authors`.
 * Credits in display order; role "author" are the authors, the first one is the lead author. Use it on the live
 * document (useDocument) so a check agrees with the server's.
 */
export function authorsOf(doc: Record<string, unknown> | null | undefined, type: { fields?: unknown[]; options?: Record<string, unknown> } | undefined, opts?: { fallback?: string }): { ref: string; role: string; roleTitle: string }[]
/** TES-688: the field that holds a type's people and how (`byline`, `reference`, `references`), or null when the type has none. */
export function authorshipField(type: { fields?: unknown[]; options?: Record<string, unknown> } | undefined, fallback?: string): { field: { name: string; title?: string; type: string }; kind: 'byline' | 'reference' | 'references' } | null
/** The field that names documents of a type, by the rule of the server (ctx.schema.titleField), or null when it has none. */
export function titleFieldOf(type: { fields?: unknown[]; preview?: unknown } | null | undefined): { name: string; title?: string; type: string } | null
/** An image of the project's media library: its thumbnail and name with Change and Remove, or "Choose an image". `value` is the asset id; private images can be refused with `publicOnly` (a picture for anonymous visitors). */
export function ImagePicker(props: { id?: string; value: string; onChange(id: string | undefined): void; described?: string; disabled?: boolean; publicOnly?: boolean; empty?: ReactNode; label?: string }): ReactNode
/** Pictures in a large dialog, one at a time: arrow keys and buttons move between them, Escape closes. `name` is the dialog's title, `downloadUrl` adds **Download**. Render it while a picture is open. */
export function ImageLightbox(props: { images: { name: string; url?: string; node?: ReactNode; downloadUrl?: string }[]; index: number; onIndex(index: number): void; onClose(): void; actions?(index: number): ReactNode; testId?: string }): ReactNode
/** The Save and Reset row of a form saved by hand, sticky at the bottom of the page: it says when there are unsaved changes, asks before they are lost (`guard`) and saves on ⌘S. `status` replaces "Unsaved changes". */
export function SaveBar(props: {
  dirty: boolean; saving?: boolean; onSave?(): void; onReset?(): void; label?: string; resetLabel?: string; status?: ReactNode; disabled?: boolean
  variant?: 'bar' | 'inline'; guard?: boolean | string; shortcut?: boolean; className?: string; testId?: string; saveTestId?: string; resetTestId?: string
}): ReactNode
/**
 * While `dirty`, leaving the page or closing the tab asks first ("Leave without saving?"). `within`: a tool with several
 * views at one path keeps its changes while only the query string changes, so such a step does not ask.
 */
export function useUnsavedChangesGuard(dirty: boolean, message?: string, opts?: { within?: boolean }): void
/** The settings form's font picker: specimen cards in groups (`group`), "Another family" with `allowOther`, extra `actions`. */
export function SettingsFontPicker(props: {
  choices: (SettingChoice & { group?: string; family?: string })[]; value: unknown; onChange(v: string | undefined): void
  label: string; id?: string; readOnly?: boolean; fallback?: unknown; allowOther?: boolean; otherHint?: ReactNode; actions?: ReactNode
}): ReactNode
/** TES-817: is a rise good (more clicks), bad (more errors) or neither (more requests)? */
export type Trend = 'good' | 'bad' | 'neutral'
/**
 * TES-817: one figure of a dashboard widget, as the built-in widgets draw it: a label, a value (a skeleton while it is
 * undefined), the change against the period before (a fraction: 0.12 is +12 %) with its tone, a short hint, an optional
 * sparkline (`series`) and a link that makes the whole tile open its screen.
 */
export function StatTile(props: { label: ReactNode; value: ReactNode | undefined; change?: number | null; up?: Trend; hint?: ReactNode; series?: number[]; to?: string; className?: string; testId?: string }): ReactNode
/** TES-817: stat tiles side by side with hairline dividers, wrapping on narrow cards (at most `columns`). */
export function StatGrid(props: { children?: ReactNode; columns?: 1 | 2 | 3 | 4 | 6; className?: string }): ReactNode
/** TES-817: a change as a percentage in its tone (nothing under half a percent). */
export function ChangeBadge(props: { change: number | null | undefined; up?: Trend; className?: string }): ReactNode
/** TES-817: a line of values scaled to its range, plain SVG; decorative unless it has a label. */
export function Sparkline(props: { values: number[]; label?: string; className?: string }): ReactNode
/** TES-817: labelled bars against the largest value, the value at the end, an optional link per row. */
export function BarList(props: { items: { label: ReactNode; value: number; to?: string; key?: string }[]; format?: (n: number) => ReactNode; className?: string; testId?: string }): ReactNode
/** TES-727: a move `SortableTree` asks for: `id` becomes the child of `parent` (null: top level) at `index` among its other children. */
export interface SortableTreeMove { id: string; parent: string | null; index: number }
/** TES-727: a row's place and the moves it may make (undefined: not possible), for a row menu with Indent and Outdent. */
export interface SortableTreeRowState {
  depth: number; parent: string | null; index: number; hasChildren: boolean; collapsed: boolean; toggle(): void; dragging: boolean; focused: boolean; selected: boolean
  moves: { up?: () => void; down?: () => void; indent?: () => void; outdent?: () => void }
  /** `variant: 'compact'`: the drag handle, for the row to place itself (null when read-only). */
  grip: ReactNode
}
/** TES-727: focus a row of a `SortableTree` from outside (a search field's ↓): `focus()` the first row, `focus(id)` a given one. */
export interface SortableTreeHandle { focus(id?: string): void }
/**
 * TES-727: a tree of nested items, as the Menus plugin edits menu items (and the Studio its taxonomies and page trees).
 * Rows are dragged by their grip, up and down and between levels (the drop depth follows the horizontal offset), and
 * moved with the keyboard: ↑↓ focus, →← expand, collapse or go to the parent, Alt+↑↓ reorder, Alt+→← indent and
 * outdent. The tree owns no data: `onMove` reports each move and the caller changes its items. `maxDepth` is the number
 * of levels (1: a flat list), checked with the moved row's own children.
 */
export function SortableTree<T>(props: {
  items: T[]
  getId(item: T): string
  getChildren(item: T): T[] | undefined | null
  /** Children that are not loaded yet count too (a level that loads when it opens). */
  hasChildren?(item: T): boolean
  getLabel?(item: T): string
  renderRow(item: T, state: SortableTreeRowState): ReactNode
  onMove(move: SortableTreeMove): void
  maxDepth?: number
  readOnly?: boolean
  label: string
  onRowKeyDown?(item: T, e: import('react').KeyboardEvent): void
  /** A click on a row outside its buttons, links and fields. */
  onRowClick?(item: T): void
  /** The selected item: aria-selected, and the tab stop until a row has the focus. */
  selectedId?: string | null
  /** The ids of closed rows when you keep them; default: the tree's own. */
  collapsed?: ReadonlySet<string>
  onCollapsedChange?(collapsed: Set<string>): void
  /** Content after an item's visible rows (null: after the last row), such as an inline "new item" row. */
  renderAfter?(parent: T | null): ReactNode
  rowAttributes?(item: T): Record<string, string | undefined>
  /** `card` (default): bordered rows; `list`: a pane's list; `compact`: a sidebar, the grip in `state.grip`. */
  variant?: 'card' | 'list' | 'compact'
  /** px per level (default 20, 12 for `compact`). */
  indent?: number
  className?: string
  testId?: string
  ref?: import('react').Ref<SortableTreeHandle>
}): ReactNode
