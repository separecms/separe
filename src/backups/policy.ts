// TES-430: what the server backup settings decide for project snapshots (read by src/dataops on every snapshot):
//   - an instance admin can turn project backups off for one project (Server admin › Backups › Projects): manual and
//     scheduled snapshots of that project are refused (safety snapshots before a restore, import or promote, and
//     copies to another server still run: they protect and move content, they are not the project's backups);
//   - the compression of snapshot datasets (zstd when available, gzip, or none).
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { resolveCompression, type Compression, type CompressionChoice } from './codec.ts'

export const SETTINGS_KEY = 'instance.backups'

export interface ProjectPolicy { disabled: true; reason: string; by: string; at: string }

/** The stored settings object (or {}), without validation: the service normalizes it. */
export function storedSettings(app: App): Record<string, any> {
  return app.admin.settings.get<Record<string, any>>(SETTINGS_KEY) ?? {}
}

/** The instance admin's switch for a project; null = project backups run normally. */
export function projectPolicy(app: App, projectId: string): ProjectPolicy | null {
  const p = storedSettings(app).projects?.[projectId]
  return p && p.disabled ? p as ProjectPolicy : null
}

export function projectBackupsDisabled(projectId: string, p: ProjectPolicy): SepareError {
  return new SepareError(403, 'project_backups_disabled', 'An instance admin turned project backups off for this project', {
    details: { projectId, reason: p.reason || null, by: p.by, at: p.at },
    hint: `${p.reason ? `Reason: ${p.reason}. ` : ''}Ask an instance admin to turn them on again in Server admin › Services › Backups › Projects (MCP update_settings section "backups"). The server's own backups still include this project.`,
  })
}

/** Throws for manual and scheduled snapshots of a project whose backups are turned off. */
export function assertProjectBackupsAllowed(app: App, projectId: string, kind: string) {
  if (kind !== 'manual' && kind !== 'scheduled') return
  const p = projectPolicy(app, projectId)
  if (p) throw projectBackupsDisabled(projectId, p)
}

/** Compression of project snapshot datasets. Deploy targets (another Separe) always get gzip, which every version reads. */
export function projectCompression(app: App, deploy = false): Compression {
  if (deploy) return 'gzip'
  return resolveCompression((storedSettings(app).projectCompression ?? 'auto') as CompressionChoice)
}
