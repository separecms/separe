import type { MediaSettings } from '../media/settings.ts' // QQ
import type { CacheSettings } from '../cache/settings.ts'
import type { AnalyticsSettings } from '../analytics/settings.ts' // WS-N
import type { FirewallSettings } from '../firewall/settings.ts' // WS-W
import type { Doc } from '../query/index.ts'
import type { ValidationResult } from '../schema/types.ts'
import type { I18nSettings, SiteI18n } from '../i18n/permalinks.ts' // WS-K
import type { StoreHooks } from './hooks.ts' // TES-878
import type { BoundWriteScope } from '../auth/write-scope.ts' // TES-583

/**
 * TES-010: `release:<id>[,<id>…][,drafts]` lays release versions (first id on top) over published, or over drafts over
 * published when the stack ends in `drafts`. Parse client input with parsePerspective (src/releases/perspective.ts).
 */
export type Perspective = 'published' | 'drafts' | 'raw' | `release:${string}`
/**
 * 0.17 (WS-C): Sanity's roles. owner and admin manage the project; developer = everything except members, tokens and
 * other admin settings; editor = content incl. publishing; contributor = drafts and assets, no publishing; viewer = read.
 */
export type Role = 'owner' | 'admin' | 'developer' | 'editor' | 'contributor' | 'viewer'
/** The roles a token can carry (Sanity robot tokens). `owner` is a person only. */
export type TokenRole = Exclude<Role, 'owner'>
export const TOKEN_ROLES: TokenRole[] = ['viewer', 'contributor', 'editor', 'developer', 'admin']
export type Permission = 'content:read' | 'content:write' | 'content:publish' | 'assets:write' | 'schema:write' | 'admin'
  // WS-I: write-only permission. Creates documents of the types in the token's `types.write` (private types only); grants no reads.
  | 'content:create'
  // WS-N: read the project's analytics (traffic, performance, queries, request log, agent usage).
  | 'analytics:read'
  // WS-W (TES-260): change the project firewall (rules, presets, bans). Reading it needs this or analytics:read.
  | 'firewall:write'
  // TES-281: automations. read = list, runs and logs; write = save, enable, delete, dry runs, secrets; run = start, retry, cancel.
  | 'automations:read' | 'automations:write' | 'automations:run'
  // WS-N (0.10): email. read = the email log (metadata), settings (credentials never) and suppressions; manage = settings,
  // test emails, resend, suppressions, the events token. Message bodies also need read access to their source.
  | 'email:read' | 'email:manage'
  // WS-I (0.15): register missing UI dictionary keys only (new keys, never overwrites, reads nothing). content:publish implies it.
  | 'dictionary:register'
  // 0.34 (TES-365): read the project's activity log (who did what, where and how). Admins have it; roles can grant it.
  | 'activity:read'
  // TES-587: manage the files outside the media library (Media › Attachments: comment attachments, form uploads, plugin
  // sources): list, download, delete, copy to the library, the orphans report. Admins have it; custom roles can grant it.
  | 'files:manage'
  // 0.37 (TES-372): use the server's LLM in this project (AI actions, the assistant, AI translation, plugins' ctx.llm).
  // Granted per project by settings.ai (src/ai/access.ts): never by a role list alone, see resolveAccess.
  | 'ai:use'
  // TES-585: project discussions (the `workspace.discussions` part). read = the threads and their posts; write = start
  // discussions, reply, edit and trash your own posts, react, follow. Moderation (pin, lock, categories, others' posts) is admin.
  | 'discussions:read' | 'discussions:write'
  // TES-561: preview links: share a document's draft or a release with someone who has no
  // account, and manage those links. Owners, admins, developers and editors have it; custom roles and tokens can grant it.
  | 'preview:share'
  // TES-858: read and write the private fields of documents (`visibility: "private"` on a field, group or fieldset).
  // Owners, admins, developers, editors and contributors have it; viewers and read tokens (websites) do not.
  | 'content:private-fields'
  // TES-1012: make and change the project's custom MCP servers (the mcp_servers module) and their tokens that read.
  // Owners and admins have it; custom roles can grant it. A token that writes needs admin.
  | 'mcp:manage'
