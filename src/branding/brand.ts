// TES-830: the brand of an organization and of a project: a short display name, a logo for light backgrounds, an
// optional logo for dark backgrounds and a square mark. A project without its own falls back to its organization's;
// the Studio's own colours never change, and the sign-in page keeps the server's brand (it comes before any project,
// and a ?next= must not reveal a project's identity). Guide: docs/guides/branding.md.
//
// Storage: `settings.brand = { name?, logo?, logoDark?, mark? }` on the organization and the project, each image a stored
// file name. The files are private blobs under private/_brand/ (the avatar pattern of src/profiles/service.ts): the
// random file name is the capability, served public and immutable by GET /v1/brand/:file. Raster uploads are stored
// as WebP without metadata, an SVG as it comes out of the sanitizer. Every image also gets a PNG copy 96 px high
// (mail clients block SVG, and Outlook blocks WebP), and a mark its 32 px and 180 px PNGs for favicons.
import { readFileSync } from 'node:fs'
import sharp, { type Metadata, type Sharp } from 'sharp'
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import type { Project } from '../store/types.ts'
import type { Organization } from '../organizations/store.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { randomSecret } from '../lib/ids.ts'
import { blobLocalPath, svgMetadata } from '../media/media.ts'
import { sniff } from '../media/detect.ts'
import { sanitizeSvg } from '../media/svg.ts'

export const BRAND_SLOTS = ['logo', 'logoDark', 'mark'] as const
export type BrandSlot = (typeof BRAND_SLOTS)[number]
export const isBrandSlot = (v: unknown): v is BrandSlot => typeof v === 'string' && (BRAND_SLOTS as readonly string[]).includes(v)
/** What settings.brand stores: the display name and the file name of each image. */
export interface StoredBrand { name?: string; logo?: string; logoDark?: string; mark?: string }
/** An image as the API shows it: the stored file, its PNG copy (96 px high) and, for a mark, the favicon PNGs. */
export interface BrandImage { url: string; png: string; icon32?: string; icon180?: string }
/** The brand after the fallback from the project to its organization, and where each part came from. */
export interface EffectiveBrand {
  name: string | null; logo: BrandImage | null; logoDark: BrandImage | null; mark: BrandImage | null
  from: { name: BrandSource; logo: BrandSource; mark: BrandSource }
}
type BrandSource = 'project' | 'organization' | null
/** ctx.brand of a plugin: the images and `read`, the bytes of an image's PNG copy (null for an empty slot). */
export interface PluginBrand { name: string | null; logo: BrandImage | null; logoDark: BrandImage | null; mark: BrandImage | null; read(slot: BrandSlot): Promise<Uint8Array | null> }
export interface BrandView { name: string | null; logo: BrandImage | null; logoDark: BrandImage | null; mark: BrandImage | null; effective: EffectiveBrand }
/** The scope a brand belongs to. */
export type BrandTarget = { scope: 'project'; project: Project } | { scope: 'organization'; organization: Organization }

export const MAX_BRAND_BYTES = 1024 * 1024
export const BRAND_NAME_MAX = 24
const PREFIX = 'private/_brand/'
/** A stored image (the value in settings.brand). */
const STORED_FILE = /^[A-Za-z0-9_-]{16,64}\.(svg|webp)$/
/** Any file GET /v1/brand/:file serves: a stored image, its PNG copy or a favicon PNG. */
const SERVED_FILE = /^[A-Za-z0-9_-]{16,64}(?:-(?:32|180))?\.(svg|webp|png)$/
const PIXELS = 40e6
const LOGO_MIN_HEIGHT = 32
const MAX_SIDE = 4096
const MARK_MIN = 64
const SQUARE_TOLERANCE = 0.05
const PNG_HEIGHT = 96
const ICONS = [32, 180] as const
const SERVE_TYPE: Record<string, string> = { svg: 'image/svg+xml', webp: 'image/webp', png: 'image/png' }

/** The rule each slot checks, in words (the Studio's drop zones and the errors say the same). */
export const BRAND_RULES: Record<BrandSlot, string> = {
  logo: 'SVG, PNG, JPEG or WebP, at most 1 MB; at least 32 px high and at most 4096 px on each side',
  logoDark: 'SVG, PNG, JPEG or WebP, at most 1 MB; at least 32 px high and at most 4096 px on each side (shown on dark backgrounds)',
  mark: 'SVG, PNG, JPEG or WebP, at most 1 MB; square (within 5%) and at least 64 px',
}

