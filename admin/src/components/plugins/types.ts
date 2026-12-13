// Studio plugin contract (TES-071, apiVersion 1). Mirrors sdk/studio.d.ts, the public typings for plugin authors.
import type { ComponentType, ReactNode } from 'react'
import type { WidgetProps } from '@/fields/context'
import type { TypeDef, FieldDef, Project } from '@/lib/types'
import type { PluginAuthor, PluginNetwork } from '@/lib/plugins'

export const STUDIO_API_VERSION = 1

/** Props of a custom field input: the regular widget props plus a way to render the built-in input. */
export interface FieldComponentProps extends WidgetProps {
  renderDefault: (overrides?: Partial<WidgetProps>) => ReactNode
}

export interface DocumentActionContext {
  id: string
  type: string
  typeDef: TypeDef
  document: Record<string, any>
  dataset: string
  projectId: string
  /** Save pending edits first; resolves false when saving failed. */
  flush: () => Promise<boolean>
  /** Reload the document from the server. */
  reload: () => Promise<void>
}

export interface DocumentAction {
  name: string
  title: string
  /** An icon name from `icons` (`'Rocket'`) or a component. */
  icon?: string | ComponentType<{ className?: string }>
  /** Limit to these document types (default: all), or (0.54) decide per type with a function. */
  types?: TypesFilter
  tone?: 'default' | 'destructive'
  disabled?: (ctx: DocumentActionContext) => boolean
  run: (ctx: DocumentActionContext) => void | Promise<void>
}

/**
 * Which document types an editor entry (action, panel, badge, view, assist action) shows on: a list of type names
 * (empty or absent: every type), or (0.54) a function of the expanded type, the plugin's effective options and the
 * project (its settings hold the permalinks), e.g. the SEO plugin's "Applies to" list. It runs on every render: keep it cheap.
 */
export type TypesFilter = string[] | ((typeDef: TypeDef, ctx: { options: Record<string, unknown>; project: Project }) => boolean)

export interface DocumentPanelProps { id: string; document: Record<string, any>; typeDef: TypeDef; locale: string }
export interface DocumentPanel {
  name: string; title: string; icon?: string | ComponentType<{ className?: string }>; types?: TypesFilter; component: ComponentType<DocumentPanelProps>
  /** TES-803: a count beside the panel's item in the Document panels menu (the Calm look), a hook like `DocumentBadge.useBadge` (null shows nothing). */
  useBadge?(props: DocumentBadgeProps): DocumentBadgeDescription | null
}

// 0.20 (TES-328): ✨ assist actions. Plugins add items to the editor's AI assist menus (on fields and the document); the
// Studio saves pending edits, shows the item's proposal as a reviewable diff, and calls accept or discard.

/** Where a ✨ menu was opened. */
export interface AssistTarget {
  kind: 'field' | 'document'
  documentId: string
  type: string
  typeDef: TypeDef
  /** The document as the editor shows it (unsaved edits included). */
  document: Record<string, any>
  /** The locale the item writes: the field's locale for localized fields, otherwise the editor's locale. */
  locale: string
  /** Field menus: the field path without the locale (e.g. `seo.metaDescription`), its definition and widget kind. */
  path?: string
  field?: FieldDef
  fieldKind?: string
  localized?: boolean
  /** Open one of this plugin's document panels (by panel name), e.g. an instruction editor. */
  openPanel(name: string): void
  /** The server's LLM (the core AI actions): whether one is configured, and its model. */
  llm: { available: boolean; model: string | null }
  /** This plugin's effective options in the project (secrets masked). */
  options: Record<string, unknown>
}

export interface AssistChange { path: string; label: string; before: unknown; after: unknown; documentId?: string; created?: boolean }

/** What an item's run() resolves with: a dry-run proposal the person reviews. */
export interface AssistProposal {
  changes: AssistChange[]
  model?: string | null
  usage?: { inputTokens?: number; outputTokens?: number }
  /** One line under the diff (e.g. "Alt text by AI Assets"). */
  note?: string
  /** Write the proposal to the draft. The Studio reloads the document afterwards. */
  accept(): Promise<unknown>
  /** Forget the proposal (Reject, or closing the dialog). */
  discard?(): void | Promise<void>
}

