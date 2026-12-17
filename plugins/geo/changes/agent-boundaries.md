### Changed
- **`geo_llms_txt_update` always waits for a person.** Its dry run still runs at once. The real write waits in the project's Tasks, whatever the agent policy says ([Agent boundaries](../../../docs/reference/permissions.md#agent-boundaries)).
- **The `geo` skill asks the person to change the firewall.** When `geo_robots` reports `firewall_blocks_search`, the agent asks the person to turn off the `ai-search` preset in the Studio. Agents cannot change the firewall.