const stem = (file: string) => file.replace(/\.[a-z]+$/, '')
const url = (app: App, file: string) => `${app.config.publicUrl}/v1/brand/${file}`

/** The stored brand of settings, with every value checked (anything else is left out). */
export function storedBrand(v: unknown): StoredBrand {
  if (!isObj(v)) return {}
  const out: StoredBrand = {}
  if (typeof v.name === 'string' && v.name.trim()) out.name = v.name.trim()
  for (const s of BRAND_SLOTS) if (typeof v[s] === 'string' && STORED_FILE.test(v[s] as string)) out[s] = v[s] as string
  return out
}
const empty = (b: StoredBrand) => !b.name && !b.logo && !b.logoDark && !b.mark

/**
 * settings.brand as PATCH sends it (the project's settings and the organization's): only `name` changes there (null or
 * "" clears it); the images change on their own routes, so a patch may repeat the stored file names, never change them.
 */
export function checkBrandPatch(current: unknown, next: unknown, hint: string): StoredBrand | null {
  if (next === null) next = {}
  if (!isObj(next)) throw new SepareError(400, 'bad_request', 'settings.brand must be an object: { "name": "…" }', { hint })
  const cur = storedBrand(current)
  const extra = Object.keys(next).filter((k) => k !== 'name' && !isBrandSlot(k))
  if (extra.length) throw new SepareError(400, 'bad_request', `Unknown brand keys: ${extra.join(', ')}`, { details: { allowed: ['name', ...BRAND_SLOTS] }, hint })
  for (const s of BRAND_SLOTS) {
    if (!(s in next) || (next[s] ?? null) === (cur[s] ?? null)) continue
    throw new SepareError(400, 'bad_request', `settings.brand.${s} cannot be changed here: brand images are files`, { details: { slot: s }, hint })
  }
  const out: StoredBrand = { ...cur }
  if ('name' in next) {
    const n = next.name
    if (n === null || n === '') delete out.name
    else if (typeof n !== 'string') throw new SepareError(400, 'bad_request', 'settings.brand.name must be a string', { hint })
    else if (n.trim().length > BRAND_NAME_MAX) throw new SepareError(400, 'bad_request', `settings.brand.name is longer than ${BRAND_NAME_MAX} characters`, { details: { max: BRAND_NAME_MAX }, hint: 'A short display name, e.g. "Acme"; the project or organization name stays as it is' })
    else if (n.trim()) out.name = n.trim()
    else delete out.name
  }
  return empty(out) ? null : out
}

/** An imported project's brand (an archive, a snapshot): the name comes with it, the images stay this project's. */
export function keepBrandFiles(current: unknown, incoming: unknown): StoredBrand | null {
  const cur = storedBrand(current), inc = storedBrand(incoming)
  const out: StoredBrand = { ...(inc.name ? { name: inc.name } : {}) }
  for (const s of BRAND_SLOTS) if (cur[s]) out[s] = cur[s]
  return empty(out) ? null : out
}

function image(app: App, file: string | undefined, slot: BrandSlot): BrandImage | null {
  if (!file) return null
  const base = stem(file)
  return { url: url(app, file), png: url(app, `${base}.png`), ...(slot === 'mark' ? { icon32: url(app, `${base}-32.png`), icon180: url(app, `${base}-180.png`) } : {}) }
}

/** The brand after the fallback: each part from the project, else from the organization. The two logos go together. */
export function effectiveBrand(app: App, own: StoredBrand, parent: StoredBrand | null, ownScope: 'project' | 'organization'): EffectiveBrand {
  const p = parent ?? {}
  const parentScope: BrandSource = parent ? 'organization' : null
  const ownLogo = !!(own.logo || own.logoDark)
  const logos = ownLogo ? own : p
  return {
    name: own.name ?? p.name ?? null,
    logo: image(app, logos.logo, 'logo'),
    logoDark: image(app, logos.logoDark, 'logoDark'),
    mark: image(app, own.mark ?? p.mark, 'mark'),
    from: {
      name: own.name ? ownScope : p.name ? parentScope : null,
      logo: ownLogo ? ownScope : (p.logo || p.logoDark) ? parentScope : null,
      mark: own.mark ? ownScope : p.mark ? parentScope : null,
    },
  }
}

function view(app: App, own: StoredBrand, parent: StoredBrand | null, scope: 'project' | 'organization'): BrandView {
  return { name: own.name ?? null, logo: image(app, own.logo, 'logo'), logoDark: image(app, own.logoDark, 'logoDark'), mark: image(app, own.mark, 'mark'), effective: effectiveBrand(app, own, parent, scope) }
}

