// Wire types for the Separe API (see internal/ARCHITECTURE.md §2, §4, §5.2, §8).
export type Json = string | number | boolean | null | Json[] | { [k: string]: Json }
export type Obj = Record<string, any>

/** TES-517 C8: `hidden`, `readOnly` and `required` are `true` or a condition (on while it holds). */
export type ConditionalFlag = boolean | Record<string, unknown>
export interface Rule {
  required?: ConditionalFlag; min?: number | string; max?: number | string; length?: number
  regex?: string; regexName?: string; invert?: boolean; integer?: boolean; unique?: boolean
  level?: 'error' | 'warning'; message?: string; expr?: string
}
export interface FieldDef {
  name: string
  type: string
  title?: string
  description?: string
  /** TES-859: the tab (group) the field shows on, or a list of tabs (one value, shown on each). */
  group?: string | string[]
  /** TES-858: "private": only people and tokens with content:private-fields read and write it (top-level fields of document types). */
  visibility?: 'public' | 'private'
  /** `true`: never shown (still validated); a condition: hidden, and not validated, while it holds. */
  hidden?: ConditionalFlag
  /** `true`, or a condition: read-only while it holds. */
  readOnly?: ConditionalFlag
  deprecated?: { reason: string }
  initialValue?: unknown
  localized?: boolean
  /** TES-483: fields of the profile type: who reads the value (default: members). */
  audience?: 'public' | 'members' | 'private'
  options?: Record<string, any>
  validation?: Rule | Rule[]
  fields?: FieldDef[]
  of?: MemberDef[]
  to?: { type: string }[]
  /** TES-482 (N3), the `mention` member of a block: people can be mentioned too ({ _type: "mention", user }). */
  people?: boolean
  weak?: boolean
  /** TES-482: on a reference field (or an array of references): show the relation on each target type too. */
  inverse?: { name: string; title?: string }
  /** TES-482: a field of type `inverse` (resolved schema only): the reference field it is the other side of, and its GROQ. */
  from?: { type: string; path: string; multiple?: boolean; /** TES-569: a byline: the reference sits in each item's `person` */ via?: string }
  groq?: string
  /** TES-482 (N2): rollups and formulas (resolved schema only): what the computed value is; `groq` is then its compiled expression. */
  returns?: 'string' | 'number' | 'boolean' | 'date' | 'list'
  // WS-H taxonomies: `terms` fields as stored, and the reference fields they resolve to.
  taxonomy?: string
  multiple?: boolean
  allowCreate?: boolean
  leafOnly?: boolean
  min?: number
  max?: number
  /** WS-I: allow a strong reference from a public type to a private one */
  allowPrivateRef?: boolean
  // L2 (0.3 field-level additions): layout on every field.
  /** Editor grid width; full width below 40rem. */
  width?: '1/4' | '1/3' | '1/2' | '2/3' | '3/4' | 'full'
  /** Name of a fieldset (accordion) declared on the type or object. */
  fieldset?: string
  placeholder?: string
  /** Fieldsets of an inline object (like TypeDef.fieldsets). */
  fieldsets?: Fieldset[]
  // Type options (read with `opt()` from lib/fieldtypes: they may also sit in `options`).
  layout?: string
  kinds?: string[]
  roles?: string[]
  step?: number
  tone?: 'info' | 'warning' | 'success'
}
/** L2: a collapsible group of fields on a type or object. */
export interface Fieldset { name: string; title?: string; description?: string; collapsible?: boolean; collapsed?: boolean; columns?: number; visibility?: 'public' | 'private' }
// WS-G page builder: presentation metadata on array members (see components/pagebuilder).
export interface MemberPreview { image?: string; description?: string; category?: string }
/** 0.17: a page-builder variant is an item of the `options.list` of a member's string field (usually `variant`). */
export interface MemberVariant { value: string; title?: string; image?: string; description?: string }
export interface MemberPreset { title: string; value: Record<string, any>; description?: string; image?: string }
export type MemberDef = Omit<FieldDef, 'name'> & { name?: string; preview?: MemberPreview; presets?: MemberPreset[] }
export interface TypeDef {
  name: string
  type: 'document' | 'object'
  title?: string
  description?: string
  /** WS-C: "perSite" = one document per site (id `<type>--<site>`) */
  singleton?: boolean | 'perSite'
  /** WS-C: documents carry `_sites` */
  siteScoped?: boolean
  /** WS-C: "document" = one document per language (`_lang`, `_translationOf`) */
  i18n?: 'field' | 'document'
  /** TES-247: copy fields of translations follow the source document. */
  translationSync?: boolean
  icon?: string
  groups?: { name: string; title: string; default?: boolean; visibility?: 'public' | 'private' }[]
  /** L2: collapsible fieldsets (accordions) that fields join with `fieldset`. */
  fieldsets?: Fieldset[]
  fields: FieldDef[]
  /** 2026-11-22, object types: `image`, `description` and `category` for the section picker, inherited by members. */
  preview?: { select?: { title?: string; subtitle?: string; media?: string } } & MemberPreview
  /** 2026-11-22, object types: section picker presets, inherited by every member that lists the type. */
  presets?: MemberPreset[]
  orderings?: { name: string; title: string; by: { field: string; direction: 'asc' | 'desc' }[] }[]
  validation?: Rule[]
  /** TES-483: the object type that holds the project's custom profile fields (the profiles module). */
  profile?: boolean
  /** TES-866: how the type builder offers the object type under Add a field (false: not at all). */
  palette?: false | { description?: string; keywords?: string; tab?: string; singleton?: boolean }
  /** WS-I: private documents never reach anonymous readers. TES-455: with perDocumentVisibility, the default of its documents */
  visibility?: 'public' | 'private'
  /** TES-455: each document is public or private on its own (`_visibility`) */
  perDocumentVisibility?: boolean
  /** WS-I: public form intake (see lib/forms.ts) */
  form?: import('./forms').FormOptions
  /** Set on types contributed by a plugin (read-only). */
  plugin?: string
  /** WS-H, 0.17: a taxonomy (categories, code lists): a document type option. */
  taxonomy?: { hierarchical?: boolean; maxDepth?: number }
  /** 0.37 (K1, TES-375): a page tree: built-in parent (same type) and order (expanded schema). */
  tree?: { maxDepth?: number; orderable?: boolean }
  /** 0.43 (TES-413): the featured image; the resolved schema carries `{ field }` (src/schema/featured.ts). */
  featuredImage?: boolean | string | { field?: string; required?: boolean; title?: string }
  /**
   * 0.54 (TES-443): Notion-style pages (src/editor/expand.ts). The resolved schema carries every key with its default
   * resolved: `title`/`body` are field names or null, `properties` the fields shown as properties, in order.
   */
  editor?: EditorOption
  /** 0.29: publishing dates the publish action maintains, and whether single-document scheduling is offered (default true). */
  options?: { dates?: { published?: string; updated?: string; planned?: string }; schedule?: boolean; /** TES-623: false turns comments off for the type */ comments?: boolean; /** TES-684: the schema locks the type */ locked?: boolean; /** TES-567: the corrections log (resolved: { field }) */ corrections?: boolean | { field?: string }; /** TES-559: the datetime field of the embargo */ embargo?: string; /** TES-569: the type's authorship field */ byline?: string; [key: string]: unknown }
}
// 0.54 (TES-443, TES-449): defined next to the page editor's model (pure, tested under node).
export type { EditorOption, ExtraProperty, ExtraPropertyKind } from '@/fields/properties/model'
import type { EditorOption } from '@/fields/properties/model'
export interface SchemaDef { types: TypeDef[] }