export const PERMISSIONS: Permission[] = ['content:read', 'content:write', 'content:publish', 'assets:write', 'schema:write', 'admin', 'content:create', 'analytics:read', 'firewall:write',
  'automations:read', 'automations:write', 'automations:run', 'email:read', 'email:manage',
  'dictionary:register', 'activity:read', 'files:manage', 'ai:use', 'discussions:read', 'discussions:write', 'preview:share', 'content:private-fields', 'mcp:manage']

export interface User {
  id: string
  email: string
  name: string
  isInstanceAdmin: boolean
  status: 'invited' | 'active' | 'disabled'
  createdAt: string
  lastLoginAt: string | null
  /** TES-537: when the person last proved they read this address (an emailed sign-in, invitation, reset or confirmation link); null when never. */
  emailVerifiedAt: string | null
  /** 2026-12-04: the name in parts (src/identity/names.ts); left out for an account with a single name. `name` is derived from it. */
  names?: import('../identity/names.ts').NameParts
}

/** WS-C: a website served from the project's shared content. */
export interface Site {
  id: string
  name: string
  url: string
  /** Preview URL template ({path}, {id}, {type}); falls back to settings.preview.url. */
  previewUrl?: string
  /** Per-site override of the project's languages and URL settings (shallow merge): `languages` is the subset this site serves (default: all). */
  i18n?: SiteI18n
}

