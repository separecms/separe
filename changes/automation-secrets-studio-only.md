## Automation secrets are set by people

Summary:
- Breaking: agents and API tokens cannot set or delete automation secrets; a person does it in the Studio, under Automations › Secrets.

### Changed
- **`PUT` and `DELETE …/automation-secrets/:name` need a Studio session.** An agent or a token gets `403 studio_only` with the address of the screen, as for other credentials. It still lists the names, hints and hosts ([Agent boundaries](docs/reference/permissions.md#studio-only)).

### Upgrade notes
- Stored secrets and the automations that use them keep working.
- A script or a CI job that sets automation secrets with a token stops working: set the secrets once in the Studio, under **Automations › Secrets**.