const orgBrandOf = (app: App, organizationId: string | null | undefined) => {
  const o = organizationId ? app.identity.orgs.get(organizationId) : undefined
  return o ? storedBrand(o.settings.brand) : null
}

/** The organization view's `brand`. */
export const organizationBrand = (app: App, org: Organization): BrandView => view(app, storedBrand(org.settings.brand), null, 'organization')
/** The project view's `brand` (the organization's parts fill what the project leaves out). */
export const projectBrand = (app: App, project: Project): BrandView => view(app, storedBrand(project.settings.brand), orgBrandOf(app, project.organizationId), 'project')

/** For lists (the switchers, the project rows): the effective brand without its sources, or null when there is none. */
export function brandSummary(app: App, target: BrandTarget): Omit<EffectiveBrand, 'from'> | null {
  const e = target.scope === 'project'
    ? effectiveBrand(app, storedBrand(target.project.settings?.brand), orgBrandOf(app, target.project.organizationId), 'project')
    : effectiveBrand(app, storedBrand(target.organization.settings?.brand), null, 'organization')
  if (!e.name && !e.logo && !e.logoDark && !e.mark) return null
  const { from: _f, ...rest } = e
  return rest
}

/**
 * The name and logo of emails sent for a project (src/email/service.ts brand()): the project's brand, then the
 * organization's (the PNG copy: mail clients block SVG and WebP).
 */
export function emailBrandFallback(app: App, projectId: string): { name: string | null; logoUrl: string | null } {
  const project = app.admin.project(projectId)
  if (!project) return { name: null, logoUrl: null }
  const e = effectiveBrand(app, storedBrand(project.settings.brand), orgBrandOf(app, project.organizationId), 'project')
  return { name: e.name, logoUrl: e.logo?.png ?? e.mark?.png ?? null }
}

/**
 * TES-959: the project's own brand for its plugins (ctx.brand), without the organization's: a plugin draws it in public
 * places (share cards), and an organization's logo belongs on a website only when the project says so.
 */
export function pluginBrand(app: App, project: Project): PluginBrand {
  const own = storedBrand(project.settings.brand)
  return {
    name: own.name ?? null, logo: image(app, own.logo, 'logo'), logoDark: image(app, own.logoDark, 'logoDark'), mark: image(app, own.mark, 'mark'),
    async read(slot) {
      const file = isBrandSlot(slot) ? own[slot] : undefined
      const f = file ? await brandFile(app, `${stem(file)}.png`) : null
      return f ? new Uint8Array(readFileSync(f.path)) : null
    },
  }
}

// ---------------------------------------------------------------------------------------------------------- images

/** 400 invalid_brand_image: which rule the image breaks, with a hint. */
const invalid = (slot: BrandSlot, rule: string, message: string, details: Record<string, unknown> = {}) =>
  new SepareError(400, 'invalid_brand_image', message, { details: { slot, rule, ...details }, hint: `The ${slot === 'logoDark' ? 'dark logo' : slot}: ${BRAND_RULES[slot]}` })

interface Prepared { ext: 'svg' | 'webp'; main: Uint8Array; png: Uint8Array; icons: Record<number, Uint8Array> | null; format: string; width: number; height: number }

