// TES-830: brand images of organizations and projects (src/branding/brand.ts; guide docs/guides/branding.md).
//   GET    /v1/brand/:file                          a stored image, its PNG copy or a favicon PNG (public, immutable)
//   PUT    /v1/organizations/:oid/brand/:slot      the image bytes as the body (organization administrators)
//   DELETE /v1/organizations/:oid/brand/:slot
//   PUT    /v1/projects/:pid/brand/:slot           the same for a project (project admin)
//   DELETE /v1/projects/:pid/brand/:slot
// The display name changes with the settings PATCH of each (settings.brand.name).
import type { Context } from 'hono'
import { readFileSync } from 'node:fs'
import type { App } from '../context.ts'
import { SepareError, notFound } from '../../lib/errors.ts'
import { orgCaller } from '../../organizations/access.ts'
import { organizationPrincipal } from './organizations.ts'
import { BRAND_SLOTS, MAX_BRAND_BYTES, brandFile, isBrandSlot, removeBrandImage, setBrandImage, type BrandSlot, type BrandTarget } from '../../branding/brand.ts'
import type { Env, Http, Helpers } from './shared.ts'

export function registerBrand(http: Http, app: App, h: Helpers) {
  const { access, need, bool } = h

  http.get('/v1/brand/:file', { fromAnywhere: true }, async (c) => {
    const f = await brandFile(app, c.req.param('file'))
    if (!f) throw notFound('Brand image')
    return c.body(readFileSync(f.path), 200, {
      'content-type': f.type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'cross-origin', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
    })
  })

  const slotOf = (c: Context<Env>): BrandSlot => {
    const s = c.req.param('slot')
    if (!isBrandSlot(s)) throw new SepareError(404, 'not_found', `Unknown brand slot "${s}"`, { details: { slots: BRAND_SLOTS }, hint: 'The slots are logo (light backgrounds), logoDark (dark backgrounds) and mark (square)' })
    return s
  }
  /** The body, refused before it is read when its declared length is over the limit. */
  const bytesOf = async (c: Context<Env>) => {
    const declared = Number(c.req.header('content-length'))
    if (Number.isFinite(declared) && declared > MAX_BRAND_BYTES) throw new SepareError(413, 'payload_too_large', 'A brand image is at most 1 MB', { details: { maxBytes: MAX_BRAND_BYTES }, hint: 'Export a smaller file: an SVG, or a PNG or WebP at the size it is shown' })
    return new Uint8Array(await c.req.arrayBuffer())
  }
  const dryRunOf = (c: Context<Env>) => bool(c.req.query('dryRun'))

  // ---------------------------------------------------------------- organizations (administrators)
  const orgTarget = (c: Context<Env>): { target: BrandTarget; actor: ReturnType<typeof organizationPrincipal> } => {
    const p = organizationPrincipal(app, c.get('principal'))
    const caller = orgCaller(app, p, c.req.param('oid')!, 'administrator', { write: true })
    return { target: { scope: 'organization', organization: caller.organization }, actor: p }
  }
  http.put('/v1/organizations/:oid/brand/:slot', { dryRun: true }, async (c) => {
    const { target, actor } = orgTarget(c)
    const slot = slotOf(c)
    return c.json(await setBrandImage(app, target, slot, await bytesOf(c), { actor, dryRun: dryRunOf(c) }))
  })
  http.delete('/v1/organizations/:oid/brand/:slot', { dryRun: true }, (c) => {
    const { target, actor } = orgTarget(c)
    return c.json(removeBrandImage(app, target, slotOf(c), { actor, dryRun: dryRunOf(c) }))
  })

  // ---------------------------------------------------------------- projects (admin)
  const projectTarget = (c: Context<Env>) => {
    const a = access(c, c.req.param('pid')!)
    need(a, 'admin')
    return { target: { scope: 'project', project: app.project(a.projectId) } as BrandTarget, actor: a }
  }
  http.put('/v1/projects/:pid/brand/:slot', { dryRun: true }, async (c) => {
    const { target, actor } = projectTarget(c)
    const slot = slotOf(c)
    return c.json(await setBrandImage(app, target, slot, await bytesOf(c), { actor, dryRun: dryRunOf(c) }))
  })
  http.delete('/v1/projects/:pid/brand/:slot', { dryRun: true }, (c) => {
    const { target, actor } = projectTarget(c)
    return c.json(removeBrandImage(app, target, slotOf(c), { actor, dryRun: dryRunOf(c) }))
  })
}
