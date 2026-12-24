// Asset URL helpers of the Studio (re-exported by ./schema.ts). Import-free: test/studio-image-urls.test.ts runs them.
/**
 * H (0.15): an asset URL as the Studio loads it. Asset `url`s may point at a separate media host (SEPARE_MEDIA_URL, a
 * CDN); the CMS origin serves the same paths, so the Studio fetches, frames and plays them from its own origin
 * (the Studio's CSP allows only 'self' for fetch and frames). Copy-and-paste URLs keep the media host.
 */
export function studioAssetUrl(url: string): string {
  if (!url || url.startsWith('/')) return url
  try {
    const u = new URL(url)
    return /^\/(images|files|thumbs)\//.test(u.pathname) ? `${u.pathname}${u.search}${u.hash}` : url
  } catch { return url }
}
/**
 * TES-022: add transform parameters to an asset URL. Asset URLs of private datasets arrive signed (`?exp=…&sig=…`);
 * the signature covers the asset, not the parameters, so they are appended with `&` and the signature stays.
 */
export const withQuery = (url: string, params: string) => (!url || !params ? url : `${url}${url.includes('?') ? '&' : '?'}${params}`)
/** A file's address as a download with its name; an external file and one that is a download already keep theirs. */
export const assetDownloadUrl = (a: { url: string; originalFilename?: string }) =>
  (a.url.startsWith('/media/') || /[?&]dl=/.test(a.url) ? a.url : withQuery(a.url, `dl=${encodeURIComponent(a.originalFilename ?? '1')}`))
/** The path of an asset URL without its query (for extension checks on signed URLs). */
export const urlPath = (url: string) => url.split(/[?#]/)[0]
/**
 * TES-543: an image URL with transform parameters for the Studio to load: on the CMS origin (studioAssetUrl), where the
 * signed-in session keeps free parameters. The media host is anonymous, so a "presets only" project refuses them there.
 * Every Studio preview that adds `w`, `h`, `fit`, `rect`… goes through this (test/studio-image-urls.test.ts). sized() in lib/forms.ts is the same function.
 */
export const imageVariant = (url: string, params: string) => (!url || urlPath(url).endsWith('.svg') ? url : withQuery(studioAssetUrl(url), params))
export const thumb = (url: string, size = 160) => imageVariant(url, `w=${size}&h=${size}&fit=crop&auto=format`)
