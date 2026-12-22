// TES-694, TES-890: agent calls that wait outside projects, decided in one place: the Studio's Inbox (/inbox), which the
// bell of every page outside projects opens and a project's Needs you links. A personal agent token that asks before
// changes calls create_project in the Demo organization: an administrator approves it with the keyboard and the project
// exists. An instance-wide token's create_organization is rejected; the agent reads the outcome with list_tasks. The
// rules of the organization and the server are on their Approvals pages, and a project shows the ones it inherits.
import { request, type APIRequestContext } from '@playwright/test'
import { test, expect, uid, seeded, studio } from '../support/fixtures.ts'

let rpc = 1
async function mcp(secret: string, name: string, args: Record<string, unknown>) {
  const agent = await request.newContext({ baseURL: seeded.url, extraHTTPHeaders: { authorization: `Bearer ${secret}` } })
  const r = await agent.post('/mcp?toolsets=all', { data: { jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name, arguments: args } } })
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

test('Inbox outside projects: an agent\'s create_project waits, an administrator approves it with the keyboard', async ({ page, api }) => {
  const oid = seeded.organizations!.demo!.id
  const tok = await agentToken(api, { label: uid('Held agent '), organizations: [{ id: oid }], permissions: ['content:read', 'admin'], policy: { requireApproval: ['writes:organizations'] } })
  try {
    const name = uid('Held project ')
    const held = await mcp(tok.secret, 'create_project', { name, organizationId: oid })
    expect(held.ok, JSON.stringify(held.data)).toBe(true)
    expect(held.data).toMatchObject({ status: 'approval_required', approval: { scope: 'organization', organization: oid, tool: 'create_project' } })
    expect(held.data.approval.url).toContain('/admin/inbox?task=')

    // A project's Needs you holds it too, with the level it waits at; the row opens it.
    await page.goto(studio('/inbox'))
    const row = page.getByTestId('inbox-item').filter({ hasText: name })
    await expect(row.getByTestId('inbox-item-level')).toBeVisible()
    await row.getByTestId('inbox-item-link').click()
    await expect(page).toHaveURL(/\/admin\/inbox\?task=/)
    await expect(page.getByTestId('approval-request')).toHaveCount(1)
    await page.getByTestId('outside-inbox-all').click()

    const card = page.getByTestId('outside-tasks').getByTestId('approval-request').filter({ hasText: name })
    await expect(card).toHaveAttribute('data-status', 'pending')
    // Keyboard only: focus Approve, Enter; Esc closes the question and the focus is back on Approve (TES-939).
    const approve = card.getByRole('button', { name: 'Approve' })
    await approve.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(approve).toBeFocused()
    await page.keyboard.press('Enter')
    await dialog.getByRole('button', { name: 'Approve and run' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('approval-request').filter({ hasText: name })).toHaveCount(0) // Waiting no longer lists it

    const projects = (await (await api.get(`/v1/organizations/${oid}/projects`)).json()).projects as { name: string }[]
    expect(projects.map((p) => p.name)).toContain(name)
    const after = await mcp(tok.secret, 'list_tasks', { id: held.data.approval.id })
    expect(after.data.task?.status, JSON.stringify(after.data)).toBe('approved')
  } finally {
    await api.delete(`/v1/auth/agent-tokens/${tok.token.id}`)
  }
})

test('Inbox outside projects: the bell counts an instance-wide agent\'s create_organization, and a person rejects it', async ({ page, api }) => {
  const tok = await agentToken(api, { label: uid('Server agent '), permissions: ['content:read', 'admin'], policy: { requireApproval: ['writes'] } })
  try {
    const name = uid('Held org ')
    const held = await mcp(tok.secret, 'create_organization', { name })
    expect(held.ok, JSON.stringify(held.data)).toBe(true)
    expect(held.data).toMatchObject({ status: 'approval_required', approval: { scope: 'instance', tool: 'create_organization' } })

    await page.goto('/admin/instance/approvals')
    await expect(page.getByRole('heading', { name: 'Approvals', level: 1 })).toBeVisible()
    await expect.poll(async () => Number(await page.getByTestId('inbox-button').getAttribute('data-needs'))).toBeGreaterThan(0)
    await page.getByTestId('inbox-button').click()
    await expect(page.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible()
    const card = page.getByTestId('approval-request').filter({ hasText: name })
    await card.getByRole('button', { name: 'Reject' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reject' }).click()
    await expect(page.getByTestId('approval-request').filter({ hasText: name })).toHaveCount(0)
    await page.getByRole('radio', { name: 'All' }).click()
    await expect(page.getByTestId('approval-request').filter({ hasText: name })).toHaveAttribute('data-status', 'rejected')

    const after = await mcp(tok.secret, 'list_tasks', { id: held.data.approval.id })
    expect(after.data.task?.status, JSON.stringify(after.data)).toBe('rejected')
    const orgs = (await (await api.get('/v1/organizations')).json()).organizations as { name: string }[]
    expect(orgs.map((o) => o.name)).not.toContain(name)
  } finally {
    await api.delete(`/v1/auth/agent-tokens/${tok.token.id}`)
  }
})

test('Approvals: a rule of the server is saved on its page and a project shows it as inherited', async ({ page, api }) => {
  const before = (await (await api.get('/v1/instance/approval-rules')).json()).approvals
  const title = uid('Server rule ')
  try {
    await page.goto('/admin/instance/approvals')
    const editor = page.locator('[data-testid="approval-rules"][data-level="instance"]')
    await editor.getByTestId('approval-rules-add').or(editor.getByTestId('approval-rules-add-empty')).first().click()
    const rule = editor.getByTestId('approval-rule').last()
    await rule.getByTestId('approval-rule-title').fill(title)
    await rule.getByTestId('approval-rule-count').fill('1')
    await expect(rule.getByTestId('approval-rule-problem')).toBeVisible() // one approval by anybody changes nothing
    await rule.getByTestId('approval-rule-action-publish').click()
    await rule.getByTestId('approval-rule-action-schema').click()
    await rule.getByTestId('approval-rule-risk-high').click()
    await rule.getByTestId('approval-rule-hold').click()
    await editor.getByTestId('approval-rules-save').click()
    await expect(page.getByText('Approval rules saved')).toBeVisible()
    const saved = (await (await api.get('/v1/instance/approval-rules')).json()).approvals.rules.find((r: { title?: string }) => r.title === title)
    expect(saved).toMatchObject({ actions: ['schema'], risk: ['high'], count: 1, hold: true })

    await page.goto(studio('/settings/members/approvals'))
    const inherited = page.getByTestId('approval-rule-inherited').filter({ hasText: title })
    await expect(inherited).toHaveAttribute('data-level', 'instance')
    await expect(inherited).toContainText("agents' calls wait")
    await expect(inherited.getByRole('button')).toHaveCount(0)
  } finally {
    await api.put('/v1/instance/approval-rules', { data: { rules: before.rules } })
  }
})
