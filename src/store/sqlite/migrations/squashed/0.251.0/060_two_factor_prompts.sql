-- Required two-factor authentication (TES-835, src/auth/two-factor-policy.ts): what Separe keeps per person while a
-- policy (instance, organization or project) asks them to set it up. `snoozed_until`: "Remind me tomorrow" in the
-- Studio's prompt (never past the person's deadline); `reminded_at` / `reminded_by`: the last reminder email an
-- administrator sent (Send a reminder), shown in the compliance view and used to send at most one a day.
-- The policies themselves are settings (instance.twoFactor, organization and project settings.twoFactor).
-- Twin: src/store/postgres/migrations/060_two_factor_prompts.sql.
CREATE TABLE two_factor_prompts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  snoozed_until TEXT,
  reminded_at TEXT,
  reminded_by TEXT,
  updated_at TEXT NOT NULL
);
