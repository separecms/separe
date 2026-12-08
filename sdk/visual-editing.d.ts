// TES-009: the visual-editing overlay and its postMessage protocol.
import type { SourcePayload } from './stega.js'

export declare const PROTOCOL_VERSION: 1
export declare const SITE_SOURCE: 'separe-visual-editing'
export declare const STUDIO_SOURCE: 'separe-studio'

/** site → Studio */
export type SiteMessage = { source: 'separe-visual-editing'; version: 1 } & (
  | { type: 'ready' | 'navigate'; url: string; path: string; title: string; documents?: { id: string; type: string }[] }
  | { type: 'documents'; documents: { id: string; type: string }[] }
  | { type: 'focus'; id: string; docType: string; path: string; projectId: string; dataset: string })
/** Studio → site */
export type StudioMessage = { source: 'separe-studio'; version: 1 } & (
  | { type: 'refresh'; reason?: string }
  | { type: 'navigate'; path: string }
  | { type: 'overlays'; enabled: boolean }
  | { type: 'ping' })

export declare function originOf(url: unknown): string | null
export declare function isTrustedMessage(event: { origin: string; source?: unknown; data: unknown }, options: { origins: string[]; source?: unknown; expectSource: string }): boolean
export declare function isSafePath(path: unknown): path is string
export declare function studioBase(studioUrl: string): string
export declare function studioEditUrl(studioUrl: string, payload: Pick<SourcePayload, 'projectId' | 'dataset' | 'id' | 'type' | 'path'>, pagePath?: string): string
export declare function fieldLabel(path: string): string
export declare function findAnnotations(root: Element | Document): { element: Element; payloads: SourcePayload[] }[]

export interface VisualEditingOptions {
  /** The CMS URL (default: the studioUrl in the stega payloads). Messages are only exchanged with its origin. */
  studioUrl?: string
  /** What a refresh from the Studio does: a function, 'reload' (default) or false. */
  refresh?: ((message: StudioMessage) => void) | 'reload' | false
  /** How "go to path" from the Studio navigates (default location.assign). */
  navigate?: (path: string) => void
  /** Start with outlines on (default true). */
  overlays?: boolean
  zIndex?: number
}
/** Turn the overlay on; returns a function that turns it off. */
export declare function enableVisualEditing(options?: VisualEditingOptions): () => void
