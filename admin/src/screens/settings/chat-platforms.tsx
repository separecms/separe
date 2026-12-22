// TES-833: what differs between the chat platforms in Settings › Notifications › Chat app: the credentials, the setup
// steps and the words. The server's side is one adapter per platform (src/chat/<platform>.ts).
import type { ReactNode } from 'react'
import type { ChatConnection, ChatCredentialField, ChatPlatform } from '@/lib/chat'

export interface CredentialField {
  name: ChatCredentialField
  label: string
  /** In a sentence: "Add the <noun> first". */
  noun: string
  secret?: boolean
  /** A whole file: a text area. */
  long?: boolean
  placeholder: string
  help: string
  /** What the stored secret belongs to (the account, the workspace). */
  storedFor?: (c: ChatConnection) => string | null | undefined
}
interface PlatformInfo {
  title: string
  fields: CredentialField[]
  /** Fields that may bring another app: the linked accounts are unlinked when they change. */
  relinkOn: ChatCredentialField[]
  steps: ReactNode[]
  eventsHelp: string
  manifestHelp?: string
  shared: string
  sharedNote?: string
  testHelp: string
  spaceLabel: string
  spaceExample: string
}
const B = ({ children }: { children: ReactNode }) => <span className="font-medium">{children}</span>

export const PLATFORMS: Record<ChatPlatform, PlatformInfo> = {
  google_chat: {
    title: 'Google Chat',
    fields: [
      { name: 'projectNumber', label: 'Cloud project number', noun: 'Cloud project number', placeholder: '123456789012', help: 'On the dashboard of the Google Cloud project.' },
      { name: 'serviceAccountKey', label: 'Service account key', noun: 'service account key', secret: true, long: true, placeholder: 'Paste the JSON key file: { "type": "service_account", "client_email": …, "private_key": … }', help: 'The JSON key file of the app\'s service account.', storedFor: (c) => c.clientEmail },
    ],
    relinkOn: ['projectNumber'],
    steps: [
      <>In the Google Cloud console, pick or create a project and enable the <B>Google Chat API</B>.</>,
      <>Under <B>IAM › Service accounts</B>, create a service account, then <B>Keys › Add key › JSON</B>. Paste the file below.</>,
      <>In the Chat API's <B>Configuration</B>: name the app, choose <B>HTTP endpoint URL</B> and paste the events URL, and set the authentication audience to <B>Project number</B>.</>,
      <>Copy the <B>project number</B> from the project's dashboard into the field below, save, and test.</>,
    ],
    eventsHelp: 'Paste it as the HTTP endpoint URL in the Google Chat API\'s configuration (Google Cloud console). Google signs every request; the server checks it.',
    shared: 'Answer in shared spaces',
    testHelp: 'Checks the key with Google. With a space (spaces/…, the app added to it), it also posts a test message there.',
    spaceLabel: 'Space for a test message', spaceExample: 'spaces/AAAA…',
  },
  slack: {
    title: 'Slack',
    fields: [
      { name: 'signingSecret', label: 'Signing secret', noun: 'signing secret', secret: true, placeholder: '32 letters and digits', help: 'The app\'s Basic Information › App Credentials.' },
      { name: 'botToken', label: 'Bot token', noun: 'bot token', secret: true, placeholder: 'xoxb-…', help: 'The app\'s OAuth & Permissions, after it is installed to your workspace.', storedFor: (c) => (c.teamName ? `the workspace ${c.teamName}` : null) },
    ],
    relinkOn: ['signingSecret'],
    steps: [
      <>At api.slack.com/apps choose <B>Create New App › From a manifest</B>, pick your workspace and paste the app manifest below.</>,
      <>Choose <B>Install to Workspace</B> and allow it.</>,
      <>Copy the <B>Signing Secret</B> (Basic Information) and the <B>Bot User OAuth Token</B> (OAuth & Permissions) into the fields below and save.</>,
      <>In the app's <B>Event Subscriptions</B>, choose <B>Retry</B> next to the Request URL, so Slack verifies it now that the secret is saved. Then test.</>,
    ],
    eventsHelp: 'The app manifest carries it already: as the Request URL of Event Subscriptions and of Interactivity. Slack signs every request; the server checks it.',
    manifestHelp: 'Slack creates the app from it: its name, scopes, events and buttons.',
    shared: 'Answer in channels',
    sharedNote: 'Channels shared with other organizations never get answers.',
    testHelp: 'Checks the bot token with Slack. With a channel id (the app invited to it), it also posts a test message there.',
    spaceLabel: 'Channel for a test message', spaceExample: 'C0123456789',
  },
  teams: {
    title: 'Microsoft Teams',
    fields: [
      { name: 'appId', label: 'Microsoft App ID', noun: 'app ID', placeholder: '00000000-0000-0000-0000-000000000000', help: 'The Azure Bot\'s Configuration.' },
      { name: 'tenantId', label: 'Tenant ID', noun: 'tenant ID', placeholder: '00000000-0000-0000-0000-000000000000', help: 'App Tenant ID in the same place. Only this organization gets answers.' },
      { name: 'clientSecret', label: 'Client secret', noun: 'client secret', secret: true, placeholder: 'The secret\'s value', help: 'The value of a client secret of the app registration, not its Secret ID.' },
    ],
    relinkOn: ['appId', 'tenantId'],
    steps: [
      <>In the Azure portal create an <B>Azure Bot</B> of the type <B>Single Tenant</B> with a new Microsoft App ID.</>,
      <>In the bot's <B>Configuration</B>, paste the events URL as the <B>Messaging endpoint</B>. Copy the app ID and the tenant ID into the fields below.</>,
      <>Choose <B>Manage Password</B>, add a client secret and paste its value below. Save.</>,
      <>In the bot's <B>Channels</B>, add <B>Microsoft Teams</B>.</>,
      <>Put the app manifest (shown once the app ID is saved) with two icons into a zip file, and upload it in the <B>Teams admin center</B> or in Teams under <B>Apps › Manage your apps</B>. Then test.</>,
    ],
    eventsHelp: 'Paste it as the Messaging endpoint of the Azure Bot. Microsoft signs every request; the server checks it.',
    manifestHelp: 'Save it as manifest.json, next to color.png (192 × 192) and outline.png (32 × 32), and zip the three files.',
    shared: 'Answer in channels and group chats',
    sharedNote: 'Channels shared with other organizations never get answers.',
    testHelp: 'Checks the credentials with Microsoft. With a channel id (the app added to its team), it also posts a test message there.',
    spaceLabel: 'Channel for a test message', spaceExample: '19:…@thread.tacv2',
  },
}
