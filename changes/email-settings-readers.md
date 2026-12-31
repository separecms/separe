## Email credentials and SMTP hosts

Summary:
- Security: **Email settings follow one set of rules** for the server, organizations and projects: no line breaks or `env:` references in credentials, no link-local SMTP hosts.

### Changed
- **Email credentials** of the server and of organizations refuse environment references (`env:NAME`) with `422 invalid_email_settings`, as projects do. They were saved as the password itself, so sending failed ([Credentials and the secret key](docs/self-hosting/email.md#credentials-and-the-secret-key)).
- The hint of `secret_key_missing` offers an `env:` reference only where one is accepted.

### Security
- **Project credentials** with a line break are refused with `422 invalid_email_settings`. A provider key with one could appear in the error of the email log.
- **SMTP hosts** on link-local addresses (cloud metadata) are refused for projects too when private networks are allowed, and in every IPv6 form. A stored one stays readable, but nothing is sent through it ([Private networks](docs/self-hosting/email.md#private-networks)).
