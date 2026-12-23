-- Required two-factor authentication (TES-846, src/auth/two-factor-policy.ts): when a person's role at a level last
-- changed, so that a policy that covers some roles gives someone who takes such a role later the whole grace period
-- (counted from the change, not from when they joined). NULL: the role has not changed since the row was made (the
-- grace period counts from created_at). users.admin_since: when the person last became an instance admin.
-- Twin: src/store/postgres/migrations/086_two_factor_role_since.sql.
ALTER TABLE users ADD COLUMN admin_since TEXT;
ALTER TABLE memberships ADD COLUMN role_since TEXT;
ALTER TABLE organization_members ADD COLUMN role_since TEXT;