// 0.54 (N): Notion-style pages and saved database views. Server contract: internal/PLAN-0.54.md §§ 1–3,
// src/editor/expand.ts, src/editor/properties.ts, src/views/types.ts.
// The `editor` option and the types of a note's own properties are defined once, in fields/properties/model.ts
// (re-exported above): a note's own property (`extraProperties[]`) has a unique name ignoring case, at most 50 per note.
/** The Query builder's operators (src/query/filter-ops.ts). */
export type ViewOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'match' | 'in' | '!in' | 'defined' | '!defined' | 'true' | 'false' | 'within'
/** TES-487: one condition, or an OR group of them. Values may be "@me", "@today", "@today-7d" and `within` periods. */
export type ViewCondition = { field: string; op: ViewOp; value?: string | number | boolean | null }
export type ViewFilterItem = ViewCondition | { any: ViewCondition[] }
/** A view field: a schema field path, `_updatedAt`, `_createdAt`, `_id` or `status`/`_status` (publication status). */
export interface DocumentView {
  id: string
  type: string
  name: string
  /** C14, TES-522: list (compact rows) and gallery (cards with a cover) next to table and board. */
  kind: 'table' | 'board' | 'list' | 'gallery' | 'calendar' | 'timeline' | 'map' | 'chart' | 'record'
  columns: string[]
  sort: { field: string; dir: 'asc' | 'desc' }[]
  filter: ViewFilterItem[]
  groupBy?: string | null
  /** Boards: the order of the columns, as values of the group field (null: "No value"); others follow as usual. */
  groupOrder?: (string | boolean | null)[]
  /** Table views of a tree type: rows follow the page tree ("Sub-pages"). */
  nested?: boolean
  /** TES-522, galleries: the cover image field ("none": no images; left out: the type's preview image) and card size. */
  cover?: string
  cardSize?: 'small' | 'medium' | 'large'
  /** TES-522: a calendar's or timeline's date field (a timeline's start), a timeline's end, a map's geopoint field. */
  date?: string
  endDate?: string
  geo?: string
  /** TES-522, charts: group by a field, count (or sum a number field), bar or line. */
  chart?: ViewChart
  /** TES-482 (N1): the template the view's New starts from (left out: the type's default). */
  template?: string
  position: number
  createdBy: string | null
  updatedAt: string | null
  /** TES-487: a personal view, seen only by the person who saved it. */
  personal?: true
  /** A default view ("default.<type>.table" / ".board"), served while the type has no saved views; not stored. */
  default?: true
}
export interface ViewRow {
  _id: string
  title: string
  icon: string | null
  values: Record<string, unknown>
  /** C14: the preview subtitle and image (a gallery's cover field); meta: the request's extra values. */
  /** TES-432: with a search, the row's matched words in context (HTML escaped, matches in <mark>). */
  highlights?: { path: string; snippet: string }[]
  subtitle?: string
  media?: unknown
  meta?: Record<string, unknown>
  group?: unknown
  status?: 'draft' | 'changed' | 'published'
  _updatedAt?: string
  /** Nested views: the row's place in the page tree; `context` = shown only as the ancestor of a match. */
  parent?: string | null
  depth?: number
  children?: number
  expanded?: boolean
  context?: true
  /** TES-522: the stored date (and end) a calendar or timeline places the row by; a map's pin. */
  start?: unknown
  end?: unknown
  point?: { lat: number; lng: number }
}
export interface ViewGroup { value: unknown; title: string; count: number }
export interface ViewChart { by: string; sum?: string; type?: 'bar' | 'line' }
/** TES-522 (0.77): the database header of a type: the same in every view (GET …/types/:type/header). */
export interface ViewHeader { cover?: string; description?: string }
/** TES-522: a chart view's grouped numbers (src/views/layouts.ts). */
export interface ViewChartData {
  by: string; measure: 'count' | 'sum'; sum?: string; type: 'bar' | 'line'; total: number; other?: number
  buckets: { value: unknown; label: string; count: number; sum?: number }[]
}
/** POST …/views/:id/rows. */
export interface ViewRows {
  view: DocumentView
  /** TES-522: a linked view's own filters and sort that were applied. */
  linked?: { filter?: ViewFilterItem[]; sort?: { field: string; dir: 'asc' | 'desc' }[]; filterMode?: 'and' | 'replace' }
  rows: ViewRow[]
  next: string | null
  total: number
  /** TES-432, with `search`: the search index is being built (the matches may be incomplete). */
  indexing?: { done: number; total: number } | true
  /** TES-432, with `search`: more matches than a view takes (the best 1000; 5000 with the view's own sort). */
  truncated?: boolean
  groups?: ViewGroup[]
  warnings?: string[]
  /** TES-522: calendar, timeline and map views: matches without a date or location (not placed). */
  missing?: number
  /** TES-522: a chart view's numbers. */
  chart?: ViewChartData
  /** TES-476: the people the rows name, by user id (the Studio shows members from its own list). */
  people?: Record<string, { name: string; avatar?: string; former?: true }>
  /** TES-484: the page as one GROQ-lite query (not exact with status filters, one board column or sub-pages). */
  groq?: { query: string; params: Record<string, unknown>; exact: boolean; /** TES-487: "@me" or relative dates, resolved for this person today */ dynamic?: true }
}