export interface ProjectSettings {
  defaultDataset: string
  /** TES-777: the assistant's personas of this project: its own, its switches, its default (src/ai/personas.ts). */
  personas?: { list?: unknown[]; enabled?: Record<string, boolean>; default?: string }
  /** TES-944: the project's switches of the built-in AI instructions (src/ai/writing-style.ts). */
  builtInInstructions?: Record<string, boolean> | null
  /**
   * Website preview: the draft-mode enable URL template ({path}, {slug}, {lang}, {site}, {id}, {type}), its secret, and
   * TES-009 extra origins the Presentation tool may frame (the URL's origin and every site's URLs are always allowed).
   */
  preview?: { url?: string; secret?: string; origins?: string[] }
  exposeSchema: boolean
  /** WS-A: per-project plugin enablement and options (secret options live in plugin_secrets). */
  plugins?: Record<string, { enabled?: boolean; /** TES-892: the switches of the plugin's parts. */ parts?: Record<string, boolean>; options?: Record<string, unknown> }>
  /** WS-C: websites sharing this project's content. */
  sites?: Site[]
  /**
   * WS-S (S-39, S-40), QQ: media handling (metadata in originals, credit from tags, upload limits, alt text policy,
   * inline PDFs, optimized delivery, resize on upload). Validated and read in src/media/settings.ts.
   */
  media?: MediaSettings
  /** Languages, fallback chains, URL structure and permalinks: the only place languages are stored. Always present on read. */
  i18n: I18nSettings
  /** WS-M (TES-196): query cache, HTTP Cache-Control for public responses and CDN purge on publish. */
  cache?: CacheSettings
  /** WS-N: request log, rollups and query analytics (src/analytics/settings.ts). */
  analytics?: AnalyticsSettings
  /**
   * WS-W (TES-260): firewall and bot protection (src/firewall/settings.ts). Stored in its own table (firewall_settings),
   * not in projects.settings; GET /v1/projects/:id adds it for readers and PATCH routes it to the firewall.
   */
  firewall?: FirewallSettings
  /** WS-K 0.5 (TES-248): redirect manager options. `auto` adds a managed redirect when a published URL changes. */
  redirects?: { auto?: boolean; autoStatus?: 301 | 308 }
  /** WS-R (TES-014): revision retention and history grouping (src/content/retention.ts; defaults 90 days / last 50 / 10 min). */
  history?: { retention?: boolean; days?: number; keepLast?: number; groupWindowMinutes?: number }
  /** 0.34 (TES-365): activity log retention (days in the database, 7–3650, default 90) and archive files (months, default 60; 0 = forever). */
  activity?: { retentionDays?: number; archiveMonths?: number; archiveEnabled?: boolean }
  /**
   * 0.17: who owns the schema and the Structure. "code" (default): `separe schema deploy` from the site's
   * separe.config.ts; live writes answer 409 schema_managed_in_code. "live": an admin took it over (Studio, MCP, HTTP).
   */
  schemaOwner?: 'code' | 'live'
  /** 0.17: operational settings per form type (notify, origins, retention, captcha, statuses, rate limit, redirects); src/forms/settings.ts. */
  forms?: Record<string, import('../forms/settings.ts').FormSettings>
  /** WS-O: the project's IANA time zone (setup wizard; e.g. "Europe/Bratislava"). Display default for schedules and dates. */
  timeZone?: string
  /** 0.17 (WS-C): turn off optional modules the instance enables, for this project only (src/modules.ts). */
  modules?: Partial<Record<import('../modules.ts').ModuleName, boolean>>
  /** 0.37 (TES-372): AI governance (src/ai/settings.ts). Changed only through PATCH /v1/projects/:pid/ai. */
  ai?: import('../ai/settings.ts').ProjectAiSettings
  /** TES-385: the map style of the Studio's map fields (src/maps/settings.ts); unset: OpenFreeMap. */
  map?: import('../maps/settings.ts').MapSettings
  /** 0.99 (TES-557): the feeds module (src/feeds/config.ts); Settings › Feeds, PATCH /v1/projects/:pid/feeds. */
  feeds?: import('../feeds/config.ts').FeedSettings | null
  /**
   * TES-725: the project dashboard's stored definition (src/dashboards/definition.ts), changed only through
   * PUT/DELETE /v1/dashboards/project/:id/definition; unset: the default dashboard.
   */
  dashboard?: import('../dashboards/definition.ts').StoredDashboard
  /**
   * TES-684: the Studio's lock overrides per document type (src/content/type-lock.ts), changed only through
   * PUT/DELETE /v1/projects/:pid/type-locks/:type. A type without an entry follows its schema's options.locked.
   */
  typeLocks?: Record<string, import('../content/type-lock.ts').TypeLockOverride> | null
  /**
   * TES-771: approval rules (who must approve what, how many people) and the Needs you reminders (src/inbox/rules.ts),
   * changed only through PUT /v1/projects/:pid/approval-rules.
   */
  approvals?: import('../inbox/rules.ts').ApprovalSettings
  /**
   * TES-830: the project's brand (display name and the stored file of each image; src/branding/brand.ts). The name
   * changes with PATCH /v1/projects/:pid, the images with PUT/DELETE /v1/projects/:pid/brand/:slot.
   */
  brand?: import('../branding/brand.ts').StoredBrand | null
  /** TES-865: the members list. `showEmails`: every member signed in to the Studio sees the members' emails (default: admins and editors only; src/identity/member-view.ts). */
  members?: { showEmails?: boolean } | null
  /** TES-883: the Content screen. `pinned`: document types at the top of its root for everyone, in order (src/structure/pins.ts). */
  content?: { pinned?: string[] } | null
}

export interface Project {
  id: string
  name: string
  settings: ProjectSettings
  schemaVersion: number
  createdAt: string
  /** WS-G (TES-209): set while the project is archived (read-only, hidden from lists by default). */
  archivedAt?: string | null
  /** WS-G (TES-209): who archived it (a person or an agent credential). */
  archivedBy?: CredentialOrigin | null
  /** 0.18 (WS-O1): the organization the project belongs to (every project has exactly one). */
  organizationId: string
}

