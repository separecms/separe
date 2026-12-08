import { useMemo } from 'react'
import { encodeQr, qrSvgPath } from '@/lib/qr'
import { cn } from '@/lib/utils'

/** Renders text as a QR code (SVG, always dark-on-white so phone cameras read it in dark mode too). */
export function QrCode({ value, size = 176, className, label = 'QR code' }: { value: string; size?: number; className?: string; label?: string }) {
  const svg = useMemo(() => qrSvgPath(encodeQr(value)), [value])
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${svg.viewBox} ${svg.viewBox}`} shapeRendering="crispEdges" className={cn('rounded-lg border bg-white', className)}>
      <rect width={svg.viewBox} height={svg.viewBox} fill="#fff" />
      <path d={svg.path} fill="#000" />
    </svg>
  )
}
