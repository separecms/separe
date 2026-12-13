Summary:
- Studio: the AI settings screens, the image editor and media versions show failed actions and failed loads with the shared error states.
- Studio: on Server admin › Search engines, a failed save shows above the Save button.

### Changed

- **AI settings.** Failed actions in the AI settings now show the shared `ActionError`: the server's message, the error code in grey, the hint, and Details with Copy. This covers testing the models, saving trace export, saving or copying an agent template, running a custom agent, adding a recipe, starting an eval run, a failed eval run, the dry run of an eval case or an instruction, and saving a persona. A refused instruction still names the locked level and the prompts over the budget. Lists that fail to load show the shared `ErrorState` with **Try again**: a connection's model catalog, the agents and instructions on the AI settings page, and an agent's instructions.
- **Model test.** In the result of **Test models**, a model that did not answer gets a red icon; its message is in normal text.
- **Media.** A failed preview in the image editor and a failed check before restoring a version show the shared `ActionError`.
- **Search engines.** On Server admin › Search engines, a failed save shows in the Media card, above the Save button, instead of at the end of the page.
