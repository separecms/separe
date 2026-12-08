// Deciding one task through the one decide route (POST …/tasks/decide { ids, decision, comment?, input? } →
// { results: [{ id, ok, task?, error? }] }), answered in the shape of a single request: the task's own status and
// `{ task }` or `{ error }`, so a test reads `r.status`, `r.json.task` and `r.json.error.code`.
type Answer = { status: number; json: any; text?: string }

export async function decideTask<O extends { body?: unknown }, R extends Answer>(
  call: (method: string, path: string, opts?: O) => Promise<R>, tasks: string, id: string, opts: O = {} as O,
): Promise<R> {
  const r = await call('POST', `${tasks}/decide`, { ...opts, body: { ...((opts.body ?? {}) as object), ids: [id] } })
  const one = r.json?.results?.[0]
  if (r.status !== 200 || !one) return r
  return one.ok ? { ...r, json: { task: one.task } } : { ...r, status: one.error?.status ?? 400, json: { error: one.error } }
}
