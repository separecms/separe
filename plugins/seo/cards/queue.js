// The line in front of the renderer. A card costs 20 to 50 ms of a core and part of the thread pool that also reads
// files, so a few are drawn at once and the rest wait: previews first (a person looks at the Studio), then websites and
// networks, then cards drawn ahead. Inside each the projects take turns, so one project's burst does not hold up the others.

/** The lanes, first served first. Work in BACKGROUND waits as long as it takes and is never turned away. */
export const PREVIEW = 0, WEBSITE = 1, BACKGROUND = 2

/**
 * A queue that runs at most `max` tasks at once. `maxWaiting` more wait, nobody longer than `maxWaitMs`; a task over
 * either limit is rejected with `busy()`. When the line is full, the project with the most waiting gives up its newest
 * place for one with fewer. `run(fn, { lane, group, key })`, `run.hurry(key, lane)`, `run.state()`.
 */
export function renderQueue({ max, maxWaiting, maxWaitMs, busy }) {
  let running = 0
  /** Per lane, the waiting jobs by project; the first project in the map is next. */
  const lanes = [new Map(), new Map(), new Map()]
  const counted = () => lanes[PREVIEW].size || lanes[WEBSITE].size ? [PREVIEW, WEBSITE].flatMap((l) => [...lanes[l].values()]).reduce((n, jobs) => n + jobs.length, 0) : 0
  const waitingOf = (group) => [PREVIEW, WEBSITE].reduce((n, l) => n + (lanes[l].get(group)?.length ?? 0), 0)

  const add = (job) => {
    const jobs = lanes[job.lane].get(job.group)
    if (jobs) jobs.push(job); else lanes[job.lane].set(job.group, [job])
    if (job.lane !== BACKGROUND && !job.timer) { job.timer = setTimeout(() => refuse(job), maxWaitMs); job.timer.unref?.() }
  }
  const remove = (job) => {
    const jobs = lanes[job.lane].get(job.group)
    const rest = jobs?.filter((x) => x !== job) ?? []
    if (rest.length) lanes[job.lane].set(job.group, rest); else lanes[job.lane].delete(job.group)
  }
  const refuse = (job) => { remove(job); clearTimeout(job.timer); job.reject(busy()) }
  const next = () => {
    for (const lane of lanes) {
      for (const [group, jobs] of lane) {
        const job = jobs.shift()
        lane.delete(group) // to the back of the line of projects
        if (jobs.length) lane.set(group, jobs)
        clearTimeout(job.timer)
        return job
      }
    }
    return null
  }
  /** Makes room in a full line for `job`, or says there is none. */
  const makeRoom = (job) => {
    let most = null
    for (const l of [WEBSITE, PREVIEW]) for (const [group] of lanes[l]) if (!most || waitingOf(group) > waitingOf(most)) most = group
    // A project asks for a place only while it has clearly fewer; a preview also takes one from the websites.
    const giver = waitingOf(most) > waitingOf(job.group) + 1 ? most : job.lane === PREVIEW && lanes[WEBSITE].size ? [...lanes[WEBSITE].keys()].at(-1) : null
    if (giver === null) return false
    refuse((lanes[WEBSITE].get(giver) ?? lanes[PREVIEW].get(giver)).at(-1))
    return true
  }

  const run = async (fn, { lane = WEBSITE, group = '', key = null } = {}) => {
    if (running >= max) {
      await new Promise((resolve, reject) => {
        const job = { lane, group, key, resolve, reject, timer: null }
        if (lane !== BACKGROUND && counted() >= maxWaiting && !makeRoom(job)) return reject(busy())
        add(job)
      })
    } else running++
    try { return await fn() } finally {
      const job = next() // the finished task hands its place over
      if (job) job.resolve(); else running--
    }
  }
  /** Somebody waits for a card that waits in a later lane: it moves up. */
  run.hurry = (key, lane) => {
    for (let l = lane + 1; l < lanes.length; l++) {
      for (const jobs of lanes[l].values()) {
        const job = jobs.find((x) => x.key === key)
        if (job) { remove(job); job.lane = lane; add(job); return }
      }
    }
  }
  run.state = () => ({ running, waiting: lanes.reduce((n, lane) => n + [...lane.values()].reduce((m, jobs) => m + jobs.length, 0), 0) })
  return run
}
