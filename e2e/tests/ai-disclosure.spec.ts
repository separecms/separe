// TES-560: AI provenance in the editor, desktop and 375 px. An agent writes a draft over MCP in a type that needs a
// person's review; the editor shows "AI · not reviewed", the agent's publish is refused, a person marks it reviewed in
// the badge's popover, and the agent's publish then goes through.
import { request, type APIRequestContext, type Page } from '@playwright/test'
import { test, expect, uid, seeded } from '../support/fixtures.ts'

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

async function project(api: APIRequestContext) {
  const created = await api.post('/v1/projects', { data: { name: uid('AI disclosure ') } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  expect((await api.put(`/v1/projects/${pid}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const schema = { types: [{ name: 'article', type: 'document', title: 'Article', ai: { requireHumanReview: true }, fields: [{ name: 'title', type: 'string', title: 'Title' }] }] }
  const put = await api.put(`/v1/projects/${pid}/schema`, { data: { schema, force: true } })
  expect(put.status(), await put.text()).toBe(200)
  const tok = await api.post(`/v1/projects/${pid}/tokens`, { data: { label: 'Writer agent', role: 'editor' } })
  expect(tok.status(), await tok.text()).toBe(201)
  return { pid, secret: (await tok.json()).secret as string }
}

let rpc = 1
async function mcp(secret: string, name: string, args: Record<string, unknown>) {
  const agent = await request.newContext({ baseURL: seeded.url, extraHTTPHeaders: { authorization: `Bearer ${secret}` } })
  const r = await agent.post('/mcp?toolsets=all', { data: { jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name, arguments: args } } })
  const body = await r.json()
  const data = JSON.parse(body.result.content[0].text)
  await agent.dispose()
  return { ok: !body.result.isError, data: body.result.isError ? data.error : data }
}

test('the editor shows AI provenance; a person marks it reviewed and the agent may publish', async ({ page, api }) => {
  const { pid, secret } = await project(api)
  try {
    const created = await mcp(secret, 'create_document', { type: 'article', id: 'a1', attributes: { title: 'Written by an agent' } })
    expect(created.ok, JSON.stringify(created.data)).toBe(true)
    const refused = await mcp(secret, 'publish', { ids: ['a1'] })
    expect(refused.data.code).toBe('human_review_required')

    await page.goto(`/admin/p/${pid}/production/content/article/a1`)
    const badge = page.getByTestId('ai-provenance-badge')
    await expect(badge).toBeVisible()
    await expect(badge).not.toHaveAttribute('data-reviewed')
    expect(await overflowX(page)).toBeLessThanOrEqual(0)
    await badge.click()
    const pop = page.getByTestId('ai-provenance-popover')
    await expect(pop).toContainText('Written by AI')
    await expect(pop).toContainText('Not reviewed yet')
    await expect(pop).toContainText('published only after a person reviews it')
    await pop.getByTestId('ai-mark-reviewed').click()
    await expect(page.getByTestId('ai-provenance-badge')).toHaveAttribute('data-reviewed', 'true')
    await page.getByTestId('ai-provenance-badge').click()
    await expect(page.getByTestId('ai-provenance-popover')).toContainText('who marked it reviewed')
    await page.keyboard.press('Escape')

    const published = await mcp(secret, 'publish', { ids: ['a1'] })
    expect(published.ok, JSON.stringify(published.data)).toBe(true)
    const q = await api.get(`/p/${pid}/v1/data/query/production?${new URLSearchParams({ query: '*[_id == "a1"][0]._ai' })}`)
    const ai = (await q.json()).result
    expect(ai.generated).toBe('generated')
    expect(ai.review).toBe('mark')
  } finally {
    await api.delete(`/v1/projects/${pid}?confirm=${pid}`)
  }
})
