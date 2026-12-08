// WS-G (0.6): project archiving (TES-209), per-project dataset scopes in the agent token dialog (TES-206) and the
// policy vs ceiling dialog (TES-208). Every test works in its own new project, so the demo project is never archived;
// TES-551: the token link to a custom agent uses the demo project's SEO reviewer (a token of its own, deleted after).
import { test, expect, uid, seeded, PID, type APIRequestContext } from '../support/fixtures.ts'

async function newProject(api: APIRequestContext, name: string) {
  const res = await api.post('/v1/projects', { data: { name } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  expect((await api.post(`/v1/projects/${pid}/datasets`, { data: { name: 'staging', visibility: 'private' } })).status()).toBe(201)
  return pid
}
const mutate = (api: APIRequestContext, pid: string) => api.post(`/p/${pid}/v1/data/mutate/production`, { data: { mutations: [{ createOrReplace: { _id: uid('d'), _type: 'x' } }] } })
const noHorizontalScroll = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test('archive a project from settings, find it under "Show archived", unarchive it from the banner', async ({ page, api }) => {
  const name = uid('Retired ')
  const pid = await newProject(api, name)

  await page.goto(`/admin/p/${pid}/production/settings/general`)
  await page.getByRole('button', { name: 'Archive project' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('read-only')
  await confirm.getByRole('button', { name: 'Archive project' }).click()

  const banner = page.getByTestId('archived-banner')
  await expect(banner).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Archived project' })).toBeVisible()
  expect(await noHorizontalScroll(page)).toBe(true)
  // Writes are refused with a stable code; reads keep working.
  const write = await mutate(api, pid)
  expect(write.status()).toBe(409)
  expect((await write.json()).error.code).toBe('project_archived')
  expect((await api.get(`/p/${pid}/v1/data/query/production?query=${encodeURIComponent('count(*)')}`)).status()).toBe(200)

  // Hidden from the projects page until "Show archived" is on.
  await page.goto('/admin/projects')
  const list = page.getByTestId('org-projects') // TES-416: the organization home's project cards (its activity may name the project)
  await expect(list.getByRole('link', { name: /Demo site/ }).first()).toBeVisible()
  await expect(list.getByRole('link', { name: new RegExp(name) })).toHaveCount(0)
  await page.getByRole('switch', { name: 'Show archived projects' }).click()
  // 0.12: a card is a list item whose name link opens the project (the next-step and health links sit beside it).
  const card = page.getByTestId(`project-${pid}`)
  await expect(card.getByRole('link', { name: new RegExp(name) })).toBeVisible()
  await expect(card.getByText('Archived')).toBeVisible()
  expect(await noHorizontalScroll(page)).toBe(true)

  // Unarchive from the banner (keyboard).
  await card.getByRole('link', { name: new RegExp(name) }).click()
  const unarchive = page.getByTestId('archived-banner').getByRole('button', { name: 'Unarchive' })
  await unarchive.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('archived-banner')).toHaveCount(0)
  expect((await mutate(api, pid)).status()).not.toBe(409)
  expect((await api.patch(`/v1/projects/${pid}`, { data: { name } })).status()).toBe(200)
})

test('agent token dialog: choose datasets per project', async ({ page, api }) => {
  const name = uid('Scoped ')
  const pid = await newProject(api, name)
  const label = uid('Staging bot ')

  // TES-446: Account › Connections (/account/connections); the token chooses organizations, then projects. TES-500: no spec
  // turns personal agent access off in the Demo organization (agent-access.spec uses an organization of its own).
  const orgName = ((await (await api.get(`/v1/projects/${pid}`)).json()).organization?.name ?? '') as string
  await page.goto('/admin/account/connections')
  await page.getByRole('button', { name: 'New agent token' }).click()
  const dialog = page.getByRole('dialog', { name: 'New agent token' })
  await dialog.getByLabel('Name', { exact: true }).fill(label)
  await dialog.getByText(/^(Choose organizations and projects|Only some projects)$/).click()
  const orgBox = dialog.getByRole('checkbox', { name: orgName, exact: true })
  if (await orgBox.count()) {
    await orgBox.click()
    await dialog.getByRole('radio', { name: `${orgName}: only these projects` }).click()
  }
  await dialog.getByRole('checkbox', { name: name, exact: true }).click()
  const datasets = dialog.getByTestId('pat-datasets')
  await datasets.getByText('Choose datasets per project').click()
  await datasets.getByRole('checkbox', { name: `${name}: production` }).click()
  await expect(datasets.getByRole('checkbox', { name: `${name}: staging` })).toBeChecked()
  // Unticking the last dataset of a project is not allowed.
  await datasets.getByRole('checkbox', { name: `${name}: staging` }).click()
  await expect(datasets.getByText('Pick at least one')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Create token' })).toBeDisabled()
  await datasets.getByRole('checkbox', { name: `${name}: staging` }).click()
  await dialog.getByRole('button', { name: 'Create token' }).click()
  await expect(page.getByRole('dialog', { name: 'Agent token created' })).toBeVisible()
  await page.getByRole('button', { name: 'Done' }).click()

  const access = await (await api.get('/v1/auth/agent-access')).json()
  const token = access.tokens.find((t: { label: string }) => t.label === label)
  expect(token.scope).toBe('organizations')
  expect(token.organizations.map((o: { projects: string[] | null }) => o.projects)).toEqual([[pid]])
  expect(token.projectDatasets).toEqual({ [pid]: ['staging'] })
  await expect(page.getByText(`${name}: staging`)).toBeVisible()
  await api.delete(`/v1/auth/agent-tokens/${token.id}`)
})

// TES-551: link a token to a custom agent where tokens are created (Settings › API) and edited (Connections), in the
// demo project (its SEO reviewer agent). The token list and the Connections list name the agent.
test('a token acts as a custom agent: link it when creating, see it in the lists, unlink it with the keyboard', async ({ page, api }) => {
  const label = uid('Linked bot ')
  const agents = (await (await api.get(`/v1/projects/${PID}/ai/agents`)).json()).agents as { id: string; slug: string; name: string }[]
  const reviewer = agents.find((a) => a.slug === 'seo-reviewer')!
  expect(reviewer).toBeTruthy()
  const tokenOf = async () => ((await (await api.get(`/v1/projects/${PID}/tokens`)).json()).tokens as { id: string; label: string; actsAsAgentId?: string | null }[]).find((t) => t.label === label)

  await page.goto(`/admin/p/${PID}/production/settings/api`)
  await page.getByRole('button', { name: 'New token' }).click()
  const dialog = page.getByRole('dialog', { name: 'New API token' })
  await dialog.getByLabel('Name', { exact: true }).fill(label)
  await dialog.getByRole('radio', { name: /Agent or robot/ }).click()
  const select = dialog.getByLabel('Acts as an AI agent')
  await expect(select).toContainText('No agent')
  await select.click()
  await page.getByRole('option', { name: /^SEO reviewer/ }).click()
  await expect(select).toContainText('SEO reviewer')
  expect(await noHorizontalScroll(page)).toBe(true)
  await dialog.getByRole('button', { name: 'Create token' }).click()
  await expect(page.getByRole('heading', { name: 'Token created' })).toBeVisible()
  await page.getByRole('button', { name: 'Done' }).click()
  const token = await tokenOf()
  expect(token?.actsAsAgentId).toBe(reviewer.id)
  await expect(page.getByRole('row').filter({ hasText: label }).getByTestId('token-agent')).toHaveText('acts as SEO reviewer')

  // Connections: the list names the agent; the edit dialog removes the link (keyboard only).
  await page.goto(`/admin/p/${PID}/production/settings/api/connections`)
  const row = page.getByRole('row').filter({ hasText: label })
  await expect(row.getByTestId('limits-token-agent')).toHaveText('acts as SEO reviewer')
  await row.getByRole('button', { name: `Edit the limits of ${label}` }).click()
  const edit = page.getByRole('dialog', { name: `Agent permissions for “${label}”` })
  const linked = edit.getByLabel('Acts as an AI agent')
  await expect(linked).toContainText('SEO reviewer')
  expect(await noHorizontalScroll(page)).toBe(true)
  await linked.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('option', { name: /^No agent/ }).focus()
  await page.keyboard.press('Enter')
  await expect(linked).toContainText('No agent')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()
  await expect.poll(async () => (await tokenOf())?.actsAsAgentId ?? null).toBeNull()
  await expect(page.getByRole('row').filter({ hasText: label }).getByTestId('limits-token-agent')).toHaveCount(0)
  await api.delete(`/v1/projects/${PID}/tokens/${token!.id}`)
})

test('a token created by an agent shows its origin and keeps the agent\'s approvals', async ({ page, api }) => {
  const pid = await newProject(api, uid('Approvals '))
  const agent = await (await api.post(`/v1/projects/${pid}/tokens`, { data: { label: 'Ops agent', role: 'admin', policy: { requireApproval: ['content.publish'] }, currentPassword: seeded.admin!.password } })).json()
  // A token with an agent policy writes over MCP only (the HTTP API refuses it: agent_policy_requires_mcp).
  const refused = await api.post(`/v1/projects/${pid}/tokens`, { headers: { authorization: `Bearer ${agent.secret}` }, data: { label: 'Writer bot', role: 'editor' } })
  expect((await refused.json()).error.code).toBe('agent_policy_requires_mcp')
  const made = await api.post(`/mcp?project=${pid}&toolsets=all`, {
    headers: { authorization: `Bearer ${agent.secret}` }, data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_token', arguments: { label: 'Writer bot', role: 'editor' } } },
  })
  const result = (await made.json()).result
  expect(result?.isError, JSON.stringify(result)).toBe(false)
  const child = { json: async () => JSON.parse(result.content[0].text) }

  await page.goto(`/admin/p/${pid}/production/settings/api`)
  const row = page.getByRole('row', { name: /Writer bot/ })
  await expect(row.getByText('by Ops agent')).toBeVisible()
  await expect(row.getByText('Editor')).toBeVisible()

  const policy = await (await api.get(`/v1/projects/${pid}/tokens/${(await child.json()).token.id}`)).json()
  expect(policy.policy.requireApproval).toEqual(['content.publish'])
  if (!test.info().project.name.includes('mobile')) { // the policy column is hidden on phones
    await page.goto(`/admin/p/${pid}/production/settings/api/connections`)
    await expect(page.getByRole('row', { name: /Writer bot/ }).getByText(/Asks a person before content\.publish/)).toBeVisible()
  }
})
