// The one sleep of the server (TES-678).

/** Resolves after `ms`. `unref`: the timer does not keep the process alive (background retries and polls). */
export function sleep(ms: number, o: { unref?: boolean } = {}): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    if (o.unref) t.unref()
  })
}
