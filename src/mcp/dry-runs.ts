// DEAD-2 (0.121): the HTTP routes that take a dry run (`dryRun: true` in the body or `?dryRun=1`), declared, not guessed
// from a handler's source (a handler that hands its body to a service was missed: the asset bulk route). The media,
// file and embed routes are src/media/dry-run-routes.ts; the rest are listed here. call_api and describe_api read the
// union; test/mcp-dry-runs.test.ts checks that every route whose handler reads dryRun is in it and every entry is a
// route (TES-712: the instance routes too, now in call_api's reach). A new route with a dry run adds its `METHOD path` to one of the two lists (the path as registered).
import { MEDIA_DRY_RUN_ROUTES } from '../media/dry-run-routes.ts'

export const DRY_RUN_ROUTES: ReadonlySet<string> = new Set([
  ...MEDIA_DRY_RUN_ROUTES,
  'DELETE /v1/projects/:pid', 'POST /v1/organizations/:oid/deleted-projects/:id/restore', 'PATCH /v1/instance/deleted-projects', 'POST /v1/organizations/:oid/project-snapshots/:source/:id/new-project', // TES-925: a person's
  'POST /v1/instance/digests', // TES-819: the digests module (the server's)
  'PATCH /v1/instance/digests/:id', // TES-819
  'POST /v1/instance/digests/:id/send', // TES-819
  'POST /v1/organizations/:oid/digests', // TES-819: the digests module
  'PATCH /v1/organizations/:oid/digests/:id', // TES-819: the digests module
  'POST /v1/organizations/:oid/digests/:id/send', // TES-819: the digests module
  'POST /v1/projects/:pid/digests', // TES-819: the digests module
  'PATCH /v1/projects/:pid/digests/:id', // TES-819: the digests module
  'POST /v1/projects/:pid/digests/:id/send', // TES-819: the digests module
  'POST /v1/instance/notification-channels', // the notifications module
  'PATCH /v1/instance/notification-channels/:id', // the notifications module
  'POST /v1/instance/notification-rules', // the notifications module
  'PATCH /v1/instance/notification-rules/:id', // the notifications module
  'POST /v1/organizations/:oid/notification-channels', // the notifications module
  'PATCH /v1/organizations/:oid/notification-channels/:id', // the notifications module
  'POST /v1/organizations/:oid/notification-rules', // the notifications module
  'PATCH /v1/organizations/:oid/notification-rules/:id', // the notifications module
  'POST /v1/projects/:pid/notification-channels', // the notifications module
  'PATCH /v1/projects/:pid/notification-channels/:id', // the notifications module
  'POST /v1/projects/:pid/chat-connections', // TES-833: the chat module
  'PATCH /v1/projects/:pid/chat-connections/:id', // TES-833: the chat module
  'POST /v1/projects/:pid/notification-rules', // the notifications module
  'PATCH /v1/projects/:pid/notification-rules/:id', // the notifications module
  'DELETE /p/:pid/:ver/notes/:dataset/:id',
  'DELETE /v1/dashboards/:scope/:id/definition', // TES-725
  'PUT /v1/projects/:pid/brand/:slot', 'DELETE /v1/projects/:pid/brand/:slot', // TES-830
  'PUT /v1/organizations/:oid/brand/:slot', 'DELETE /v1/organizations/:oid/brand/:slot', // TES-830
  'DELETE /p/:pid/:ver/notes/:dataset/notebooks/:id',
  'DELETE /v1/instance/ai/instructions/:id',
  'DELETE /v1/organizations/:oid/ai/agent-templates/:id',
  'DELETE /v1/organizations/:oid/ai/instructions/:id',
  'DELETE /v1/projects/:pid/ai/agents/:id',
  'DELETE /v1/projects/:pid/ai/agents/:id/goals/:goal', // TES-773
  'DELETE /v1/projects/:pid/ai/evals/cases/:id',
  'DELETE /v1/projects/:pid/ai/instructions/:id',
  'DELETE /v1/projects/:pid/analytics',
  'DELETE /v1/projects/:pid/datasets/:name',
  'DELETE /v1/projects/:pid/schema/types/:name',
  'DELETE /v1/projects/:pid/structure',
  'DELETE /v1/projects/:pid/type-locks/:type',
  'PATCH /p/:pid/:ver/access/:dataset/:id', // TES-556
  'PATCH /p/:pid/:ver/comments/:dataset/:id',
  'PATCH /p/:pid/:ver/forms/:dataset/:type/submissions',
  'PATCH /p/:pid/:ver/notes/:dataset/:id',
  'PATCH /v1/instance/ai',
  'PATCH /v1/organizations/:oid/ai', // TES-864: a person's
  'PATCH /v1/instance/two-factor', 'POST /v1/instance/two-factor/reminders', // TES-835
  'PATCH /v1/organizations/:oid/two-factor', 'POST /v1/organizations/:oid/two-factor/reminders',
  'PATCH /v1/projects/:pid/two-factor', 'POST /v1/projects/:pid/two-factor/reminders',
  'PATCH /v1/instance/client-details',
  'PATCH /v1/instance/email',
  'PATCH /v1/instance/firewall',
  'PATCH /v1/instance/security/settings',
  'PATCH /v1/instance/search-engines', // TES-765
  'PATCH /v1/instance/sessions',
  'PATCH /v1/instance/sign-in-methods',
  'PATCH /v1/instance/users',
  'PATCH /v1/organizations/:oid/backups', // TES-925
  'PATCH /v1/organizations/:oid/client-details',
  'PATCH /v1/organizations/:oid/email',
  'PATCH /v1/organizations/:oid/members',
  'PATCH /v1/projects/:pid',
  'PATCH /v1/projects/:pid/ai',
  'PATCH /v1/projects/:pid/client-details',
  'PATCH /v1/projects/:pid/datasets/:dataset/types/:type/header',
  'PATCH /v1/projects/:pid/datasets/:name',
  'PATCH /v1/projects/:pid/discussions/:id',
  'PATCH /v1/projects/:pid/preview-links/settings',
  'PATCH /v1/projects/:pid/discussions/posts/:postId',
  'PATCH /v1/projects/:pid/email',
  'PATCH /v1/projects/:pid/feeds',
  'PATCH /v1/projects/:pid/firewall',
  'PATCH /v1/projects/:pid/forms/:type',
  'PATCH /v1/projects/:pid/i18n',
  'PATCH /v1/projects/:pid/members',
  'PATCH /v1/projects/:pid/plugins',
  'PATCH /v1/projects/:pid/profiles/:uid',
  'PATCH /v1/projects/:pid/redirects/:dataset/:id',
  'PATCH /v1/projects/:pid/retention',
  'PATCH /v1/projects/:pid/translation/settings',
  'POST /p/:pid/:ver/agent/action/:dataset',
  'POST /p/:pid/:ver/calendar/:dataset/plan',
  'POST /p/:pid/:ver/calendar/:dataset/reschedule',
  'POST /p/:pid/:ver/comments/:dataset',
  'POST /p/:pid/:ver/data/actions/:dataset',
  'POST /p/:pid/:ver/data/bulk/:dataset',
  'POST /p/:pid/:ver/data/integrity/:dataset/clean',
  'POST /p/:pid/:ver/data/mutate/:dataset',
  'POST /p/:pid/:ver/data/upsert/:dataset',
  'POST /p/:pid/:ver/i18n/dictionary/missing',
  'POST /p/:pid/:ver/import/:dataset',
  'POST /p/:pid/:ver/import/:dataset/notion',
  'POST /p/:pid/:ver/notes/:dataset',
  'POST /p/:pid/:ver/notes/:dataset/:id/reminders',
  'POST /p/:pid/:ver/notes/:dataset/:id/revisions/restore',
  'POST /p/:pid/:ver/notes/:dataset/notebooks',
  'POST /p/:pid/:ver/taxonomies/:dataset/:type/import',
  'POST /p/:pid/:ver/taxonomies/:dataset/:type/merge',
  'POST /p/:pid/:ver/taxonomies/:dataset/:type/move',
  'POST /p/:pid/:ver/trash/:dataset/purge',
  'POST /p/:pid/:ver/trash/:dataset/restore',
  'POST /p/:pid/:ver/tree/:dataset/:type/delete',
  'POST /p/:pid/:ver/tree/:dataset/:type/move',
  'POST /p/:pid/:ver/tree/:dataset/:type/sync-structure',
  'POST /v1/instance/ai/instructions',
  'POST /v1/instance/ai/instructions/:id/restore',
  'POST /v1/instance/database/maintenance',
  'POST /v1/instance/firewall/allow',
  'POST /v1/instance/firewall/block',
  'POST /v1/instance/firewall/lists',
  'POST /v1/instance/firewall/unblock',
  'POST /v1/instance/invitations',
  'POST /v1/instance/plugins/:name/install',
  'POST /v1/instance/plugins/:name/uninstall',
  'POST /v1/instance/updates/start', // TES-775: dryRun checks the release with the updater
  'POST /v1/organizations/:oid/ai/agent-templates',
  'POST /v1/organizations/:oid/ai/instructions',
  'POST /v1/organizations/:oid/ai/instructions/:id/restore',
  'POST /v1/organizations/:oid/members',
  'POST /v1/projects/:pid/ai/actions/:id/run',
  'POST /v1/projects/:pid/ai/agents',
  'POST /v1/projects/:pid/ai/agents/:id/goals', // TES-773
  'POST /v1/projects/:pid/ai/agents/:id/update-from-template',
  'POST /v1/projects/:pid/ai/agents/from-template',
  'POST /v1/projects/:pid/ai/evals/cases',
  'POST /v1/projects/:pid/ai/evals/run',
  'POST /v1/projects/:pid/ai/instructions',
  'POST /v1/projects/:pid/ai/instructions/:id/accept',
  'POST /v1/projects/:pid/ai/instructions/:id/restore',
  'POST /v1/projects/:pid/ai/instructions/propose',
  'POST /v1/projects/:pid/ai/recipes/:id/install',
  'POST /v1/projects/:pid/ai/runs',
  'POST /v1/projects/:pid/ai/runs/:id/revert',
  'POST /v1/projects/:pid/archive',
  'POST /v1/projects/:pid/copy-to-server',
  'POST /v1/projects/:pid/datasets',
  'POST /v1/projects/:pid/datasets/:dataset/templates',
  'POST /v1/projects/:pid/datasets/:dataset/templates/:id/use',
  'POST /v1/projects/:pid/datasets/:name/copy',
  'POST /v1/projects/:pid/datasets/:name/promote',
  'POST /v1/projects/:pid/discussions',
  'POST /v1/projects/:pid/discussions/:id/replies',
  'POST /v1/projects/:pid/forms',
  'POST /v1/projects/:pid/history/prune',
  'POST /v1/projects/:pid/invitations',
  'POST /v1/projects/:pid/migrate/rename-field',
  'POST /v1/projects/:pid/redirects/:dataset',
  'POST /v1/projects/:pid/redirects/:dataset/delete',
  'POST /v1/projects/:pid/redirects/:dataset/import',
  'POST /v1/projects/:pid/schema/deploy',
  'POST /v1/projects/:pid/schema/types/:name/members',
  'POST /v1/projects/:pid/snapshots/:id/restore',
  'POST /v1/projects/:pid/tasks/decide', // TES-796
  'POST /v1/projects/:pid/transfer',
  'POST /v1/projects/:pid/translation/glossary',
  'POST /v1/projects/:pid/translation/jobs',
  'POST /v1/projects/:pid/translation/jobs/:id/submit',
  'POST /v1/projects/:pid/translation/review',
  'PUT /v1/instance/ai/instructions/:id',
  'PUT /v1/instance/ai/telemetry',
  'PUT /v1/instance/plugins/:name/settings/:page',
  'PUT /v1/instance/site-address',
  'PUT /v1/instance/site-address/base-domain',
  'PUT /v1/organizations/:oid/ai/agent-templates/:id',
  'PUT /v1/organizations/:oid/ai/instructions/:id',
  'PUT /v1/projects/:pid/ai/agents/:id',
  'PUT /v1/projects/:pid/ai/agents/:id/goals/:goal', // TES-773
  'PUT /v1/projects/:pid/ai/evals/cases/:id',
  'PUT /v1/projects/:pid/ai/instructions/:id',
  'POST /v1/projects/:pid/automations/templates/:tid', // TES-774
  'POST /v1/projects/:pid/automations/:id/versions/:version/restore', // TES-774
  'PUT /v1/projects/:pid/approval-rules', // TES-771
  'PUT /v1/projects/:pid/automations/:id',
  'PUT /v1/projects/:pid/datasets/:dataset/types/:type/default-template',
  'PUT /v1/projects/:pid/i18n/dictionary',
  'PUT /v1/projects/:pid/plugins/:name/settings/:page',
  'PUT /v1/projects/:pid/schema',
  'PATCH /v1/projects/:pid/schema', // TES-876
  'PUT /v1/projects/:pid/schema/owner',
  'PUT /v1/projects/:pid/schema/types/:name',
  'PUT /v1/projects/:pid/settings-file',
  'PUT /v1/projects/:pid/sites',
  'PUT /v1/dashboards/:scope/:id/definition', // TES-725
  'PATCH /v1/dashboards/:scope/:id/definition', // TES-725
  'PUT /v1/dashboards/:scope/:id/owner', // TES-725 (0.135)
  'POST /v1/dashboards/:scope/:id/templates/:template/apply', // TES-817
  'POST /v1/dashboards/:scope/:id/templates', // TES-817 (K3)
  'DELETE /v1/dashboards/:scope/:id/templates/:template', // TES-817 (K3)
  'PUT /v1/projects/:pid/structure',
  'PUT /v1/projects/:pid/translation/glossary/:id',
  'PUT /v1/projects/:pid/type-locks/:type',
])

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
