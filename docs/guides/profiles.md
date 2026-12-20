---
updated: 2026-12-20
---

# User profiles and author pages

Give every person in the Studio a profile, add your own profile fields, and show authors with their posts on the website.

Profiles are an optional [module](../self-hosting/modules.md#user-profiles-profiles). It is off until an instance admin turns it on in **Server admin › Modules & plugins**.

**On this page**

- [What a profile is](#what-a-profile-is)
- [Names](#names)
- [Edit your profile](#edit-your-profile)
- [Who sees what](#who-sees-what)
- [Who edits what](#who-edits-what)
- [Custom fields](#custom-fields)
- [Public profiles](#public-profiles)
- [Author pages](#author-pages)
- [Profiles in GROQ](#profiles-in-groq)
- [Profiles over HTTP](#profiles-over-http)
- [Profiles in Next.js](#profiles-in-nextjs)
- [Webhooks](#webhooks)
- [Agents](#agents)
- [Activity](#activity)
- [What a profile is not](#what-a-profile-is-not)
- [Errors](#errors)

## What a profile is

A profile is what a person shares about themselves. It has two parts.

**The account part** is the same in every project:

- display name (the account name when empty)
- picture
- job title
- bio (plain text, up to 2,000 characters)
- pronouns
- links (up to 12, each with a label and an address)
- phone number (never on a website)

A language or a time zone is not part of it. A project that needs one adds a [custom field](#custom-fields).

**The project part** belongs to one project:

- **Public on the website**: whether this project's websites may read the profile. Off until someone turns it on.
- **Slug**: the key a website finds the profile by, such as `mira-novak`.
- **Custom fields**: the fields the project adds in its schema.

Everyone has a profile from the start. An email address is never part of a profile: a member's page shows it from the account, to the people who may list the members ([A member's page](#a-members-page)).

## Names

Every account has a name: the one the Studio, the activity log and profiles show. You can keep it as one field or give it in parts, as in WordPress:

- **First name**
- **Middle name** (optional)
- **Last name**
- **Nickname**
- **Display name publicly as**: one of the combinations the parts make, such as *Ada Lovelace*, *Lovelace Ada*, *Ada*, or the nickname.

The account's name is the chosen combination. It changes when you change a part or the display choice.

Names are part of the account, not of the profiles module. They work with the module off.

**Where you change them:**

- **Account › Profile** for yourself.
- **Server admin › Users**, then the user, for instance admins.
- **Quick edit** on a member's page (first name, last name, nickname and the display choice), for yourself or as an instance admin.

An organization administrator and a project admin see the parts, but do not change them. They change the profile's own display name instead ([Who edits what](#who-edits-what)).

**An account with a single name** keeps it until someone saves the parts. The form suggests a split (the first word as the first name, the rest as the last name). Nothing is stored until you save. **Save as parts** stores the suggestion as it is.

**The rules:**

- Each part has at most 100 characters, without control characters or `<` `>`. Spaces around a part are trimmed.
- At least one of first name, last name or nickname is set.
- The display choice is one of the combinations the parts make. A middle name is offered only with a first and last name.
- When the parts no longer make the chosen combination, the first one that works is used.

A change the server refuses is `422 invalid_name`. `details.field` names the part, and `details.allowed` lists the combinations when the display choice is wrong.

**Who sees the parts:** the same people as the name in the Studio: the member list, a member's page and the member export. A website never gets them. A public profile shows only its display name.

Over HTTP the parts are `names` on `PATCH /v1/auth/me` and `PATCH /v1/instance/users/:id` ([Accounts](../reference/http-api/accounts.md#names)).

## Edit your profile

**Account › Profile** is one form: your name and email, then the account part of your profile.

- **Identity** has the picture and your name; on Account › Profile also your sign-in email. The profile shows your account name; **Use another name on your profile** adds a display name of its own.
- **About** has your job title, pronouns and bio.
- **Contact and links** has your phone number and your links.
- **Who sees this?** comes after them: one audience for your profile (picture, name, title, bio and links), what it does in a few words, and whether a website shows your profile today. A line names the fields that differ, such as the phone number.
- **Customise per field** shows a **Who sees it** picker next to each field. It is open from the start when your fields already have different audiences.
- **Save profile** saves the name and the profile together. It is off until you change something; **Discard** undoes the changes. A picture is saved at once.

A picture can be a PNG, JPEG, WebP, AVIF or GIF of up to 5 MB (not an SVG). The server crops it to a square and stores a 512 px WebP without metadata.

The project part is in each project: **Settings › Members**, then your row (or **Profiles**, then your card). **Account › Profile** lists your projects with a link to each.

A phone number has digits, spaces and `+ - ( ) . /`, with 3 to 20 digits, such as `+421 2 5550 0101`. Its audience is **Your team** or **Only you and admins**, never **Everyone**: contact details are not for websites.

## A member's page

**Settings › Members**, then a row, opens the member's page. **Profiles**, then a card, opens the same page.

- **The header**: the picture, the name, the job title, the project role, the status and whether the profile is public. The person and the people who may change their account part change the picture here (the camera button). **Quick edit** and the link to the full profile are next to it.
- **Basics**: the display name and its [parts](#names) (first name, middle name, last name, nickname), job title, pronouns, bio and links.
- **Contact**: the email address and the phone number. Neither is ever shown on a website.
- **On the website**: the **Public on the website** switch and the [slug](#public-profiles).
- **Team profile**: the project's [custom fields](#custom-fields).
- **Details**: the project role, the role in the project's organization, member since, last sign-in, two-factor, whether the email address is confirmed, and the user id with a copy button.

From 1024 px up, **Details** is a column on the right. On a phone the sections stack.

**Quick edit** changes the name parts (for yourself and instance admins), job title, pronouns, bio and phone number in place, and **Save profile** saves them together with the project part. An organization administrator gets the profile's display name instead of the name parts. It shows only to the people who may change the account part or the name ([Who edits what](#who-edits-what)). Links, the picture's audience and each field's audience are in the full profile: **Account › Profile** for yourself, **Server admin › Users** for instance admins, and a side panel for an organization administrator.

Who sees the page:

- **The email address** follows the member list: people signed in to the Studio with `content:read`, and API tokens with `admin`.
- **The phone number** follows its audience: by default only the person and instance admins. With **Your team**, the people who share a project or an organization with the person see it too.
- **With the profiles module off**, the page still shows the name, the email address, the role and the details. A picture, bio, links and phone number need the module.

## Who sees what

Every field has an audience.

- **Everyone (websites)** (`public`): websites may show it, in the projects where the profile is public. Your team sees it too.
- **Your team** (`members`): people signed in to the Studio who share a project or an organization with you. Never on a website.
- **Only you and admins** (`private`): you and the administrators of the server. Not the team, never a website.

The Studio uses these names. The API, MCP and the schema use the values in brackets.

A field set to **Everyone** only reaches a website when the profile is also public in that project. See **In your projects** under the form.

For the account part you choose the audience per field. The defaults:

- Everyone (websites): display name, picture, title, bio, links.
- Your team: pronouns.
- Only you and admins: phone number.

For a custom field the schema sets the audience. See [Custom fields](#custom-fields).

What each reader gets:

- **A website** (anonymous readers and API tokens): the public fields of profiles that are public in the project. Nothing else, and nothing of a profile that is not public.
- **A member of the project** in the Studio: the public and team fields.
- **A project admin**: every custom field of the project, and the account part like a member.
- **The person and instance admins**: everything.

GROQ always returns the public view, whoever runs the query. See [Profiles in GROQ](#profiles-in-groq).

A picture has a random address that never changes for that file. Anyone who has the address can load the picture, so it is only handed to readers who may see it. When you narrow who sees your picture (from the website to the team, or to yourself), it moves to a new address and the old one stops working.

## Who edits what

- **You** edit your account part and your project part in every project you belong to.
- **An instance admin** edits anyone's profile: **Server admin › Users**, then the user, then the **Profile** tab. It is the same form, in the words for someone else (**Their team**, **Only them and admins**).
- **An organization administrator** edits the account part of a person who belongs to that organization only. Open **Settings › Members**, the person, then **Quick edit** or **Full profile**.
- **A project admin** edits the project part of a member: public, slug and the custom fields. Open **Settings › Members**, then the member's row. A project admin may also make a profile public without asking the person.

The account part is the same in every organization and project the person belongs to. So an organization administrator may change it only when the person belongs to no other organization, to no project outside the organization, and is not an instance admin. Anyone else, a project admin included, gets `403 forbidden` with the fields named.

## Custom fields

Add one object type with `profile: true` to the project's schema. Its fields become profile fields for every member of the project.

```ts
import { defineField, defineType } from 'separe/schema'

export const teamProfile = defineType({
  name: 'teamProfile',
  type: 'object',
  profile: true,
  title: 'Team profile',
  fields: [
    defineField({
      name: 'tagline',
      type: 'string',
      localized: true,
      audience: 'public',
      validation: { max: 80 },
    }),
    defineField({
      name: 'expertise',
      type: 'array',
      of: [{ type: 'string' }],
      options: { layout: 'tags' },
      audience: 'public',
    }),
    defineField({ name: 'workingHours', type: 'string', audience: 'members' }),
    defineField({ name: 'emergencyContact', type: 'string', audience: 'private' }),
  ],
})
```

The fields are ordinary field definitions:

- Every field type works, with the same input in the Studio as in a document.
- Validation rules, conditions and `localized` work as in a document.
- `audience` is `public`, `members` (the default) or `private`. The schema builder names them **Everyone (websites)**, **The team** and **Only the person and admins**.
- References and images must point at published, public content of the dataset.

A schema has one profile type. `audience` is only allowed on its top-level fields.

In the Studio, open **Schema**, create or open a reusable group and turn on **Profile fields** in its settings. Each field then has **Who sees it** in its settings. The switch shows while the module is on.

Why an object type: a profile is not a document. It belongs to a person, not to a dataset, so it is not part of exports, snapshots, document history or webhooks.

## Public profiles

A profile is public in a project when **Public on the website** is on. The person or a project admin turns it on.

When a profile becomes public it gets a slug from the display name (`mira-novak`). A slug is unique in the project.

The slug is the profile's address on the website, so the Studio keeps it locked. **Edit** asks first, then the field opens with **Generate** (from the name) and **Cancel**. While you type, the Studio checks the slug and offers a free one (`mira-novak-2`) when another profile uses it. The server answers a taken slug with `409 profile_slug_taken`, a free `details.suggestion` and a hint. Every slug in the Studio works this way: see [Slugs](content-modeling/fields.md#slugs).

A public profile shows the public fields only. To take a profile off the websites, turn the switch off: the website routes then answer `404` for it and GROQ returns `null`.

A profile also leaves the websites when the person is removed from the project or the account is deleted.

## Author pages

A magazine wants a page per author: who they are and what they wrote.

**1. Link the author to their account.** Add a `user` field to your author type:

```ts
defineField({ name: 'profile', type: 'user', title: 'Studio user' })
```

Pick the person in the author document. Guest authors without an account leave it empty.

**2. Query the author with the profile and the posts.**

```groq
*[_type == "author" && slug.current == $slug][0]{
  name, role, avatar,
  "profile": profile->{ name, title, bio, avatar, links, "expertise": fields.expertise },
  "posts": *[
    _type == "post" && references(^._id)
    && ^._id in byline[role == "author"].person._ref
  ] | order(publishedAt desc){
    title,
    "slug": slug.current,
    "coAuthors": byline[role == "author" && person._ref != ^.^._id].person->name
  }
}
```

`profile` is `null` for a guest author and for a person whose profile is not public. Fall back to the author document's own fields.

With a [byline](content-modeling/fields.md#authors-and-bylines), `posts` lists the posts the person wrote, co-authored ones included; a photos or editing credit is not "by" them. For a post type with a single `author` reference, `references(^._id) && author._ref == ^._id` does the same. `references()` uses the reverse-reference index, so the role check runs on those posts only.

**3. Without author documents.** A post can name the person directly with a `user` field. Then read the profile and its content in one request:

```bash
curl "https://cms.example.com/p/<projectId>/v1/profiles/production/mira-novak/content?type=post"
```

The answer's `documents` are everything that names the person or their author document. A document whose byline credits them says how, with `roles`:

```json
{
  "_id": "summit-venue-photo-story",
  "_type": "post",
  "title": "Scouting the summit venue: a photo story",
  "slug": "scouting-the-summit-venue",
  "roles": ["author"]
}
```

A photographer's archive has `"roles": ["photos"]` on the same post. A document without `roles` mentions or links the person.

The demo's website does step 2. See `components/views/AuthorViews.tsx` in `examples/next-site`.

## Profiles in GROQ

`->` on a `user` field returns the person's public profile.

```groq
*[_type == "post"]{ title, "author": author->{ name, "profile": profile->{ slug, bio } } }
```

- The result is `null` when the profile is not public in the project, the person is not a member, or the module is off.
- It works on an array of user references: `owners[]->name`.
- Custom fields are under `fields`: `profile->fields.expertise`.
- A localized custom field holds a value per language: `separe::locale(profile->fields.tagline, $lang)`.
- Team and private fields are never returned, also not to a signed-in admin. Read those with the [profile routes](#profiles-over-http).

A profile has this shape:

```json
{
  "_type": "separe.profile",
  "_id": "usr_7z21w028qhj2f14yhcqj",
  "name": "Mira Novak",
  "avatar": { "url": "https://cms.example.com/v1/profiles/avatars/usjh7aXeymnPbg_p59FnA43s.webp" },
  "title": "Managing editor",
  "bio": "Plans the Journal and edits every post before it goes out.",
  "links": [{ "label": "Website", "url": "https://example.com/mira" }],
  "slug": "mira-novak",
  "fields": { "expertise": ["Editorial workflow", "Content strategy"] },
  "updatedAt": "2026-11-17T16:07:14.461Z"
}
```

A field the reader may not see is absent. `_id` is the user id, the value a `user` field stores.

To find the documents of a person without an author document, compare the id:

```groq
*[_type == "post" && writer.id == $userId]
```

`separe typegen` writes a `SepareProfile` type when the schema has a profile type or a `user` field, and types `->` on user fields in your queries. Without a profile type its `fields` are empty.

## Profiles over HTTP

A website reads public profiles from the project API. Anonymous requests work on a public dataset.

```bash
# Every public profile
curl "https://cms.example.com/p/<projectId>/v1/profiles/production"

# One profile, by slug or user id
curl "https://cms.example.com/p/<projectId>/v1/profiles/production/mira-novak"

# The author archive
curl "https://cms.example.com/p/<projectId>/v1/profiles/production/mira-novak/content?type=post&pageSize=20"
```

The archive answers with:

- `profile`: the public profile.
- `linked`: documents whose top-level `user` fields name the person, and that other documents reference. An author document is one.
- `documents`: documents that name the person themselves or reference a linked document, newest first.
- `total`: the number of `documents` before paging (`page`, `pageSize`).

The Studio and agents use `/v1/projects/:projectId/profiles`. Every route is in the [HTTP API reference](../reference/http-api/projects.md#profiles).

## Profiles in Next.js

The client has `client.profiles`:

```ts
const profiles = await client.profiles.list()
// null when there is no public profile
const profile = await client.profiles.get('mira-novak')
const archive = await client.profiles.content('mira-novak', { type: 'post' })
```

`defineLive()` adds cached helpers:

```ts
const { getProfile, getProfiles, getProfileContent } = defineLive({ client })

const profile = await getProfile(slug)
```

They are cached under `separe:<projectId>:profiles` and `separe:<projectId>:untyped`.

A profile change sends the `profile.updated` webhook to the hooks that subscribe to it (see [Webhooks](#webhooks)). Pages also refresh:

- With `<SepareLive />`, a profile change refreshes pages at once, like a content change.
- Without it, the helpers revalidate after 60 seconds. Pass `revalidate` to change that.
- Queries with `profile->` are refreshed by live events too. Without `<SepareLive />` they follow your `revalidate` setting.

Details: [SDK reference](../reference/sdk/client.md#profiles).

## Webhooks

Subscribe a webhook to `profile.updated` in **Settings › API › Webhooks** (the **Schedule and profile events** group), or with `events: ["profile.updated"]` over the API.

- **When it fires:** when a profile that is public in the project changes (its basic fields, their visibility, the picture or its project part). It also fires in the project whose part changed, so a profile that stops being public is announced too.
- **Where:** to the subscribed hooks of every dataset of the project. Filters and projections do not apply.
- **Body:** the names of the fields that changed, never their values.

```json
{
  "_operation": "profile.updated",
  "projectId": "38mtb72w",
  "profile": { "_id": "usr_3k9…", "slug": "ada-lovelace", "public": true },
  "changed": ["bio", "visibility.bio", "fields.expertise"],
  "updatedAt": "2026-11-20T10:12:03.511Z"
}
```

`changed` holds the basic fields (`bio`), visibility changes (`visibility.bio`), `avatar`, `public`, `slug` and custom fields (`fields.<name>`). Read the profile itself from the [website routes](../reference/http-api/projects.md#profiles).

## Agents

Three MCP tools, listed while the module is on:

- `list_profiles`: the profiles of the project as the caller may see them. A profile has no email address: `call_api` with `GET /v1/projects/<projectId>/members/<userId>` gives it, with the role and the details, to a credential that may list the members.
- `get_profile`: one profile, with `content: true` also the author archive.
- `update_profile`: change a profile, the phone number too, with `dryRun`.

The member list as a file: `call_api` with `GET /v1/projects/<projectId>/members/export?format=json` (or `csv`). See [Export the members](access-control/members.md#export-the-members).

What a credential may do:

- **A project token** sees the public view. With the `admin` role it also sees every custom field and changes the project part of members.
- **A personal agent token or an OAuth connection** acts as its person: it sees the team fields and changes its own profile with `user: "me"`. Changing it needs `content:write`, like a draft. A read-only connection reads profiles but changes none (`403 forbidden`), and `update_profile` is not listed for it.

Changing someone else's profile belongs to the `admin.members` policy group, so "Ask before admin changes" holds it for a person.

## Activity

Profile changes are in the [activity log](activity.md), in the Access category:

- `profile.updated`: the names of the fields that changed, never their values.
- `profile.avatar_updated` and `profile.avatar_removed`.
- `profile.published` and `profile.unpublished`: the profile became public in a project, or stopped being public.

## What a profile is not

- **Not a sign-in for website visitors.** Profiles belong to Studio users. Website users and members are a later step.
- **Not a document.** There are no drafts, no history and no releases for a profile. A change is live at once.
- **Not translated**, except for custom fields with `localized: true`. The bio is one text. Add a localized custom field for a bio per language.

## Errors

- **`404 module_disabled`**: the module is off for the instance, the organization or the project.
- **`404 not_found`**: no such member, or the profile is not public. A website gets the same answer for both.
- **`403 forbidden`**: you may not change this profile, or this part of it. `details.fields` names the account fields a project admin sent.
- **`409 profile_slug_taken`**: another profile of the project uses the slug. `details.suggestion` is a free one, such as `mira-novak-2`.
- **`422 validation_failed`**: `details` lists each problem with its `path` (`bio`, `links[0].url`, `fields.tagline`), a `code` and a message. Nothing was saved.
  - `locale` and `timeZone` are not basic fields: they answer `unknown_field`. Add a custom field and send it inside `fields`.
- **`413 payload_too_large`**, **`415 unsupported_media_type`**: the picture is over 5 MB, or not an image.
