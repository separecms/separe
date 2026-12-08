// The frames of a server-sent event stream read with fetch (the run events and the assistant's answer).

export interface SseFrame { id?: string; event: string; data: string }

/** Each complete frame of `body` that has an event name and data, in order; ends when the stream does. */
export async function* sseFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let i: number
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i)
      buf = buf.slice(i + 2)
      const id = /^id: (.*)$/m.exec(block)?.[1]
      const event = /^event: (.*)$/m.exec(block)?.[1]
      const data = /^data: (.*)$/m.exec(block)?.[1]
      if (event && data) yield { ...(id ? { id } : {}), event, data }
      else if (id) yield { id, event: '', data: '' }
    }
  }
}