export interface Locale { id: string; title: string }
/** WS-C */
export interface Site { id: string; name: string; url: string; previewUrl?: string; /** this site's languages (a subset of the project's), default and URL overrides */ i18n?: import('@separecms/permalinks').SiteI18n }
/** QQ: settings.media (defaults: metadata strip, creditFromMetadata on, altText warn, delivery on 2560/80, upload on 4096). */
/** TES-548: a library image that looks like another (GET …/similar, the upload result, the asset detail). */
export interface SimilarAsset { _id: string; title: string | null; filename: string | null; url: string; dimensions: { width: number; height: number } | null; size: number | null; createdAt: string; distance: number; similarity: number }
export interface MediaSettings {
  metadata?: 'strip' | 'keepCredit' | 'keep'; creditFromMetadata?: boolean; maxImageMb?: number | null; maxFileMb?: number | null
  altText?: 'optional' | 'warn' | 'required'; inlinePdf?: boolean
  delivery?: { optimize?: boolean; maxDimension?: number; quality?: number }; upload?: { resize?: boolean; maxDimension?: number }
  /** TES-543: named transforms (name → image parameters) and which parameters public requests may use. */
  presets?: Record<string, string>; transforms?: { mode?: 'any' | 'presets'; widths?: number[] }
  /** TES-707: sizes made before the first visitor (defaults on, 3840). */
  warm?: { enabled?: boolean; maxWidth?: number; qualities?: number[]; aspectRatios?: string[] }
}
export interface ProjectSettings {
  /** TES-865: every member signed in to the Studio sees the members' emails (default: admins and who may publish). */
  members?: { showEmails?: boolean } | null
  /** WS-S, QQ: media handling (Settings › Media; src/media/settings.ts) */
  media?: MediaSettings
  defaultDataset: string
  /** The project's IANA time zone (Settings › General): "today", relative dates and the days of calendar and timeline views. */
  timeZone?: string | null
  preview?: { url?: string; secret?: string; origins?: string[] } | null // TES-009: origins the Presentation tool may frame
  /** HTTP caching of public responses and the query cache (only the keys the Studio edits). */
  cache?: { maxAge?: number; sMaxAge?: number; staleWhileRevalidate?: number } | null
  exposeSchema: boolean
  sites?: Site[]
  /** Languages, fallback chains, URL structure and permalinks: the only place languages are stored (always present on read). */
  i18n: import('@separecms/permalinks').I18nSettings
  /** WS-R (TES-014): revision retention and history grouping. */
  history?: { retention?: boolean; days?: number; keepLast?: number; groupWindowMinutes?: number }
  /** 0.17: who owns the schema: "code" (separe schema deploy) or "live" (edited in the Studio or over MCP). */
  schemaOwner?: 'code' | 'live'
  /** TES-385: the map style of map fields (Settings › Media; unset: OpenFreeMap). */
  map?: import('./geometry').MapSettings | null
  /** TES-640: the project dashboard's Quick links (unset: Content and Media). */
  dashboard?: { quickLinks?: import('./dashboards').QuickLink[] } | null
}
export type Role = 'owner' | 'admin' | 'developer' | 'editor' | 'contributor' | 'viewer'
/** 0.17 (WS-C): roles a token can carry (Sanity robot tokens). */
export type TokenRole = Exclude<Role, 'owner'>
/** WS-G (TES-208): who created a token or imposed a policy ceiling: a person or an agent credential. */
export interface CredentialOrigin { kind: 'user' | 'token' | 'personal'; id: string; label: string; client?: string; userId?: string }
export interface Project { id: string; name: string; settings: ProjectSettings; schemaVersion: number; createdAt: string; role?: Role; customRole?: { id: string; name: string }
  /** WS-G (TES-209): set while archived (read-only, hidden from lists by default) */ archivedAt?: string | null; archivedBy?: CredentialOrigin | null
  /** 0.18: the organization the project belongs to (servers send either or both). */ organizationId?: string | null; organization?: import('./organizations').OrgRef | null
  /** TES-830: the effective brand (lists: GET /v1/auth/me, GET /v1/projects); null without one. */ brand?: import('./branding').BrandSummary | null }
