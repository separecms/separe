// /new on the seeded instance (desktop and 375 px): one screen with the project name (the first dataset under Advanced)
// and "Let an agent create it" (the master token link, the MCP config and a prompt); creating opens the new, empty
// project's dashboard, whose checklist starts with the content model and lists the person's part of each step (TES-905).
// The token link opens Account → Connections.
import { test, expect, uid } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

async function noHorizontalScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }))
  expect(scroll, 'no horizontal scroll').toBeLessThanOrEqual(width)
}

test('new project: a name, then the empty project\'s dashboard; the agent card explains the MCP way', async ({ page }) => {
  const name = uid('Simple ')
  await page.goto('/admin/projects')
  await page.getByRole('link', { name: 'New project', exact: true }).click() // 0.18: groups have "New project in <organization>" too
  await expect(page).toHaveURL(/\/admin\/new(\?org=[^&]+)?$/) // 0.18: the current organization
  await expect(page.getByRole('heading', { name: 'New project', level: 1 })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
  await expect(page.getByTestId('create-project')).toBeDisabled()

  // The agent card (TES-446): the account connection (OAuth, only the URL), a token link for other clients, and a prompt that follows the name.
  const card = page.getByTestId('agent-create')
  await expect(card).toContainText('create_project')
  // TES-824: one picker by client; Claude first, Other has the command that sets up any client.
  await expect(card.getByText(/^claude mcp add --transport http separe http:\/\/.+\/mcp$/)).toBeVisible()
  await expect(card.getByRole('link', { name: 'Create agent token' })).toHaveAttribute('href', /\/account\/connections\?agent-token=new&role=same$/)
  await card.getByRole('radio', { name: 'Other MCP client' }).click()
  await expect(card.getByText(/npx separe agents mcp --url http:\/\/\S+/)).toBeVisible()
  await page.getByLabel('Project name').fill(name)
  await expect(card.getByText(`Create a Separe project called "${name}"`)).toBeVisible()
  await noHorizontalScroll(page)

  // Advanced: the first dataset, checked as you type (keyboard: the disclosure is a button).
  await expect(page.getByLabel('First dataset')).toHaveCount(0)
  await page.getByRole('button', { name: 'Advanced' }).focus()
  await page.keyboard.press('Enter')
  const dataset = page.getByLabel('First dataset')
  await expect(dataset).toHaveValue('production')
  await dataset.fill('Not Valid')
  await expect(page.getByText(/Lowercase letters, digits/)).toBeVisible()
  await expect(page.getByTestId('create-project')).toBeDisabled()
  await dataset.fill('production')
  await expect(page.getByTestId('create-project')).toBeEnabled()
  await noHorizontalScroll(page)

  // One screen: create opens the dashboard of an empty project.
  await page.getByTestId('create-project').click()
  await expect(page).toHaveURL(/\/admin\/p\/[^/]+\/production\/dashboard$/) // 0.17: a project without types opens on the Dashboard
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
  await expect(page.getByTestId('next-step-title')).toHaveText('Define your content model')
  await expect(page.getByTestId('checklist-forms')).toHaveCount(0) // TES-652: the empty Submissions screen guides forms, not the checklist
  // TES-905: an open step lists the person's part (the agent boundaries), each step labelled, with the step's screen.
  const website = page.getByTestId('checklist-person-website')
  await expect(website.locator('li[data-tier="studio"]')).toContainText('Only a person')
  await expect(website.locator('li[data-tier="approval"]')).toContainText('Agent asks, you approve')
  await expect(website.locator('a')).toHaveAttribute('href', /\/settings\/websites$/)
  const agent = page.getByTestId('checklist-person-agent')
  await expect(agent.locator('li').first()).toContainText('with your account') // a person connects with their account, not a token
  await expect(agent.locator('a')).toHaveText('Settings › API › Connections')
  await expect(agent.locator('a')).toHaveAttribute('href', /\/settings\/api\/connections$/)
  await expect(page.getByTestId('checklist-person-first_publish')).toHaveCount(0) // agent work has no person part
  await noHorizontalScroll(page)

  // 0.55: an empty project never dead-ends. Content names the first step and links to Schema; Schema shows that step
  // (Add document type) instead of opening an object type a plugin brought.
  const base = new URL(page.url()).pathname.replace(/\/dashboard$/, '')
  await page.goto(`${base}/content`)
  await expect(page.getByTestId('content-no-types')).toContainText('No content types yet')
  await noHorizontalScroll(page)
  await page.getByTestId('content-no-types').getByRole('link', { name: 'Open the schema' }).click()
  await expect(page).toHaveURL(/\/schema$/)
  await expect(page.getByTestId('schema-first-type')).toContainText('A document type is one kind of content')
  await expect(page.getByRole('button', { name: 'Add document type' }).first()).toBeVisible()
  await noHorizontalScroll(page)

  // The token link opens the create dialog under Account › Connections, with "Same as my role" for create_project.
  await page.goto('/admin/account/connections?agent-token=new&role=same')
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'New agent token' })).toBeVisible()
  await expect(page.getByRole('dialog').getByRole('radio', { name: 'Same as my role in each project' })).toBeChecked()
})
