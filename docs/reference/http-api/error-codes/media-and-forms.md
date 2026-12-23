---
updated: 2026-12-23
---

# Error codes: media, files and forms

The error codes of forms and private files, transcripts, the media library and other files.

Every code, with the page it is on, is listed on [Error codes](../error-codes.md). Credentials, errors, paging and the other conventions of every route are on the [HTTP API reference](../../http-api.md) page.

**On this page**

- [Forms and private files](#forms-and-private-files)
- [Transcripts](#transcripts)
- [Media error codes](#media-error-codes)
- [Other files error codes](#other-files-error-codes)

## Forms and private files

Errors of the public form endpoint (`POST /p/:projectId/v1/forms/:dataset/:type`) and of signed private file URLs. See [Forms](../../../guides/forms.md).

| Status | Code | When it happens · what to do |
|---|---|---|
| 404 | `form_not_found` | The type does not exist, is not private, or has no enabled `form`. Check the type name and `form.enabled`. |
| 422 | `invalid_screen` | `_screen` is not `"<width>x<height>"` with whole numbers from 1 to 16384 (for example `"1440x900"`). |
| 403 | `private_type_not_granted` | Reading a form or its submissions with `content:read` when the credential's type scope does not name the private type (`details.type`). |
| 403 | `form_submissions_forbidden` | Reading a form or its submissions, or writing a submission, with `content:read` but without `content:private-fields` (`details.type`, `details.required`). Submissions are visitors' personal data. |
| 401 | `token_required` | The form has `requireToken: true` and the request has no token. |
| 403 | `submission_create_denied` | A new document of a form type through the data API, an action or MCP, by someone who is not a project admin. Submissions arrive through the form endpoint (MCP: `send_test_submission` sends a test); a project admin can add one by hand ([Add a submission by hand](../../../guides/forms/submissions.md#add-a-submission-by-hand)). |
| 403 | `origin_not_allowed` | The browser `Origin` may not post the form: it is not in the form's `origins`, or, when the form has none, not in the project's CORS origins. `details.allowedBy` names the list that applies. Add the site's origin there. |
| 400 | `captcha_failed` | The captcha token is missing or did not verify. |
| 409 | `idempotency_in_progress` | Another request with the same `Idempotency-Key` is still being processed (a captcha check or file upload). Retry with the same key once it finishes: the retry returns that submission. |
| 503 | `captcha_unavailable` | The captcha provider could not be reached, or the secret named by `captcha.secretEnv` is not set on the server (logged). Retry later; an admin sets the secret. |
| 422 | `consent_required` | A `consent` field was not `true`. The visitor must tick it. |
| 422 | `file_upload_required` | A file field was sent as a plain value. Upload it with `multipart/form-data`. |
| 422 | `unexpected_file` | A file was uploaded for a field that does not accept files. Send files only for file and image fields. |
| 413 | `too_many_files` | More files than the form allows (`form.maxFiles`, default 5). Send fewer files. |
| 422 | `invalid_status` | Setting a submission status that is not one of the type's statuses (`details.allowed`). |
| 422 | `invalid_assignee` | Assigning a submission to someone who is not a project member whose role may read the form, or `"me"` with a project token (it acts for nobody). Assign a member's user id, or `null` to unassign. |
| 422 | `invalid_follow_up` | A follow-up date that is not `YYYY-MM-DD` or `null`. |
| 422 | `note_too_long` | A submission note over 4,000 characters. Split it into several notes. |
| 422 | `too_many_notes` | A submission already keeps 200 notes. Delete old notes first. |
| 400 | `id_not_allowed` | A write-only token chose a document id or used `createIfNotExists`. Write-only tokens create documents with server-generated ids only. |
| 403 | `invalid_signature` | A private file URL, or an asset URL of a private dataset, without a valid signature, or with one made for another project, dataset, asset or kind. |
| 410 | `url_expired` | A signed private file or private-dataset asset URL past its `exp`. |
| 400 | `invalid_form_settings` | A form's settings (`PATCH …/forms/:type`, `update_form`) are invalid: `details` lists the paths (`forms.<type>.retentionDays`, …). |
| 400 | `invalid_form_fields` | Creating or changing a form (`POST /v1/projects/:projectId/forms`, `PATCH …/forms/:type`, `create_form`, `update_form`) with an unusable field list. |
| 400 | `invalid_type_name` | The form's `typeName` is not camelCase (`^[a-z][a-zA-Z0-9]{0,63}$`), or is the reserved name `templates`. |
| 409 | `form_type_exists` | The project already has a type with the form's name. |

- **`invalid_screen`**: Always checked, whether client details records forms or not. Send a valid size or leave `_screen` out; the SDK's `screen` option builds it.
- **`private_type_not_granted`**: Add it: `{ "types": { "read": ["*", "<type>"] } }` (**Settings › API › Tokens › Advanced › Document types**, or `PATCH /v1/projects/:pid/tokens/:id`); for a person, the role's type scope. Callers without `content:read` get `404`.
- **`form_submissions_forbidden`**: Ask a project admin for a role that holds `content:private-fields` (contributor, editor, developer, admin or owner), or add it to the custom role or token ([Permissions: Form submissions](../../permissions.md#form-submissions)). A viewer never reads submissions. Callers without `content:read` get `404`.
- **`token_required`**: Submit from your server (for example a Next.js server action) with a token that has `content:create` for the type.
- **`captcha_failed`**: Send the widget's token in the provider's field (`cf-turnstile-response`, `h-captcha-response`, `g-recaptcha-response`) or as `_captcha`.
- **`invalid_signature`**: Query the asset again (readers get signed URLs) or request one from the `private-url` route.
- **`url_expired`**: Request a new link from `GET /p/:projectId/v1/assets/private-url/:dataset/:assetId` (the Studio does this when you open a file) or query again.
- **`invalid_form_fields`**: `details` lists each problem with its path (`fields[2].pattern`: invalid regular expression, `fields[1].options`: a select without choices, a field name with `-`, a duplicate name, `consent` on a non-checkbox). Fix the listed fields.
- **`invalid_type_name`**: Pick a name such as `contactLead`, or leave it out to derive it from the title.
- **`form_type_exists`**: `details.suggestion` is a free name: pass it as `typeName` for a new form, or change the existing form with `PATCH /v1/projects/:projectId/forms/:type` (`update_form`).

## Transcripts

Speech to text for audio and uploaded video files, through the project's AI provider ([Transcripts](../../../guides/images-and-media/video-and-audio.md#transcripts)).

Transcribe a file. The body is optional:

```http
POST /p/<project>/v1/assets/<dataset>/<assetId>/transcribe
{ "lang": "en", "prompt": "Separe, GROQ", "dryRun": false }
```

- It needs `content:write` and AI in the project: `ai:use`, the project's budget, a model that transcribes (Server admin › AI › Use for › Transcription).
- It returns `{ assetId, dryRun, transcript, model, provider, duration, parts, bytes, costUsd }`. `transcript` is `{ _type: "audioTranscript", text, lang?, segments: [{ _key, start, end, text }] }`, ready for the field's `transcript`. Nothing is stored: the Studio puts it into the field, and the MCP tool `transcribe_asset` can write it into a draft.
- `dryRun: true` returns `parts` and `estimatedCostUsd` and sends nothing.
- Files over 24 MB are split into parts (MP3 and WAV only), up to 200 MB.
- The call is in the project's AI log (feature `transcribe`).

Read a transcript as WebVTT, for a `<track>`:

```http
GET /p/<project>/v1/transcripts/<dataset>/<documentId>.vtt?field=<path>
```

- `field` is the path of the audio or video field: `audio`, `media.audio` or `body[_key=="a1"].audio`.
- Anonymous callers read published documents of public datasets, like `GET /data/doc`. `perspective=drafts` reads the draft and needs `content:read`.
- It answers `text/vtt; charset=utf-8`, cached like document reads (an ETag; shared caching for anonymous reads of public datasets).
- A transcript without timed lines gets one cue per sentence, spread over the duration.
- `POST …/transcribe` checks the budget first: when the estimated cost of the whole file is more than what is left, it answers `402 ai_budget_exceeded` with `details.estimatedCostUsd` and sends nothing.
- Errors: `400 bad_request` without `field`, `404 not_found` (no such published document), `404 transcript_not_found` (the field has no transcript).

## Media error codes

| Status | Code | When it happens · what to do |
|---|---|---|
| 400 | `invalid_image_param` | An image URL parameter is malformed. |
| 400 | `invalid_crop_mode` | An image URL's `crop` is not `center`, `focalpoint`, `entropy` or edges (`top`, `bottom`, `left`, `right`, at most one per axis, e.g. `top,left`). |
| 400 | `invalid_focal_point` | An image URL's `fp-x` or `fp-y` is not a number from 0 to 1. Use fractions of the image, e.g. `fp-x=0.7&fp-y=0.3` with `fit=crop&crop=focalpoint`. |
| 400 | `unknown_image_preset` | An image URL names a preset the project does not have (`details.presets` lists them). |
| 403 | `image_presets_only` | The project serves public images only through named presets, and the URL has other parameters. |
| 503 | `overloaded` | An image transform was not ready within 20 seconds, or its queue was full (`Retry-After`). Image URLs, public and private, answer with a fallback image instead. |
| 422 | `private_asset` | Setting a thumbnail on a private file (a form upload). Private files are only shown through signed URLs. |
| 409 | `private_file_exists` | A private upload (`?private=true`, `upload_asset { private: true }`) has the same bytes as another person's private file that you may not read, or that nothing uses yet. |
| 403 | `media_publish_required` | A change would make private files public (also a move or a folder), and the caller has no `content:publish`. |
| 403 | `media_private_hidden` | A token without `separe.privateMedia` in `types.read` would make files public that it cannot see. |
| 409 | `media_visibility_api_only` | A plain mutation would make a private file public. Use the bulk route or `update_assets`. |
| 409 | `private_asset_exists` | The uploaded bytes are in the library as a private file the token may not see. |
| 409 | `transcription_unavailable` | None of the project's models can transcribe: Anthropic and OpenRouter have no `/audio/transcriptions`. Add an OpenAI or OpenAI-compatible model under Server admin › AI › Use for › Transcription. |
| 413 | `transcription_too_large` | The file is over 200 MB, or over 24 MB in a format that is not split (M4A, Ogg, WebM, FLAC, video). Convert it to MP3, or upload shorter parts. |
| 422 | `transcription_unsupported_asset` | Transcribe was asked for a file that is not audio or video, or in a format the endpoint does not take. |
| 422 | `transcription_unsupported_field` | `transcribe_asset`: `path` is not an audio or video field of the document. |
| 422 | `transcription_no_file` | `transcribe_asset`: the field has no uploaded file (an external video cannot be transcribed). |
| 404 | `transcript_not_found` | `GET …/transcripts/…vtt`: the field has no transcript. Transcribe it first. |
| 500 | `media_url_invalid` | `SEPARE_MEDIA_URL` is not an http(s) origin (it has a path, query or credentials); the server does not start. |
| 400 | `invalid_folder_name` | A [media folder](../assets.md#media-folders) name is empty, longer than 120 characters, has `/`, or is reserved (`root`, `fld_…`). |
| 404 | `asset_folder_not_found` | No such media folder in this dataset. List them with `GET …/assets/:dataset/folders` or `list_asset_folders`. |
| 409 | `asset_folder_exists` | The parent already has a folder of that name. Pick another name. |
| 409 | `asset_folder_not_empty` | Deleting a folder that holds files or folders. Pass `moveTo` (a folder or `root`). |
| 413 | `too_many_folders` | The dataset has 2000 media folders. |
| 422 | `asset_folder_too_deep` | Folders nest at most 8 levels. Choose a parent higher up. |
| 422 | `asset_folder_cycle` | A folder cannot move into itself or below itself. |

- **`private_file_exists`**: Nothing of that file is returned. Upload it to the library instead, or save a changed copy (another format or size).

- **`invalid_image_param`**: `details.param` names the parameter, and the `hint` lists every parameter. See [Transform parameters](../../../guides/images-and-media/images.md#transform-parameters). Raised for:
  - a value that is not a number;
  - an unknown `fit`, `fm`, `auto`, `flip` or `or` value;
  - a `bg` that is not hex RGB, ARGB, RRGGBB or AARRGGBB;
  - a `rect` that is not four numbers;
  - an `invert` that is not true or false.

  Numbers out of range are clamped, not refused.
- **`invalid_crop_mode`**: See [Focal point cropping](../../../guides/images-and-media/images.md#focal-point-cropping).
- **`unknown_image_preset`**: use a name from `details.presets`, or add the preset in **Settings › Media › Image presets**. See [Named presets](../../../guides/images-and-media/images.md#named-presets).
- **`image_presets_only`**: `details.params` names the refused parameters and `details.presets` the presets.
  - Use `?preset=<name>`, optionally with `w`. `w` is rounded up to `settings.media.transforms.widths`.
  - Signed-in Studio users and tokens with `content:read` keep every parameter. Signed URLs do not: the signature covers the asset, not its parameters.
  - An admin allows every parameter again with `settings.media.transforms.mode: "any"`.
- **`overloaded`**: retry after the delay. Cached sizes are served without waiting. `details.queued` is `true` when the transform is still being made, so a retry finds it. Public image URLs (`/images/…`) never answer with it: they serve the stored file, or the cached optimized rendition, with `Cache-Control: no-store` and `X-Image-Fallback` ([Under load](../../../guides/images-and-media/images.md#under-load)). Neither do private files (signed form uploads, comment attachments, files of the files area): they answer `200` with the stored file and `X-Image-Fallback: original`, never cached. The Studio's image editor still answers with it. For busy sites, put a CDN in front of `/images/`.
- **`media_url_invalid`**: Set it to scheme and host only, e.g. `https://cdn.example.com`. `separe api POST media/rewrite-urls` reports it as `400`.

## Other files error codes

[Other files](../assets.md#other-files) lists the routes.

- **`403 forbidden`** with `details.required: "files:manage"`: the caller has the permission in no dataset of the project (or, for the orphans report, not in every dataset).
- **`404 file_not_found`**: no such file, or not one the caller may manage. The message never repeats the id.
- **`404 file_missing`**: the file is listed but its stored bytes are gone. Only deleting it works; the orphans report and `separe doctor` check the storage.
- **`413 too_many_files`**: more than 500 files in one download, or 200 in one delete. `details.max` says how many.
- **`413 zip_too_large`**: the selection has more than 1 GB. Download fewer files at once.
- **`429 zip_busy`**: two downloads of the project are running. Wait until one finishes.
- **`409 orphans_not_scanned`**: a cleanup without a finished report. Scan first and wait until `status` is `done`.
- **`409 orphans_unsupported`**: the media storage cannot list its files.
- **`409 backup_running`**, **`409 dataset_frozen`**, **`409 file_moves_waiting`**: a cleanup waits while a server backup runs, a dataset of the project is frozen, or files of the project are moving between public and private storage. Try again later.
