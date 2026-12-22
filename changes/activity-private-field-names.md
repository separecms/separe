Summary:
- Security: The activity log and notifications no longer name changed private fields to people and channels that may not read them.

### Security
- **Private field names in the activity log.** An entry listed every changed field, also the private ones, for readers without `content:private-fields`. Values were never stored in the log. The list, single entries, exports, archives, the live stream, the organization's overview, `list_activity` and notification rules without `includePrivate` now leave these names out ([Private fields](docs/guides/access-control/private-content.md)).
