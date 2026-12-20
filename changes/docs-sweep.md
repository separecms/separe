Summary:
- Agent hints, tool descriptions, emails and the demo name the Inbox (**Inbox › All tasks**) as the place where approvals, held calls, proposals and agent drafts wait.

### Changed
- **Where tasks wait.** Error hints (`human_required`, `ai_goal_fix_started`, the held-call hints of agent runs, `approval_required` over HTTP), MCP tool descriptions (`list_tasks`, `list_ai_runs`, `start_ai_run`, `update_ai_run`, `replay_ai_run`, `run_ai_goal_fixes`, `run_ai_action`, `run_bulk_action`, `list_approvals`, the automation tools), the policy groups, the server instructions, `/llms.txt`, the onboarding plan and the client CLI's `approval_required` hint say "the Inbox" or "Inbox › All tasks" where they said "Tasks".
- **Emails** about a waiting approval or a held agent call: the button reads **Open the Inbox**.
- **Studio text from the server**: the activity line of a schema proposal sent for review, the agent gallery, the recipes, the automation templates, the approval step's description and the notification kind **Approvals** name the Inbox. The demo's texts follow.
- **Docs and skills** describe the current Studio: the Inbox's **All tasks** instead of a Tasks screen, the dashboard's **Needs you** widget, the bell without a list of its own, the 15 modules (the calendar, type locks and preview links core; the magic link, the reachability probe and client details on their own pages), `knowledge` among the names that answer `not_a_module`, and an organization's tools and **Settings** in its sidebar.
