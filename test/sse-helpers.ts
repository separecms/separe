// Reading a Server-Sent Events response in tests: the frames until a condition holds or the time runs out.
export interface SseEvent { event: string; data: any; id?: string }

/** Read SSE frames until `until` returns true (or `ms` pass), then cancel the stream. */
export async function readSse(res: Response, until: (events: SseEvent[]) => boolean, ms = 3000): Promise<SseEvent[]> {
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const events: SseEvent[] = []
  const deadline = Date.now() + ms
  while (Date.now() < deadline && !until(events)) {
    const r = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((ok) => setTimeout(() => ok({ done: true, value: undefined }), deadline - Date.now()))])
    if (r.done) break
    buf += dec.decode(r.value)
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2)
      const e: any = { event: 'message' }
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) e.event = line.slice(7)
        else if (line.startsWith('data: ')) e.data = JSON.parse(line.slice(6))
        else if (line.startsWith('id: ')) e.id = line.slice(4)
      }
      if (e.data !== undefined) events.push(e)
    }
  }
  await reader.cancel()
  return events
}
