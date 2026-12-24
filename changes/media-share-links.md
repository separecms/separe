Summary:
- Share files by link: give one file or a selection of the media library, private files too, to someone without an account. The link has an expiry, can be revoked and counts opens and downloads.
- The storage overview names the public files that nothing uses, and the file picker of a private document says which files stay public.

### Added
- **Share files by link.** **Share** on a file's page, in the new **⋯** menu of a file and in the bar of a selection makes a preview link with up to 100 files. The visitor sees each file with its picture, name, type and size, opens it in the browser and downloads one or all of them.
  - Private files can be shared. The dialog says how many are private, and their own addresses stay closed.
  - **Allow download** is a choice per link. Without it the page only shows the files.
  - The link holds a fixed list. A deleted file disappears from the page, a file added to the folder does not appear.
  - Files go out only through the link, which is checked on every request: a revoked or expired link closes them at once.
  - The same settings, expiry limits, list and permission (`preview:share`) as the links of documents and releases.
- `POST /v1/projects/:projectId/preview-links` and `create_preview_link` take `files` and `allowDownload`; `PATCH` and `update_preview_link` take `allowDownload`; the lists filter by `file`. Links have `files`, `allowDownload` and `downloadCount`. The files are at `GET /preview/:token/file/:file`.
- An agent's call that shares a private file waits for a person, like making one public (`media.public`).
- **Media › Storage** lists the public files that no document uses (`unusedPublic` in the statistics and `get_media_stats`).
- The menu of a file in the library has **Share…**, **Download** and **Move to…**, also from the keyboard with Shift+F10.

### Changed
- The file picker of a private document says that files without a lock are public and stay public in it.

### Fixed
- **Upload new** in the library picker of a private page's cover stores a private file, like every other upload into a private document.