export interface Dataset {
  id: string
  projectId: string
  name: string
  visibility: 'public' | 'private'
  contentVersion: number
  createdAt: string
  /** TES-536: set while the dataset is read-only (src/content/freeze.ts); null otherwise. */
  frozen: DatasetFreeze | null
}

/** TES-536: who made a dataset read-only, when and why. An operation's freeze ends by itself at `operation.expiresAt`. */
export interface DatasetFreeze {
  at: string
  by: { kind: string; id: string; label: string }
  reason: 'manual' | 'promote' | 'restore' | 'migration'
  note?: string
  /** Set by an operation (promote, restore, a copy from another server, a migration); renewed while it runs. */
  operation?: { id: string; label: string; expiresAt: string }
}

/**
 * C15: the document types a principal reads and writes (null = every type). The rules are in src/auth/permissions.ts:
 * "*" in `read` stands for every type it does not name, without their private content; `write` stays within `read`.
 */
export interface TypeScope { read: string[] | null; write: string[] | null }

/**
 * TES-583: which documents, fields and languages the holder of a role or a credential may change, inside what
 * `types.write` allows: `filter` is a condition on the document's own fields, `fields` a list of top-level fields,
 * `locales` a list of language ids; null = no limit of that kind. The rules are in src/auth/write-scope.ts.
 */
export interface WriteScope { filter: string | null; fields: string[] | null; locales: string[] | null }

export interface ApiToken {
  id: string
  projectId: string
  label: string
  prefix: string
  /** 0.17 (WS-C): the token's role. null = a custom permission list (`permissions`, the advanced layer). */
  role?: TokenRole | null
  /** The role's permissions, or the custom list. */
  permissions: Permission[]
  datasets: string[] | null
  createdBy: string | null
  createdAt: string
  lastUsedAt: string | null
  /** WS-D: requests per minute (null = instance default) */
  rateLimit?: number | null
  /**
   * C15: the document types this token reads and writes (src/auth/permissions.ts TypeScope). Default `{ read: ["*"],
   * write: null }`: every type but no private content (WS-S, TES-217 R-01: a private type only when named). Tokens
   * with `admin` read private content too.
   */
  types?: TypeScope
  /** C15: the scope of the person an OAuth grant or a personal agent credential acts for (never stored). */
  userTypes?: TypeScope
  /** TES-583: the documents, fields and languages this token may change; null = no limit. */
  writeScope?: WriteScope | null
  /** TES-583: the write scopes of the person an OAuth grant or a personal agent credential acts for (never stored). */
  userWriteScopes?: readonly BoundWriteScope[]
  /** WS-O: agent policy (tool allow/deny lists, read-only, approvals, limits); see src/mcp/policy.ts */
  agentPolicy?: AgentPolicy | null
  /** WS-O: the user a user-level credential (personal token, multi-project OAuth grant) acts for; never stored on api_tokens */
  userId?: string
  /** WS-O: 'personal' when this is the per-project view of a user-level credential (src/mcp/credential.ts); TES-475: 'instance' = an instance token's view (src/identity/instance-tokens.ts) */
  credential?: 'project' | 'personal' | 'organization' | 'instance'
  /**
   * TES-1012: the custom MCP server this credential opens, and nothing else (never stored; src/mcp-servers/access.ts).
   * Without `readLimit` next to it the token has no access at all: a connection to a server whose limits were not
   * worked out must not act as an ordinary token.
   */
  mcpServer?: string
  readLimit?: import('../auth/read-limit.ts').ReadLimit
  /** TES-1012: the type scopes and the sharing of the people behind the server; all of them apply. */
  extraTypes?: TypeScope[]
  sharingCap?: { admin: boolean; person: string | null }[]
  /** 0.18 (WS-O1): set on the per-project view of an organization token (src/organizations/access.ts). */
  organizationId?: string
  /** WS-G (TES-208): the principal that created the token; null = unknown (created before 0.6, or by the server). */
  origin?: CredentialOrigin | null
  /** TES-551 (M2): the custom AI agent this token is the credential of (no usable secret; managed with the agent). */
  agentId?: string | null
  /** TES-551 (M3): an external token linked to a custom agent: it acts as that agent (src/ai/agent-link.ts). */
  actsAsAgentId?: string | null
}

