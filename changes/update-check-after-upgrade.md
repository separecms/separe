Summary:
- After an upgrade the update check asks the registry again within the hour, so `separe-server doctor` no longer names an old release as the latest.

### Fixed
- **Update check after an upgrade.** The answer of the registry is cached for a day. A server that runs a newer version than that answer knows asks again after an hour, so `separe-server doctor` and Server admin › Updates name the right latest release.
