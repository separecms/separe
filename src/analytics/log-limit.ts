// TES-994: how much of the request log of each project stays under the size limit of the server, for every database.
/** The limit removes a little more than it must, so it does not run for every new row. */
export const TRIM_TO = 0.98

/** The level L at which the sum of min(size, L) is `total`: what is above it goes. */
export function levelFor(sizes: number[], total: number): number {
  const sorted = [...sizes].sort((a, b) => a - b)
  let left = total
  for (const [i, s] of sorted.entries()) {
    const share = left / (sorted.length - i)
    if (s >= share) return Math.floor(share)
    left -= s
  }
  return Infinity
}
