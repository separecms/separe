Summary:
- The project's Getting started checklist shows your part of each open step: what only a person does, and what waits for your approval, with a link to the screen.

### Changed

- **Getting started checklist** (TES-905). An open step with a person's part (the `person` part of `GET /v1/projects/<project>/onboarding` and `get_project_context { setup }`) lists those steps under **Your part**, each labelled **Only a person** or **Agent asks, you approve**, with a link to the step's screen.
- **Connect an AI agent** in the checklist. Its person's part starts with connecting the agent with your account and allowing it on the consent screen; a project agent token comes second, for CI, builds and shared bots only. Agents reading `person` get the same steps.
