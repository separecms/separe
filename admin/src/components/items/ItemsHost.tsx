// TT: mounts the Export / Import dialogs once a screen opens one (lazy chunk, like the ⌘K palette).
import { lazy, Suspense, useState } from 'react'
import { itemsStore } from './store'

const ItemsDialogs = lazy(() => import('./ItemsDialogs'))

export function ItemsHost() {
  const open = itemsStore.use()
  const [used, setUsed] = useState(false)
  if (open && !used) setUsed(true)
  return used ? <Suspense fallback={null}><ItemsDialogs /></Suspense> : null
}
