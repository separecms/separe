import type { VisualEditingOptions } from '../visual-editing.js'
export interface VisualEditingProps {
  /** The CMS URL, e.g. https://cms.example.com (default: the studioUrl the client's stega config put into the text). */
  studioUrl?: string
  /** After an edit, the Studio asks for a refresh: default `router.refresh()`; `false` when <SepareLive/> already refreshes. */
  refresh?: VisualEditingOptions['refresh']
  overlays?: boolean
  zIndex?: number
}
/** Client component (renders nothing). Render it in draft mode only. */
export declare function VisualEditing(props: VisualEditingProps): null
