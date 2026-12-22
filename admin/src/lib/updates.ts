// TES-355: the update check for instance admins (GET /v1/instance/updates). The server checks at most once a day and
// caches the answer; the Studio reads it for the quiet badge on Admin and for Server admin › Updates. Never for editors.
// TES-775: the opt-in updater (docs/self-hosting/updater.md): its state, the notes before an update, starting one, and
// the notice every signed-in person sees while an update runs.
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'

export interface UpdateNotes { highlights: string[]; security: number; changed: number; removed: number; breaking?: string[]; fixes?: string[] }
export interface UpdateVersion { version: string; kind: string; published: string | null; deprecated: string | null; url: string; notes: UpdateNotes | null }
export interface InstanceUpdates {
  enabled: boolean
  current: string
  source: string | null
  status: 'off' | 'ok' | 'unavailable'
  reason: string | null
  message: string
  checkedAt: string | null
  nextCheckAt: string | null
  latest: string | null
  updateAvailable: boolean
  versions: UpdateVersion[]
  summary: { security: boolean; highlights: string[] } | null
  notes: 'ok' | 'unavailable' | 'none'
  currentDeprecated: string | null
  releaseNotesUrl: string | null
  /** `hostCommand` (TES-775): the command the install script put on the host (separe-server); the steps then use it. */
  install: { method: 'npm' | 'git' | 'docker' | 'unknown'; dir: string | null; installer: 'server' | 'local' | null; hostCommand?: string | null; steps: string[] }
  /** TES-775: the opt-in updater (absent on servers before it). */
  updater?: UpdaterView
}

export type UpdatePhase = 'verifying' | 'checking' | 'updating' | 'confirming' | 'rolling_back' | 'finished'
export type UpdateOutcome = 'updated' | 'rolled_back' | 'unchanged' | 'failed'
export interface UpdateJob {
  id: string; version: string; from: string | null; requestedBy: string | null; requestedAt: string; finishedAt: string | null
  phase: UpdatePhase; outcome: UpdateOutcome | null; message: string | null; hint: string | null; error: string | null
  backup: string | null; failingBefore: string[] | null; newFailures: string[]
  log: { at: string; text: string; level?: 'warn' | 'error' }[]
}
export interface UpdateJobSummary { id: string; version: string; from: string | null; requestedBy: string | null; requestedAt: string; finishedAt: string | null; outcome: UpdateOutcome | null; message: string | null }
export interface UpdaterView {
  installed: boolean; reachable: boolean; version: string | null; runner: 'docker' | 'local' | null; busy: boolean
  job: UpdateJob | null; history: UpdateJobSummary[]
  problem: { code: string; message: string; hint: string | null } | null
  /** A Docker server install by the install script with the host command: it can get the updater. */
  supported: boolean
  /** The command that adds the updater, or null. */
  addCommand: string | null
}
/** GET /v1/instance/updates/notes?version=: what changes up to that version. */
export interface UpdateNotesSpan {
  version: string; current: string
  versions: { version: string; kind: string; published: string | null; url: string; highlights: string[]; breaking: string[]; security: number }[]
  breaking: boolean
  upgradeNotes: { version: string; notes: string; url: string }[]
  notes: 'ok' | 'unavailable' | 'none'
}
export interface UpdatePlan { dryRun: true; plan: { version: string; from: string | null; steps: string[]; release: { tag: string; npm: { provenance: boolean; repository: string | null }; installer: { sha256: string; tag: string } } } }

export const instanceUpdatesKey = ['instance-updates'] as const

/** The cached check; disabled for everyone but instance admins (the route answers 403 to them anyway). */
export function useInstanceUpdates() {
  const { me } = useAuth()
  return useQuery({
    queryKey: instanceUpdatesKey,
    queryFn: () => api<InstanceUpdates>('/v1/instance/updates'),
    enabled: !!me?.user.isInstanceAdmin,
    staleTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
    // TES-775: while the updater runs a job, follow its log (the server restarts half way: failed reads are retried).
    refetchInterval: (q) => (q.state.data?.updater?.busy ? 3000 : false),
  })
}

/** TES-775: the notes from the running version up to `version` (null: closed). */
export function useUpdateNotes(version: string | null) {
  return useQuery({
    queryKey: ['instance-update-notes', version],
    queryFn: () => api<UpdateNotesSpan>('/v1/instance/updates/notes', { query: { version: version! } }),
    enabled: !!version,
    staleTime: 10 * 60 * 1000,
    retry: false,
  })
}

export const updateNoticeKey = ['instance-update-notice'] as const
/** TES-775: the update that runs now, for every signed-in person (the notice at the top of the Studio). */
export function useUpdateNotice() {
  const { me } = useAuth()
  return useQuery({
    queryKey: updateNoticeKey,
    queryFn: () => api<{ update: { version: string; from: string | null; since: string; phase: string } | null; updater: boolean }>('/v1/instance/updates/notice'),
    enabled: !!me,
    // Only a server with the updater can be updating: without one, one read is enough.
    refetchInterval: (q) => (q.state.data?.update ? 5000 : q.state.data?.updater ? 60_000 : false),
    refetchOnWindowFocus: true,
    retry: false,
  })
}

/** True when the badge should show: an instance admin, and a newer version exists. */
export function useUpdateBadge(): boolean {
  const q = useInstanceUpdates()
  return !!q.data?.updateAvailable
}
