// Wire types for the Separe API.
export type Json = string | number | boolean | null | Json[] | { [k: string]: Json }
export type Obj = Record<string, any>

// The schema: the public format of sdk/schema.d.ts plus what the resolved schema adds.
export type { ConditionalFlag, EditorOption, FieldDef, Fieldset, MemberDef, MemberPreset, MemberPreview, MemberVariant, PreviewSelect, Rule, SchemaDef, TypeDef } from './schema-types'
export type { ExtraProperty, ExtraPropertyKind } from '@/fields/properties/model'

// 0.54 (N): Notion-style pages and saved database views. On the server:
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
  /** TES-982: what new files of the library are (default public). */
  newFiles?: 'public' | 'private'
  delivery?: { optimize?: boolean; maxDimension?: number; quality?: number }; upload?: { resize?: boolean; maxDimension?: number }
  /** TES-543: named transforms (name → image parameters) and which parameters public requests may use. */
  presets?: Record<string, string>; transforms?: { mode?: 'any' | 'presets'; widths?: number[] }
  /** TES-707: sizes made before the first visitor (defaults on, 3840). */
  warm?: { enabled?: boolean; maxWidth?: number; qualities?: number[]; aspectRatios?: string[] }
  /** TES-549: AI tags for new images (defaults off, 8 tags, 200 images a day; perDay 0: no limit). */
  aiTags?: { onUpload?: 'off' | 'suggest' | 'apply'; max?: number; perDay?: number }
}
export interface ProjectSettings {
  /** TES-865: every member signed in to the Studio sees the members' emails (default: admins and who may publish). */
  members?: { showEmails?: boolean } | null
  /** TES-883: document types pinned to the top of Content for everyone, in order (src/structure/pins.ts). */
  content?: { pinned?: string[] } | null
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
  /** TES-582: what a sign-in through an organization's provider leaves out, and the organizations that open with theirs only. */
  sso?: import('./sso').SessionSso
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
export interface ProjectInfo { project: Project; role: Role; permissions: string[]; datasets: Dataset[]; customRole?: { id: string; name: string }; scope?: { datasets: string[] | null; types: TypeScope; /** TES-583 */ writeScopes?: WriteScope[]; /** TES-583: with a write limit, the types of new documents and what they start with */ create?: Record<string, Record<string, unknown>> }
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
export type { ModuleName } from '@separecms/module-names'
import type { ModuleName } from '@separecms/module-names'
export interface ModuleState { name: ModuleName; enabled: boolean; source: 'default' | 'instance' | 'organization' | 'project'
  /** Off because this module (one it needs, or the one it is a part of) is off */ missing?: ModuleName; /** The module it is a part of (workspace.notes: workspace) */ partOf?: ModuleName }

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
  /** TES-956: the caller cannot publish, and may delete this draft: they created it and it was never published. */
  mayDelete?: boolean
  /** TES-584: where an approval rule asks for a review, or the caller may ask for one, or somebody did. */
  review?: import('./reviews').DocReview
  /** TES-583: only for a person with a write limit: what they may do with this document, as the server decides it. */
  writeScope?: DocumentWriteInfo
}
export interface Revision { rev: string; transactionId: string; author: string; kind: string; createdAt: string; deleted: boolean; agent?: import('./agent').AgentTag | null; version?: 'draft' | 'published'
  /** TES-950: the revision that holds what the document was before this one; null when none is kept. */
  previous?: string | null }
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
/** TES-583: which documents (a filter), which top-level fields and which languages may be changed; null = every one. */
export interface WriteScope { filter: string | null; fields: string[] | null; locales?: string[] | null; /** The stored limit cannot be read: nothing may be changed until it is set again. */ unreadable?: boolean }
/** TES-583: src/content/write-scope.ts DocumentWriteInfo. */
export interface DocumentWriteInfo {
  canEdit: boolean; canPublish: boolean; readOnlyFields: string[]; frozenFields: string[]; fieldsOnly: boolean
  /** The languages of its localized texts the person may change (left out: every one, or the document has one language). */ locales?: string[]
  publishBlockedBy?: { fields: string[]; hiddenFields?: number; /** Which languages differ, as "title.en" */ paths?: string[] }
  /** In words: "documents where Office is North, only the fields Title and Body". */
  limit: string
}
/** TES-583: POST /v1/projects/:pid/roles/check. */
export interface WriteScopeCheck {
  writeScope: WriteScope | null; limit: string; warnings: string[]
  matches: { dataset: string; total: number; of: number; byType: { type: string; title: string; matches: number; of: number }[]; examples: { id: string; type: string; title: string }[] }
  create: Record<string, Record<string, unknown>> | null
}
export const ANY_TYPE = '*'
export interface Token { id: string; projectId: string; label: string; prefix: string; /** 0.17 (WS-C): null = custom permission list */ role?: TokenRole | null; permissions: string[]; datasets: string[] | null; createdBy: string | null; createdAt: string; lastUsedAt: string | null; /** C15: the type scope (default { read: ["*"], write: null }) */ types?: TypeScope; /** TES-583 */ writeScope?: WriteScope | null; /** TES-583: writeScope in words */ writeLimit?: string; /** WS-G (TES-208): who created it; null = unknown */ origin?: CredentialOrigin | null; /** TES-551 (M3): the custom agent it acts as */ actsAsAgentId?: string | null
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
