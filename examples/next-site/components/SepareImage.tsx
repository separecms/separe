'use client'
import Image, { type ImageProps } from 'next/image'
import { separeImageLoader } from 'separe/image'

/**
 * next/image for Separe images: the Separe loader (Separe resizes and crops, Next only picks the width). Static
 * imports keep Next's own handling.
 */
export function SepareImage(props: Omit<ImageProps, 'loader'>) {
  if (typeof props.src !== 'string') return <Image {...props} />
  return <Image {...props} loader={separeImageLoader} />
}
