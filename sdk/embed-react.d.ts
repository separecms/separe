// TES-388 (0.40): <SocialEmbed/> (separe/embed/react).
import type { ReactElement } from 'react'
import type { EmbedLabels, EmbedValue } from './embed.js'

export interface SocialEmbedProps {
  value: EmbedValue | null | undefined
  /** true (default): a button loads the original embed; false: load it at once. */
  consent?: boolean
  /** Keep the visitor's consent per provider (localStorage); later cards of that provider load at once. */
  remember?: boolean
  /** Show the thumbnail: true loads it from the provider; a function maps it to your own URL. Default false. */
  thumbnail?: boolean | ((url: string) => string)
  locale?: string
  labels?: Partial<EmbedLabels>
  className?: string
  /** Called after the original embed was inserted. */
  onLoad?: () => void
}
export declare function SocialEmbed(props: SocialEmbedProps): ReactElement | null
