// TES-452: an <img> of an asset reference. Public images load from their CDN path; images of private documents
// (`private-image-…`) through a short-lived signed URL requested for the signed-in reader. Until the URL is there
// (or when the reader may not see the file) the fallback shows instead.
import type { ImgHTMLAttributes, ReactNode } from 'react'
import { useRefUrl } from '@/lib/forms'

export function RefImage({ pid, ds, assetRef, params, fallback = null, ...img }: {
  pid: string; ds: string; assetRef: string | null | undefined
  /** Transform parameters, e.g. `w=240&h=240&fit=crop&auto=format`. */
  params?: string
  fallback?: ReactNode
} & Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'>) {
  const src = useRefUrl(pid, ds, assetRef, params)
  return src ? <img src={src} {...img} /> : <>{fallback}</>
}