export interface Dataset { id: string; projectId: string; name: string; visibility: 'public' | 'private'; contentVersion: number; createdAt: string; /** TES-536 */ frozen?: DatasetFreeze | null }
/** TES-536: who made a dataset read-only, when and why (an operation's freeze ends by itself at operation.expiresAt). */
export interface DatasetFreeze { at: string; /** admins only */ by?: { kind: string; id: string; label: string }; reason: 'manual' | 'promote' | 'restore' | 'migration'; note?: string; operation?: { id: string; label: string; expiresAt: string } }
export interface User { id: string; /** TES-865: left out of other members for a viewer or contributor (Settings › Members › Member emails) */ email: string; name: string; isInstanceAdmin: boolean; status: string; createdAt: string; lastLoginAt: string | null
  /** 2026-12-04: the name in parts (left out for an account with a single name); `name` is made from it. */ names?: import('./names').NameParts }
export interface Me { user: User; csrfToken?: string; projects: Project[]; twoFactor?: boolean; /** TES-835: what the two-factor policies ask of the person (only while one covers them) */ twoFactorPolicy?: import('./two-factor').TwoFactorRequirement; /** TES-396: the first-run wizard is open (instance admins) */ setupWizard?: boolean
  /** 0.18: the organizations the person belongs to, with their role in each. */ organizations?: { id: string; name: string; slug: string; role: import('./organizations').OrgRole | null; member?: boolean; /** TES-830 */ brand?: import('./branding').BrandSummary | null }[]
  /** TES-493: the session sees Separe as `user` on behalf of seeAs.admin. */ seeAs?: import('./seeAs').SeeAsState
  /** TES-429: the cookie session. */
  session?: SessionView
  /** TES-624: the server has exactly one organization (single-organization mode). */
  singleOrganization?: boolean }
