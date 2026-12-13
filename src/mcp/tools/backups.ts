// TES-430: server backups for agents (instance admins only). Server backups:
// status, list, run, verify, delete, settings and the retention preview; the hub: every project's backups at a
// glance, one history and the space they use (get_server_backups { part }), and the per-project switch. No restore tool (people only: the Studio or
// `separe-server backup server restore`); get_server_backups { part: "restore" } reads its state (TES-441). Targets: call_api on /v1/instance/backups/targets.
import { registerGlobalToolProvider, toolHelpers, ANN, type GlobalTool, type ToolHints } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { SepareError } from '../../lib/errors.ts'
import { opsPrincipalOf } from '../credential.ts' // TES-475
import { pagingProps } from './_api.ts'
import { HISTORY_SORTS } from '../../backups/store.ts' // TES-539

/** TES-475: the read tools an `ops` instance token gets (status and lists; no run, verify, delete, settings or switches). */
const OPS_TOOLS = new Set(['get_server_backups'])
const PARTS = ['status', 'archives', 'restore', 'projects', 'history', 'usage'] as const
type Part = (typeof PARTS)[number]
const PART_PATH: Record<Exclude<Part, 'history'>, string> = { status: '', archives: '/archives', restore: '/restore', projects: '/overview', usage: '/usage' }

const noInstance = () => new SepareError(403, 'forbidden', 'Backup tools need a personal agent token of an instance admin (with admin permission and no organization scope)', { details: { required: 'instance:admin' }, hint: 'Create one under Account → Connections, or ask an instance admin' })
const str = (description: string) => ({ type: 'string', description })
const B = '/v1/instance/backups'
const enc = encodeURIComponent

registerGlobalToolProvider(({ app, credential: cred, catalog }): GlobalTool[] => {
  if (!opsPrincipalOf(cred) && !catalog) return []
  const admin = !!cred.instancePrincipal()
  const as = () => { const p = cred.instancePrincipal(); if (!p) throw noInstance(); return p }
  const get = (path: string) => { const p = opsPrincipalOf(cred); if (!p) throw noInstance(); return callApi(app, p, { method: 'GET', path }) }
  const t = (name: string, title: string, annotations: ToolHints, description: string, inputSchema: object, run: (a: any) => unknown, extra: Partial<GlobalTool> = {}): GlobalTool =>
    ({ name, title, group: 'instance', toolset: 'instance', perm: 'admin', annotations: { title, ...annotations }, description, inputSchema, run, ...extra })
  const list = [
    // 0.121: one read of the server's backups by `part` (it was six tools, one per route: get_server_restore_status,
    // list_server_backups, get_backups_overview, list_backup_history and get_backup_usage).
    t('get_server_backups', 'Server backups', ANN.read,
      'Server and project backups (instance admins; ops instance tokens read them too). part (default status):\n' +
      '- status: the running backup with its progress, the last run (status, size, duration, error and hint), the last success, the next run, the settings (a passphrase is never shown), the targets, the free space of the backup disk and warnings, each with a hint. Follow run_server_backup with it.\n' +
      '- archives: every server backup archive, newest first: id, time, size and original size, media and secret key inside, encryption, compression, targets and the last verification.\n' +
      '- restore: the state of a restore a person started (maintenance, the running job and its phase, a pending restore, the last one and its safety backup, whether Separe can restart itself). Starting one is for people only.\n' +
      '- projects: every project grouped by organization with its targets, schedules, snapshots, last failure and a status (ok, failing, paused: every schedule is turned off, unscheduled: none, off: backups turned off).\n' +
      '- history: one timeline of server backups and project snapshots, newest first; filters kind, project, status, source, from, to; paged (pageSize default 50, max 200).\n' +
      '- usage: the space backups use per target and project, the disk, bytes written per day, and what retention deletes next.',
      toolHelpers.obj({ part: { type: 'string', enum: [...PARTS], description: `${PARTS.join(', ')} (default status)` },
        kind: { type: 'string', enum: ['server', 'project'], description: 'history: only this kind' }, projectId: str('history: only this project id'), status: { type: 'string', enum: ['running', 'ok', 'error', 'skipped'], description: 'history: only this status' },
        source: str('history: schedule, manual, cli, scheduled, safety, deploy or migration'), from: str('history: start date (2026-11-01 or ISO time)'), to: str('history: end date'), ...pagingProps(HISTORY_SORTS, 50, 200) }),
      (a) => {
        const part = (a.part ?? 'status') as Part
        const { part: _p, projectId, ...rest } = a
        const q = { ...rest, ...(projectId !== undefined ? { project: projectId } : {}) } // CON-1: the route's filter is "project"; the router owns that argument name
        if (part !== 'history' && Object.keys(q).length) throw new SepareError(400, 'bad_request', `${Object.keys(q).join(', ')} narrow part "history" only`, { hint: 'Pass part: "history" with the filters, or leave them out' })
        if (part === 'history') return get(`${B}/history?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString()}`)
        return get(`${B}${PART_PATH[part]}`)
      }),
    t('run_server_backup', 'Back up the server now', ANN.write,
      'Start a backup of the whole server now (every database copied consistently while the server runs, media unless they are turned off, a redacted copy of the configuration and, in an encrypted archive, ' +
      'the secret key) and store it on every enabled target. Returns at once (202) with the run id; get_server_backups shows the progress and the result. One backup runs at a time (409 backup_running).',
      toolHelpers.obj({}), () => callApi(app, as(), { method: 'POST', path: `${B}/run`, body: {} })),
    t('verify_server_backup', 'Verify a server backup', { ...ANN.update, readOnlyHint: false },
      'Read a server backup back from a target, decrypt it, check the SHA-256 of every entry against its manifest, and open each database in a temporary directory with PRAGMA quick_check. ' +
      'Records the result on the archive (get_server_backups { part: "archives" } shows it). Returns ok, the problems found and each database\'s tables and rows.',
      toolHelpers.obj({ id: str('Server backup id (get_server_backups { part: "archives" })') }, ['id']), (a) => callApi(app, as(), { method: 'POST', path: `${B}/archives/${enc(a.id)}/verify`, body: {} })),
    t('delete_server_backup', 'Delete a server backup', ANN.destructive,
      'Delete one server backup archive from every target that holds it. Cannot be undone. Pass confirm: true.',
      toolHelpers.obj({ id: str('Server backup id (get_server_backups { part: "archives" })'), confirm: toolHelpers.confirm }, ['id']), (a) => callApi(app, as(), { method: 'DELETE', path: `${B}/archives/${enc(a.id)}` }), { confirm: true }),
    t('preview_server_backup_retention', 'Preview server backup retention', ANN.read,
      'What a retention policy keeps and deletes at the next prune (as if one more backup were made now), and the space it frees. Without retention: the current policy.',
      toolHelpers.obj({ retention: { type: 'object', properties: { keepLast: { type: 'integer' }, keepDaily: { type: 'integer' }, keepWeekly: { type: 'integer' }, keepMonthly: { type: 'integer' } }, additionalProperties: false } }),
      (a) => callApi(app, as(), { method: 'POST', path: `${B}/settings/preview`, body: a.retention ? { retention: a.retention } : {} })),
  ]
  return admin || catalog ? list : list.filter((x) => OPS_TOOLS.has(x.name))
})
