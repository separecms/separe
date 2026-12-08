// WS-P (TES-223): previews the server cannot make without heavy dependencies are made here and uploaded as plain
// pixels: the first page of a PDF (pdf.js, loaded on demand) and a frame of a video. The server re-encodes them.
import { mediaApi, type LibraryAsset } from './api'
import { studioAssetUrl } from '@/lib/schema'

const MAX = 640

async function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', 0.85))
  if (blob) return blob
  return new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Canvas export failed'))), 'image/png'))
}

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null
/** pdf.js with its worker, loaded once and only when a PDF needs it. */
export function loadPdfjs() {
  pdfjsPromise ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]).then(([pdfjs, worker]) => {
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    return pdfjs
  })
  return pdfjsPromise
}

/** Render page 1 of a PDF. Scripts in the PDF are never run (pdf.js has no scripting unless a viewer enables it). */
export async function pdfThumbnail(url: string): Promise<{ blob: Blob; pages: number }> {
  const pdfjs = await loadPdfjs()
  const task = pdfjs.getDocument({ url, enableXfa: false, disableAutoFetch: true, stopAtErrors: false })
  const doc = await task.promise
  try {
    const page = await doc.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: Math.min(4, MAX / Math.max(base.width, base.height)) })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height)
    await page.render({ canvas, viewport }).promise
    return { blob: await canvasBlob(canvas), pages: doc.numPages }
  } finally { await task.destroy() }
}

/** A frame about 10 % into a video (at most 2 s), plus its duration and size. */
export function videoFrame(url: string, at?: number): Promise<{ blob: Blob; duration: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video')
    v.muted = true; v.preload = 'auto'; v.playsInline = true; v.crossOrigin = 'anonymous'
    const timer = setTimeout(() => { cleanup(); reject(new Error('Video did not load in time')) }, 20_000)
    const cleanup = () => { clearTimeout(timer); v.removeAttribute('src'); v.load() }
    v.onerror = () => { cleanup(); reject(new Error('This video format cannot be previewed in the browser')) }
    v.onloadedmetadata = () => { v.currentTime = at ?? Math.min(2, (v.duration || 0) * 0.1) }
    v.onseeked = async () => {
      try {
        const k = Math.min(1, MAX / Math.max(v.videoWidth, v.videoHeight))
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(v.videoWidth * k); canvas.height = Math.round(v.videoHeight * k)
        canvas.getContext('2d')!.drawImage(v, 0, 0, canvas.width, canvas.height)
        const blob = await canvasBlob(canvas)
        resolve({ blob, duration: v.duration, width: v.videoWidth, height: v.videoHeight })
      } catch (e) { reject(e) } finally { cleanup() }
    }
    v.src = url
  })
}

/** Capture the frame currently shown by a <video> element (the "use this frame as poster" action). */
export async function captureFrame(v: HTMLVideoElement): Promise<Blob> {
  const k = Math.min(1, MAX / Math.max(v.videoWidth, v.videoHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(v.videoWidth * k); canvas.height = Math.round(v.videoHeight * k)
  canvas.getContext('2d')!.drawImage(v, 0, 0, canvas.width, canvas.height)
  return canvasBlob(canvas)
}

export const needsThumbnail = (a: Pick<LibraryAsset, '_type' | 'mimeType' | 'metadata'>) =>
  a._type === 'separe.fileAsset' && !a.metadata?.thumbnail && (a.mimeType === 'application/pdf' || a.mimeType?.startsWith('video/'))

const attempted = new Set<string>()
/** Make and upload a missing PDF/video preview once per asset and page load. Failures are silent (an icon is shown). */
export async function ensureThumbnail(base: string, ds: string, a: LibraryAsset): Promise<LibraryAsset | null> {
  if (!needsThumbnail(a) || attempted.has(a._id) || !a.url) return null
  attempted.add(a._id)
  try {
    const m = mediaApi(base, ds)
    if (a.mimeType === 'application/pdf') {
      const { blob, pages } = await pdfThumbnail(studioAssetUrl(a.url))
      return (await m.thumbnail(a._id, blob, { pages })).asset
    }
    const f = await videoFrame(studioAssetUrl(a.url))
    return (await m.thumbnail(a._id, f.blob, { duration: Number.isFinite(f.duration) ? f.duration : undefined, width: f.width, height: f.height })).asset
  } catch { return null }
}
