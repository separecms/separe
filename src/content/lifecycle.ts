// TES-894: what the Trash and the retention job do for the features of the team. The core (src/content/trash.ts,
// team-trash.ts, retention.ts) knows documents and media; a feature that keeps things of its own (comments, notes,
// discussions, who has access) adds them here when it is installed, and the core names none of them:
//
//   app.content.lifecycle.purge.add('comments', (ds, rows) => () => comments(app).forgetDocuments(ds, …))
//   app.content.lifecycle.addTrash({ kind: 'comments', modules: ['workspace.comments', 'workspace.notes'], list, restore, purge })
//   app.content.lifecycle.addRetention({ id: 'comments', counts: 'commentsExpired', dataset, sweep })
//
// One set per App; the kinds and steps run in the order they were added.
import type { Dataset, Project, TrashRow } from '../store/types.ts'
import { HookList, type AroundHook } from '../lib/hooks.ts'
import type { ModuleName } from '../modules.ts'
import type { Ctx } from './types.ts'

/** One deleted comment, note, discussion or discussion reply. */
export interface TeamTrashItem {
  id: string
  kind: 'comment' | 'note' | 'discussion' | 'post'
  /** A note's or a discussion's title; the start of a comment's or a reply's text. */
  title: string
  /** What it was on: a comment's document, a reply's discussion. */
  on: { id: string; type?: string; title: string } | null
  author: string | null
  deletedAt: string
  deletedBy: string
  /** When the retention job deletes it for good; null while the project keeps deleted things (Data retention). */
  expiresAt: string | null
  can: { restore: boolean; purge: boolean }
}

/** A kind of the team's Trash. Its service keeps its own rules: who may restore or delete for good, and read access. */
export interface TeamTrashKind {
  /** The `kind` of the Trash routes and tools. */
  kind: string
  /** The modules that serve it: one of them must be on; the first one is named when none is. */
  modules: readonly [ModuleName, ...ModuleName[]]
  list(ctx: Ctx): TeamTrashItem[]
  /** Bring one back; what it was. */
  restore(ctx: Ctx, id: string): TeamTrashItem['kind']
  purge(ctx: Ctx, id: string, o: { dryRun?: boolean }): { kind: TeamTrashItem['kind']; purged: string; dryRun?: boolean } & Record<string, unknown>
}

/** What a feature does when the retention job runs (src/content/retention.ts), also while its module is off. */
export interface RetentionStep {
  id: string
  /** The field of the report its numbers go to; `dataset` counts per dataset, `project` for a run over every dataset. */
  counts?: 'commentsExpired' | 'discussionsExpired'
  /** Before old revisions of a dataset go (never in a dry run); what it returns runs after they are gone. */
  before?(project: Project, ds: Dataset): void | (() => void)
  /** Delete the dataset's things past `before` for good; how many (dry run: how many would go). */
  dataset?(ds: Dataset, before: string, dryRun: boolean): number
  /** The same for things of the project that belong to no dataset. */
  project?(projectId: string, before: string, dryRun: boolean): number
  /** The daily job in a project whose revisions are kept (retention off: `before` is null) or that is archived. */
  sweep?(projectId: string, before: string | null): void
}

export class ContentLifecycle {
  /** Rows leave the Trash for good: what a feature does before (read what is about to go) and after. */
  readonly purge = new HookList<AroundHook<[ds: Dataset, rows: TrashRow[]]>>()
  /** Document types whose feature lists its own Trash: the Trash of documents never shows them. */
  readonly ownTrash = new Set<string>()
  readonly trashKinds: TeamTrashKind[] = []
  readonly retention: RetentionStep[] = []

  addTrash(k: TeamTrashKind): void { this.trashKinds.push(k) }
  addRetention(s: RetentionStep): void { this.retention.push(s) }
}