/** TES-429: GET /v1/auth/session (src/auth/sessions.ts sessionView). */
export interface SessionView {
  id: string; remember: boolean; createdAt: string; lastSeenAt: string
  /** When the session ends without further activity, and which limit decides. */
  expiresAt: string; endsBy: 'idle' | 'max'; absoluteExpiresAt: string
  idleTimeoutMinutes: number; maxDays: number
  /** The server's clock when it answered (for clock skew). */
  serverTime: string
}
/** scope (WS-B): custom roles may be limited to datasets and document types (null = unrestricted). */
export interface ProjectInfo { project: Project; role: Role; permissions: string[]; datasets: Dataset[]; customRole?: { id: string; name: string }; scope?: { datasets: string[] | null; types: TypeScope }
  /** 0.17 (WS-C): optional modules and whether each is on for this project. */
  modules?: ModuleState[]
  /** 0.18: the project's organization, when the server sends it beside the project. */
  organization?: import('./organizations').OrgRef | null
  /** QQ: the server's upload limits in MB (SEPARE_MAX_IMAGE_MB, SEPARE_MAX_FILE_MB). */
  mediaLimits?: { maxImageMb: number; maxFileMb: number }
  /** TES-417: where the project API answers (the site address; the project host when the server has a base domain). */
  api?: ProjectApiInfo
  /** TES-830: the project's own brand and the effective one (its organization's fills the gaps). */
  brand?: import('./branding').BrandView }
