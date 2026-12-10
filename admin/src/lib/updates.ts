// TES-355: the update check for instance admins (GET /v1/instance/updates). The server checks at most once a day and
// caches the answer; the Studio reads it for the quiet badge on Admin and for Server admin › Updates. Never for editors.
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'

export interface UpdateNotes { highlights: string[]; security: number; changed: number; removed: number }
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
}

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
  })
}

/** True when the badge should show: an instance admin, and a newer version exists. */
export function useUpdateBadge(): boolean {
  const q = useInstanceUpdates()
  return !!q.data?.updateAvailable
}
