import { defineConfig, devices } from '@playwright/test'

// Studio end-to-end tests (TES-005). global-setup.ts starts two throwaway servers on free ports from the repo root:
// a seeded one (demo project + example plugins) and an empty one for the first-run setup flow.
const CI = !!process.env.CI
// The Studio is desktop first for now (owner, 2026-12-11): the phone project (375 px) is paused and runs only with
// SEPARE_E2E_MOBILE=1. Its specs stay as they are for the phone phase; new specs are desktop only.
const MOBILE = process.env.SEPARE_E2E_MOBILE === '1'

const MOBILE_PROJECT = {
  // Phone width: the desk/editor smoke test, the showcase field types and the integrations settings at 375 px (viewport emulation only).
  // The names are anchored to the file name: "releases" no longer runs help-releases, and "email"
  // no longer stands for instance-email and organization-email (named now: they are meant for 375 px). Specs whose flows
  // have nothing that differs at 375 px are desktop only (auth, email, help-updated, modules-tasks, plugins,
  // media-optimization: layout.spec.ts checks their screens at 375 px); session-timeout runs only Server admin › Sessions here.
  name: 'mobile',
  // TES-237: the showcase types and the integrations settings run at 375 px too. WS-A: the query playground and the instance analytics page as well. WS-T: the translations page. WS-K: dictionary, redirects, sync. TES-199: desk pagination. TES-010: releases. TES-009: presentation. TES-281: automations (steps view). WS-N: email.
  testMatch: /(?:^|[\\/])(smoke|dashboards|dashboard-edit|data-integrity|plugin-studio-points|plugin-blocks|dictionary-strings|fields-showcase|fields-map|fields-country|integrations|webhooks|query-playground|instance-analytics|translation|i18n-routing|desk-pagination|agents-tokens|releases|presentation|automations|automation-tasks|setup-wizard|new-project|forms-create|forms-schema|layout|navigation|plugins-admin|instance-ai|organizations|ai-instructions|ai-instructions-levels|ai-proposals|command-palette|palette-shortcuts|help-tables|media-storage|media-transforms|media-folders|items-json|writing-mode|pt-blocks|article-blocks|document-dates|document-menu|updates|seo-site-defaults|paging|dataset-detail|structure-settings|llms-txt-editor|activity|admin-sidebar|admin-users|ai-governance|ai-assistant|ai-usage-calls|assistant-instance|assistant-personas|assistant-experience|assistant-schema|ai-agents|ai-evals|knowledge-base|trash|trash-detail|page-trees|featured-image|tree-followups|desk-panes|org-home|project-hosts|share-images|seo-applies-to|seo-sitemap-sites|type-tree-list|seo-insights|reference-arrays|json-view|seo-per-language|session-timeout|backups|backups-restore|backup-targets|agent-access|account-notifications|ai-memory|notion-pages|notion-blocks|pages-database|pages-layout|schema-screen|detail-pages-b|admin-database|document-visibility|plugin-settings|private-images|instance-tokens|type-builder|content-access|see-as-user|org-roles|members|profiles|calendar|mentions|person-mentions|history-diff|synced-blocks|document-list|bulk-actions|view-layouts|comments|comment-attachments|linked-views|page-templates|sign-in-methods|modules-plugins|step-up|site-address-outside|database-maintenance|search|instance-email|organization-email|media-ai|computed-fields|other-files|notes|collaboration-settings|realtime|feeds-settings|feeds-sites|custom-feeds|unsaved-changes|document-picker|approvals-outside|preview-links|security-screens)\.spec\.ts$/, // 2026-11-22: plugin blocks and sections (plugin-blocks). TES-399: Check from outside; TES-430: Server admin › Backups at 375 px; TES-441: the restore dialog; TES-442: the backup target dialog. WS-G: archiving and the agent token dialog at 375 px; WS-D 0.12: layout (every screen, no horizontal overflow); 0.17: navigation (sheet, section picker); 0.18: Server admin › Plugins, organizations; 0.20: AI Assist ✨ menus (TES-517: ai-instructions; TES-551: the instruction screens, ai-instructions-levels); 0.21: plugin pages, Server admin › AI; 0.22: the ⌘K palette (TES-341); WS-PP: Help's last-updated line; TES-381: Help tables; 0.28: writing mode, Portable Text blocks; 0.29: document dates; 0.30: article blocks; 0.31: Server admin › Updates, SEO site defaults; 0.32: the Deploys page; 0.33: the llms.txt editor; 0.34: Activity; 0.37: the Server admin sidebar, AI governance, the knowledge base page tree; 0.40: the Trash, the map field (TES-385); 0.43: page trees (tree picker, large and translatable trees), the featured image (TES-413), page tree follow-ups, desk panes (TES-415), the organization home (TES-416); 0.44: project hosts (TES-417), share images (TES-414), SEO insights (TES-418), reference arrays and the primary item (TES-423, TES-424), the JSON tab (TES-420), SEO per language (TES-421); 0.45: sign-in with Remember me, the idle warning and session expiry (TES-429); 0.50: the country field (TES-445); 0.51: Account sections and agent access (TES-446); TES-530: Account › Notifications; 0.54: the Notion-style page editor (TES-443), Notion's basic blocks and the block handle (TES-722, notion-blocks), pages and database views (TES-447, TES-448), which types get SEO and share images (seo-applies-to), grouped by the Content structure (type-tree-list), the Schema screen and its Add document type wizard; Server admin › Database (2026-11-16); 0.59: private images (TES-452); TES-518: the project dashboard's widgets (dashboards); TES-725: its edit mode (dashboard-edit); C14: the document list of every type (document-list); TES-521: comments; TES-522: linked views in a page; TES-432: search (⌘K and the desk); TES-457, TES-549: transcripts and AI tags (media-ai); TES-546: media folders (the tree as a sheet); TES-482 (N2): rollups and formulas (computed-fields); TES-482 (N3): mentions of people (person-mentions); TES-456: schema changes from the assistant (assistant-schema); TES-551 (M4): Account › AI (ai-memory); TES-434: real-time collaboration (realtime); modules-ui: Modules & plugins at every level (modules-plugins); 0.99 (TES-557): Settings › Feeds (feeds-settings); TES-657: a site's own feed settings (feeds-sites); 0.100 (TES-656): custom feeds (custom-feeds); 2026-12-04: the Members table and a member's page (members); TES-561: preview links (the Share preview dialog, the links screen and the public page); TES-767: Sign-ins and Live traffic as cards (security-screens); TES-781: the assistant outside projects (assistant-instance); TES-777: personas (assistant-personas); TES-770: the chat's step cards, suggestions, search, Remember this?, citations and attachments (assistant-experience)
  use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
}

export default defineConfig({
  testDir: './tests',
  outputDir: 'test-results',
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  fullyParallel: false,
  // Two browsers by default so the machine stays usable while you work; SEPARE_E2E_WORKERS=4 for a faster run.
  workers: CI ? 2 : Number(process.env.SEPARE_E2E_WORKERS) || 2,
  retries: CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  forbidOnly: CI,
  reporter: CI ? [['list'], ['html', { open: 'never' }], ['github']] : [['list'], ['html', { open: 'never' }]],
  use: {
    // Recording a trace for every test costs CPU and disk; turn it on to debug a failure (SEPARE_E2E_TRACE=1).
    trace: CI || process.env.SEPARE_E2E_TRACE ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    ...(MOBILE ? [MOBILE_PROJECT] : []),
  ],
})
