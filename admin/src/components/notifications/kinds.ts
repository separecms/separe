// The kinds of channel as the Studio shows them: the same list as the registry of the server (src/channels/registry.ts).
import { Hash, Mail, MessageCircle, MessagesSquare, Smartphone, Users, Webhook, type LucideIcon } from 'lucide-react'

export type ChannelKind = 'slack' | 'teams' | 'discord' | 'google_chat' | 'webhook' | 'email' | 'sms'
export interface ChannelKindInfo {
  id: ChannelKind; label: string; icon: LucideIcon
  /** A suggestion for the channel's name. */
  example: string
  /** Kinds reached at a URL: what it looks like and where to get it. */
  url?: { placeholder: string; help: string }
}
export const CHANNEL_KINDS: ChannelKindInfo[] = [
  { id: 'slack', label: 'Slack', icon: Hash, example: 'Team chat', url: { placeholder: 'https://hooks.slack.com/services/…', help: 'In Slack: create an app with Incoming Webhooks, add a webhook to a channel and copy its URL.' } },
  { id: 'teams', label: 'Microsoft Teams', icon: Users, example: 'Team chat', url: { placeholder: 'https://….logic.azure.com/workflows/…', help: 'In the channel: Workflows › “Post to a channel when a webhook request is received”, then copy its URL.' } },
  { id: 'google_chat', label: 'Google Chat', icon: MessagesSquare, example: 'Team chat', url: { placeholder: 'https://chat.googleapis.com/v1/spaces/…/messages?key=…&token=…', help: 'In the space: Apps and integrations › Webhooks › Add webhook, then copy its URL.' } },
  { id: 'discord', label: 'Discord', icon: MessageCircle, example: 'Team chat', url: { placeholder: 'https://discord.com/api/webhooks/…', help: 'In the channel: Edit channel › Integrations › Webhooks › New webhook › Copy webhook URL.' } },
  { id: 'webhook', label: 'Signed webhook', icon: Webhook, example: 'Our receiver', url: { placeholder: 'https://example.com/separe-notifications', help: 'Any URL: a JSON body signed like content webhooks (separe-signature). The signing secret is shown once.' } },
  { id: 'email', label: 'Email', icon: Mail, example: 'Web team' },
  { id: 'sms', label: 'SMS', icon: Smartphone, example: 'On-call phones' },
]
const BY_ID = new Map(CHANNEL_KINDS.map((k) => [k.id, k]))
export const channelKind = (id: string): Pick<ChannelKindInfo, 'label' | 'icon' | 'example' | 'url'> => BY_ID.get(id as ChannelKind) ?? { label: id, icon: Webhook, example: '' }
