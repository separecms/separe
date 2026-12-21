// TES-830: the brand of the Demo organization and the Demo site, drawn at seed time like the demo's pictures
// (src/cli/seed/images.ts): plain SVG shapes in the Cobalt Room palette, no text (the letters are paths, so no font
// is needed to rasterise the PNG copies), the same bytes on every run. The organization and the Demo site each have a
// mark and a logo for light and for dark backgrounds. The Demo site takes its display name from the organization
// ("Demo"), and the use-case projects take everything from it, so both the own images and the fallback show.
import type { App } from '../../server/context.ts'
import type { Access, Principal } from '../../auth/permissions.ts'
import type { Project } from '../../store/types.ts'
import { setBrandImage, setBrandName, storedBrand, type BrandSlot, type BrandTarget } from '../../branding/brand.ts'

const C = { cobalt: '#2B3FD8', deep: '#141E6B', sky: '#AFC0FF', haze: '#E5E9FF', ink: '#0D1026', white: '#FFFFFF', amber: '#F0B65A' }
const svg = (w: number, h: number, inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${inner}</svg>`

/** "DEMO" as strokes in a 26 × 32 box per letter. */
function wordmark(x: number, y: number, scale: number, color: string) {
  const letters = [
    'M3 3V29H11C19 29 23 23 23 16C23 9 19 3 11 3Z', // D
    'M23 3H3V29H23M3 16H18', // E
    'M3 29V3L13 19L23 3V29', // M
    'M13 3C20 3 23 9 23 16C23 23 20 29 13 29C6 29 3 23 3 16C3 9 6 3 13 3Z', // O
  ]
  return `<g transform="translate(${x} ${y}) scale(${scale})" fill="none" stroke="${color}" stroke-width="5" stroke-linejoin="round">${letters.map((d, i) => `<path transform="translate(${i * 34} 0)" d="${d}"/>`).join('')}</g>`
}
/** The organization's mark: the cobalt square with the doorway arches. */
const orgMarkShapes = (x = 0, y = 0) => `<g transform="translate(${x} ${y})"><rect width="64" height="64" rx="14" fill="${C.cobalt}"/>`
  + [22, 15, 8].map((r, i) => `<path d="M${32 - r} 52V${44 - r * 0.6}a${r} ${r} 0 0 1 ${2 * r} 0V52" fill="none" stroke="${i === 2 ? C.amber : C.white}" stroke-width="4"/>`).join('') + '</g>'
/** The Demo site's mark: a deep cobalt square with a page and a sun. */
const siteMarkShapes = (x = 0, y = 0) => `<g transform="translate(${x} ${y})"><rect width="64" height="64" rx="14" fill="${C.deep}"/>`
  + `<rect x="14" y="16" width="36" height="34" rx="5" fill="${C.haze}"/><rect x="14" y="16" width="36" height="8" rx="4" fill="${C.sky}"/>`
  + `<circle cx="40" cy="36" r="6" fill="${C.amber}"/><rect x="20" y="31" width="12" height="4" rx="2" fill="${C.cobalt}"/><rect x="20" y="39" width="8" height="4" rx="2" fill="${C.cobalt}"/></g>`

const enc = (s: string) => new TextEncoder().encode(s)
export const DEMO_BRAND = {
  organization: {
    name: 'Demo',
    logo: enc(svg(252, 64, orgMarkShapes() + wordmark(84, 12, 1.25, C.ink))),
    logoDark: enc(svg(252, 64, orgMarkShapes() + wordmark(84, 12, 1.25, C.white))),
    mark: enc(svg(64, 64, orgMarkShapes())),
  },
  site: {
    logo: enc(svg(252, 64, siteMarkShapes() + wordmark(84, 12, 1.25, C.deep))),
    logoDark: enc(svg(252, 64, siteMarkShapes() + wordmark(84, 12, 1.25, C.white))),
    mark: enc(svg(64, 64, siteMarkShapes())),
  },
} as const

/** What the demo brand sets (or would set): the image slots of the Demo site and of its organization, and the organization's name. */
export interface DemoBrandResult { project: BrandSlot[]; organization: BrandSlot[]; name: boolean }

/** Sets what the target does not have yet (a second seed or a refresh keeps what someone changed); the slots it set. */
async function fill(app: App, target: BrandTarget, images: Partial<Record<BrandSlot, Uint8Array>>, actor: Principal | Access, dryRun: boolean) {
  let t = target
  const set: BrandSlot[] = []
  for (const [slot, bytes] of Object.entries(images) as [BrandSlot, Uint8Array][]) {
    const stored = storedBrand(t.scope === 'project' ? t.project.settings.brand : t.organization.settings.brand)
    if (stored[slot]) continue
    set.push(slot)
    if (dryRun) continue
    await setBrandImage(app, t, slot, bytes, { actor, source: 'seed' })
    t = t.scope === 'project' ? { scope: 'project', project: app.project(t.project.id) } : { scope: 'organization', organization: app.identity.orgs.get(t.organization.id)! }
  }
  return { target: t, set }
}

/**
 * The Demo site's brand, and its organization's when `organization` is set (not for a demo next to real projects). Used
 * by the seed and by `demo --organization … --refresh` (TES-830): only what is missing is set; `dryRun` only reports it.
 */
export async function seedDemoBrand(app: App, project: Project, actor: Principal | Access, o: { organization: boolean; dryRun?: boolean }): Promise<DemoBrandResult> {
  const dryRun = !!o.dryRun
  const site = await fill(app, { scope: 'project', project: app.project(project.id) }, { logo: DEMO_BRAND.site.logo, logoDark: DEMO_BRAND.site.logoDark, mark: DEMO_BRAND.site.mark }, actor, dryRun)
  const out: DemoBrandResult = { project: site.set, organization: [], name: false }
  const orgId = app.project(project.id).organizationId
  const org = o.organization && orgId ? app.identity.orgs.get(orgId) : undefined
  if (!org) return out
  const { target: t, set } = await fill(app, { scope: 'organization', organization: org }, { logo: DEMO_BRAND.organization.logo, logoDark: DEMO_BRAND.organization.logoDark, mark: DEMO_BRAND.organization.mark }, actor, dryRun)
  out.organization = set
  if (t.scope === 'organization' && !storedBrand(t.organization.settings.brand).name) {
    out.name = true
    if (!dryRun) setBrandName(app, t, DEMO_BRAND.organization.name)
  }
  return out
}
