// TES-587: the file source registry. "Attachments" (Media › Attachments, /v1/projects/:pid/files, the MCP toolset
// "media") is one browser for every file that is not a media library asset. Each kind of file registers a source here:
// comment attachments and form uploads (src/files/sources/), later discussions (TES-585) and notes (TES-586), and
// plugins (`fileSources` of definePlugin, src/files/plugins.ts). The registry and the service (src/files/service.ts) do
// what is the same for every source: listing across datasets, filters, paging, signed URLs, previews, ZIP downloads,
// copy to the library, the activity log, storage and quotas, and the orphans report.
//
// A source is a handful of functions over its own storage. It decides three things itself:
//  - who may see a file: `list` and `get` return only the files of one dataset the caller may manage (the service has
//    already checked files:manage in that dataset; the source adds its own rule, e.g. "the comment's document is
//    readable"). The same functions run again when a file is downloaded, copied or deleted, so access is re-checked at
//    execution;
//  - what deleting means for it (`delete`): remove the file from the comment, from the submission, refuse while it is
//    used by a document. A source without `delete` cannot delete;
//  - which stored blobs it still uses (`references`), so the orphans scan never deletes one of them.
//
// Adding a source (Discussions, Notes) is one file that calls registerFileSource({ … }) and an import in
// src/files/sources/index.ts. Plugins use the same shape through definePlugin({ fileSources: […] }).
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Project } from '../store/types.ts'

/** Where a file stands: in use, used only by something in a Trash, uploaded but never sent, or used by nothing. */
/** TES-587 (review D4): `history`: only earlier versions use it (revisions, published releases, an AI run's undo). */
export const FILE_STATES = ['live', 'trashed', 'history', 'pending', 'unused'] as const
export type FileState = (typeof FILE_STATES)[number]

/** Who uploaded a file. `id` is a user id (usr_…) or a token id (tok_…); visitors and the system have none. */
export interface FileUploader { kind: 'user' | 'token' | 'visitor' | 'system'; id: string | null }

/** One place a file is used: a comment, a form submission, a document. */
export interface FileUse {
  kind: 'comment' | 'submission' | 'document' | 'release' | 'history' | 'discussion' | 'other' // TES-585: discussion: a post of a project discussion (`id` the discussion)
  /** The comment, submission or document id. */
  id: string
  /** A short label (the document's title, the form's name), never personal data the caller could not read there. */
  label: string | null
  documentId?: string
  documentType?: string
  /** The comment of a comment attachment (the thread opens on it). */
  commentId?: string
  /** That thing is in a Trash. */
  trashed?: boolean
}

/** A file as a source lists it (one dataset). */
export interface SourceFile {
  /** Unique within the source and the dataset; the registry adds the source and the dataset to it. */
  id: string
  name: string
  /** The type read from the bytes (never the name). */
  mimeType: string
  size: number
  createdAt: string
  state: FileState
  uploadedBy: FileUploader | null
  usedIn: FileUse[]
  width?: number
  height?: number
  pages?: number
  /** The file is private (only signed URLs or a signed-in reader reach it). Every built-in source's files are. */
  private: boolean
  /** Data subject matching (the "files of this person" filter): lowercase email addresses the file is about (a form submitter's). */
  subjects?: string[]
}

/** The bytes of a file: a local path (streamed), or bytes in memory (plugin sources). */
export type FileBody = { path: string } | { bytes: Uint8Array }

/** One file's row in the storage quota: its project, a key unique within the project and source, and its bytes. */
export interface SourceStorageRow { projectId: string; key: string; size: number; /** The dataset and asset id, when the source needs them to classify the row (private assets). */ datasetId?: string; docId?: string }

export interface DeleteOutcome { deleted: string[]; skipped: { id: string; code: string; reason: string }[] }

export interface FileSource {
  /** Stable id: `comments`, `forms`, `private`; plugin sources `<plugin>.<name>`. Ids are part of file ids and URLs. */
  id: string
  /** What people see on the source badge: "Comment attachments". */
  label: string
  /** One sentence for agents and the filter's tooltip. */
  description: string
  /** What deleting a file does for this source (shown in the confirmation and to agents). Without `delete`: undefined. */
  deleteRule?: string
  /** The plugin that registered it. */
  plugin?: string
  /** The files of one dataset the caller may manage (the source's own access check). */
  list(app: App, ctx: Ctx): SourceFile[] | Promise<SourceFile[]>
  /** One file (default: found in `list`). undefined when it does not exist for the caller. */
  get?(app: App, ctx: Ctx, id: string): SourceFile | undefined | Promise<SourceFile | undefined>
  /** The bytes, or null when the stored file is missing. Called after `get` agreed. */
  open(app: App, ctx: Ctx, file: SourceFile): Promise<FileBody | null>
  /** Delete files (already checked with `get` by the service, in this dataset). Returns what it deleted and what it refused. */
  delete?(app: App, ctx: Ctx, files: SourceFile[], o: { dryRun: boolean }): Promise<DeleteOutcome> | DeleteOutcome
  /**
   * Every stored file of an organization that counts in its storage quota (read fresh from the database). `totalOnly`:
   * only the sum of the rows is used, so a source may leave out work that decides under which source a file is shown.
   */
  storage?(app: App, organizationId: string, o?: { totalOnly?: boolean }): SourceStorageRow[]
  /** Blob keys (private/<project>/…) the source still uses in a project: the orphans scan keeps them. */
  references?(app: App, projectId: string): Set<string> | Promise<Set<string>>
  /** Prefixes under private/<project>/ whose blobs belong to this source (for the orphans report's grouping). */
  blobPrefixes?: string[]
  /** Hygiene: remove uploads that were never used (pending past their time). Returns how many went. */
  expire?(app: App, now: number): Promise<number> | number
}

const sources = new Map<string, FileSource>()

/** Register a built-in file source (a module calls it once, at import time). */
export function registerFileSource(source: FileSource): void {
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(source.id)) throw new Error(`file source id "${source.id}": lowercase letters, digits and dashes`)
  if (sources.has(source.id)) throw new Error(`file source "${source.id}" is registered twice`)
  sources.set(source.id, source)
}

/** Plugin sources of a project (set by src/files/plugins.ts, so the registry does not import the plugin runtime). */
let pluginSources: (app: App, project: Project) => FileSource[] = () => []
export function setPluginFileSources(fn: (app: App, project: Project) => FileSource[]) { pluginSources = fn }

/** The built-in sources, in registration order. */
export function builtinFileSources(): FileSource[] { return [...sources.values()] }

/** Every source of a project: the built-in ones, then the sources of the plugins enabled in it. */
export function fileSources(app: App, project: Project): FileSource[] {
  let extra: FileSource[] = []
  try { extra = pluginSources(app, project) } catch (e) { console.error('[separe] plugin file sources failed:', (e as Error).message) }
  return [...sources.values(), ...extra]
}

// ---------------------------------------------------------------- file ids
// A file id names the source, the dataset and the source's own id: `<source>:<dataset>:<id>`. Dataset names are
// [a-z0-9_-]; source ids have no colon; a source's own id may contain anything but control characters.
const FILE_ID = /^([a-z][a-z0-9.-]{1,80}):([A-Za-z0-9_-]{1,64}):([^\u0000-\u001f]{1,300})$/

export const fileId = (source: string, dataset: string, id: string) => `${source}:${dataset}:${id}`

export function parseFileId(id: unknown): { source: string; dataset: string; id: string } | null {
  if (typeof id !== 'string') return null
  const m = FILE_ID.exec(id)
  return m ? { source: m[1], dataset: m[2], id: m[3] } : null
}
