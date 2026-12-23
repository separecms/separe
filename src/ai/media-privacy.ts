// TES-457, TES-549: which files AI may send to a provider. One rule for every AI feature that sends a file (alt text,
// AI focal points, image edits, tags, transcripts): private files (form uploads, files of private documents) never;
// files of a private dataset only while the project allows it (settings.ai.privateMedia, Settings › AI › Advanced).
import type { App } from '../server/context.ts'
import type { Dataset } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { normalizeAiSettings } from './settings.ts'

/** May the project's AI send files of this dataset? */
export function mediaMaySend(app: App, projectId: string, ds: Pick<Dataset, 'visibility'>): boolean {
  return ds.visibility !== 'private' || normalizeAiSettings(app.admin.project(projectId)?.settings.ai).privateMedia
}

/** Throws `422 ai_private_media` for a private file, `403 ai_private_media` for a file of a private dataset the project does not send. */
export function assertMediaMaySend(app: App, projectId: string, ds: Pick<Dataset, 'name' | 'visibility'>, doc: { _id: string; private?: unknown }) {
  if (doc.private === true) {
    throw new SepareError(422, 'ai_private_media', 'Private files (form uploads) are never sent to an AI provider', { details: { assetId: doc._id }, hint: 'Use a copy uploaded to the media library instead' })
  }
  if (!mediaMaySend(app, projectId, ds)) {
    throw new SepareError(403, 'ai_private_media', `Dataset "${ds.name}" is private: AI does not send its files`, {
      details: { dataset: ds.name, setting: 'settings.ai.privateMedia' },
      hint: `A project admin allows it in Settings › AI › Advanced, "AI may send files of private datasets" (PATCH /v1/projects/${projectId}/ai { "privateMedia": true }; MCP update_settings section "ai")`,
    })
  }
}
