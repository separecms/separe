// automation-step-example: two automation step types from a plugin (docs/reference/plugin-api/routes-and-tools.md#automation-steps).
//   plugin:automation-step-example/slugify     pure: text → URL slug (dry runs run it as usual)
//   plugin:automation-step-example/chat-post   posts a message to a Slack-compatible incoming webhook (Slack,
//                                              Mattermost, Rocket.Chat, Discord's /slack endpoint); skipped in dry runs
// The webhook URL is a secret: the automation passes { "url": { "secret": "SLACK_WEBHOOK_URL" } } and the step reads it
// with ctx.secret(), which works only because withSchema marks `url` with "x-secret": true.
import { readFileSync } from 'node:fs'
import { definePlugin, defineStep } from 'separe/schema'

/** TES-419: the version (and listing data) lives in manifest.json, the plugin's one version source. */
const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

/** Lowercase ASCII slug: accents folded, everything else collapsed to single hyphens. */
export function slugify(text, maxLength = 96) {
  return String(text ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, maxLength).replace(/-+$/g, '')
}

const slugifyStep = defineStep({
  name: 'slugify',
  title: 'Slugify text',
  summary: 'Turn a text, such as a title, into a URL slug.', // for people: the step palette and the step dialog
  description: 'Turns a text (usually a title) into a URL slug: lowercase ASCII letters and digits separated by hyphens, accents removed. Returns { slug }. Use it before content.patch to fill a slug field, e.g. with.text = { "expr": "$trigger.document.title" }.',
  group: 'logic',
  sideEffect: 'none',
  dryRun: 'run',
  withSchema: {
    type: 'object', additionalProperties: false, required: ['text'],
    properties: {
      // Form hints for the Studio (docs/reference/plugin-api/routes-and-tools.md#forms-for-plugin-steps): a label, and
      // "More options" for a field most automations leave alone.
      text: { type: 'string', maxLength: 2000, title: 'Text', description: 'The text to slugify.' },
      maxLength: { type: 'integer', minimum: 1, maximum: 200, title: 'Longest slug', description: 'Default from the plugin option maxLength, 96.', 'x-advanced': true },
    },
    examples: [{ text: { expr: '$trigger.document.title' } }],
  },
  outputSchema: { type: 'object', properties: { slug: { type: 'string', title: 'Slug', description: 'The slug ("" when the text has no letters or digits).' } }, required: ['slug'] },
  run(ctx, input) {
    return { slug: slugify(input.text, input.maxLength ?? Number(ctx.options.maxLength ?? 96)) }
  },
})

const chatPostStep = defineStep({
  name: 'chat-post',
  title: 'Post to a chat webhook',
  summary: 'Post a message to Slack, Mattermost, Rocket.Chat or another Slack-compatible chat.',
  description: 'Posts a message to a Slack-compatible incoming webhook ({ text } JSON). Put the webhook URL in an automation secret and pass it as url: { "secret": "SLACK_WEBHOOK_URL" }. Returns { status, ok }. Dry runs skip it and return { ok: true, mocked: true }.',
  group: 'outbound',
  sideEffect: 'external',
  dryRun: 'skip',
  mockOutput: (input) => ({ ok: true, status: 200, text: input.text ?? null }),
  withSchema: {
    type: 'object', additionalProperties: false, required: ['url', 'text'],
    properties: {
      url: { type: 'string', format: 'uri', title: 'Webhook URL', description: 'The incoming webhook URL. Accepts a secret: { "secret": "NAME" }.', 'x-secret': true },
      text: { type: 'string', minLength: 1, maxLength: 4000, title: 'Message', description: 'Message text (Slack mrkdwn).', 'x-ui': 'textarea' },
      username: { type: 'string', maxLength: 80, title: 'Sender name', description: 'Default from the plugin option username.', 'x-advanced': true },
    },
    examples: [{ url: { secret: 'SLACK_WEBHOOK_URL' }, text: { expr: '"Published: " + $trigger.document.title' } }],
  },
  outputSchema: { type: 'object', properties: { ok: { type: 'boolean', title: 'Posted' }, status: { type: 'integer', title: 'HTTP status' } }, required: ['ok', 'status'] },
  async run(ctx, input) {
    const url = ctx.secret(input.url) // "[secret:NAME]" placeholder → the URL (only x-secret fields can be read)
    const username = input.username ?? ctx.options.username
    const res = await ctx.fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctx.signal,
      body: JSON.stringify({ text: input.text, ...(username ? { username } : {}) }),
    })
    if (!res.ok) throw new Error(`the webhook answered HTTP ${res.status}`)
    ctx.log.info(`posted to ${new URL(url).host} (run ${ctx.run})`)
    return { ok: true, status: res.status }
  },
})

export default definePlugin({
  name: manifest.name,
  version: manifest.version,
  title: manifest.title,
  description: manifest.description,
  manifest: new URL('./manifest.json', import.meta.url),
  icon: new URL('./icon.svg', import.meta.url), // the plugin's own icon (docs/reference/plugin-catalog.md#icons)
  options: [
    // 2026-11-17: presentation hints for the settings screens (docs/reference/plugin-api/options-and-hooks.md#field-hints)
    { name: 'maxLength', title: 'Longest slug', type: 'number', description: 'Slugify text cuts longer slugs to this length.', initialValue: 96, validation: { min: 1, max: 200, integer: true }, options: { unit: 'characters' } },
    { name: 'username', title: 'Sender name in chat', type: 'string', description: 'The name Post to a chat webhook shows as the sender. Some chat tools ignore it.', options: { example: 'Separe' } },
  ],
  automationSteps: [slugifyStep, chatPostStep],
})