export interface AssistItem {
  key: string
  title: string
  icon?: string | ComponentType<{ className?: string }>
  /** Short text at the end of the menu row (a locale, "shared"). */
  hint?: string
  disabled?: boolean
  /** Ask for text first (Sanity's "user input"); the answer is passed to run(). */
  input?: { label?: string; placeholder?: string }
  /** Produce a proposal. Called after pending edits are saved. */
  run?(input?: string): Promise<AssistProposal>
  /** Instead of run: do something else (open a panel). */
  onSelect?(): void
  /** A submenu (e.g. one entry per locale). */
  children?: AssistItem[]
}

export interface AssistItemsResult { items: AssistItem[]; loading?: boolean; error?: unknown; /** Section label (default: the plugin title). */ label?: string }

export interface AssistAction {
  name: string
  /** Limit to these document types (default: all), or (0.54) decide per type with a function. */
  types?: TypesFilter
  /** Cheap, synchronous: does this plugin have something for the target? Decides whether the ✨ button shows. */
  appliesTo?(target: AssistTarget): boolean
  /** The menu items. A React hook (it may call useQuery and other hooks); runs while the menu is open. */
  useItems(target: AssistTarget): AssistItemsResult
}

// 0.28 (W2): Portable Text blocks. The block TYPE comes from the schema (the project's own object types, or a plugin's
// `schemaTypes` on the server); a plugin registers how the editor shows and offers it.

/** Props of a plugin's block preview in the Portable Text editor. */
export interface PortableTextBlockPreviewProps {
  /** The block object as stored (`_type`, `_key` and its fields). */
  value: Record<string, any>
  /** The member's schema: name, type, title and resolved fields. */
  schemaType: { name: string; type: string; title: string; description?: string; fields: FieldDef[]; options?: Record<string, any> }
  /** The block is selected in the editor (clicked, or reached with the arrow keys). */
  focused: boolean
  readOnly: boolean
  /** Open the block's form in the side sheet. */
  onEdit: () => void
  /** The built-in preview, to wrap or fall back to. */
  renderDefault: () => ReactNode
}

export interface PortableTextBlock {
  /** The member type name (`_type`) this registration applies to, e.g. `youtube`. */
  type: string
  /** An icon name from `icons` (`'Youtube'`) or a component; used in the insert menu and the default preview. */
  icon?: string | ComponentType<{ className?: string }>
  /** Replaces the built-in preview inside the block's frame (toolbar, selection and editing stay the Studio's). */
  preview?: ComponentType<PortableTextBlockPreviewProps>
  /** Insert menu: a default group (when the field declares no `options.insertMenu.groups`) and a grid-view picture URL. */
  insertMenu?: { group?: string; image?: string }
}

// 2026-11-22: previews of array items outside rich text: page-builder section cards and any list of objects.

/** Props of a plugin's preview of an array item (a page-builder section card, a row of a list of objects). */
export interface ArrayItemPreviewProps {
  /** The item as stored (`_type`, `_key` and its fields). */
  value: Record<string, any>
  /** The member's schema: name, type, title and resolved fields. */
  schemaType: { name: string; type: string; title: string; description?: string; fields: FieldDef[]; options?: Record<string, any> }
  /** The item's layout variant (its `variant` field with a list), or null. */
  variant: { value: string; title: string } | null
  /** The item is hidden from the site: `_hidden === true` (a schedule window does not count). */
  hidden: boolean
  /** Its position in the list (0-based) and the list's length. */
  index: number
  count: number
  readOnly: boolean
  /** Open the item's form (expands the card). */
  onEdit: () => void
  /** The built-in summary (icon, title and the first fields), to wrap or fall back to. */
  renderDefault: () => ReactNode
}

export interface ArrayItemPreview {
  /** The member type name (`_type`) this registration applies to, e.g. `pricingTable`. */
  type: string
  /** An icon name from `icons` or a component; used on the card header and in the section picker. */
  icon?: string | ComponentType<{ className?: string }>
  /** Shown inside the collapsed card, under the Studio's header (drag handle, title, visibility, menu). */
  preview?: ComponentType<ArrayItemPreviewProps>
}

// 0.30 (TES-327): media library and document extension points.

type Icon = string | ComponentType<{ className?: string }>
/** The media library's asset kinds (`separe/media-kinds`). */
export type MediaAssetKind = 'image' | 'vector' | 'pdf' | 'document' | 'video' | 'audio' | 'archive' | 'other'
/** An asset document as the media library lists it (`_id`, `url`, `kind`, `mimeType`, `altText`, `source`, …). */
export type StudioAsset = Record<string, any> & { _id: string; _type: string; url: string | null; kind?: MediaAssetKind; mimeType?: string }

