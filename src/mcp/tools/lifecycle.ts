// WS-G (TES-209): project archiving for agents. Archived projects are read-only and hidden from project lists by
// default; reads and delivery keep working. The tool runs the HTTP routes in-process (permission: admin).
// TES-517: one tool with a flag (was archive_project and unarchive_project).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { callApi } from '../dispatch.ts'

registerToolProvider((tc): Tool[] => {
  const path = (op: string) => `/v1/projects/${tc.project.id}/${op}`
  return [
    {
      name: 'set_project_archived', toolset: 'admin', title: 'Archive or unarchive project', group: 'settings', perm: 'admin', confirmFor: (a) => a.archived === true,
      annotations: { title: 'Archive or unarchive project', ...ANN.update, destructiveHint: true },
      description: 'archived: true retires a project without deleting it: it becomes read-only (content, schema, settings, media and webhook writes get 409 project_archived) ' +
        'and disappears from project lists (list_projects shows it with archived: "include"). Queries, delivery, exports and token revocation keep working; ' +
        'website forms on it stop accepting submissions. Run with dryRun: true first, then confirm: true. ' +
        'archived: false makes it writable again and shows it in project lists (no confirm needed; dryRun: true reports the change without making it).',
      inputSchema: toolHelpers.obj({ archived: { type: 'boolean', description: 'true: archive (read-only, hidden); false: unarchive' }, dryRun: toolHelpers.dryRun }, ['archived']),
      run: (a) => callApi(tc.app, tc.access.principal, { method: 'POST', path: path('archive'), body: { archived: a.archived === true, dryRun: a.dryRun === true } }),
    },
  ]
})
