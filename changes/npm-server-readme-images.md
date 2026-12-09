Summary:
- The images and links of the `@separecms/server` page on npm work.

### Fixed

- **npm page of `@separecms/server`:** the package names the repository without a directory. It ships the repository's README, and npm resolves a README's relative images and links inside the repository directory a package names; with `packages/server` they pointed at files that do not exist.