export interface ProjectApiInfo { url: string; projectHost: { origin: string; url: string; sdk: { apiHost: string; useProjectHostname: true } } | null }
export type ModuleName = 'ai' | 'agents' | 'forms' | 'automations' | 'notifications' | 'digests' | 'firewall' | 'translation' | 'analytics' | 'profiles' | 'comments' | 'discussions' | 'notes' | 'feeds' | 'chat'
export interface ModuleState { name: ModuleName; enabled: boolean; source: 'default' | 'instance' | 'organization' | 'project' }

export interface ValidationIssue { path: string; keyedPath: string; code: string; level: 'error' | 'warning'; message: string; hint?: string; received?: unknown; /** WS-G: error inside a hidden item, reported as a warning */ downgraded?: boolean }
export interface Doc extends Obj { _id: string; _type: string; _rev: string; _createdAt: string; _updatedAt: string }
/** TES-560: the `_ai` stamp of a version an AI agent wrote or changed (src/ai/provenance.ts). */
export interface AiStamp { generated: 'generated' | 'assisted'; writtenAt: string; reviewedAt?: string; review?: 'edit' | 'publish' | 'mark' | 'approval' }
/** TES-560: who wrote and who reviewed (documentInfo `ai`). */
export interface AiProvenanceInfo {
  current: AiStamp | null
  draft: AiStamp | null
  published: AiStamp | null
  writers: { agent: string; via: string | null; model: string | null; at: string; approvedBy: string | null }[]
  reviewedBy: { id: string; name: string } | null
  requireHumanReview: boolean
}

export interface DocInfo {
  id: string
  /** TES-560: AI provenance, when an AI agent wrote or changed a version. */
  ai?: AiProvenanceInfo
  status: 'draft' | 'changed' | 'published'
  published: Doc | null
  draft: Doc | null
  validation: { valid: boolean; errors: ValidationIssue[]; warnings: ValidationIssue[] }
  referencedBy: string[]
  /** TES-477 (types with per-document visibility): what is set on the document, what applies, and where it comes from. */
  visibility?: 'public' | 'private' | null
  effectiveVisibility?: 'public' | 'private'
  visibilitySource?: 'explicit' | 'inherited' | 'type'
  /** With `inherited`: the parent page whose visibility applies (null: not readable, or a move waiting to be published). */
  inheritedFrom?: string | null
}
export interface Revision { rev: string; transactionId: string; author: string; kind: string; createdAt: string; deleted: boolean; agent?: import('./agent').AgentTag | null }
/** WS-R (TES-014): consecutive edits by one author within the project's window (GET …/history?group=1). Newest first. */
export interface RevisionGroup { rev: string; kind: string; author: string; agent: import('./agent').AgentTag | null; count: number; from: string; to: string; revisions: Revision[] }
export interface WriteResult {
  transactionId: string
  dryRun: boolean
  results: { id: string; operation: 'create' | 'update' | 'delete' | 'none' }[]
  validation: { id: string; valid: boolean; errors: ValidationIssue[]; warnings: ValidationIssue[] }[]
  documents?: Doc[]
  /** 0.29: e.g. published_date_in_future (the document went live now although its published date is later). */
  warnings?: { id: string; code: string; message: string; hint?: string; details?: Record<string, unknown> }[]
  /** TES-477: the documents a visibility action named, as the write leaves them. */
  visibility?: { id: string; visibility: 'public' | 'private' | null; effectiveVisibility: 'public' | 'private'; visibilitySource: 'explicit' | 'inherited' | 'type'; inheritedFrom?: string | null }[]
  /** TES-477: documents whose visibility the write changes (the named ones and pages that inherit), and what their files do. */
  visibilityChanges?: { toPrivate: number; toPublic: number; ids: string[]; files?: { toPublic: number; toPrivate: number; stayPublic: number } }
}
export interface AssetDoc extends Doc {
  _type: 'separe.imageAsset' | 'separe.fileAsset'
  assetId: string; sha1hash: string; extension: string; mimeType: string; size: number; originalFilename?: string
  path: string; url: string; /** WS-I: private asset (url is null; signed URLs only) */ private?: boolean; title?: string; altText?: string; /** alt text in the project's other locales */ altTextI18n?: Record<string, string>; description?: string; tags?: string[]
  /** TES-546: the media library folder (an id); none = the top level */ folder?: string
  metadata?: { dimensions?: { width: number; height: number; aspectRatio: number }; lqip?: string; palette?: { dominant?: { background: string; foreground: string } }; hasAlpha?: boolean }
}
export interface SchemaChange { kind: string; path: string; breaking: boolean }
export interface SchemaSaveResult {
  version: number; saved: boolean; changes: SchemaChange[]; breaking: boolean; impact: Record<string, { documents: number; wouldFail: number; sample: string[] }>
  /** TES-149: force is needed only when existing documents would fail validation (absent on servers before 0.6). */
  forceRequired?: boolean
  /** TES-149: e.g. breaking_change_saved when a breaking change was saved without force. */
  warnings?: { code: string; message: string; paths: string[]; hint?: string; /** fields_removed_with_data: documents with a value, per removed path */ counts?: Record<string, number> }[]
  /** 0.17: the schema owner after the call. */
  owner?: 'code' | 'live'
  /** TES-514: stored documents of the affected types that hold data this schema does not describe; `added` is what the change adds. */
  dataIntegrity?: import('./integrity').IntegrityImpact
}
/** 0.17: PUT /v1/projects/:pid/schema/owner (dry run first). */
export interface SchemaOwnerResult { from: 'code' | 'live'; owner: 'code' | 'live'; changed: boolean; dryRun: boolean; saved: boolean; types: string[]; version: number; note: string }
/**
 * C15: the document types a principal reads and writes (src/auth/permissions.ts). read null = every type, private content
 * included; "*" in read = every other type without its private content; write null = every type.
 */
