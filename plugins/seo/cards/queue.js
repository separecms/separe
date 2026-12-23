// How many cards are drawn at once, and how many wait.

/** Run at most `max` tasks at once, let `maxWaiting` more wait their turn, and refuse the rest with `busy()`. */
export function limiter(max, maxWaiting, busy) {
  let running = 0
  const waiting = []
  const run = async (fn) => {
    if (running >= max) {
      if (waiting.length >= maxWaiting) throw busy()
      await new Promise((resolve) => waiting.push(resolve)) // the finishing task hands its slot over
    } else running++
    try { return await fn() } finally {
      const next = waiting.shift()
      if (next) next(); else running--
    }
  }
  run.state = () => ({ running, waiting: waiting.length })
  return run
}