export interface MediaActionContext {
  projectId: string
  dataset: string
  /** Toolbar actions: none. Selection actions: the selected assets the action applies to (its `kinds`). */
  assets: StudioAsset[]
  /** Refresh the library (lists, the open asset, image fields showing it). */
  reload(): Promise<void>
}
export interface MediaActionDialogProps extends MediaActionContext { onClose(): void }

export interface MediaAction {
  name: string
  title: string
  icon?: Icon
  /** `toolbar`: a button next to Upload in Media. `selection`: a button in the bar shown while assets are selected. */
  placement: 'toolbar' | 'selection'
  /** Selection actions: the asset kinds it applies to (default: all). Hidden when no selected asset matches. */
  kinds?: MediaAssetKind[]
  disabled?(ctx: MediaActionContext): boolean
  /** Do the work (a rejected promise shows an error toast naming the plugin). */
  run?(ctx: MediaActionContext): void | Promise<void>
  /** Or open a dialog: the Studio renders this component (render a `Dialog` from `@separecms/studio`, open) until `onClose()`. */
  dialog?: ComponentType<MediaActionDialogProps>
}

export interface AssetPanelProps {
  asset: StudioAsset
  /** The asset detail is read-only here (a picker, or no `assets:write`). */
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
  name: string; title: string; icon?: Icon; kinds?: MediaAssetKind[]; component: ComponentType<AssetPanelProps>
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
  icon?: Icon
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
  /** The picker's kind: `image` for image fields and galleries, `file` for file and link fields. */
  kind: 'image' | 'file'
  /** The field's `options.accept`, if any. */
  accept?: string
  /** The picker takes several assets (galleries): call `onSelect` once per asset; each joins the selection. */
  multiple: boolean
  /** Hand an asset that is in the media library to the field (the picker closes, or adds it to a gallery selection). */
  onSelect(asset: StudioAsset): void
  onClose(): void
}
/** A tab in the asset picker of image, file and gallery fields, next to the media library (Sanity's asset sources). */
export interface AssetSource { name: string; title: string; icon?: Icon; kinds: ('image' | 'file')[]; component: ComponentType<AssetSourceProps> }

/** What a document badge hook gets: the document as the editor shows it (unsaved edits included). */
export interface DocumentBadgeProps { id: string; type: string; typeDef: TypeDef; document: Record<string, any>; locale: string }
export interface DocumentBadgeDescription {
  label: string
  /** Tooltip text. */
  title?: string
  tone?: 'default' | 'success' | 'warning' | 'danger'
}
/** A small badge after the document title in the editor header (Sanity's document badges). */
export interface DocumentBadge {
  name: string
  types?: TypesFilter
  /** A React hook (it may call useQuery); return null to show nothing. */
  useBadge(props: DocumentBadgeProps): DocumentBadgeDescription | null
}

export interface DocumentViewProps { id: string; document: Record<string, any>; typeDef: TypeDef; locale: string }
/** A full-width tab next to the form (Sanity's `S.view.component`). */
export interface DocumentView {
  name: string; title: string; icon?: Icon; types?: TypesFilter; component: ComponentType<DocumentViewProps>
  /** 0.43: a small badge in the view's tab, e.g. a score (a React hook like `DocumentBadge.useBadge`; null shows nothing). */
  useBadge?(props: DocumentBadgeProps): DocumentBadgeDescription | null
}

/** The project sidebar's sections (lib/nav-sections.ts, 2026-11-16). */
export type NavSection = 'content' | 'work' | 'insights' | 'developer'
export interface Tool {
  name: string; title: string; icon?: string | ComponentType<{ className?: string }>; component: ComponentType<{ plugin: string }>
  /** The sidebar section of the tool's entry; missing or unknown: 'developer'. Ignored while the tool is a tab of its parent. */
  section?: NavSection
  /** TES-517 (C1): "<plugin>/<tool>" of the tool whose page this one is a tab of (no sidebar entry while that tool is available). */
  parent?: string
  /** The label of this tool's own tab when other tools are tabs of it (default: `title`). */
  tabTitle?: string
}
/**
 * TES-518: the Studio side of a plugin's dashboard widget. The server definition (`dashboardWidgets` on definePlugin)
 * gives its scope, title, size, settings and data; this draws it. `name` matches the server widget's name (its id is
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
  /** The widget's settings: the schema's defaults (dashboards are fixed). */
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
  /** On the project dashboard: a link in the card's title row to one of the plugin's Studio tools (`tool`: its name). */
  link?: { tool: string; label?: string }
}

