// TES-830: the brand of an organization or a project (src/branding/brand.ts on the server): a short display name, a
// logo for light backgrounds, an optional one for dark backgrounds and a square mark. A project without its own shows
// its organization's (`effective`); the Studio's own colours never change. Guide: docs/guides/branding.md.
import { api } from './api'

export type BrandSlot = 'logo' | 'logoDark' | 'mark'
export const BRAND_SLOTS: BrandSlot[] = ['logo', 'logoDark', 'mark']
/** An image: the stored file, its PNG copy (96 px high) and, for a mark, the favicon PNGs. */
export interface BrandImage { url: string; png: string; icon32?: string; icon180?: string }
/** The brand after the fallback (lists: the switchers, menus and project rows; null when there is none). */
export interface BrandSummary { name: string | null; logo: BrandImage | null; logoDark: BrandImage | null; mark: BrandImage | null }
type Source = 'project' | 'organization' | null
/** The organization and project views: their own parts and the effective brand with where each part came from. */
export interface BrandView extends BrandSummary { effective: BrandSummary & { from: { name: Source; logo: Source; mark: Source } } }
export interface BrandChange { dryRun: boolean; changed: boolean; brand: BrandView; image?: { slot: BrandSlot; format: string; width: number; height: number } }

/** What each slot accepts, in the words the server's errors use. */
export const BRAND_RULES: Record<BrandSlot, string> = {
  logo: 'SVG, PNG, JPEG or WebP up to 1 MB, at least 32 px high.',
  logoDark: 'The same rules; shown on dark backgrounds instead of the logo.',
  mark: 'Square (within 5%), at least 64 px. Used as the favicon too.',
}
export const BRAND_SLOT_LABEL: Record<BrandSlot, string> = { logo: 'Logo', logoDark: 'Logo for dark backgrounds', mark: 'Mark' }
export const BRAND_NAME_MAX = 24
export const BRAND_ACCEPT = 'image/svg+xml,image/png,image/jpeg,image/webp'

/** The brand routes of a scope: /v1/projects/<id> or /v1/organizations/<id>. */
export function brandApi(base: string) {
  return {
    set: (slot: BrandSlot, file: Blob) => api<BrandChange>(`${base}/brand/${slot}`, { method: 'PUT', body: file, headers: { 'content-type': file.type || 'application/octet-stream' } }),
    remove: (slot: BrandSlot) => api<BrandChange>(`${base}/brand/${slot}`, { method: 'DELETE' }),
  }
}