export interface TypeScope { read: string[] | null; write: string[] | null }
export const ANY_TYPE = '*'
export interface Token { id: string; projectId: string; label: string; prefix: string; /** 0.17 (WS-C): null = custom permission list */ role?: TokenRole | null; permissions: string[]; datasets: string[] | null; createdBy: string | null; createdAt: string; lastUsedAt: string | null; /** C15: the type scope (default { read: ["*"], write: null }) */ types?: TypeScope; /** WS-G (TES-208): who created it; null = unknown */ origin?: CredentialOrigin | null; /** TES-551 (M3): the custom agent it acts as */ actsAsAgentId?: string | null
  /** TES-700: the client of the last use (client details) */ lastUsedClient?: import('@/components/client-details/ClientSummary').ClientDetails | null }
export interface TokenCreated { token: Token; secret: string; mcp: { url: string; claudeCode: string; json: unknown } }
export interface Member extends User { role: Role; roleId?: string | null; roleName?: string | null; twoFactor?: boolean; joinedAt?: string }
export interface CorsOrigin { id: string; origin: string; allowCredentials: boolean }
export interface Webhook { id: string; projectId: string; datasetId: string; name: string; url: string; events: string[]; filter: string | null; projection: string | null; /** TES-450: header names only (values are write-only) */ headers: string[]; headersError?: string; /** TES-242: the secret itself is only in the create and rotate answers ({ hook, secret }) */ secretSet?: boolean; secretHint?: string | null; secretError?: string; enabled: boolean; consecutiveFailures: number; /** TES-530: when the current failing streak began */ failingSince?: string | null; createdAt: string; /** WS-I */ includePrivate?: boolean; /** C4: changes within this many seconds go out as one delivery */ debounceSeconds: number }
/** Webhook delivery log entry. `lastResponse` is the receiver's last answer (cut to 1 KB). */
export interface Delivery { id: string; /** C4 */ webhookId: string; webhookName: string; nextAttemptAt: string | null; transactionId: string; documentId: string; operation: string; status: string; attempts: number; lastStatus: number | null; lastError: string | null; lastResponse?: string | null; createdAt: string; completedAt: string | null }
export interface IssuesReport { schemaVersion: number; documents: { id: string; type: string; errors: number; warnings: number; issues: ValidationIssue[] }[]
  /** TES-514: documents whose stored data the schema does not describe (warnings only), with the count. */
  integrity?: { id: string; type: string; count: number }[]
  /** TES-541: a re-validation of this dataset is running; the counts only for callers who read the whole dataset. */
  validating?: { done: number; total: number } | true }
