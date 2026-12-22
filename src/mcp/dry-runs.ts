// TES-933: which dry runs are free. Whether a route takes a dry run is declared with the route (`dryRun`,
// src/server/route-facts.ts); call_api and describe_api read it there.

/**
 * TES-933: the tools whose dry run has no effect at all, a closed list. Each one checks a change through the content or
 * schema write pipeline and stops before the commit: nothing is saved, sent, started or spent, and it answers only what
 * its caller may read. An AI's dry run of one runs without a person's click, and Separe makes it itself before a person
 * decides the real call (src/agent/call-check.ts).
 *
 * Everything else keeps the click. A `dryRun` argument proves nothing: update_settings with testTo sends an email,
 * restore_deleted_document ignores it for a comment, import_notion fetches its address, start_ai_run and call_api reach
 * other code. Read the tool's whole dry run before you add it here, and add it to test/readable-cards.test.ts.
 */
export const EFFECT_FREE_DRY_RUNS: ReadonlySet<string> = new Set([
  'create_document', 'edit_document', 'mutate', 'publish', 'unpublish', 'discard_draft', 'delete_document', 'run_document_actions',
  'add_to_release', 'upsert_type', 'delete_type', 'upsert_documents', 'run_bulk_action', 'restore_revision',
])
/** Is this call a dry run without any effect? The tool decides it, never the arguments alone or what the model says. */
export const isEffectFreeDryRun = (tool: string, args: Record<string, unknown>) => args.dryRun === true && EFFECT_FREE_DRY_RUNS.has(tool)
