// TES-879: a person's Updates as the Inbox lists them (GET …/inbox?tab=updates), as their notices with the unread
// count, and marking them read (POST …/inbox/state). The tests of each source (comments, page mentions, discussions,
// notes) read their notices here.
type Call = (method: string, path: string, opts?: Record<string, unknown>) => Promise<{ status: number; json: any; text: string }>

/** The person's open updates (or the unread ones): `json.notifications` and `json.unread`; a refusal keeps its answer. */
export async function updatesOf(call: Call, pid: string, who: Record<string, unknown> = {}, q: { unread?: boolean } = {}) {
  const r = await call('GET', `/v1/projects/${pid}/inbox?tab=updates&limit=200${q.unread ? '&unread=true' : ''}`, who)
  if (r.status !== 200) return r
  const notifications = (r.json.items as { notification: any }[]).map((i) => i.notification)
  return { ...r, json: { notifications, unread: notifications.filter((n) => !n.readAt).length } }
}

/** Mark these updates read (all the unread ones when `ids` is left out). */
export async function readUpdates(call: Call, pid: string, who: Record<string, unknown> = {}, ids?: string[]) {
  const list = ids ?? (await updatesOf(call, pid, who, { unread: true })).json.notifications.map((n: { id: string }) => n.id)
  if (!list.length) return { status: 200, json: { changed: 0, ids: [] }, text: '' }
  return call('POST', `/v1/projects/${pid}/inbox/state`, { ...who, body: { ids: list, read: true } })
}