/** WS-G (TES-208): which person or agent credential created a token or imposed a policy ceiling. */
export interface CredentialOrigin {
  /** user = a person in the Studio or API; token = a project API token or one-project OAuth grant; personal = a personal agent token or multi-project OAuth grant */
  kind: 'user' | 'token' | 'personal'
  id: string
  label: string
  /** OAuth client name, when the credential backs an OAuth grant. */
  client?: string
  /** The user an agent credential acts for. */
  userId?: string
}

/**
 * WS-O, simplified in 0.17 (WS-C): the MCP tools an agent credential runs only after a person approves them.
 * Entries are tool names ("publish"), tool group names ("content.publish", "admin") or "writes" (every change).
 */
export interface AgentPolicy {
  requireApproval: string[]
}

/** WS-D: who/what made a write on behalf of an agent (stored in revision + transaction metadata as `agent`). */
export interface AgentTag {
  /** token = an API/OAuth token principal; llm = a server-side agent action (generate, translate, ...) */
  kind: 'token' | 'llm'
  tokenId?: string
  label?: string
  /** mcp | api | studio | chat:<platform> (TES-833: a team chat) */
  via?: string
  client?: string
  action?: string
  provider?: string
  model?: string
  userId?: string
  /** TES-281: the automation that made the write (via 'automation'); loop protection and chain depth read it. */
  automation?: string
  /** TES-281: the automation run that made the write. */
  runId?: string
  /** TES-281: chain depth of the write (1 = written by a run a person or a schedule started). */
  depth?: number
  /** TES-551: the AI agent that made the write (the built-in assistant or actions agent, custom agents in M2). */
  agentId?: string
  agentName?: string
  /** TES-551: the AI run (ai_runs) that made the write; `runId` is an automation run's. */
  aiRunId?: string
  /** TES-560: the person (user id) who approved this AI change (a held call, a proposal); set by the write pipeline only. */
  approvedBy?: string
}

/**
 * Document events, plus TES-010 release lifecycle events (`release.published`, …) and (TES-528) `schedule.failed` (a
 * single-document schedule could not run) and `profile.updated` (a profile the project's website may read changed).
 */
type WebhookEvent = 'published' | 'unpublished' | 'deleted' | 'submitted'
  | 'release.published' | 'release.scheduled' | 'release.unscheduled' | 'release.failed' | 'release.archived' | 'release.unarchived' | 'release.deleted'
  | 'schedule.failed' | 'profile.updated'
  | 'asset.created' | 'asset.updated' | 'asset.replaced' | 'asset.deleted'
  | 'ai.run.succeeded' | 'ai.run.failed' | 'ai.run.waiting'
export const RELEASE_EVENTS = ['release.published', 'release.scheduled', 'release.unscheduled', 'release.failed', 'release.archived', 'release.unarchived', 'release.deleted'] as const
/** TES-528: events that are not about one document or release (their body is their own; filters and projections do not apply). */
export const OTHER_EVENTS = ['schedule.failed', 'profile.updated'] as const
/** TES-544: media library changes (src/webhooks/assets.ts). The filter applies to each asset; the body is fixed. */
export const ASSET_EVENTS = ['asset.created', 'asset.updated', 'asset.replaced', 'asset.deleted'] as const
/** TES-551 (M2): an AI agent's background run finished, failed (also: ran out of time) or waits for a person (src/ai/runtime/runner.ts). */
export const AI_RUN_EVENTS = ['ai.run.succeeded', 'ai.run.failed', 'ai.run.waiting'] as const

