// Types for separe/migrate (content migrations as code).

export type PathSegment = string | number | { _key: string }
export type Path = string | PathSegment[]

export interface SanityLikeDocument { _id: string; _type: string; _rev?: string; _createdAt?: string; _updatedAt?: string; [field: string]: unknown }

export type SetOp = { type: 'set'; value: unknown }
export type UnsetOp = { type: 'unset' }
export type SetIfMissingOp = { type: 'setIfMissing'; value: unknown }
export type IncOp = { type: 'inc'; amount: number }
export type DecOp = { type: 'dec'; amount: number }
export type InsertOp = { type: 'insert'; items: unknown[]; position: 'before' | 'after' | 'replace'; referenceItem: number | { _key: string } }
export type Operation = SetOp | UnsetOp | SetIfMissingOp | IncOp | DecOp | InsertOp
export type NodePatch = { type: 'at'; path: Path; ops: Operation[] }

export type CreateMutation = { type: 'create'; document: SanityLikeDocument }
export type CreateIfNotExistsMutation = { type: 'createIfNotExists'; document: SanityLikeDocument }
export type CreateOrReplaceMutation = { type: 'createOrReplace'; document: SanityLikeDocument }
export type DeleteMutation = { type: 'delete'; id: string }
export type PatchMutation = { type: 'patch'; id: string; patches: (NodePatch | Operation)[]; ifRevisionID?: string }
export type Mutation = CreateMutation | CreateIfNotExistsMutation | CreateOrReplaceMutation | DeleteMutation | PatchMutation

export interface MigrationContext {
  projectId: string
  dataset: string
  dryRun: boolean
  /** Read-only GROQ-lite access to the dataset being migrated (raw perspective). */
  client: { fetch<T = unknown>(query: string, params?: Record<string, unknown>): Promise<T> }
}

type Many<T> = T | T[]
export type DocumentResult = void | undefined | SanityLikeDocument | Many<NodePatch | Mutation | Operation>
export type NodeResult<T> = void | undefined | T | Many<Operation | NodePatch>

export interface NodeVisitors {
  document?(doc: SanityLikeDocument, context: MigrationContext): DocumentResult | Promise<DocumentResult>
  object?(node: Record<string, unknown>, path: PathSegment[], context: MigrationContext): NodeResult<Record<string, unknown>>
  array?(node: unknown[], path: PathSegment[], context: MigrationContext): NodeResult<unknown[]>
  string?(node: string, path: PathSegment[], context: MigrationContext): NodeResult<string>
  number?(node: number, path: PathSegment[], context: MigrationContext): NodeResult<number>
  boolean?(node: boolean, path: PathSegment[], context: MigrationContext): NodeResult<boolean>
  null?(node: null, path: PathSegment[], context: MigrationContext): NodeResult<null>
  /** Fallback for any node without a more specific visitor. */
  node?(node: unknown, path: PathSegment[], context: MigrationContext): NodeResult<unknown>
}

export interface Migration {
  title: string
  description?: string
  /** Only documents of these types (default: every non-asset type). */
  documentTypes?: string[]
  /** GROQ-lite boolean filter, e.g. 'defined(oldField) && !defined(newField)'. */
  filter?: string
  migrate: NodeVisitors | NodeVisitors['document']
}

export function defineMigration<T extends Migration>(def: T): T & { migrate: NodeVisitors }

export function set(value: unknown): SetOp
export function unset(): UnsetOp
export function setIfMissing(value: unknown): SetIfMissingOp
export function inc(amount?: number): IncOp
export function dec(amount?: number): DecOp
export function insert(items: Many<unknown>, position: 'before' | 'after' | 'replace', referenceItem: number | { _key: string }): InsertOp
export function append(items: Many<unknown>): InsertOp
export function prepend(items: Many<unknown>): InsertOp
export function insertBefore(items: Many<unknown>, referenceItem: number | { _key: string }): InsertOp
export function insertAfter(items: Many<unknown>, referenceItem: number | { _key: string }): InsertOp
export function replace(items: Many<unknown>, referenceItem: number | { _key: string }): InsertOp
export function at(path: Path, op: Many<Operation>): NodePatch

export function create(document: SanityLikeDocument): CreateMutation
export function createIfNotExists(document: SanityLikeDocument): CreateIfNotExistsMutation
export function createOrReplace(document: SanityLikeDocument): CreateOrReplaceMutation
export function delete_(id: string): DeleteMutation
export { delete_ as del }
export function patch(id: string, ops: Many<NodePatch | Operation>, options?: { ifRevisionID?: string }): PatchMutation

/** Moves a top-level field on one type (keeps an existing target value). */
export function renameField(type: string, from: string, to: string, opts?: { title?: string }): Migration & { migrate: NodeVisitors }
