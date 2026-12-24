// An image of the media library as networks get it. They show 1200 × 630 and cut anything else themselves, around the
// middle; so the address names that size, cut by the crop and the focal point the editor set, and as a JPEG (some
// networks read no WebP or AVIF, and refuse files of several megabytes).
import { computeRect } from '../../../sdk/image.js'
import { frameOf } from '../cards/pictures.js'
import { SHARE_IMAGE } from '../studio/lib/site.js'

const WHOLE = { crop: { left: 0, top: 0, right: 0, bottom: 0 }, hotspot: { x: 0.5, y: 0.5, width: 1, height: 1 } }

/**
 * `(value, image, asset) => image` for resolvePage(). The image stays as it is where the server cannot cut it: an SVG, a
 * file without a size, a signed address, and a project that serves the public named presets only.
 */
export function sharePictures(ctx) {
  if (ctx.project.settings?.media?.transforms?.mode === 'presets') return (_value, image) => image
  return (value, image, asset) => {
    const { width, height } = image
    if (!width || !height || image.url.includes('?') || !/\/images\//.test(image.url) || /\.svg$/i.test(image.url)) return image
    const frame = frameOf(value, asset)
    const same = width === SHARE_IMAGE.width && height === SHARE_IMAGE.height
    if (!frame && same && /\.(jpe?g|png)$/i.test(image.url)) return image
    const rect = computeRect({ asset: { width, height }, ...(frame ?? WHOLE) }, SHARE_IMAGE.width, SHARE_IMAGE.height)
    // A smaller photo keeps its pixels: only the shape changes.
    const w = Math.min(SHARE_IMAGE.width, rect.width), h = Math.max(1, Math.round((w * SHARE_IMAGE.height) / SHARE_IMAGE.width))
    return { ...image, url: `${image.url}?rect=${rect.left},${rect.top},${rect.width},${rect.height}&w=${w}&h=${h}&fit=crop&fm=jpg&q=85`, width: w, height: h, type: 'image/jpeg' }
  }
}