export interface Webhook {
  id: string
  projectId: string
  datasetId: string
  name: string
  url: string
  events: WebhookEvent[]
  filter: string | null
  projection: string | null
  /** Custom request headers in plain text (server-side only: sealed at rest, API responses show names, TES-450). */
  headers: Record<string, string>
  /** TES-450: true when the stored headers cannot be decrypted (SEPARE_SECRET_KEY changed): deliveries go without them. */
  headersUnreadable?: boolean
  /** The signing secret in plain text (server-side only: API responses replace it with `secretHint`, TES-242). */
  secret: string
  /** WS-S (TES-242): last four characters of the secret, or null. */
  secretHint?: string | null
  /** WS-I: also deliver events for documents of private types (opt-in). */
  includePrivate?: boolean
  /** C4: changes within this many seconds go out as one delivery (deploy hooks); 0 sends each change on its own. */
  debounceSeconds: number
  enabled: boolean
  consecutiveFailures: number
  /** TES-530: when the current failing streak began (null while deliveries work). */
  failingSince?: string | null
  createdAt: string
}

/** TES-014: one stored revision row that is past the retention window. */
export interface RetentionCandidate { documentId: string; rev: string; kind: string; createdAt: string }

/** TES-935: one write of the write log (transactions). */
export interface WriteLogEntry { transactionId: string; author: string; agent: AgentTag | null; createdAt: string; /** The published versions the write stored or removed (base ids). */ published: ReadonlySet<string> }
export interface RevisionMeta { rev: string; transactionId: string; author: string; kind: string; createdAt: string; deleted: boolean; agent?: AgentTag | null
  /** Which version of the document the row is about: a publish writes two rows with one rev (the published version stored, the draft removed). */
  version?: 'draft' | 'published' }

export interface PreparedWrite {
  transactionId: string
  author: string
  upserts: Doc[]
  deletes: string[]
  validation: Map<string, ValidationResult>
  mutations: unknown[]
  /** revision kind per doc id: edit | publish | unpublish | delete | restore */
  kinds: Map<string, string>
  schemaVersion: number
  /** WS-D: set when a token/agent made the write */
  agent?: AgentTag | null
  /** WS-A: state of each touched id before the commit (null = did not exist); set by the content service. */
  previous?: Map<string, Doc | null>
  /**
   * 0.20 (WS-V, R-10): a privacy erasure by the form retention job (deletes only). It may run in read-only projects
   * (archived, or of a suspended organization): erasing personal data on time is a legal duty, not a content change.
   */
  erasure?: 'retention'
  /**
   * TES-684: a restore of a snapshot or a backup: it replaces the data as it was, so locked document types do not refuse
   * it (src/content/type-lock.ts). Set only by the server (replaceDataset with kind "restore"), never from a request.
   */
  typeLocks?: 'restore'
  /**
   * TES-559: a restore of a snapshot or a backup (all of it or selected documents) brings published versions back as
   * they were, embargo or not (src/content/embargo.ts). Set only by the server (replaceDataset with kind "restore").
   */
  embargo?: 'restore'
  /**
   * TES-584: the write passed the review gate (src/inbox/document-reviews.ts); `sources`: what each published version was
   * made from. 'exempt': server code that brings data back as it was, or changes no content. Without it the store guard
   * checks the published versions itself. Never from a request.
   */
  reviewed?: { sources?: Map<string, string>; /** stores what this write approves, in its transaction */ record?: () => void } | 'exempt'
  /** TES-147: runs inside the commit transaction (SQLite) after the rows are written, e.g. the webhook outbox. A throw rolls the write back. */
  inTransaction?: () => void
  /** 0.40 (TES-387): documents this write moves to the Trash (stores without a Trash ignore it). */
  trash?: TrashEntry[]
  /** TES-482 (N3): documents whose content this write copied from a template; the people their text mentions are not notified. */
  copied?: Set<string>
  /** TES-482 (N3): the people this write newly mentions get the in-app notification only (WriteOptions.quietEmails). */
  quietEmails?: true
  /** TES-482 (N3): a system write's new mentions are attributed to this user (a scheduled publish: who scheduled it). */
  mentionsBy?: string
}

