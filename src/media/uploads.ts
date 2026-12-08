// WS-P (TES-224): uploader index (asset_uploads, 000_baseline.sql). Not part of the asset document, so user and token
// ids stay out of the public delivery API.
import type { DatabaseSync } from 'node:sqlite'

export function recordAssetUpload(db: DatabaseSync, datasetId: string, assetId: string, author: string) {
  db.prepare('INSERT OR REPLACE INTO asset_uploads (dataset_id, asset_id, author, created_at) VALUES (?, ?, ?, ?)').run(datasetId, assetId, author, new Date().toISOString())
}

/** asset id → author (user id, token id or "anonymous") for one dataset. */
export function assetUploaders(db: DatabaseSync, datasetId: string): Map<string, string> {
  const rows = db.prepare('SELECT asset_id, author FROM asset_uploads WHERE dataset_id = ?').all(datasetId) as { asset_id: string; author: string }[]
  return new Map(rows.map((r) => [r.asset_id, r.author]))
}

/** Security review (notes-pages): who uploaded one asset (a private file's uploader may always use it), or undefined. */
export function assetUploader(db: DatabaseSync, datasetId: string, assetId: string): string | undefined {
  const r = db.prepare('SELECT author FROM asset_uploads WHERE dataset_id = ? AND asset_id = ?').get(datasetId, assetId) as { author: string } | undefined
  return r?.author
}
