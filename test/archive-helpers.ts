// TES-517 C13: a small Separe dataset archive (.tar.gz) made by hand, for tests that import documents into a dataset
// (POST /p/:pid/v1/import/:dataset) without exporting them from a project first.
import { createTarGz } from '../src/dataops/tar.ts'
import type { Doc } from '../src/query/index.ts'

export async function documentsArchive(documents: Doc[], opts: { projectId?: string; dataset?: string; files?: Record<string, Buffer> } = {}): Promise<Uint8Array> {
  const dataset = opts.dataset ?? 'production'
  const { tar, stream, close } = createTarGz()
  const parts: Buffer[] = []
  stream.on('data', (c: Buffer) => parts.push(c))
  const ended = new Promise((resolve) => stream.on('end', resolve))
  await tar.addBuffer('manifest.json', JSON.stringify({
    format: 'separe-export', version: 1, kind: 'dataset', projectId: opts.projectId ?? 'elsewhere', projectName: 'Elsewhere', createdAt: new Date().toISOString(),
    mode: 'sqlite', schemaVersion: 1, datasets: [{ name: dataset, visibility: 'public', documents: documents.length, drafts: 0, path: 'data.ndjson' }], assets: [], missingAssets: [],
  }))
  await tar.addBuffer('data.ndjson', documents.map((d) => JSON.stringify(d)).join('\n') + '\n')
  for (const [name, data] of Object.entries(opts.files ?? {})) await tar.addBuffer(`assets/${name}`, data)
  await close()
  await ended
  return new Uint8Array(Buffer.concat(parts))
}
