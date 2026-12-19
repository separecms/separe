// The dashboard editor's chrome inside a widget's own card: while an admin arranges a dashboard, each placed widget
// draws live, and its card (./WidgetCard.tsx) takes the tile's drag handle and controls into its title row, so a tile
// is one card with one title. A widget that does not draw a WidgetCard (the organization's project list) or draws
// nothing yet leaves the chrome to the tile (./editor/WidgetTile.tsx), which then draws a slim header of its own.
import { createContext, useContext, useLayoutEffect, type ReactNode } from 'react'

export interface WidgetEdit {
  /** The drag handle, before the title. */
  handle: ReactNode
  /** Width, settings and the tile's menu, in place of the card's link. */
  controls: ReactNode
  /** The placed widget's name, for a card without a title of its own (a note). */
  title: string
  /** The card draws the chrome: the tile leaves out its own header. Returns the release. */
  claim: () => () => void
}

export const WidgetEditContext = createContext<WidgetEdit | null>(null)

/** The chrome to draw, when the card is a tile of the dashboard editor; the card claims it while it is mounted. */
export function useWidgetEdit(): WidgetEdit | null {
  const edit = useContext(WidgetEditContext)
  const claim = edit?.claim
  useLayoutEffect(() => claim?.(), [claim])
  return edit
}