/**
 * 2026-11-17: props of a settings component, a project settings page the plugin draws itself (manifest `settings`:
 * `{ "id": "preview", "scope": "project", "component": "palette-preview" }`). Read options with usePluginOptions(),
 * save through the plugin's own routes (usePluginApi) and refresh with useQueryClient().
 */
export interface SettingsComponentProps { plugin: string; page: string; readOnly: boolean }

export interface StudioPluginDefinition {
  /** Must equal the server plugin name. */
  name: string
  apiVersion?: 1
  /** Inputs picked by `options: { component: '<name>' }` on a field. */
  fieldComponents?: Record<string, ComponentType<FieldComponentProps>>
  /** Inputs replacing the built-in widget for every field of a type (`color`, `string`, …). */
  fieldTypes?: Record<string, ComponentType<FieldComponentProps>>
  documentActions?: DocumentAction[]
  documentPanels?: DocumentPanel[]
  tools?: Tool[]
  dashboardWidgets?: DashboardWidget[]
  /** 0.20: items in the ✨ AI assist menus of fields and documents. */
  assistActions?: AssistAction[]
  /** 0.28: previews and insert-menu entries for Portable Text block types. */
  portableTextBlocks?: PortableTextBlock[]
  /** 2026-11-22: previews of array items outside rich text (page-builder section cards). */
  arrayItemPreviews?: ArrayItemPreview[]
  /** 0.30: buttons in the media library's toolbar and selection bar. */
  mediaActions?: MediaAction[]
  /** 0.30: sections of the asset detail (TES-837: tabs or side cards). */
  assetPanels?: AssetPanel[]
  /** TES-837: AI actions on a media file (✨ menus of the file's details). */
  assetAiActions?: AssetAiAction[]
  /** 0.30: tabs in the asset picker of image, file and gallery fields. */
  assetSources?: AssetSource[]
  /** 0.30: badges after the document title in the editor header. */
  documentBadges?: DocumentBadge[]
  /** 0.30: full-width tabs next to the editor form. */
  documentViews?: DocumentView[]
  /** CSS files (relative to the module) to load once, for classes the Studio's Tailwind build does not include. */
  stylesheets?: string[]
  /** 2026-11-17: settings components by name, for project settings pages that declare `component` (Settings › Modules & plugins). */
  settings?: Record<string, ComponentType<SettingsComponentProps>>
}

/** What GET /v1/projects/:pid/plugins returns per plugin (subset used by the Studio). */
export interface ServerPlugin {
  name: string
  version: string
  apiVersion: number
  title: string
  description: string
  enabled: boolean
  enabledByDefault: boolean
  configured: boolean
  /** 0.18 (TES-323): the instance switch; a project cannot turn on a plugin the instance has off (servers before 0.18: absent). */
  instanceEnabled?: boolean
  /** 0.54: off because a module it needs is off ("llm": "required" plugins need the AI module). */
  offByModule?: 'ai' | null
  icon?: string | null
  /** 0.31: a custom SVG icon as a data URL (PluginIconBox paints it as a mask). */
  iconUrl?: string | null
  category?: string | null
  author?: PluginAuthor | string | null
  docs?: string | null
  /** Manifest permissions: a list or a `{ read: 'content:read' }` map (see permissionList). */
  permissions?: string[] | Record<string, string> | null
  network?: PluginNetwork | null
  /** Admins only. */
  warnings?: string[]
  options: Record<string, unknown>
  secrets: Record<string, { set: boolean }>
  optionsSchema: FieldDef[]
  /** 0.21 (WS-W): options this project sets itself, and options only the instance sets. */
  overrides?: string[]
  instanceOnlyOptions?: string[]
  provides: { hooks: string[]; /** TES-244: hooks receive private documents (servers before 0.5: absent) */ includePrivate?: boolean; routes: boolean; mcpTools: boolean; validators: string[]; schemaTypes: string[]; studio: boolean; translationProviders?: string[] /* WS-T */; automationSteps?: string[]; fieldTypes?: string[]; skills?: string[] /* 0.18 */ }
  studio: { entry: string } | null
  routesBase: string | null
  /** 2026-11-17: its settings screens (project pages appear in Settings › Modules & plugins while it is on). */
  settings?: { id: string; title: string; description: string | null; scope: 'instance' | 'project'; icon: string | null; component: boolean }[]
  health?: { calls: number; failures: number; errors: { at: string; where: string; projectId?: string; message: string; count?: number }[] }
}

export interface LoadedStudioPlugin { name: string; title: string; def: StudioPluginDefinition }
