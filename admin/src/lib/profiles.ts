// TES-483: user profiles (the `profiles` module; server: src/profiles/service.ts, src/server/routes/profiles.ts).
// The account part (basic fields, each with an audience, and the avatar) and the project part (public on the website,
// slug, the project's custom fields).
import { api, getCsrf, studioHeaders, ApiError } from './api'

export const AUDIENCES = ['public', 'members', 'private'] as const
export type Audience = (typeof AUDIENCES)[number]
/**
 * TES-513: what each audience means, in the words of the "Who sees it" picker. The stored values stay `public`,
 * `members` and `private`. `self`: the profile is the reader's own (Account); otherwise an admin edits someone else's.
 */
export interface AudienceText { label: string; /** who that is, in a sentence */ hint: string; /** what the choice does, in a few words */ effect: string }
export function audienceText(self = true): Record<Audience, AudienceText> {
  const [you, your, You, Your] = self ? ['you', 'your', 'You', 'Your'] : ['them', 'their', 'They', 'Their']
  return {
    public: { label: 'Everyone (websites)', effect: 'On websites and in the Studio',
      hint: `Websites may show it, in the projects where ${your} profile is public. ${Your} team sees it too.` },
    members: { label: `${Your} team`, effect: 'In the Studio only',
      hint: `People signed in to the Studio who share a project or an organization with ${you}. Never on a website.` },
    private: { label: `Only ${you} and admins`, effect: 'Hidden from everyone else',
      hint: `${You} and the administrators of this server. Not the team, never a website.` },
  }
}
/** The audiences where no one is addressed (a project's custom profile fields, the schema builder). */
export const AUDIENCE_LABEL: Record<Audience, string> = { public: 'Everyone (websites)', members: 'The team', private: 'Only the person and admins' }

export const BASIC_FIELDS = ['displayName', 'avatar', 'title', 'bio', 'pronouns', 'links', 'phone'] as const
export type BasicField = (typeof BASIC_FIELDS)[number]
export const BASIC_LABEL: Record<BasicField, string> = {
  displayName: 'Display name', avatar: 'Picture', title: 'Role or title', bio: 'Bio', pronouns: 'Pronouns', links: 'Links', phone: 'Phone',
}
/** 2026-12-04: contact details are never on a website: their audience is the team or only the person and admins. */
export const NEVER_PUBLIC = new Set<BasicField>(['phone'])

export interface ProfileLink { label: string; url: string }
export interface Profile {
  _type: 'separe.profile'
  /** The user id. */
  _id: string
  name: string | null
  avatar?: { url: string } | null
  title?: string
  bio?: string
  pronouns?: string
  links?: ProfileLink[]
  /** Never in a website's view. */
  phone?: string
  slug?: string | null
  public?: boolean
  fields?: Record<string, unknown>
  updatedAt: string | null
}
export interface BasicData { displayName?: string; title?: string; bio?: string; pronouns?: string; links?: ProfileLink[]; phone?: string }
export interface ProfileEdit { basic: BasicData; avatar: { url: string } | null; visibility: Record<BasicField, Audience>; can: { account: boolean; project: boolean } }
export interface CustomField { name: string; title: string; type: string; audience: Audience; localized: boolean; required: boolean; description?: string }
export interface ProfileDefinition { type: string; title: string; fields: CustomField[] }
export interface AccountProfile { profile: Profile; edit?: ProfileEdit; projects?: { id: string; name: string; public: boolean; slug: string | null; customFields: number }[] }
/** `edit` for the person and instance admins has the form's values; a project admin gets `can` alone. */
export interface ProjectProfile { profile: Profile; edit?: Pick<ProfileEdit, 'can'> & Partial<ProfileEdit>; definition: ProfileDefinition | null }
export interface ProfileIssue { path: string; code: string; message: string; hint?: string }

export const accountProfileKey = (uid: string) => ['profile', 'account', uid] as const
export const projectProfilesKey = (pid: string) => ['profiles', pid] as const
export const projectProfileKey = (pid: string, uid: string) => ['profiles', pid, uid] as const

export const profilesApi = {
  account: (uid = 'me') => api<AccountProfile>(`/v1/profiles/${encodeURIComponent(uid)}`),
  updateAccount: (uid: string, patch: Record<string, unknown>) => api<{ changed: string[]; profile: Profile }>(`/v1/profiles/${encodeURIComponent(uid)}`, { method: 'PATCH', body: patch }),
  removeAvatar: (uid: string) => api(`/v1/profiles/${encodeURIComponent(uid)}/avatar`, { method: 'DELETE' }),
  /** The image goes up as it is; the server crops it to a square and stores a 512 px WebP. */
  async setAvatar(uid: string, file: File): Promise<{ avatar: { url: string } }> {
    const path = `/v1/profiles/${encodeURIComponent(uid)}/avatar`
    const res = await fetch(path, { method: 'PUT', credentials: 'same-origin', body: file, headers: { ...studioHeaders(path), 'content-type': file.type || 'application/octet-stream', 'x-csrf-token': getCsrf() } })
    const data = await res.json().catch(() => null)
    if (!res.ok) throw new ApiError(res.status, data?.error ?? { message: res.statusText })
    return data
  },
  list: (pid: string) => api<{ profiles: Profile[]; definition: ProfileDefinition | null }>(`/v1/projects/${pid}/profiles`),
  one: (pid: string, uid: string) => api<ProjectProfile>(`/v1/projects/${pid}/profiles/${encodeURIComponent(uid)}`),
  update: (pid: string, uid: string, patch: Record<string, unknown>) => api<ProjectProfile & { changed: string[] }>(`/v1/projects/${pid}/profiles/${encodeURIComponent(uid)}`, { method: 'PATCH', body: patch }),
}

/** The issues of a 422 validation_failed answer, by path (`bio`, `links[0].url`, `fields.tagline`). */
export function issuesOf(err: unknown): Map<string, ProfileIssue[]> {
  const map = new Map<string, ProfileIssue[]>()
  if (!(err instanceof ApiError) || err.code !== 'validation_failed' || !Array.isArray(err.details)) return map
  for (const i of err.details as ProfileIssue[]) {
    if (typeof i?.path !== 'string') continue
    if (!map.has(i.path)) map.set(i.path, [])
    map.get(i.path)!.push(i)
  }
  return map
}


