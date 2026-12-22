// WS-O (TES-200), TES-622: the archive import over MCP (bytes from a URL or base64). 0.17: snapshots beyond
// create/list/restore, backup targets and schedules, promotion, sending to another instance and NDJSON imports go
// through call_api.
import { registerToolProvider, ANN, type Tool } from '../registry.ts'
import { env } from '../../config.ts'
import { allowPrivateNetwork } from '../../lib/outbound.ts'
import { str, bool } from './_api.ts'
import { callApi } from '../dispatch.ts'
import { MAX_IMPORT_ITEMS } from '../../dataops/import.ts'
import { fetchUrl } from '../../media/media.ts'
import { SepareError } from '../../lib/errors.ts'

/** TES-235: archives travel through memory in a tool call; larger ones go through the HTTP API or `separe dataset import`. */
const MCP_ARCHIVE_BYTES = Math.min(256, env.positive('SEPARE_MAX_IMPORT_MB')) * 1024 * 1024
const MCP_BASE64_CHARS = 28 * 1048576 // ≈ 20 MB of bytes

/** The policy group of one import: the schema or the settings when it brings them, else publishing or writing drafts. */
const importGroups = (a: { as?: string; schema?: boolean; settings?: boolean }) => {
  const groups = [a.schema ? 'schema' : '', a.settings ? 'settings' : '', a.as === 'published' || a.as === 'archive' ? 'content.publish' : 'content.write'].filter(Boolean)
  return { group: groups[0], readOnly: false, also: groups.slice(1) }
}

registerToolProvider((tc): Tool[] => [
  // TES-517 C13, TES-622: the one archive import, through POST /p/:pid/v1/import/:dataset (the write pipeline; admin for
  // the schema and the settings). 0.121 (CON-4): dryRun defaults to false like everywhere; a real import needs confirm: true.
  {
    name: 'import_archive', toolset: 'data', untrustedOutput: true, egress: true, title: 'Import an archive', group: 'content.write', perm: 'content:write',
    covers: ['POST /p/:pid/:ver/import/:dataset'],
    annotations: { title: 'Import an archive', ...ANN.destructiveWrite, openWorldHint: true },
    confirm: true,
    policyFor: importGroups,
    description: 'Import a .tar.gz archive into this dataset through the write pipeline: a Separe export (export_dataset with archive: true, the Studio\'s Export, `separe dataset export`) or a Sanity export. '
      + 'Pass base64 (≤ 20 MB) or a public https url. Run it with dryRun: true first: the plan lists each document and asset as create, update, unchanged, skip or error, with validation issues, '
      + 'missing references and files already in the library. Show it to the user, then call again with confirm: true. '
      + 'conflict: skip (default; existing ids are left alone), overwrite (replaces them; a safety snapshot is taken first) or newIds (new ids; references between the imported items follow). '
      + 'as: draft (default; of each document the draft wins over its published version), published, or archive (each version as the archive has it: published ones published, drafts as drafts); published and archive need content:publish and leave invalid published documents out. '
      + 'schema: true applies the archive\'s schema first and settings: true its project settings (locales, sites, roles); both need admin. '
      + `Files go through this project's media settings and keep their metadata and folder. At most ${MAX_IMPORT_ITEMS} documents and assets. Needs assets:write when the archive has files. `
      + `Archives over ${MCP_ARCHIVE_BYTES / 1048576} MB: POST /p/<project>/v1/import/<dataset> or \`separe dataset import\`.`,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        dataset: str('The dataset to import into (default: the project default dataset)'),
        base64: str('The .tar.gz archive, base64-encoded (≤ 20 MB)'), url: str('Public http(s) URL of the .tar.gz (private addresses are refused)'),
        sourceDataset: str('A project archive with several datasets: the one to import'),
        dryRun: bool('Only report the plan (run it first)'),
        conflict: str('What to do with ids that exist here (default skip)', { enum: ['skip', 'overwrite', 'newIds'] }),
        as: str('Write documents as drafts (default), published, or as the archive has them (archive)', { enum: ['draft', 'published', 'archive'] }),
        schema: bool('Apply the archive\'s schema before its documents (admin)'), settings: bool('Apply the archive\'s project settings and roles (admin)'),
        allowRemoteAssets: bool('Sanity exports: download the assets they reference by URL'),
      },
    },
    run: async (a, ctx) => {
      let bytes: Uint8Array
      if (a.base64) {
        if (String(a.base64).length > MCP_BASE64_CHARS) throw new SepareError(413, 'too_large', 'base64 archives are limited to 20 MB', { hint: 'Pass a url instead, or use POST /p/<project>/v1/import/<dataset>' })
        bytes = new Uint8Array(Buffer.from(String(a.base64), 'base64'))
      } else if (a.url) {
        if (!/^https?:\/\//i.test(String(a.url))) throw new SepareError(400, 'invalid_url', 'url must be an http(s) URL', { hint: 'Pass a public https URL or base64' })
        bytes = (await fetchUrl(String(a.url), MCP_ARCHIVE_BYTES, allowPrivateNetwork())).bytes
      } else throw new SepareError(400, 'bad_request', 'Pass base64 or url with the .tar.gz archive', { hint: 'Make one with export_dataset { archive: true } (or { ids, archive: true }) in the source project' })
      if (bytes.byteLength < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new SepareError(415, 'invalid_archive', 'Not a gzip (.tar.gz) archive', { hint: 'Pass the base64 of export_dataset with archive: true; for NDJSON text use call_api POST /p/<project>/v1/import/<dataset>' })
      return callApi(tc.app, tc.access.principal, { method: 'POST', path: `/p/${tc.project.id}/v1/import/${encodeURIComponent(ctx.ds.name)}`, raw: bytes, contentType: 'application/gzip',
        query: { dryRun: a.dryRun === true ? 1 : undefined, conflict: a.conflict, as: a.as, sourceDataset: a.sourceDataset, schema: a.schema === true ? 1 : undefined, settings: a.settings === true ? 1 : undefined, allowRemoteAssets: a.allowRemoteAssets === true ? 1 : undefined } })
    },
  },
])
