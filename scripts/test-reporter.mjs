// A node:test reporter for the per-file pass cache of scripts/run-tests.mjs: one JSON line per test file that finished
// cleanly, written to its --test-reporter-destination. A file counts as passed only when its own summary says success
// with no failed or cancelled tests and no test of it reported a failure (todo tests included). A file that crashes,
// exits early or times out has no clean summary and is never listed.
export default async function* reporter(source) {
  const failed = new Set(), summaries = new Map()
  for await (const ev of source) {
    const file = ev.data?.file
    if (ev.type === 'test:fail' && file) failed.add(file)
    else if (ev.type === 'test:summary' && file) summaries.set(file, ev.data)
  }
  for (const [file, s] of summaries) {
    const c = s.counts ?? {}
    if (s.success === true && !failed.has(file) && c.failed === 0 && c.cancelled === 0) yield JSON.stringify({ file, ms: Math.round(s.duration_ms ?? 0), tests: c.tests, skipped: c.skipped, todo: c.todo }) + '\n'
  }
}
