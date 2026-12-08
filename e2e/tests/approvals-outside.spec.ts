// TES-694: agent calls held outside projects. A personal agent token that asks before changes calls create_project in
// the Demo organization: the call waits in Organization settings › Approvals, an administrator approves it with the
// keyboard and the project exists. An instance-wide token's create_organization waits in Server admin › Approvals and
// is rejected; the agent reads the outcome with list_approvals. Runs on desktop and at 375 px (each run its own calls).
import { request, type APIRequestContext, type Page } from '@playwright/test'
import { test, expect, uid, seeded } from '../support/fixtures.ts'

let rpc = 1
async function mcp(secret: string, name: string, args: Record<string, unknown>) {
  const agent = await request.newContext({ baseURL: seeded.url, extraHTTPHeaders: { authorization: `Bearer ${secret}` } })
  const r = await agent.post('/mcp', { data: { jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name, arguments: args } } })
  const body = await r.json()
  await agent.dispose()
  const data = JSON.parse(body.result.content[0].text)
  return { ok: !body.result.isError, data: body.result.isError ? data.error : data }
}

async function agentToken(api: APIRequestContext, data: Record<string, unknown>) {
  const res = await api.post('/v1/auth/agent-tokens', { data: { ...data, currentPassword: seeded.admin!.password } }) // TES-596: step-up
  expect(res.status(), await res.text()).toBe(201)
  return (await res.json()) as { token: { id: string }; secret: string }
}

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('Organization settings › Approvals: an agent\'s create_project waits, an administrator approves it with the keyboard', async ({ page, api }) => {
  const oid = seeded.organizations!.demo!.id
  const tok = await agentToken(api, { label: uid('Held agent '), organizations: [{ id: oid }], permissions: ['content:read', 'admin'], policy: { requireApproval: ['writes:organizations'] } })
  try {
    const name = uid('Held project ')
    const held = await mcp(tok.secret, 'create_project', { name, organizationId: oid })
    expect(held.ok, JSON.stringify(held.data)).toBe(true)
    expect(held.data).toMatchObject({ status: 'approval_required', approval: { scope: 'organization', organization: oid, tool: 'create_project' } })
    expect(held.data.message).toContain('Organization settings › Approvals')

    await page.goto(`/admin/organizations/${oid}/settings/approvals`)
    await expect(page.getByRole('heading', { name: 'Approvals', level: 1 })).toBeVisible()
    const card = page.getByTestId('approval-request').filter({ hasText: name })
    await expect(card).toBeVisible()
    await expect(card).toHaveAttribute('data-status', 'pending')
    expect(await overflowX(page)).toBeLessThanOrEqual(1)

    // Keyboard only: focus Approve, Enter, then confirm in the dialog.
    await card.getByRole('button', { name: 'Approve' }).focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'))
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Approve and run' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('approval-request').filter({ hasText: name })).toHaveCount(0) // Waiting no longer lists it

    const projects = (await (await api.get(`/v1/organizations/${oid}/projects`)).json()).projects as { name: string }[]
    expect(projects.map((p) => p.name)).toContain(name)
    const after = await mcp(tok.secret, 'list_approvals', { id: held.data.approval.id })
    expect(after.data.approval.status).toBe('approved')
  } finally {
    await api.delete(`/v1/auth/agent-tokens/${tok.token.id}`)
  }
})

test('Server admin › Approvals: an instance-wide agent\'s create_organization waits and is rejected', async ({ page, api }) => {
  const tok = await agentToken(api, { label: uid('Server agent '), permissions: ['content:read', 'admin'], policy: { requireApproval: ['writes'] } })
  try {
    const name = uid('Held org ')
    const held = await mcp(tok.secret, 'create_organization', { name })
    expect(held.ok, JSON.stringify(held.data)).toBe(true)
    expect(held.data).toMatchObject({ status: 'approval_required', approval: { scope: 'instance', tool: 'create_organization' } })

    await page.goto('/admin/instance/approvals')
    await expect(page.getByRole('heading', { name: 'Approvals', level: 1 })).toBeVisible()
    const card = page.getByTestId('approval-request').filter({ hasText: name })
    await expect(card).toBeVisible()
    expect(await overflowX(page)).toBeLessThanOrEqual(1)
    await card.getByRole('button', { name: 'Reject' }).click()
    await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: 'Reject' }).click()
    await expect(page.getByTestId('approval-request').filter({ hasText: name })).toHaveCount(0)
    await page.getByRole('radio', { name: 'All' }).click()
    await expect(page.getByTestId('approval-request').filter({ hasText: name })).toHaveAttribute('data-status', 'rejected')

    const after = await mcp(tok.secret, 'list_approvals', { id: held.data.approval.id })
    expect(after.data.approval.status).toBe('rejected')
    const orgs = (await (await api.get('/v1/organizations')).json()).organizations as { name: string }[]
    expect(orgs.map((o) => o.name)).not.toContain(name)
  } finally {
    await api.delete(`/v1/auth/agent-tokens/${tok.token.id}`)
  }
})
