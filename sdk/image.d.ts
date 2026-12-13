/** Sanity's fit modes (`fit=`). clip, crop, fill and scale may enlarge; max, fillmax and min never do. Without `fit()` the server fits like clip, as Sanity does (a width above the image's enlarges it); `fit('max')` never enlarges. */
export type ImageFit = 'clip' | 'crop' | 'fill' | 'fillmax' | 'max' | 'min' | 'scale'
/** `fm=`: Sanity's jpg, pjpg (progressive JPEG), png and webp, plus avif. */
export type ImageFormat = 'jpg' | 'pjpg' | 'png' | 'webp' | 'avif'
/** `or=`: rotation in degrees, clockwise. */
export type ImageOrientation = 0 | 90 | 180 | 270
/** How `fit('crop')` cuts the overflow (Sanity's `crop=`); edges combine as `'top,left'`. */
export type ImageCropMode = 'top' | 'bottom' | 'left' | 'right' | 'center' | 'focalpoint' | 'entropy' | (string & {})

export interface ImageCrop { top: number; bottom: number; left: number; right: number }
export interface ImageHotspot { x: number; y: number; width: number; height: number }

/**
 * An image field (`{ asset: { _ref }, crop?, hotspot? }`), an asset document (`{ _id, url, crop?, hotspot? }`), a reference,
 * or an id/URL string. A field without its own crop and hotspot uses the asset's defaults when the asset is dereferenced.
 */
export type ImageSource =
  | string
  | { _ref: string }
  | { _id: string; url?: string; crop?: Partial<ImageCrop> | null; hotspot?: Partial<ImageHotspot> | null; [key: string]: unknown }
  | {
      asset: { _ref?: string; _id?: string; url?: string; [key: string]: unknown }
      crop?: Partial<ImageCrop>
      hotspot?: Partial<ImageHotspot>
      [key: string]: unknown
    }
  // Interfaces have no implicit index signature: this member accepts generated types such as `SepareImage` (typegen).
  | { asset: { _ref: string } | { _id: string; url?: string }; crop?: Partial<ImageCrop>; hotspot?: Partial<ImageHotspot> }

export interface ImageBuilderConfig {
  apiHost?: string
  /** TES-417: `apiHost` is the base domain of project hosts: images come from `https://<projectId>.<apiHost's host>`. */
  useProjectHostname?: boolean
  projectId?: string
  dataset?: string
  /**
   * The media host, like @sanity/image-url's `baseUrl` (`https://cdn.sanity.io`): e.g. `https://cdn.example.com`, the
   * server's SEPARE_MEDIA_URL. The builder adds `/images/<projectId>/<dataset>/<sha1>-<w>x<h>.<ext>`.
   */
  baseUrl?: string
  /** The client's media host (`createClient({ mediaUrl })`); used like `baseUrl` when that is not set. */
  mediaUrl?: string
}

export interface ImageUrlBuilder {
  width(width: number): ImageUrlBuilder
  height(height: number): ImageUrlBuilder
  size(width: number, height: number): ImageUrlBuilder
  fit(fit: ImageFit): ImageUrlBuilder
  format(format: ImageFormat): ImageUrlBuilder
  quality(quality: number): ImageUrlBuilder
  dpr(dpr: number): ImageUrlBuilder
  /** `blur=`: 1–2000 (values above 100 look like 100). */
  blur(blur: number): ImageUrlBuilder
  auto(mode: 'format'): ImageUrlBuilder
  /** `min-w=`: with `fit('crop')`, the output may be narrower (down to this) to keep more of the image. */
  minWidth(width: number): ImageUrlBuilder
  /** `max-w=`: with `fit('crop')`, the output may be wider (up to this) to keep more of the image. */
  maxWidth(width: number): ImageUrlBuilder
  /** `min-h=`: with `fit('crop')`, the output may be shorter (down to this). */
  minHeight(height: number): ImageUrlBuilder
  /** `max-h=`: with `fit('crop')`, the output may be taller (up to this). */
  maxHeight(height: number): ImageUrlBuilder
  /** `bg=`: hex RGB, ARGB, RRGGBB or AARRGGBB (alpha first) for fill, fillmax and pad; an opaque colour also fills transparent pixels. */
  bg(bg: string): ImageUrlBuilder
  /** `flip=h` (combines with flipVertical() to `flip=hv`). */
  flipHorizontal(): ImageUrlBuilder
  /** `flip=v`. */
  flipVertical(): ImageUrlBuilder
  /** `sharp=`: 1–100. */
  sharpen(amount: number): ImageUrlBuilder
  /** `sat=`: -100 (greyscale) to 100. */
  saturation(amount: number): ImageUrlBuilder
  /** `invert=true`. */
  invert(invert: boolean): ImageUrlBuilder
  /** `pad=`: pixels of padding on every side (0–10000), coloured with `bg`. With a width or height the total size stays. */
  pad(pad: number): ImageUrlBuilder
  /** `or=`: rotate by 0, 90, 180 or 270 degrees (clockwise). */
  orientation(orientation: ImageOrientation): ImageUrlBuilder
  /** `crop=`: how `fit('crop')` cuts the overflow. Replaces the hotspot rectangle; `'focalpoint'` without `focalPoint()` centres on the hotspot. */
  crop(mode: ImageCropMode): ImageUrlBuilder
  /** `fp-x`/`fp-y`: the focal point (0–1) that `crop('focalpoint')` centres on. Replaces the hotspot rectangle. */
  focalPoint(x: number, y: number): ImageUrlBuilder
  /**
   * `preset=`: a named preset of the project (settings.media.presets, e.g. `'card'`). The preset is the whole transform:
   * the image's crop and hotspot are not added. Other methods still add their parameter (a "presets only" project
   * accepts only `width()` from public requests, rounded up to an allowed width).
   */
  preset(name: string): ImageUrlBuilder
  rect(left: number, top: number, width: number, height: number): ImageUrlBuilder
  ignoreImageParams(): ImageUrlBuilder
  /**
   * A `srcset` value of ladder widths (`IMAGE_WIDTHS`) from 256 px (or `widths`), none wider than the image:
   * `"<url> 256w, <url> 384w, …"`. A height set with `height()` or `size()` is scaled with each width. Use it with `sizes`.
   */
  srcset(options?: { widths?: readonly number[] }): string
  /** The URL. A signed source URL (an asset of a private dataset) keeps its `exp` and `sig` at the end. */
  url(): string
  toString(): string
}

