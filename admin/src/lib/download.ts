// Saving a file the Studio built or fetched (an export, a template, recovery codes): one way to hand a Blob to the
// browser's download, and one way to read the file name a response suggests.

/** How long the object URL stays alive after the click: the browser needs it until the download has started. */
const REVOKE_AFTER_MS = 10_000

/** Save a Blob (or text of a given type) under `name`. */
export function saveBlob(data: Blob | string, name: string, type = 'text/plain') {
  const url = URL.createObjectURL(typeof data === 'string' ? new Blob([data], { type }) : data)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS)
}

/** The file name of a download response (`Content-Disposition: …; filename="x"`), or the fallback. */
export const filenameOf = (res: { headers: { get(name: string): string | null } }, fallback: string): string =>
  /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallback

/** Save the body of a fetched response under the name it suggests. */
export async function saveResponse(res: Response, fallbackName: string) {
  saveBlob(await res.blob(), filenameOf(res, fallbackName))
}
