Summary:
- Fixed: The docs say how to check a published page as a visitor when the browser has opened Preview.

### Fixed

- **[Check a page as a visitor](docs/guides/frontend-integration.md#check-a-page-as-a-visitor).** The deployment check of **Connect any frontend** told readers to use a private window, which still shows the draft when Preview was opened in the same private session. It now asks for a session that never opened Preview, or for leaving draft mode first. Thanks to @laotoutou for the report ([#1](https://github.com/separecms/separe/issues/1)).