/** 0.40 (TES-387): a document (or media asset) as it went into the Trash; `published` and `draft` are the last versions. */
export interface TrashEntry { id: string; type: string; title: string | null; published: Doc | null; draft: Doc | null; /** 0.43 (TES-389) */ children?: TrashChild[] }

/**
 * 0.43 (TES-389): a child page that the deletion of a tree page moved: `parent` is the parent the deletion gave it (null =
 * top level), `order` its order before the deletion (null = none). A restore moves it back while it still sits there.
 */
export interface TrashChild { id: string; parent: string | null; order: number | null }

/** 0.40 (TES-387): one stored Trash row; the versions are only read by trashItem (lists leave them out). */
export interface TrashRow {
  id: string
  type: string
  title: string | null
  deletedAt: string
  /** The author of the deleting write (a user id or a token id). */
  deletedBy: string
  agent: AgentTag | null
  transactionId: string
  hasPublished: boolean
  hasDraft: boolean
  published?: Doc | null
  draft?: Doc | null
  /** 0.43 (TES-389): child pages the deletion moved (only read with the versions). */
  children?: TrashChild[] | null
  /** TES-519: the versions the document had in open releases when it was deleted (only read with the versions). */
  releaseVersions?: TrashReleaseVersion[] | null
}

/** TES-519: a release version that left its release with the deleted document; a restore puts it back while the release is open. */
export interface TrashReleaseVersion { releaseId: string; action: 'upsert' | 'unpublish'; type: string; document: Doc | null; rev: string; baseRev: string | null; createdBy: string; editors?: string[] | null }

/** 0.40 (TES-387): a Trash list query. `allow`/`deny` are the reader's type scope; the rest are the filters. */
export interface TrashQuery {
  /** Only these types (null = all): the principal's read scope. */
  allow?: string[] | null
  /** Never these types: private types the principal may not read. */
  deny?: string[]
  /** TES-556: never these documents (restricted documents the principal is not invited to). */
  exclude?: string[]
  types?: string[]
  deletedBy?: string
  /** Text in the title or the id (case-insensitive). */
  q?: string
  /** deleted_at range (ISO). */
  from?: string
  to?: string
  sort?: 'deletedAt' | 'title' | 'type'
  order?: 'asc' | 'desc'
  limit: number
  offset: number
}

/**
 * Dataset detail: aggregate numbers of one dataset, read from indexes and the in-memory mirror, never by parsing every
 * document body (GET /v1/projects/:pid/datasets/:name, MCP get_dataset).
 */
export interface DatasetStoreStats {
  /** Documents per type: published and draft rows (asset documents included, as their `separe.*` types). */
  types: { type: string; published: number; drafts: number }[]
  /** Bytes of the asset files (the asset documents' `size`), per asset type. */
  assetBytes: Record<string, number>
  /** Stored revisions and transactions. */
  history: { revisions: number; oldestRevision: string | null; transactions: number }
  /** The newest write, from the transaction log. */
  lastWrite: { at: string; author: string | null; transactionId: string | null } | null
}

