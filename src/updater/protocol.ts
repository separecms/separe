// TES-775 (step 2): the wire contract between the server and the opt-in updater (docs/self-hosting/updater.md). The
// updater is a separate process with Docker rights (`separe-server updater serve`, the `updater` service of
// docker-compose.updater.yml); the web process has none. They talk over a Unix socket in a volume only the two mount,
// HTTP/1.1 with `Authorization: Bearer <SEPARE_UPDATER_SECRET>`. The updater answers exactly two requests:
//
//   GET  /v1/status                                  the updater's version, whether a job runs, the last job and history
//   POST /v1/update { version, dryRun?, requestedBy? } update to `version` from the official channel (dryRun: only check)
//
// Anything else is refused: another path or method (404, 405), a wrong or missing secret (401), another field, a version
// that is not a plain x.y.z (400). The updater picks the source of the release, the installer and its checksum itself;
// nothing in a request can name a URL, a command, a file or an image.
import { compareVersions, normalizeVersion, parseVersion } from '../lib/semver.ts'

/** Where the socket is in both containers (docker-compose.updater.yml mounts the volume at its folder). */
export const UPDATER_SOCKET = '/run/separe-updater/updater.sock'
export const UPDATER_PATHS = { status: '/v1/status', update: '/v1/update' } as const
/** The largest request body the updater reads. */
export const MAX_REQUEST_BYTES = 4096
/** Update jobs (not dry runs) the updater starts in a day: a compromised web process cannot loop updates and rollbacks. */
export const MAX_UPDATES_PER_DAY = 3

/**
 * The phases of a job, in order: `verifying` the release, `checking` the server before (doctor), `updating` (the
 * installer), `confirming` that the new version answers and doctor finds nothing new, `rolling_back` when it does not,
 * then `finished`.
 */
export type UpdatePhase = 'verifying' | 'checking' | 'updating' | 'confirming' | 'rolling_back' | 'finished'
/**
 * updated: the new version runs and is healthy. rolled_back: it was not, and the previous image and the backup of the
 * database are back. unchanged: the installer stopped before it switched anything (the old version keeps running).
 * failed: the update or the rollback failed half way; a person must look (the hint says how).
 */
export type UpdateOutcome = 'updated' | 'rolled_back' | 'unchanged' | 'failed'

export interface UpdateLogLine { at: string; text: string; level?: 'info' | 'warn' | 'error' }

/** What the updater checked about the release before it ran anything. */
export interface ReleaseCheck {
  version: string
  /** The git tag the installer builds from (`v0.201.0`), found in the official repository. */
  tag: string
  /** The npm package of the same version: published, not deprecated, and with a provenance attestation that names the repository and its publishing workflow. */
  npm: { integrity: string | null; provenance: boolean; repository: string | null; workflow: string | null; ref: string | null }
  /** The installer that runs: its address and SHA-256, which matched its published .sha256 and the copy in the latest release's tag. */
  installer: { url: string; sha256: string; tag: string }
  checkedAt: string
}

export interface UpdateJob {
  id: string
  version: string
  /** The version that ran when the job started (null: the server did not answer). */
  from: string | null
  requestedBy: string | null
  requestedAt: string
  finishedAt: string | null
  phase: UpdatePhase
  outcome: UpdateOutcome | null
  /** The result in one sentence (set when the job finishes). */
  message: string | null
  /** What to do next, when a person must act. */
  hint: string | null
  /** A stable code for a failure (`installer_failed`, `rollback_failed`, …). */
  error: string | null
  release: ReleaseCheck | null
  /** The backup the installer made before it switched (a server backup archive in the data volume, or a volume archive on the host). */
  backup: string | null
  /** Doctor's failing checks before the update (null: no report); they do not count against the new version. */
  failingBefore: string[] | null
  /** Doctor's failing checks that were not failing before the update (the reason for a rollback). */
  newFailures: string[]
  log: UpdateLogLine[]
}

/** A finished job in the history (newest first). */
export interface JobSummary { id: string; version: string; from: string | null; outcome: UpdateOutcome | null; requestedBy: string | null; requestedAt: string; finishedAt: string | null; message: string | null }

export interface UpdaterStatus {
  /** The updater's own version (it runs from the same image as the server, so after an update it is the new one). */
  updater: string
  /** How it runs installer steps: `docker` (a helper container on the host) or `local` (a child process; tests and systemd). */
  runner: 'docker' | 'local'
  busy: boolean
  /** The running job, else the last one. */
  job: UpdateJob | null
  history: JobSummary[]
}

/** The answer to a dry run: the release checks passed, and what a real run would do. */
export interface UpdatePlan { dryRun: true; version: string; from: string | null; release: ReleaseCheck; steps: string[] }

/** An error the updater answers with: `{ error: { code, message, hint } }` and the HTTP status. */
export class UpdaterError extends Error {
  status: number
  code: string
  hint: string | undefined
  details: Record<string, unknown> | undefined
  constructor(status: number, code: string, message: string, hint?: string, details?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.code = code
    this.hint = hint
    this.details = details
  }
  toJSON() { return { error: { code: this.code, message: this.message, ...(this.hint ? { hint: this.hint } : {}), ...(this.details ? { details: this.details } : {}) } } }
}

/** A stable release version (`0.201.0`; no `v`, no pre-release, no build metadata), or null. */
export function stableVersion(v: unknown): string | null {
  if (typeof v !== 'string' || !/^v?\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v.trim())) return null
  const p = parseVersion(v)
  return p && !p.pre.length ? normalizeVersion(v) : null
}

/** Is `to` newer than `from`? (A version the updater cannot read counts as not newer.) */
export const newerThan = (to: string, from: string | null) => !from || (!!normalizeVersion(from) && compareVersions(to, from) > 0)

const ALLOWED = new Set(['version', 'dryRun', 'requestedBy'])
/** The one request that changes something: `{ version, dryRun?, requestedBy? }`, nothing else. */
export function parseUpdateRequest(body: unknown): { version: string; dryRun: boolean; requestedBy: string | null } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UpdaterError(400, 'bad_request', 'The body must be a JSON object', 'Send { "version": "x.y.z" }')
  const o = body as Record<string, unknown>
  const unknown = Object.keys(o).filter((k) => !ALLOWED.has(k))
  if (unknown.length) throw new UpdaterError(400, 'bad_request', `Unknown field${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`, 'The updater takes only version, dryRun and requestedBy')
  const version = stableVersion(o.version)
  if (!version) throw new UpdaterError(400, 'invalid_version', 'version must be a release version such as 0.201.0', 'Pick a version from Server admin › Updates (GET /v1/instance/updates)')
  if (o.dryRun !== undefined && typeof o.dryRun !== 'boolean') throw new UpdaterError(400, 'bad_request', 'dryRun must be true or false')
  if (o.requestedBy !== undefined && o.requestedBy !== null && typeof o.requestedBy !== 'string') throw new UpdaterError(400, 'bad_request', 'requestedBy must be a string')
  const by = typeof o.requestedBy === 'string' ? o.requestedBy.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200) : ''
  return { version, dryRun: o.dryRun === true, requestedBy: by || null }
}

/** The short form of a job for the history. */
export const summaryOf = (j: UpdateJob): JobSummary => ({ id: j.id, version: j.version, from: j.from, outcome: j.outcome, requestedBy: j.requestedBy, requestedAt: j.requestedAt, finishedAt: j.finishedAt, message: j.message })
