// TES-483: user profiles (the `profiles` module). Each tool runs its HTTP route in-process as the agent, so the route
// decides what the caller sees (public, members, admin or own fields) and may change. Hidden while the module is off.
import { registerToolProvider, toolHelpers } from '../registry.ts'
import { apiTool, bool, enc, objectArg, str, pagingProps, pagingQuery } from './_api.ts'

export const registerProfileTools = () => registerToolProvider((tc) => {
  const p = (path: string) => `/v1/projects/${tc.project.id}/profiles${path}`
  const who = (user: unknown) => enc(typeof user === 'string' && user ? user : 'me')
  return [
    apiTool(tc, { name: 'list_profiles', toolset: 'content', untrustedOutput: true, title: 'List profiles', group: 'content.read', perm: 'content:read', ann: 'read', module: 'profiles',
      description: 'Profiles of the project\'s members as you may see them: name, avatar, title, bio, links, the project\'s custom fields, slug and whether the profile is public on the website. ' +
        'A project token sees only public profiles and their public fields; a credential that acts as a person also sees the fields for members; a project admin sees every custom field. Emails are never part of a profile (GET /v1/projects/<projectId>/members/<userId> with call_api has the email and the membership); a phone number only for the audience the person chose, never on a website. ' +
        '`definition` lists the project\'s custom profile fields with their audience (public, members, private).',
      props: { q: str('Filter by name, title or slug'), public: bool('true = only profiles that are public on the website, false = only the others'), ...pagingProps(['name', 'updated']) },
      call: (a) => ({ method: 'GET', path: p(''), query: { q: a.q, public: a.public, ...pagingQuery(a) } }) }),
    apiTool(tc, { name: 'get_profile', toolset: 'content', untrustedOutput: true, title: 'Get a profile', group: 'content.read', perm: 'content:read', ann: 'read', module: 'profiles',
      description: 'One profile as you may see it, by user id (usr_…), profile slug or "me" (a credential that acts as a person). ' +
        'With content: true also the person\'s content in a dataset (the author archive): `linked` documents whose user fields name the person (an author document) and `documents` that name the person or reference a linked document, newest first; a document whose byline credits the person has `roles` (author, photos, …). ' +
        'In GROQ, -> on a user field returns the public profile: *[_type == "author"]{ name, "profile": profile-> }.',
      props: { user: str('User id (usr_…), profile slug, or "me". Default: me'), content: bool('Also return the person\'s content'), dataset: toolHelpers.dataset, type: str('With content: only documents of these types, comma separated') },
      call: (a) => ({ method: 'GET', path: p(`/${who(a.user)}`), query: { content: a.content, dataset: a.dataset, type: a.type } }) }),
    apiTool(tc, { name: 'update_profile', toolset: 'content', title: 'Update a profile', group: 'content.write', perm: 'content:write', ann: 'update', module: 'profiles',
      // Changing someone else's profile is an admin change for agent policies ("Ask before admin changes").
      policyFor: (a) => (a?.user && a.user !== 'me' ? { group: 'admin.members', readOnly: false } : undefined),
      description: 'Change a profile: your own (user "me", with a credential that acts as a person), or as an admin a member\'s. ' +
        'Needs content:write, also for your own profile. ' +
        'Basic fields (displayName, title, bio, pronouns, links [{ label, url }], phone) and their `visibility` ({ "bio": "members" }: public, members or private) belong to the account: only the person, instance admins and the administrators of the person\'s only organization change them. ' +
        'The phone is private by default and never public: its audience is members or private. ' +
        'The project part is `public` (the website may read the profile), `slug` (its URL key; set automatically when a profile becomes public) and `fields` (the project\'s custom profile fields, validated like a document; null removes a value): the person and project admins change it. ' +
        'null or "" clears a basic field. dryRun: true validates and returns what would change without saving. The activity log records which fields changed, never their values.',
      props: { user: str('User id (usr_…), profile slug, or "me". Default: me'), displayName: str('Public name (default: the account name)'), title: str('Role or job title'), bio: str('Short biography, plain text (up to 2,000 characters)'),
        pronouns: str('Pronouns'), phone: str('Phone number, e.g. "+421 2 5550 0101" (never on a website; private by default)'), links: { type: 'array', description: 'Up to 12 links: [{ "label": "Website", "url": "https://…" }]', items: { type: 'object' } },
        visibility: objectArg('Audience per basic field: { "<field>": "public" | "members" | "private" } (null = the default)'),
        public: bool('Whether the project\'s website may read the profile'), slug: str('The profile\'s URL key on the website (lowercase letters, digits, hyphens)'),
        fields: objectArg('Values of the project\'s custom profile fields (get_profile and list_profiles return `definition`)'), dataset: toolHelpers.dataset, dryRun: toolHelpers.dryRun },
      call: ({ user, ...patch }) => ({ method: 'PATCH', path: p(`/${who(user)}`), body: patch }) }),
  ]
})