/** Content persistence. Reads go through an in-memory snapshot of each dataset. */
export interface ContentStore {
  /** TES-878: the guards and hooks of commits, loads, history purges and dropped datasets (src/store/hooks.ts). */
  readonly hooks: StoreHooks
  /** All raw documents of a dataset (drafts included), keyed by full _id. Must not be mutated by callers. */
  load(ds: Dataset): Map<string, Doc>
  /** TES-982: is the dataset's snapshot in memory? Questions that only matter for documents already read ask it instead of loading. */
  isLoaded(ds: Dataset): boolean
  /** Increases whenever the dataset content changes (commit or external edit); used to invalidate query views. */
  generation(ds: Dataset): number
  /** TES-570: the generations the last write applied to the mirror moved the dataset from and to (derived indexes follow it). */
  lastApplied(ds: Dataset): { from: number; to: number } | undefined
  /** TES-735: per write applied to the mirror since generation `gen` (oldest first), the ids it wrote with their documents before; undefined when the mirror also changed otherwise. */
  changesSince(ds: Dataset, gen: number): ReadonlyMap<string, Doc | undefined>[] | undefined
  commit(ds: Dataset, w: PreparedWrite): void
  hasTransaction(ds: Dataset, id: string): boolean
  history(ds: Dataset, id: string, limit: number): RevisionMeta[]
  /**
   * Of these documents (base ids), the time of the newest revision of one of these kinds that is no deletion, among the
   * `limit` newest of each: what a find() over history() answers, read together. Documents without one are left out.
   */
  lastRevisionOf(ds: Dataset, ids: readonly string[], kinds: readonly string[], limit: number): Map<string, string>
  /**
   * TES-935: who wrote these documents (base ids, either version) since `from`, oldest first, from the write log: the
   * history merges and prunes, the log does not. Null when the log since then is too long to read.
   */
  writesTo(ds: Dataset, ids: readonly string[], from: string): Map<string, WriteLogEntry[]> | null
  revision(ds: Dataset, id: string, rev: string): Doc | null
  issues(ds: Dataset): { id: string; type: string; errors: number; warnings: number; issues: unknown }[]
  setValidation(ds: Dataset, rows: { id: string; schemaVersion: number; result: ValidationResult }[]): void
  /** WS-I: erase stored revisions (and redact transaction payloads) of these ids, e.g. for GDPR retention. */
  purgeHistory(ds: Dataset, ids: string[]): void
  /**
   * TES-014: revisions the retention job may delete: older than `before` (ISO time) AND not among the newest
   * `keepLast` revisions of their document (draft and published counted together). The caller still removes the
   * protected ones (current, pinned).
   * TES-469: paged by document id (whole documents of about `revisions` rows per call, default 5000); pass `next` back
   * as `after` until it is null, so a large dataset does not hold the event loop in one query.
   */
  retentionCandidates(ds: Dataset, opts: { before: string; keepLast: number; after?: string; revisions?: number }): { candidates: RetentionCandidate[]; next: string | null }
  /** TES-014: delete these revision rows; returns how many were deleted. */
  deleteRevisions(ds: Dataset, rows: { documentId: string; rev: string }[]): number
  dropDataset(ds: Dataset): void
  copyDataset(from: Dataset, to: Dataset): void
  /** Dataset detail: counts per type, asset bytes, history size and the last write (see DatasetStoreStats). */
  stats(ds: Dataset): DatasetStoreStats
  // 0.40 (TES-387): the Trash.
  /** One page of Trash rows (without the versions) and the number of rows matching the query. */
  trashList(ds: Dataset, q: TrashQuery): { rows: TrashRow[]; total: number }
  /** Rows per type and per deleting author, within the reader's type scope (filters of the Trash screen). */
  trashFacets(ds: Dataset, scope: Pick<TrashQuery, 'allow' | 'deny' | 'exclude'>): { types: { type: string; count: number }[]; deletedBy: { id: string; count: number }[] }
  /** One row with its versions, or null. */
  trashItem(ds: Dataset, id: string): TrashRow | null
  /** Every id in the Trash (the stale-row sweep). */
  trashIds(ds: Dataset): string[]
  /** TES-850: the rows of these types with their versions, in one query (the sharing rule judges deleted pages of tree types). */
  trashOfTypes(ds: Dataset, types: string[]): TrashRow[]
  /** Rows deleted before `before` (ISO), oldest first, with their versions (the retention job). */
  trashExpired(ds: Dataset, before: string, limit: number): TrashRow[]
  /** Remove rows (restored, purged, expired or stale); returns how many were removed. */
  trashRemove(ds: Dataset, ids: string[]): number
  /** TES-519: keep the release versions a deleted document had with its Trash row (no row: nothing is kept). */
  trashAttachVersions(ds: Dataset, id: string, versions: TrashReleaseVersion[]): void
}
