### Changed
- **`og_configure` and `og_install_font` always wait for a person.** An agent's change to the plugin's settings (`update_plugin_settings`) waits too. Dry runs still run at once. The real call waits in the project's Tasks, whatever the agent policy says ([Agent boundaries](../../../docs/reference/permissions.md#agent-boundaries)). The `og` skill says so.
