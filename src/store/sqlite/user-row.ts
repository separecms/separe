// A row of `users` as a User, for both stores that read the table (admin-store.ts, identity-store.ts).
import { parseNameParts } from '../../identity/names.ts'
import type { User } from '../types.ts'

export function toUser(r: Record<string, any>): User {
  const names = parseNameParts(r.name_parts)
  return {
    id: r.id, email: r.email, name: r.name, isInstanceAdmin: !!r.is_instance_admin, status: r.status,
    createdAt: r.created_at, lastLoginAt: r.last_login_at ?? null, emailVerifiedAt: r.email_verified_at ?? null,
    ...(names ? { names } : {}), // 2026-12-04: only accounts with parts
  }
}
