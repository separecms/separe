// TES-830: set_brand_image, the images of a project's or organization's brand (src/branding/brand.ts). The image comes
// from the project's media library (assetId) or an https URL fetched with the media pipeline's outbound guard; the
// tool runs PUT/DELETE /v1/projects/:pid/brand/:slot or /v1/organizations/:oid/brand/:slot, so the routes' checks
// (project admin, organization administrator) decide. The display name is update_settings section "brand".
import { toolHelpers, ANN } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { SepareError } from '../../lib/errors.ts'
import { allowPrivateNetwork } from '../../lib/outbound.ts'
import { fetchUrl } from '../../media/media.ts'
import { mediaLibrary } from '../../media/library.ts'
import { BRAND_RULES, BRAND_SLOTS, MAX_BRAND_BYTES, isBrandSlot } from '../../branding/brand.ts'
import { registerScopedTools, scopeOf, scopeProp, organizationIdProp, projectOf, organizationAs, organizationIdOf, type ScopeEnv, type ScopedTool } from './_scope.ts'

type Obj = Record<string, any>
const SCOPES = ['project', 'organization'] as const

function setBrandImageTool(): ScopedTool {
  return {
    name: 'set_brand_image', toolset: 'admin', title: 'Set a brand image', group: 'settings', perm: 'admin',
    annotations: { ...ANN.update, openWorldHint: true },
    description: 'Set or clear an image of the brand of the project (default) or its organization (scope): slot logo (for light backgrounds), logoDark (for dark backgrounds, optional) or mark (square). ' +
      'Exactly one of: assetId (an image of this project\'s media library: list_assets), url (an https URL; fetched by the server) or remove: true (clears the slot). ' +
      `Rules: logo ${BRAND_RULES.logo}; mark ${BRAND_RULES.mark}. Raster images are stored as WebP without metadata, SVG through the sanitizer; a PNG copy and favicons are made for emails and the browser tab. ` +
      'dryRun: true checks the image and returns { image: { format, width, height } } without storing it. A project without its own images shows its organization\'s. ' +
      'Errors: 400 invalid_brand_image (details.rule: square, min_size, min_height, max_size, dimensions), 413 payload_too_large, 415 unsupported_media_type or invalid_svg. Who: project admin; organization administrators for scope organization. The display name: update_settings section "brand"',
    inputSchema: toolHelpers.obj({
      scope: scopeProp(SCOPES, 'Whose brand'), organizationId: organizationIdProp,
      slot: { type: 'string', enum: [...BRAND_SLOTS], description: 'logo, logoDark or mark' },
      assetId: { type: 'string', description: 'An image asset of this project (image-…)' },
      url: { type: 'string', description: 'An https URL of the image' },
      remove: { type: 'boolean', description: 'Clear the slot' },
      dataset: toolHelpers.dataset, dryRun: toolHelpers.dryRun,
    }, ['slot']),
    policyFor: (a) => ({ group: a.scope === 'organization' ? 'organizations' : 'settings', readOnly: a.dryRun === true }),
    run: async (a: Obj, e: ScopeEnv) => {
      const scope = scopeOf(e, a, SCOPES)
      if (!isBrandSlot(a.slot)) throw new SepareError(400, 'bad_request', 'slot must be logo, logoDark or mark', { details: { slots: BRAND_SLOTS } })
      const given = (['assetId', 'url', 'remove'] as const).filter((k) => a[k] !== undefined && a[k] !== null && a[k] !== '' && a[k] !== false)
      if (given.length !== 1) throw new SepareError(400, 'bad_request', given.length ? `Pass one of ${given.join(', ')}` : 'Pass assetId, url or remove: true', { details: { given }, hint: 'assetId: an image of the media library (list_assets); url: an https URL; remove: true clears the slot' })
      const base = scope === 'project' ? `/v1/projects/${projectOf(e).project.id}` : `/v1/organizations/${encodeURIComponent(organizationIdOf(e, a))}`
      const as = scope === 'project' ? projectOf(e).access.principal : organizationAs(e)
      const path = `${base}/brand/${a.slot}`
      const query = a.dryRun ? { dryRun: '1' } : undefined
      if (given[0] === 'remove') return callApi(e.app, as, { method: 'DELETE', path, query })
      let bytes: Uint8Array
      let source: string
      if (given[0] === 'url') {
        const u = String(a.url)
        if (!/^https:\/\//i.test(u)) throw new SepareError(400, 'bad_request', 'url must be an https:// URL', { hint: 'Upload the image to the media library (upload_asset) and pass its assetId instead' })
        bytes = (await fetchUrl(u, MAX_BRAND_BYTES, allowPrivateNetwork())).bytes
        source = 'url'
      } else {
        if (!e.ctx) throw new SepareError(400, 'project_required', 'assetId needs a project: this call runs without one', { hint: 'Name the project (project argument), or pass url' })
        bytes = (await mediaLibrary(e.app).bytes(e.ctx, String(a.assetId))).bytes
        source = 'asset'
      }
      const r = await callApi<Obj>(e.app, as, { method: 'PUT', path, query, raw: bytes, contentType: 'application/octet-stream' })
      return { ...r, source }
    },
  }
}

registerScopedTools(() => [setBrandImageTool()])
