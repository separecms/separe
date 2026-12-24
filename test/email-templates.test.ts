// TES-450: every built-in email template, rendered with the app's own code and checked the way mail clients read it.
// Snapshots of the HTML and text parts live in test/fixtures/email/ (UPDATE_SNAPSHOTS=1 rewrites them). The static
// checks below are the client quirks the layout is built around (src/email/templates.ts).
// The provider adapters are checked against a local mock with the request shapes of the providers' current API docs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import * as t from '../src/email/templates.ts'
import { emailDetails } from '../src/email/details.ts'
import { ResendTransport, PostmarkTransport, SesTransport, MailgunTransport, SendgridTransport, BrevoTransport, EmailSendError, type EmailMessage } from '../src/email/mailer.ts'
import { checkFormSettings } from '../src/forms/settings.ts'

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'email')
const longUrl = `https://cms.example.com/admin/invite/accept?token=${'x'.repeat(180)}`
const longName = 'Supercalifragilisticexpialidocious-International-Holdings-Group-Marketing-Website-2026'
const brand = { name: 'Acme & Co', accentColor: '#f5d90a', logoUrl: 'https://cdn.example.com/logo.png', footer: 'Acme Ltd · 1 Main Street · Bratislava' }

/** Every template Separe sends, with inputs that stress the layout (long names and URLs, markup in values, branding). */
const TEMPLATES: Record<string, EmailMessage> = {
  invite: t.inviteEmail({ to: 'new@example.com', url: longUrl, inviterName: 'Jane Doe', projectName: longName, roleName: 'Editor', expiresInMs: 7 * 864e5 }),
  'invite-organization': t.inviteEmail({ to: 'new@example.com', url: 'https://cms.example.com/admin/invite?t=abc', inviterName: null, organizationName: 'Acme', roleName: 'Member', expiresInMs: 36e5 }),
  reset: t.resetEmail({ to: 'a@example.com', url: 'https://cms.example.com/admin/reset?t=abc', expiresInMs: 36e5 }),
  'magic-link': t.magicLinkEmail({ to: 'a@example.com', url: 'https://cms.example.com/admin/sign-in/link#ticket=abc', expiresInMs: 15 * 60e3, host: 'cms.example.com', device: 'Firefox on macOS' }), // TES-537
  'step-up': t.stepUpEmail({ to: 'a@example.com', url: 'https://cms.example.com/admin/step-up#ticket=abc', expiresInMs: 10 * 60e3, host: 'cms.example.com', action: 'restore a server backup' }), // TES-537
  'sso-confirm': t.ssoConfirmEmail({ to: 'a@example.com', url: 'https://cms.example.com/admin/sign-in/sso#confirm=abc', expiresInMs: 15 * 60e3, host: 'cms.example.com', organization: 'Acme & "Partners"' }), // TES-582
  'reset-by-admin': t.resetEmail({ to: 'a@example.com', url: 'https://cms.example.com/admin/reset?t=abc', expiresInMs: 3 * 864e5, byAdmin: true }),
  'email-change': t.emailChangeEmail({ to: 'new@example.com', url: 'https://cms.example.com/admin/confirm-email?t=abc', oldEmail: 'old@example.com', expiresInMs: 864e5 }),
  'email-change-notice': t.emailChangeNoticeEmail({ to: 'old@example.com', newEmail: 'new@example.com' }),
  'security-notice': t.securityNoticeEmail({ to: 'a@example.com', event: 'Two-factor authentication turned on' }),
  'two-factor-reminder': t.twoFactorReminderEmail({ to: 'a@example.com', where: 'Acme & "Partners"', by: 'Jane Doe', required: true, deadline: '2026-12-21T10:00:00.000Z', url: 'https://cms.example.com/admin/account/security' }), // TES-835
  'two-factor-reminder-optional': t.twoFactorReminderEmail({ to: 'a@example.com', where: 'Demo site', by: null, required: false, deadline: null, url: 'https://cms.example.com/admin/account/security' }),
  automation: t.automationEmail({ to: 'a@example.com', subject: 'Weekly digest', heading: 'Your weekly digest', text: `Hello <b>team</b>,\n\nThree posts were published this week.\n\nSee ${longUrl}`,
    button: { label: 'Open the Studio', url: 'https://cms.example.com/admin' }, project: 'Demo site', automation: 'Weekly digest', brand }),
  'form-submitted': t.formSubmissionEmail({ to: 'sales@example.com', subject: 'New submission: Contact · Demo site', formName: 'Contact', project: 'Demo site', receivedAt: '2026-11-17T10:00:00.000Z',
    fields: [{ label: 'Name', value: 'Jane <script>alert(1)</script>' }, { label: 'A very long field label that goes on and on', value: longUrl }, { label: 'Message', value: 'Line one\nLine two' }], url: 'https://cms.example.com/admin/p/x/submissions/contact/abc', brand }),
  'form-submitted-hidden': t.formSubmissionEmail({ to: 'sales@example.com', subject: 'New submission: Contact · Demo site', formName: 'Contact', project: 'Demo site', receivedAt: '2026-11-17T10:00:00.000Z', fields: [], url: 'https://cms.example.com/admin/p/x/submissions/contact/abc' }),
  test: t.testEmail({ to: ['a@example.com'], project: 'Demo site', provider: 'Postmark', publicUrl: 'https://cms.example.com' }),
  'test-instance': t.testEmail({ to: ['a@example.com'], project: null, provider: 'smtp', publicUrl: 'https://cms.example.com' }),
  'automation-alert': t.automationAlertEmail({ to: 'a@example.com', project: 'Demo site', automation: 'Lead routing', failures: 3, error: 'http_failed: example.com answered 500', runId: 'run_123', url: 'https://cms.example.com/admin/p/x/automations/lead' }),
  'automation-paused': t.automationPausedEmail({ to: 'a@example.com', project: 'Demo site', automation: 'Lead routing', reason: 'Jane Doe left the project.', url: 'https://cms.example.com/admin/p/x/automations/lead' }),
  'backups-failed': t.serverBackupFailedEmail({ to: 'a@example.com', error: 'ENOSPC: no space left on device', url: 'https://cms.example.com/admin/backups', server: 'https://cms.example.com' }),
  'analytics-alert': t.analyticsAlertEmail({ to: 'a@example.com', project: 'Demo site', projectId: 'p1', kind: 'fired', label: 'Error rate', rule: 'errors', measure: 'Error rate over the last 15 min: 12% (threshold 5%)', time: '2026-11-17T10:00:00.000Z', url: 'https://cms.example.com/admin/p/p1/production/analytics/alerts' }),
  'analytics-resolved': t.analyticsAlertEmail({ to: 'a@example.com', project: 'Demo site', projectId: 'p1', kind: 'resolved', label: 'Error rate', rule: 'errors', measure: 'Error rate over the last 15 min: 1% (threshold 5%)', time: '2026-11-17T10:30:00.000Z', url: 'https://cms.example.com/admin/p/p1/production/analytics/alerts' }),
  'comment-mention': t.commentEmail({ to: 'a@example.com', reason: 'mention', by: 'Jane Doe', what: 'Handbook page', title: 'Onboarding & the "first week" guide', project: 'Demo site', url: 'https://cms.example.com/admin/p/p1/production/content/handbook/onboarding?comment=cmt_1', manage: 'https://cms.example.com/admin/account/notifications', brand }),
  'comment-reply-private': t.commentEmail({ to: 'a@example.com', reason: 'reply', by: 'Jane Doe', what: 'Memo', title: 'Board memo', project: 'Demo site', url: 'https://cms.example.com/admin/p/p1/production/content/memo/m1?comment=cmt_2', manage: 'https://cms.example.com/admin/account/notifications' }),
  'page-mention': t.mentionEmail({ to: 'a@example.com', by: 'Jane Doe', what: 'Handbook page', title: 'Launch & "rollout" plan', project: 'Demo site', url: 'https://cms.example.com/admin/p/p1/production/content/handbook/launch?block=b1', manage: 'https://cms.example.com/admin/account/notifications', brand }), // TES-482 (N3)
  'note-updated': t.noteEmail({ to: 'a@example.com', kind: 'updated', by: 'Jane Doe', title: 'Launch & "rollout" checklist', project: 'Demo site', url: 'https://cms.example.com/admin/p/p1/production/notes/note-1', excerpt: 'Check the images', count: 3, manage: 'https://cms.example.com/admin/account/notifications', brand }), // TES-586
  'note-reminder': t.noteEmail({ to: 'a@example.com', kind: 'reminder', by: null, title: 'Launch checklist', project: 'Demo site', url: 'https://cms.example.com/admin/p/p1/production/notes/note-1', reminder: 'Walk through it', manage: 'https://cms.example.com/admin/account/notifications' }), // TES-586
  'analytics-test': t.analyticsAlertEmail({ to: 'a@example.com', project: 'Demo site', projectId: 'p1', kind: 'test', label: 'Test alert', rule: 'test', measure: '', time: '2026-11-17T10:00:00.000Z', url: 'https://cms.example.com/admin/p/p1/production/analytics/alerts' }),
  // TES-530: the security notices link to Account › Sessions; mail a person can turn off links to Account › Notifications.
  'security-notice-link': t.securityNoticeEmail({ to: 'a@example.com', event: 'Your password was changed', detail: 'The password of your Separe account was changed and your other sessions were signed out.', url: 'https://cms.example.com/admin/account/sessions' }),
  'submission-assigned': t.submissionAssignedEmail({ to: 'a@example.com', form: 'Contact', project: 'Demo site', count: 3, by: 'Jane Doe', url: 'https://cms.example.com/admin/p/p1/production/submissions/contact?assignee=me', brand, manage: 'https://cms.example.com/admin/account/notifications' }),
  'approval-waiting': t.approvalWaitingEmail({ to: 'a@example.com', project: longName, automation: 'Publish review', title: 'Publish “Spring sale” on the homepage', dueAt: '2026-11-24T10:00:00.000Z', url: 'https://cms.example.com/admin/p/p1/production/tasks/task_1', brand, manage: 'https://cms.example.com/admin/account/notifications' }),
  'agent-call-waiting': t.agentCallWaitingEmail({ to: 'a@example.com', organization: longName, agent: 'Claude Code · Laptop', tool: 'Create a project', expiresAt: '2026-12-10T10:00:00.000Z', url: 'https://cms.example.com/admin/organizations/o1/settings/approvals', manage: 'https://cms.example.com/admin/account/notifications' }), // TES-694
  'agent-call-waiting-instance': t.agentCallWaitingEmail({ to: 'a@example.com', organization: null, agent: 'Laptop & "agent"', tool: 'Create an organization', expiresAt: '2026-12-10T10:00:00.000Z', url: 'https://cms.example.com/admin/instance/approvals' }), // TES-694
  'agent-call-waiting-project': t.agentCallWaitingEmail({ to: 'a@example.com', organization: null, project: 'Demo site', agent: 'Claude Code · Laptop', tool: 'Publish', expiresAt: '2026-12-10T10:00:00.000Z', url: 'https://cms.example.com/admin/p/p1/production/tasks?tab=requests', brand, manage: 'https://cms.example.com/admin/account/notifications' }), // TES-719
  'approval-waiting-hidden': t.approvalWaitingEmail({ to: 'a@example.com', project: 'Demo site', automation: 'Publish review', title: null, dueAt: null, url: 'https://cms.example.com/admin/p/p1/production/tasks/task_1', manage: 'https://cms.example.com/admin/account/notifications' }),
  'publish-failed-hidden': t.publishFailedEmail({ to: 'a@example.com', project: 'Demo site', action: 'unpublish', what: 'a document', error: null, url: 'https://cms.example.com/admin/p/p1/production/tasks?tab=schedules', manage: 'https://cms.example.com/admin/account/notifications' }),
  'agent-run-waiting': t.agentRunEmail({ to: 'a@example.com', project: 'Demo site', agent: 'SEO reviewer', status: 'waiting', error: null, proposals: 0, writes: 0, url: 'https://cms.example.com/admin/p/p1/production/tasks', manage: 'https://cms.example.com/admin/account/notifications' }), // TES-551 (M2)
  'agent-run-failed': t.agentRunEmail({ to: 'a@example.com', project: 'Demo site', agent: 'SEO & content reviewer', status: 'failed', error: 'The run spent its budget (0.5100 of 0.50 USD)', proposals: 1, writes: 3, url: 'https://cms.example.com/admin/p/p1/production/ai/runs/run_1', brand }),
  'agent-run-stopped': t.agentRunEmail({ to: 'a@example.com', project: 'Demo site', agent: 'Writer', status: 'failed', stopped: true, error: 'Stopped at the output limit (12,000 tokens per model call) before the task was finished', proposals: 0, writes: 2, url: 'https://cms.example.com/admin/p/p1/production/settings/ai/calls/run_1', manage: 'https://cms.example.com/admin/account/notifications' }), // TES-932
  'publish-failed': t.publishFailedEmail({ to: 'a@example.com', project: 'Demo site', action: 'publish', what: '“Spring sale”', error: 'Field title is required', url: 'https://cms.example.com/admin/p/p1/production/tasks?tab=schedules', manage: 'https://cms.example.com/admin/account/notifications' }),
  'token-expiring': t.tokenExpiringEmail({ to: 'a@example.com', label: 'Claude Desktop', what: 'personal agent token', place: 'your account', expiresAt: '2026-11-27T10:00:00.000Z', url: 'https://cms.example.com/admin/account/connections', manage: 'https://cms.example.com/admin/account/notifications' }),
  'disk-low': t.diskLowEmail({ to: 'a@example.com', server: 'https://cms.example.com', host: 'web-1', free: '1.4 GB', total: '40.0 GB', percent: '3.5%', path: '/var/lib/separe/data', url: 'https://cms.example.com/admin/instance/database', manage: 'https://cms.example.com/admin/account/notifications' }),
  // TES-530 (0.77): the one-click unsubscribe link in the footer, the daily digest and the new notices.
  'approval-waiting-unsubscribe': t.approvalWaitingEmail({ to: 'a@example.com', project: 'Demo site', automation: 'Publish review', title: null, dueAt: null, url: 'https://cms.example.com/admin/p/p1/production/tasks/task_1',
    manage: { settings: 'https://cms.example.com/admin/account/notifications', unsubscribe: `https://cms.example.com/v1/email/unsubscribe/${'a'.repeat(30)}.${'b'.repeat(43)}` } }),
  digest: t.digestEmail({ to: 'a@example.com', server: 'https://cms.example.com', since: '19 Nov 2026, 08:00 (Europe/Bratislava)', more: 3, url: 'https://cms.example.com/admin/',
    items: [
      { label: 'Comment mentions · Demo site', text: 'Jane Doe mentioned you in a comment on “Onboarding & the <script>alert(1)</script> guide” (Handbook page)', url: 'https://cms.example.com/admin/p/p1/production/content/handbook/onboarding?comment=cmt_1' },
      { label: `Approvals · ${longName}`, text: '“Publish review” waits for your decision', url: 'https://cms.example.com/admin/p/p1/production/tasks/task_1' },
      { label: 'Submission assignments · Demo site', text: 'Jane Doe assigned 3 Contact submissions to you', url: longUrl },
    ], manage: { settings: 'https://cms.example.com/admin/account/notifications', unsubscribe: `https://cms.example.com/v1/email/unsubscribe/${'a'.repeat(30)}.${'b'.repeat(43)}` } }),
  'webhook-failing': t.webhookFailingEmail({ to: 'a@example.com', project: longName, webhook: 'Vercel deploy <script>alert(1)</script>', dataset: 'production', since: '2026-11-19T07:12:00.000Z', failures: 14, lastStatus: 502, disabled: false,
    url: 'https://cms.example.com/admin/p/p1/production/settings/api/webhooks?hook=whk_1', brand, manage: { settings: 'https://cms.example.com/admin/account/notifications', unsubscribe: 'https://cms.example.com/v1/email/unsubscribe/x.y' } }),
  'webhook-failing-disabled': t.webhookFailingEmail({ to: 'a@example.com', project: 'Demo site', webhook: 'Search index', dataset: 'staging', since: '2026-11-19T07:12:00.000Z', failures: 50, lastStatus: null, disabled: true,
    url: 'https://cms.example.com/admin/p/p1/staging/settings/api/webhooks?hook=whk_2', manage: 'https://cms.example.com/admin/account/notifications' }),
  'approval-reminder': t.approvalReminderEmail({ to: 'a@example.com', project: 'Demo site', automation: 'Publish review', title: 'Publish “Spring sale” on the homepage', dueAt: '2026-11-24T10:00:00.000Z', url: 'https://cms.example.com/admin/p/p1/production/tasks/task_1', brand, manage: 'https://cms.example.com/admin/account/notifications' }),
  'approval-reminder-hidden': t.approvalReminderEmail({ to: 'a@example.com', project: 'Demo site', automation: 'Publish review', title: null, dueAt: '2026-11-24T10:00:00.000Z', url: 'https://cms.example.com/admin/p/p1/production/tasks/task_1', manage: 'https://cms.example.com/admin/account/notifications' }),
  'server-update-rolled-back': t.serverUpdateEmail({ to: 'a@example.com', server: 'https://cms.example.com', outcome: 'rolled_back', version: '0.201.0', from: '0.200.0', message: 'The update to 0.201.0 was rolled back (Separe 0.201.0 did not answer /healthz in time); Separe 0.200.0 runs with the database of the backup.', url: 'https://cms.example.com/admin/instance/updates', manage: 'https://cms.example.com/admin/account/notifications' }), // TES-775
  'security-release': t.securityReleaseEmail({ to: 'a@example.com', server: 'https://cms.example.com', current: '0.76.0', version: '0.78.2', versions: ['0.78.2', '0.77.1'],
    fixes: [{ version: '0.78.2', fixes: ['An agent could restore a deleted comment without approval, by adding `dryRun: true`', 'Provider errors do not name the server\'s account'] }, { version: '0.77.1', fixes: ['Tokens are hashed'] }], url: 'https://cms.example.com/admin/instance/updates', manage: 'https://cms.example.com/admin/account/notifications' }),
  'certificate-expiring': t.certificateExpiringEmail({ to: 'a@example.com', host: 'cms.example.com', validTo: '2026-11-29T23:59:59.000Z', days: 9, url: 'https://cms.example.com/admin/instance/site', manage: 'https://cms.example.com/admin/account/notifications' }),
  'certificate-expired': t.certificateExpiringEmail({ to: 'a@example.com', host: 'cms.example.com', validTo: '2026-11-19T23:59:59.000Z', days: 0, url: 'https://cms.example.com/admin/instance/site', manage: 'https://cms.example.com/admin/account/notifications' }),
  'domain-moved': t.domainMovedEmail({ to: 'a@example.com', host: 'cms.example.com', machine: 'web-1', addresses: ['198.51.100.20', '2001:db8:ffff:ffff:ffff:ffff:ffff:1'], serverIps: ['203.0.113.7', '2001:db8::7'], url: 'https://cms.example.com/admin/instance/site', manage: 'https://cms.example.com/admin/account/notifications' }),
  'domain-moved-none': t.domainMovedEmail({ to: 'a@example.com', host: 'cms.example.com', machine: 'web-1', addresses: [], serverIps: ['203.0.113.7'], url: 'https://cms.example.com/admin/instance/site', manage: 'https://cms.example.com/admin/account/notifications' }),
  // 2026-12-01: the Details block (src/email/details.ts): a connected app and a new sign-in, with a hostile user agent.
  'security-notice-connected': t.securityNoticeEmail({ to: 'a@example.com', event: 'Claude Code was connected to your account and can administer', url: 'https://cms.example.com/admin/account/connections', buttonLabel: 'Review your connections',
    detail: 'Claude Code was connected to your Separe account with OAuth and can administer. It acts as you until it expires or is revoked.', ifNotYou: 'If this was not you, change your password: that signs out every session and revokes your agent tokens and connected apps.',
    details: emailDetails({ at: Date.parse('2026-12-01T14:03:12.000Z'), timeZone: 'Europe/Bratislava', account: 'a@example.com', by: 'a@example.com', via: 'Studio', ip: '203.0.113.7', country: 'SK', server: 'https://cms.example.com',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 <script>alert(1)</script>',
      more: [{ label: 'App', value: 'Claude Code, OAuth connection' }, { label: 'Reach', value: 'The whole server (instance scope); your own permissions' }, { label: 'Can administer', value: 'Yes' }] }) }),
  'new-sign-in': t.securityNoticeEmail({ to: 'a@example.com', event: 'New sign-in to your Separe account', url: 'https://cms.example.com/admin/account/sessions',
    detail: 'There was a new sign-in to your Separe account on cms.example.com from Safari on iOS (phone) in Slovakia. Your account has not signed in from this device before.',
    ifNotYou: 'If this was you, there is nothing to do. If it was not, change your password now, which signs out your other sessions, and sign out any session you do not know in Account › Sessions.',
    details: emailDetails({ at: Date.parse('2026-12-01T14:03:12.000Z'), account: 'a@example.com', via: 'Studio', method: 'magic_link+totp', ip: '2001:db8:85a3::8a2e:370:7334', country: 'SK', server: 'https://cms.example.com',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', more: [{ label: 'New for this account', value: 'Device (browser and system)' }] }) }),
  'quota-near': t.quotaNearEmail({ to: 'a@example.com', organization: 'Acme', quota: 'storage', used: '9.2 GB', limit: '10.0 GB', percent: '92%', effect: 'new uploads are refused', url: 'https://cms.example.com/admin/organizations/o1/settings/usage', manage: 'https://cms.example.com/admin/account/notifications' }),
  // TES-925: the organization's backup policy, with a hostile project name.
  'sign-in-alert': t.signInAlertEmail({ to: 'a@example.com', server: 'https://cms.example.com', failures: 42, minutes: 10, accounts: 7, addresses: 3, url: 'https://cms.example.com/admin/instance/traffic/sign-ins?action=auth.login_failed', manage: 'https://cms.example.com/admin/account/notifications' }),
  'sign-in-alert-account': t.signInAlertEmail({ to: 'a@example.com', server: 'https://cms.example.com', account: 'ana@example.com', failures: 15, minutes: 10, accounts: 1, addresses: 1, url: 'https://cms.example.com/admin/instance/traffic/sign-ins?user=usr_1', manage: 'https://cms.example.com/admin/account/notifications' }),
  'sign-in-alert-organization': t.signInAlertEmail({ to: 'a@example.com', server: 'https://cms.example.com', organization: 'Acme & "Partners"', account: 'ana@example.com', failures: 15, minutes: 10, accounts: 1, addresses: 2, url: 'https://cms.example.com/admin/organizations/org1/settings/sign-ins?user=usr_1', manage: 'https://cms.example.com/admin/account/notifications' }),
  'organization-backups': t.organizationBackupsEmail({ to: 'a@example.com', organization: 'Acme', more: 2, url: 'https://cms.example.com/admin/organizations/org1/settings/backups', manage: 'https://cms.example.com/admin/account/notifications',
    projects: [{ name: 'Shop <b>team</b>', status: 'failing', lastSuccess: '2026-11-18 02:14 UTC', error: 'offsite: s3 PUT → HTTP 403' }, { name: 'Blog', status: 'late', lastSuccess: null, error: null }] }),
}

/** Markup without comments (Outlook's conditional blocks open and close inside them). */
const uncommented = (h: string) => h.replace(/<!--[\s\S]*?-->/g, '')

/** The client quirks the layout must respect. Returns the problems found (empty = fine). */
function lint(m: EmailMessage): string[] {
  const h = m.html ?? ''
  const out: string[] = []
  const need = (ok: boolean, what: string) => { if (!ok) out.push(what) }
  need(/^<!doctype html>\n<html lang="en" dir="ltr"/.test(h), 'doctype and <html lang dir>')
  need(/<meta charset="utf-8">/.test(h) && /<meta name="viewport"/.test(h), 'charset and viewport metas')
  need(/<meta name="color-scheme" content="light dark">/.test(h) && /<meta name="supported-color-schemes" content="light dark">/.test(h), 'color-scheme metas')
  need(/@media \(prefers-color-scheme:dark\)/.test(h) && /\[data-ogsc\]/.test(h) && /\[data-ogsb\]/.test(h), 'dark mode rules (prefers-color-scheme, Outlook.com)')
  need(/<title>[^<]+<\/title>/.test(h), '<title>')
  need(/<body[^>]*>\n<div style="display:none;[^"]*mso-hide:all[^"]*">[^<]+&#8199;/.test(h), 'hidden, padded preheader first in <body>')
  need(/<!--\[if mso\]><table role="presentation" align="center" width="520"/.test(h), 'fixed-width ghost table for Outlook')
  const style = /<style>([\s\S]*?)<\/style>/.exec(h)?.[1] ?? ''
  need(style.length < 4000, '<style> stays small (Gmail drops oversized blocks)')
  need(Buffer.byteLength(h) < 100_000, 'under Gmail\'s 102 KB clipping')
  need(!/<(script|link|iframe|form|object|embed|video|audio|svg)\b/i.test(h), 'no scripts, external stylesheets, forms or embeds')
  need(!/url\(|@import|@font-face/i.test(h), 'no CSS resources')
  need(!/display:\s*(flex|grid)|position:|float:/i.test(uncommented(h)), 'no flex, grid, positioning or floats')
  for (const tag of h.matchAll(/<table\b[^>]*>/g)) {
    need(/role="presentation"/.test(tag[0]), `layout table without role="presentation": ${tag[0].slice(0, 60)}`)
    need(!/style="[^"]*(max-width|padding)/.test(tag[0]), `Outlook ignores max-width and padding on <table>: ${tag[0].slice(0, 60)}`)
  }
  for (const img of h.matchAll(/<img\b[^>]*>/g)) {
    need(/\salt="[^"]+"/.test(img[0]), 'image without alt text')
    need(/\ssrc="https:\/\//.test(img[0]), 'image not over https')
    need(/\sheight="\d+"/.test(img[0]), 'image without an HTML height')
  }
  const hrefs = [...h.matchAll(/<a\b[^>]*href="([^"]*)"/g)].map((x) => x[1].replace(/&amp;/g, '&'))
  for (const href of hrefs) need(/^(https?:\/\/|mailto:)/.test(href), `unsafe link ${href}`)
  for (const href of new Set(hrefs)) need(m.text.includes(href), `the text part lacks the link ${href}`)
  need(!/<[a-z][^>]*>/i.test(m.text.replace(/<b>team<\/b>|<script>alert\(1\)<\/script>/g, '')), 'no markup in the text part')
  // Every element the layout opens is closed (outside Outlook's conditional comments).
  const body = uncommented(h)
  for (const tag of ['table', 'tr', 'td', 'div', 'p', 'a', 'h1']) {
    const open = (body.match(new RegExp(`<${tag}\\b`, 'g')) ?? []).length
    const close = (body.match(new RegExp(`</${tag}>`, 'g')) ?? []).length
    need(open === close, `<${tag}> opened ${open}, closed ${close}`)
  }
  need(!/<script>alert/.test(h), 'values are escaped')
  return out
}

test('every template passes the mail-client checks', () => {
  for (const [name, m] of Object.entries(TEMPLATES)) assert.deepEqual(lint(m), [], name)
})

test('every template matches its snapshot (HTML and text)', () => {
  const update = process.env.UPDATE_SNAPSHOTS === '1'
  mkdirSync(FIXTURES, { recursive: true })
  for (const [name, m] of Object.entries(TEMPLATES)) {
    const snap = `subject: ${m.subject}\ntag: ${m.tag}\nto: ${[m.to].flat().join(', ')}\n\n${m.text}`
    for (const [file, body] of [[`${name}.html`, m.html ?? ''], [`${name}.txt`, snap]] as const) {
      const path = join(FIXTURES, file)
      if (update || !existsSync(path)) { writeFileSync(path, body); continue }
      assert.equal(body, readFileSync(path, 'utf8'), `${file} changed: review the diff, then run UPDATE_SNAPSHOTS=1 node --test test/email-templates.test.ts`)
    }
  }
})

test('links: only http(s) and mailto are linked; branding cannot inject markup', () => {
  assert.equal(t.safeLink('https://x.test/a'), 'https://x.test/a')
  assert.equal(t.safeLink(' mailto:a@x.test '), 'mailto:a@x.test')
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', '//x.test', 'https://x.test/a b', 'https://x.test/\u0000']) assert.equal(t.safeLink(bad), null, bad)
  const m = t.automationEmail({ to: 'a@x.test', subject: 's', heading: 'h', text: 't', button: { label: 'Go', url: 'javascript:alert(1)' }, project: 'P', automation: 'A',
    brand: { name: '"><img src=x onerror=alert(1)>', logoUrl: 'https://x.test/l.png" onerror="alert(1)', accentColor: 'red;background:url(x)' } })
  assert.doesNotMatch(m.html!, /javascript:|<img src=x|onerror="|url\(x\)/)
  assert.match(m.html!, /&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;<\/div>/) // the name is text
  assert.doesNotMatch(m.html!, /<img/) // a logo URL with a quote is not used
  assert.doesNotMatch(m.text, /javascript:/)
  assert.doesNotMatch(m.html!, /Go<\/a>/) // no button without a safe link
  const accent = t.automationEmail({ to: 'a@x.test', subject: 's', heading: 'h', text: 't', button: { label: 'Go', url: 'https://x.test' }, project: 'P', automation: 'A', brand: { accentColor: 'red;background:url(x)' } })
  assert.match(accent.html!, /bgcolor="#2B3FD8"/) // an invalid accent falls back to the default
  // Outlook shows the name instead of the logo (it ignores the CSS size of images).
  const branded = TEMPLATES['form-submitted'].html!
  assert.match(branded, /<!--\[if mso\]><div class="sp-h"[^>]*>Acme &amp; Co<\/div><!\[endif\]--><!--\[if !mso\]><!--><img src="https:\/\/cdn\.example\.com\/logo\.png" alt="Acme &amp; Co"/)
  assert.match(branded, /color:#18181b;text-decoration:none;border-radius:8px;mso-padding-alt:0">Open in Submissions/) // dark text on a light accent
})

// ------------------------------------------------------------------------------------------------ provider adapters

interface Seen { path: string; headers: Record<string, string | string[] | undefined>; body: string }
async function mock(answer: (s: Seen) => { status?: number; json?: unknown; headers?: Record<string, string> }) {
  const seen: Seen[] = []
  const srv = createServer((req, res) => {
    let b = ''
    req.on('data', (c) => (b += c))
    req.on('end', () => {
      const s = { path: req.url!, headers: req.headers, body: b }
      seen.push(s)
      const a = answer(s)
      res.writeHead(a.status ?? 200, { 'content-type': 'application/json', ...(a.headers ?? {}) }).end(JSON.stringify(a.json ?? {}))
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  return { seen, base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }
}

const MSG: EmailMessage & { from: string } = { from: 'Kaviareň Žilina <hello@acme.test>', to: ['a@x.test', 'b@x.test'], subject: 'Hi', text: 'Text', html: '<p>Html</p>', replyTo: 'Ján <reply@acme.test>', tag: 'form.submitted', headers: { 'X-Separe-Original-To': 'c@x.test' } }

test('each provider adapter sends the request shape of its current API docs', async () => {
  const m = await mock((s) => ({
    json: s.path === '/emails' ? { id: 're_1' } : s.path === '/email' ? { MessageID: 'pm_1', ErrorCode: 0 } : s.path.startsWith('/v2/email') ? { MessageId: 'ses_1' }
      : s.path.startsWith('/v3/mg.') ? { id: '<mg_1@acme.test>', message: 'Queued' } : s.path === '/v3/smtp/email' ? { messageId: '<br_1@acme.test>' } : {},
    headers: (s.path === '/v3/mail/send' ? { 'x-message-id': 'sg_1' } : {}) as Record<string, string>, status: s.path === '/v3/mail/send' ? 202 : s.path === '/v3/smtp/email' ? 201 : 200,
  }))
  try {
    // Resend: POST /emails, Bearer, reply_to, headers, tags [{ name, value }] (ASCII letters, digits, _ and -), Idempotency-Key.
    assert.equal((await new ResendTransport('re_key', m.base).send(MSG, { idempotencyKey: 'k1' })).id, 're_1')
    const re = JSON.parse(m.seen[0].body)
    assert.equal(m.seen[0].headers.authorization, 'Bearer re_key')
    assert.equal(m.seen[0].headers['idempotency-key'], 'k1')
    assert.deepEqual(re, { from: MSG.from, to: MSG.to, subject: 'Hi', text: 'Text', html: '<p>Html</p>', reply_to: MSG.replyTo, headers: MSG.headers, tags: [{ name: 'separe-tag', value: 'form_submitted' }] })
    // Postmark: POST /email, X-Postmark-Server-Token, comma-joined To, Headers [{ Name, Value }], Tag, MessageStream.
    assert.equal((await new PostmarkTransport('pm', 'outbound', m.base).send(MSG)).id, 'pm_1')
    assert.equal(m.seen[1].headers['x-postmark-server-token'], 'pm')
    assert.deepEqual(JSON.parse(m.seen[1].body), { From: MSG.from, To: 'a@x.test, b@x.test', ReplyTo: MSG.replyTo, Subject: 'Hi', TextBody: 'Text', HtmlBody: '<p>Html</p>', MessageStream: 'outbound', Tag: 'form.submitted', Headers: [{ Name: 'X-Separe-Original-To', Value: 'c@x.test' }] })
    // SES v2: SigV4, Content.Simple with Headers, EmailTags; a non-ASCII display name as an RFC 2047 encoded word.
    assert.equal((await new SesTransport({ region: 'eu-central-1', accessKeyId: 'AKID', secretAccessKey: 'secret', configurationSet: 'cs', baseUrl: m.base }).send(MSG)).id, 'ses_1')
    assert.equal(m.seen[2].path, '/v2/email/outbound-emails')
    assert.match(String(m.seen[2].headers.authorization), /^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/eu-central-1\/ses\/aws4_request/)
    const ses = JSON.parse(m.seen[2].body)
    assert.equal(ses.FromEmailAddress, `=?UTF-8?B?${Buffer.from('Kaviareň Žilina').toString('base64')}?= <hello@acme.test>`)
    assert.deepEqual(ses.ReplyToAddresses, [`=?UTF-8?B?${Buffer.from('Ján').toString('base64')}?= <reply@acme.test>`])
    assert.deepEqual(ses.Destination, { ToAddresses: MSG.to })
    assert.deepEqual(ses.Content.Simple.Headers, [{ Name: 'X-Separe-Original-To', Value: 'c@x.test' }])
    assert.deepEqual(ses.EmailTags, [{ Name: 'separe-tag', Value: 'form_submitted' }])
    assert.equal(ses.ConfigurationSetName, 'cs')
    // Mailgun: form-encoded, Basic api:KEY, repeated `to`, h:Reply-To, h:X-…, o:tag (ASCII, at most 128 characters).
    assert.equal((await new MailgunTransport('mg_key', 'mg.acme.test', 'eu', m.base).send({ ...MSG, tag: `ž${'t'.repeat(200)}` })).id, 'mg_1@acme.test')
    const mg = new URLSearchParams(m.seen[3].body)
    assert.equal(m.seen[3].path, '/v3/mg.acme.test/messages')
    assert.equal(m.seen[3].headers.authorization, `Basic ${Buffer.from('api:mg_key').toString('base64')}`)
    assert.deepEqual(mg.getAll('to'), MSG.to)
    assert.equal(mg.get('h:Reply-To'), MSG.replyTo)
    assert.equal(mg.get('h:X-Separe-Original-To'), 'c@x.test')
    assert.equal(mg.get('o:tag'), `_${'t'.repeat(127)}`)
    // SendGrid: personalizations, from/reply_to objects, text/plain before text/html, categories, the id in X-Message-Id.
    assert.equal((await new SendgridTransport('SG.key', m.base).send(MSG)).id, 'sg_1')
    assert.deepEqual(JSON.parse(m.seen[4].body), { personalizations: [{ to: [{ email: 'a@x.test' }, { email: 'b@x.test' }] }], from: { email: 'hello@acme.test', name: 'Kaviareň Žilina' }, reply_to: { email: 'reply@acme.test', name: 'Ján' },
      subject: 'Hi', content: [{ type: 'text/plain', value: 'Text' }, { type: 'text/html', value: '<p>Html</p>' }], categories: ['form.submitted'], headers: MSG.headers })
    // Brevo: api-key header, sender/to/replyTo objects, textContent + htmlContent, tags, headers.
    assert.equal((await new BrevoTransport('xkeysib', m.base).send(MSG)).id, 'br_1@acme.test')
    assert.equal(m.seen[5].headers['api-key'], 'xkeysib')
    assert.deepEqual(JSON.parse(m.seen[5].body), { sender: { email: 'hello@acme.test', name: 'Kaviareň Žilina' }, to: [{ email: 'a@x.test' }, { email: 'b@x.test' }], replyTo: { email: 'reply@acme.test', name: 'Ján' },
      subject: 'Hi', textContent: 'Text', htmlContent: '<p>Html</p>', tags: ['form.submitted'], headers: MSG.headers })
  } finally { m.close() }
})

test('provider errors: a Resend request still running with the same idempotency key is retried, other 4xx are permanent', async () => {
  let name = 'concurrent_idempotent_requests'
  const m = await mock(() => ({ status: 409, json: { statusCode: 409, name, message: 'Same idempotency key' } }))
  try {
    const send = () => new ResendTransport('re', m.base).send(MSG, { idempotencyKey: 'k' }).then(() => null, (e: EmailSendError) => e)
    const busy = await send()
    assert.ok(busy instanceof EmailSendError)
    assert.equal(busy.permanent, false)
    assert.equal(busy.code, 'email_send_failed')
    name = 'invalid_idempotent_request'
    const reused = await send()
    assert.equal(reused?.permanent, true)
    assert.equal(reused?.code, 'email_rejected')
  } finally { m.close() }
})

test('forms refuse more notification recipients than a message can carry', () => {
  const many = Array.from({ length: 51 }, (_, i) => `r${i}@x.test`)
  const issues = checkFormSettings({ notify: { emails: many } }, 'settings.forms.contact')
  assert.ok(issues.some((i: { message: string }) => /at most 50 addresses/.test(i.message)), JSON.stringify(issues))
  assert.deepEqual(checkFormSettings({ notify: { emails: many.slice(0, 50) } }, 'settings.forms.contact'), [])
})
