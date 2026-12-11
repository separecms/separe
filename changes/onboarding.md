Summary:
- A new person's first visit to a project opens a short welcome for their role (editor, developer or admin), an optional **Connect your agent** step that shows when the agent's first call arrives, and a five-stop tour of the Studio.
- What a person has seen is stored on the server, so it never repeats on another device; **Help › Welcome and tour** shows it again, and a project admin can show it to a member again from **Settings › Members**.

### Added

- **Welcome** (TES-778): opens once on a person's first visit to a project, and after accepting an invitation. Two steps, **Skip** at any time.
  - The first step picks its copy and two or three places to start from the person's permissions, without a question: an **editor** writes content (Content, Media, the editing guide), a **developer** shapes the schema and the API (Schema, Query, Settings › API), an **admin** runs the project (Members, Getting started, Settings).
  - **Connect your agent** (optional for everyone): pick Claude, Cursor, Codex, ChatGPT or another MCP client and copy its exact setup, or use Cursor's one-click link. The step waits for the agent's first MCP call with the person's credential and then shows **Connected**. The client picker is shared with **Connect an agent** (`ConnectAgentClients`), which keeps every other option.
- **The "what is where" tour**: five stops on the real screen, one sentence each: the project switcher, Content, Ask, Tasks and Help. Next, Back, the arrow keys, Esc and **Skip tour** work; the focus stays in the tour and returns to the page. A stop whose control is not on screen is left out (no Ask button without AI; Search while nothing waits in Tasks; the account menu in the Calm look). The spotlight works in light and dark, Classic and Calm, and the motion follows the reduced-motion setting.
- **Help › Welcome and tour** in a project: **Show the welcome**, **Take the tour**, and **Start over**.
- **Settings › Members › ⋯ › Show the welcome again** for project admins, recorded as `member.onboarding_reset`.
- **API:** `GET`, `PATCH` and `DELETE /v1/auth/onboarding` (the person's own state: welcome, tour with the stops seen, agent step) and `DELETE /v1/projects/:projectId/members/:userId/onboarding` (admin; `404 not_member` for someone who is not a member). The state is stored per person in the instance settings; no migration. Accounts that existed before the upgrade do not get the welcome until someone starts it over for them.
- **Demo:** every demo login sees the welcome on its first visit, with the copy for its role.
- **End-to-end tests:** `e2e/support/fixtures.ts` sets the Studio's `separe.e2e.noWelcome` switch in every browser context, so the welcome never covers the screens other specs test; `onboarding.spec.ts` turns it off.
