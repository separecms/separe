// TES-489: mounts the CSV import dialog once a screen opens it (lazy chunk, like Export / Import).
import { lazy, Suspense, useState } from 'react'
import { csvImportStore } from './store'

const CsvImportDialog = lazy(() => import('./CsvImportDialog'))

export function CsvHost() {
  const open = csvImportStore.use()
  const [used, setUsed] = useState(false)
  if (open && !used) setUsed(true)
  return used ? <Suspense fallback={null}><CsvImportDialog /></Suspense> : null
}
