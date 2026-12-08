'use client'
// TES-008: <SepareLive/>, the client half of live content for the Next App Router. Renders nothing; it listens to
// the CMS's live endpoint and, on changes, revalidates the matching cache tags (server action) and refreshes the
// route. Use `defineLive()` from `separe/next/live` to render it with the right props for draft mode.
import { useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '../index.js'
import { startLive } from './live-core.js'
import { NEXT_CLIENT_NAME } from '../internal/version.js'

export function SepareLive({ apiHost, useProjectHostname, projectId, dataset, apiVersion, includeDrafts = false, token, tagPrefix, requestTagPrefix, revalidate, refresh = true, debounceMs, onChange, onError }) {
  const router = useRouter()
  const latest = useRef(null)
  latest.current = { router, revalidate, refresh, onChange, onError }
  useEffect(() => {
    if (!apiHost || !projectId || !dataset) return undefined
    const client = createClient({ apiHost, useProjectHostname, projectId, dataset, apiVersion, token, useCdn: false, requestTagPrefix, clientName: NEXT_CLIENT_NAME })
    return startLive({
      client, includeDrafts, tagPrefix, debounceMs,
      // Draft mode reads are not cached, so only the refresh is needed there.
      revalidate: includeDrafts ? undefined : (tags, proof) => latest.current.revalidate?.(tags, proof), // TES-283: proof = the signed events
      refresh: () => { if (latest.current.refresh !== false) latest.current.router.refresh() },
      onChange: (e) => latest.current.onChange?.(e),
      onError: (e) => { if (latest.current.onError) latest.current.onError(e); else console.warn('[separe] live:', e?.message ?? e) },
    })
  }, [apiHost, useProjectHostname, projectId, dataset, apiVersion, includeDrafts, token, tagPrefix, requestTagPrefix, debounceMs])
  return null
}