export interface PixelRect { left: number; top: number; width: number; height: number }

export declare function createImageUrlBuilder(
  clientOrConfig: ImageBuilderConfig | { config(): ImageBuilderConfig },
): { image(source: ImageSource): ImageUrlBuilder }

/** Exposed for testing: the source rectangle @sanity/image-url would request. */
export declare function computeRect(
  parsed: { asset: { width: number; height: number }; crop: ImageCrop; hotspot: ImageHotspot },
  width?: number,
  height?: number,
): PixelRect

/** The image's crop area and its hotspot centre as a focal point inside it (null when centred); what `crop('focalpoint')` sends without `focalPoint()`. */
export declare function hotspotFocal(
  parsed: { asset: { width: number; height: number }; crop: ImageCrop; hotspot: ImageHotspot },
): { rect: PixelRect; focal: { x: number; y: number } | null }

/**
 * The width ladder: next/image's default `imageSizes` and `deviceSizes` (16 … 3840). The responsive helpers ask for
 * these widths only, and the server makes them ahead of the first visitor. Use them in custom loaders and `deviceSizes`.
 */
export declare const IMAGE_WIDTHS: readonly number[]
/** The smallest ladder width at least `width` wide (a width above the ladder stays), never wider than `max` when given. */
export declare function ladderWidth(width: number, max?: number): number
/**
 * next/image loader: sets w (h scaled), q, and auto=format and fit=max unless the URL chose a format or fit; a preset
 * URL only gets w. `w` is a ladder width, never wider than the image.
 */
export declare function separeImageLoader(props: { src: string; width: number; quality?: number }): string
export declare function hotspotToObjectPosition(image: { hotspot?: Partial<ImageHotspot> | null; crop?: Partial<ImageCrop> | null; asset?: object | null } | null | undefined): string
export declare function getImageDimensions(source: ImageSource): { width: number; height: number; aspectRatio: number } | null

/** TES-573: a point of an image field with `options.points`, as stored (x and y: fractions 0–1 of the original image). */
export interface ImagePoint {
  _type?: 'imagePoint'
  _key: string
  x: number
  y: number
  /** A document reference, or the document itself when the query dereferenced it (`ref->{title, url}`). */
  ref?: { _type?: 'reference'; _ref?: string; href?: string; url?: string; [k: string]: unknown } | null
  href?: string | null
  label?: string | Record<string, string> | null
}
/** A point placed on the shown picture by `imagePoints`. */
export type PlacedImagePoint<P extends ImagePoint = ImagePoint> = Omit<P, 'label' | 'href'> & {
  /** Fraction of the shown picture's width from its left edge (outside 0–1 when cut away). */
  left: number
  /** Fraction of the shown picture's height from its top edge (outside 0–1 when cut away). */
  top: number
  /** `{ left: "42%", top: "31%" }` for an absolutely placed marker. */
  style: { left: string; top: string }
  /** False when the crop or the hotspot window cuts the point away. */
  visible: boolean
  /** The label in `lang` ('' when none). */
  label: string
  /** The point's URL: its own `href`, the one the query projected on it or its `ref`, else `resolveHref(point)`; null when none. */
  href: string | null
}
/**
 * The points of an image field placed on the picture the image builder requests: the crop area, or with `width` and
 * `height` the window centred on the hotspot (the rectangle of `image(source).width(w).height(h)`).
 */
export declare function imagePoints<P extends ImagePoint = ImagePoint>(
  image: { asset?: object | null; crop?: Partial<ImageCrop> | null; hotspot?: Partial<ImageHotspot> | null; points?: P[] | null } | null | undefined,
  options?: { width?: number; height?: number; lang?: string; resolveHref?: (point: P) => string | null | undefined },
): PlacedImagePoint<P>[]
