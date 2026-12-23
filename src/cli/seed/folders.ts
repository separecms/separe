// TES-546: the Demo site's media library in folders, so the library shows a sorted, nested tree. The chime stays at
// the top level, so "Not in a folder" has a file too.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import { assetFolders } from '../../media/folders.ts'
import { mediaLibrary } from '../../media/library.ts'

export interface DemoFolderFiles {
  brand: string[]
  clients: string[]
  illustrations: string[]
  people: string[]
  documents: string[]
}

/** The folder tree of the demo: Brand › Client logos, Illustrations › People, Documents, Studio › Section previews; TES-982: Documents › Contracts is private. Returns the folders later uploads go to. */
export async function seedMediaFolders(app: App, ctx: Ctx, files: DemoFolderFiles) {
  const folders = assetFolders(app)
  const mk = (name: string, parent?: string) => folders.create(ctx, { name, parent }).folder.id
  const put = async (ids: string[], folder: string) => { if (ids.length) await mediaLibrary(app).bulk(ctx, { action: 'update', ids, folder }) }
  const brand = mk('Brand')
  await put(files.brand, brand)
  await put(files.clients, mk('Client logos', brand))
  const illustrations = mk('Illustrations')
  await put(files.illustrations, illustrations)
  await put(files.people, mk('People', illustrations))
  const documents = mk('Documents')
  await put(files.documents, documents)
  const contracts = folders.create(ctx, { name: 'Contracts', parent: documents, visibility: 'private' }).folder.id
  const previews = mediaLibrary(app).assets(ctx).filter((d) => String(d.originalFilename ?? '').startsWith('section-preview-')).map((d) => d._id)
  await put(previews, mk('Section previews', mk('Studio')))
  return { documents, illustrations, contracts }
}