/** Check an upload against the slot's rules and make the files to store (nothing is written). */
export async function prepareBrandImage(bytes: Uint8Array, slot: BrandSlot): Promise<Prepared> {
  if (!bytes.byteLength) throw new SepareError(400, 'bad_request', 'The request body is empty', { hint: 'Send the image bytes as the body (Content-Type: image/svg+xml, image/png, image/jpeg or image/webp)' })
  if (bytes.byteLength > MAX_BRAND_BYTES) throw new SepareError(413, 'payload_too_large', 'A brand image is at most 1 MB', { details: { maxBytes: MAX_BRAND_BYTES, slot }, hint: 'Export a smaller file: an SVG, or a PNG or WebP at the size it is shown' })
  const type = sniff(bytes)
  const unsupported = () => new SepareError(415, 'unsupported_media_type', 'A brand image is an SVG, PNG, JPEG or WebP file', { details: { slot, type }, hint: BRAND_RULES[slot] })
  let width: number, height: number, main: Uint8Array, render: (h: number, w?: number) => Sharp, format: string
  if (type === 'image/svg+xml') {
    const clean = sanitizeSvg(bytes) // 415 invalid_svg for a malformed file
    const dims = svgMetadata(clean.bytes)
    if (!dims.width || !dims.height) throw invalid(slot, 'dimensions', 'The SVG has no size: give its <svg> element a viewBox (or width and height)')
    width = dims.width; height = dims.height; main = clean.bytes; format = 'svg'
    // Rendered at the density that gives the target size, so a small viewBox stays sharp.
    render = (h, w) => sharp(Buffer.from(clean.bytes), { density: Math.min(100_000, Math.max(1, (72 * (w ? Math.max(w / width, h / height) : h / height)))), limitInputPixels: PIXELS })
  } else if (type === 'image/png' || type === 'image/jpeg' || type === 'image/webp') {
    let meta: Metadata
    try { meta = await sharp(bytes, { limitInputPixels: PIXELS }).metadata() } catch { throw unsupported() }
    if (!meta.width || !meta.height) throw unsupported()
    const turned = (meta.orientation ?? 1) >= 5
    width = turned ? meta.height : meta.width; height = turned ? meta.width : meta.height; format = String(meta.format)
    if (width > MAX_SIDE || height > MAX_SIDE) throw invalid(slot, 'max_size', `The image is ${width}×${height} px: at most ${MAX_SIDE} px on each side`, { width, height, max: MAX_SIDE })
    try { main = new Uint8Array(await sharp(bytes, { limitInputPixels: PIXELS }).rotate().webp({ quality: 90, alphaQuality: 100 }).toBuffer()) } catch { throw unsupported() }
    render = () => sharp(bytes, { limitInputPixels: PIXELS }).rotate()
  } else throw unsupported()
  const raster = format !== 'svg'
  if (slot === 'mark') {
    if (Math.abs(width - height) / Math.max(width, height) > SQUARE_TOLERANCE) throw invalid(slot, 'square', `The mark is ${width}×${height}: it must be square (within 5%)`, { width, height })
    if (raster && Math.min(width, height) < MARK_MIN) throw invalid(slot, 'min_size', `The mark is ${width}×${height} px: at least ${MARK_MIN} px`, { width, height, min: MARK_MIN })
  } else if (raster && height < LOGO_MIN_HEIGHT) throw invalid(slot, 'min_height', `The logo is ${height} px high: at least ${LOGO_MIN_HEIGHT} px`, { width, height, min: LOGO_MIN_HEIGHT })
  try {
    const png = new Uint8Array(await render(PNG_HEIGHT).resize({ height: PNG_HEIGHT, withoutEnlargement: raster }).png({ compressionLevel: 9 }).toBuffer())
    let icons: Record<number, Uint8Array> | null = null
    if (slot === 'mark') {
      icons = {}
      for (const n of ICONS) icons[n] = new Uint8Array(await render(n, n).resize(n, n, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png({ compressionLevel: 9 }).toBuffer())
    }
    return { ext: raster ? 'webp' : 'svg', main, png, icons, format, width, height }
  } catch {
    throw invalid(slot, 'unreadable', 'The image could not be rendered: export it again, or upload a PNG')
  }
}

// ---------------------------------------------------------------------------------------------------------- changes

const storedOf = (target: BrandTarget) => storedBrand(target.scope === 'project' ? target.project.settings.brand : target.organization.settings.brand)
const filesOf = (file: string) => { const s = stem(file); return [file, `${s}.png`, ...ICONS.map((n) => `${s}-${n}.png`)] }

/** Is a stored file named by any project (in the trash too: a restore needs its brand) or organization (a copied project may share its organization's files)? */
function inUse(app: App, file: string): boolean {
  const named = (v: unknown) => BRAND_SLOTS.some((s) => storedBrand(v)[s] === file)
  return app.admin.storedProjects().some((p) => named(p.settings.brand)) || app.identity.orgs.list().some((o) => named(o.settings.brand))
}
function dropFile(app: App, file: string | undefined) {
  if (!file || inUse(app, file)) return
  for (const f of filesOf(file)) { try { app.privateBlobs.delete(`${PREFIX}${f}`) } catch { /* a leftover file is harmless: nothing links to it */ } }
}

function save(app: App, target: BrandTarget, next: StoredBrand) {
  const value = empty(next) ? null : next
  if (target.scope === 'project') app.admin.updateProject(target.project.id, { settings: { brand: value } })
  else {
    const settings = { ...target.organization.settings }
    if (value) settings.brand = value; else delete settings.brand
    app.identity.orgs.update(target.organization.id, { settings })
  }
}

/** Set or clear the display name (the seed; people and agents go through the settings PATCH, which checks the same). */
export function setBrandName(app: App, target: BrandTarget, name: string | null) {
  save(app, target, checkBrandPatch(storedOf(target), { name }, 'A short display name') ?? {})
}

const reread = (app: App, target: BrandTarget): BrandTarget => (target.scope === 'project'
  ? { scope: 'project', project: app.project(target.project.id) }
  : { scope: 'organization', organization: app.identity.orgs.get(target.organization.id)! })
const viewOf = (app: App, t: BrandTarget) => (t.scope === 'project' ? projectBrand(app, t.project) : organizationBrand(app, t.organization))

function record(app: App, target: BrandTarget, actor: Principal | Access, details: Record<string, unknown>) {
  if (target.scope === 'project') app.activity.record({ action: 'project.brand_updated', projectId: target.project.id, actor, target: { type: 'project', id: target.project.id, label: target.project.name }, details })
  else app.activity.record({ action: 'organization.brand_updated', organizationId: target.organization.id, actor, target: { type: 'organization', id: target.organization.id, label: target.organization.name }, details })
}

/**
 * Store an image in a slot (PUT …/brand/:slot). The files are written, settings.brand points at them and the slot's
 * previous files are removed. `dryRun` checks the image and returns what it would store, writing nothing.
 */
export async function setBrandImage(app: App, target: BrandTarget, slot: BrandSlot, bytes: Uint8Array, o: { actor: Principal | Access; dryRun?: boolean; source?: string }) {
  const prepared = await prepareBrandImage(bytes, slot)
  const image = { slot, format: prepared.format, width: prepared.width, height: prepared.height, stored: prepared.ext === 'svg' ? 'svg' : 'webp', bytes: prepared.main.byteLength }
  if (o.dryRun) return { dryRun: true, changed: false, image, brand: viewOf(app, target) }
  const base = randomSecret(18)
  const file = `${base}.${prepared.ext}`
  app.privateBlobs.put(`${PREFIX}${file}`, prepared.main)
  app.privateBlobs.put(`${PREFIX}${base}.png`, prepared.png)
  if (prepared.icons) for (const n of ICONS) app.privateBlobs.put(`${PREFIX}${base}-${n}.png`, prepared.icons[n])
  const prev = storedOf(target)
  save(app, target, { ...prev, [slot]: file })
  dropFile(app, prev[slot])
  record(app, target, o.actor, { slot, removed: false, format: prepared.format, ...(o.source ? { source: o.source } : {}) })
  return { dryRun: false, changed: true, image, brand: viewOf(app, reread(app, target)) }
}

/** Clear a slot (DELETE …/brand/:slot). `changed` is false when it was empty. */
export function removeBrandImage(app: App, target: BrandTarget, slot: BrandSlot, o: { actor: Principal | Access; dryRun?: boolean }) {
  const prev = storedOf(target)
  if (!prev[slot] || o.dryRun) return { dryRun: !!o.dryRun, changed: false, ...(o.dryRun && prev[slot] ? { wouldRemove: slot } : {}), brand: viewOf(app, target) }
  const { [slot]: gone, ...rest } = prev
  save(app, target, rest)
  dropFile(app, gone)
  record(app, target, o.actor, { slot, removed: true })
  return { dryRun: false, changed: true, brand: viewOf(app, reread(app, target)) }
}

/** The local file and type of a served brand file, or null (the random file name is the capability). */
export async function brandFile(app: App, file: string): Promise<{ path: string; type: string } | null> {
  const m = SERVED_FILE.exec(file)
  if (!m) return null
  const path = await blobLocalPath(app.privateBlobs, `${PREFIX}${file}`)
  return path ? { path, type: SERVE_TYPE[m[1]] } : null
}

/** A deleted project or organization leaves no brand files behind (unless another one still names them). */
export function installBranding(app: App) {
  app.admin.deletion.project.add('branding', (id) => {
    const b = storedBrand(app.admin.storedProject(id)?.settings.brand)
    return () => { for (const s of BRAND_SLOTS) dropFile(app, b[s]) }
  })
  const orgs = app.identity.orgs
  orgs.deletion.add('branding', (id) => {
    const b = storedBrand(orgs.get(id)?.settings.brand)
    return () => { for (const s of BRAND_SLOTS) dropFile(app, b[s]) }
  })
}
