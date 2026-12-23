---
updated: 2026-12-23
---

# Media library: files, video and audio

Files, PDFs, video and audio in documents and on the website, and transcripts of video and audio.

In the Studio: [Upload and organize files](../../manual/upload-files.md).

The other pages of this guide are listed on [Media library](../images-and-media.md).

The `curl` examples use these variables. The token needs `assets:write` for uploads and edits:

```bash
export SEPARE=http://localhost:4400   # the server
export PROJECT=<project id>
export TOKEN=<token>
```

**On this page**

- [Files, PDFs and video](#files-pdfs-and-video)
- [Video](#video)
- [Audio](#audio)
- [Transcripts](#transcripts)

## Files, PDFs and video

Upload non-images to the files route:

```http
POST /p/:projectId/v1/assets/files/:dataset
```

Files are served from `/files/<projectId>/<dataset>/<sha1>.<ext>`.

- **Ranges.** `Range` requests are supported (`206 Partial Content`), so `<video>` and `<audio>` can seek.
  - A range that starts past the end of the file gets `416 Range Not Satisfiable`, with `Content-Range: bytes */<size>`.
  - A suffix range longer than the file (`bytes=-5000000`) returns the whole file as `206`.
- **Downloads.** Files are sent with `Content-Disposition: inline` by default. For PDFs, see below.
  - `?dl=1` forces a download named after the hashed file (`<sha1>.pdf`).
  - `?dl=brochure.pdf` uses the name you give, so pass `originalFilename` for friendly names.
  - `?dl=` names with non-ASCII characters are sent as RFC 6266 `filename*`, with a safe ASCII fallback.
- **Media play inline.** See [File kinds](library.md#file-kinds) for every detected type and its metadata.
- **PDFs download** when they are opened from another site, such as a link on your website. They open inline only in the Studio's own viewer.
  - A PDF cannot carry a Content-Security-Policy, because browsers' PDF viewers stop working under one. So it is not shown as a page on the CMS domain, where the Studio session lives.
  - A project can allow it: **Settings › Media › Advanced › Show PDFs in the browser** (`settings.media.inlinePdf: true`).
  - PDFs are never framed by other sites (`X-Frame-Options: SAMEORIGIN`).
  - To show PDFs inline on your website, serve them from your site's own domain, or open them with a viewer such as pdf.js.
- **Previews.** PDF and video previews (`metadata.thumbnail.url`) are served from `/thumbs/<projectId>/<dataset>/<sha1>.webp`.
  - The Studio makes them in the browser on upload. For files imported through the API or MCP, it makes them the first time an editor opens the file's detail. So `metadata.thumbnail` can be missing until then.
  - Each dataset has its own preview. Private files (form uploads) never get one.

There is no transcoding. Upload web-ready MP4 or WebM files: H.264, or VP9/AV1. `faststart` MP4s start playing sooner.

`metadata.duration`, `metadata.dimensions` and `metadata.codec` are read from the container, also for fragmented MP4s. Their duration is the sum of their fragments.

For video on a page, use the [video field](#video).

## Video

A `video` field holds an uploaded video or, when you allow it, a YouTube, Vimeo, HLS, Mux or video file link. It carries a poster, captions and subtitles, alt text and playback hints. The server stores and serves the file as uploaded. There is no transcoding.

1. Add the field to a type.

   ```ts
   defineField({ name: 'intro', type: 'video', options: { external: ['youtube', 'vimeo'] } })
   ```

2. In the Studio, drop a video on the field, or choose one from the library. With `options.external`, **Paste a link** takes a URL instead.
3. Pick a poster. Seek the player to a good frame and click **Use current frame**. The browser captures it and uploads it as an image. **Upload image** takes a poster you made.
4. Add captions with **Add a .vtt file**. A name like `intro.sk.vtt` sets the language. Change the kind (subtitles, captions, descriptions, chapters) and pick the default track.
5. Write the alternative text. Turn on **Autoplay**, **Loop** or **Muted** for background videos. Autoplay also mutes, because browsers block autoplay with sound.

### Render it

Query the field with the URLs resolved on the server:

```groq
*[_type == "post" && slug.current == $slug][0]{
  "intro": intro{
    alt, autoplay, muted, loop, width, height, provider,
    "src": separe::videoSrc(@),
    "poster": separe::videoPoster(@, { "w": 1280 }),
    "tracks": separe::videoTracks(@, $lang)
  }
}
```

Or render the stored value with the SDK. Dereference the assets, or pass the media host so the SDK builds the URLs:

```tsx
import { Video } from 'separe/react'

// query: intro{..., asset->, poster{..., asset->}, tracks[]{..., asset->}}
<Video value={post.intro} options={{ posterWidth: 1280 }} className="w-full rounded-lg" />
```

`<Video>` renders `<video>` with the poster, the source and the `<track>`s. For YouTube and Vimeo it renders an `<iframe>` (youtube-nocookie.com). HLS and Mux streams play natively in Safari and on iOS. For other browsers, pass hls.js from a client component:

```tsx
'use client'
import Hls from 'hls.js'
import { Video } from 'separe/react'

export const StreamVideo = (props: { value: unknown }) => <Video value={props.value as never} hls={Hls} />
```

Websites without React use `separe/video`:

```ts
import { resolveVideo, videoToHTML } from 'separe/video'

const config = { baseUrl: 'https://cms.example.com', projectId: 'p1', dataset: 'production' }

// <video …> or <iframe …>
const html = videoToHTML(post.intro, config)
// { kind, provider, src, type, poster, tracks, width, height, autoplay, … }
const v = resolveVideo(post.intro, config)
```

Things to know:

- **Captions** are WebVTT files (`text/vtt`). The server detects them by their `WEBVTT` header.
  - A website on another domain needs CORS for `<track>`.
  - The SDK sets `crossorigin="anonymous"`, and asset responses allow any origin.
- **Metadata.** The server reads the duration, frame size and codec from the file header on upload. The Studio fills what is missing from the browser, also for external links.
- **Posters** do not need alt text. The video's `alt` describes it.
- **Agents** upload with `upload_asset` and put the returned `videoValue` into the field. They upload `.vtt` files the same way and add them to `tracks` ([Media for agents](../images-and-media.md#media-for-agents)).
- **Transcripts.** An uploaded video can be transcribed like audio. Its transcript is also its captions track ([Transcripts](#transcripts)).

The value shape and the options are in the [schema reference](../../reference/schema/media-and-rich-text.md#video).

## Audio

An `audio` field holds an uploaded audio file: a podcast episode, a narrated article, an interview. It carries a title, a description, an optional cover image and chapters. The server stores and serves the file as uploaded. There is no transcoding.

1. Add the field to a type.

   ```ts
   defineField({ name: 'episode', type: 'audio', options: { maxDuration: 3600 } })
   ```

2. In the Studio, drop an audio file on the field, click **Upload**, or **Choose from library**.
3. Listen in the player. It shows the duration and the format the server read from the file.
4. Give it a **Title** and a **Description** (show notes). Add a **Cover image** (artwork) if the site shows one.
5. Add **Chapters**: seek the player, click **Add chapter at current time** and type the title. Type a time like `12:30` to change it.

**Replace** swaps the file and keeps the title, cover and chapters. **More › Remove audio** clears the field.

### The player

The same player is in the field and on the asset page of the media library.

- **Play** and **Pause**, a seek bar, **Back 10 seconds** and **Forward 30 seconds**.
- **Playback speed**: 0.75× to 2×.
- The elapsed and total time. Screen readers hear the seek position as "1 minute 15 seconds of 24 minutes".

Keyboard, when focus is in the player:

- `Space` or `K` plays and pauses.
- `←` and `→` jump 5 seconds; `J` and `L` jump 10 seconds.
- `Home` and `End` go to the start and the end.

### Options

- `accept`: the accepted types. The default is `audio/*`.
- `maxSize`: the largest file in bytes.
- `maxDuration`: the longest audio in seconds. The server checks the duration it read from the file, not the value's copy (`audio_too_long`).
- `cover: false` hides the cover image.

### Render it

Dereference the asset in the query:

```groq
*[_type == "post" && slug.current == $slug][0]{
  "audio": audio{
    title, description, duration, chapters,
    "src": asset->url,
    "type": asset->mimeType,
    "cover": separe::imageUrl(cover, { "w": 600, "h": 600 })
  }
}
```

Websites use `separe/audio`. It resolves the file URL, the MIME type and the duration, from a dereferenced asset or from the asset id and the media host:

```ts
import { resolveAudio, audioToHTML, isoDuration } from 'separe/audio'

const config = { baseUrl: 'https://cms.example.com', projectId: 'p1', dataset: 'production' }

// <audio controls preload="metadata" aria-label="…"><source …></audio>
const html = audioToHTML(post.audio, config)
// { src, type, duration, durationText, title, cover, chapters }
const a = resolveAudio(post.audio, config)
// "PT24M10S", for schema.org PodcastEpisode or AudioObject
const duration = isoDuration(a?.duration)
```

Things to know:

- **Formats.** Upload web-ready files: MP3, AAC (M4A), Opus or Vorbis (Ogg or WebM). WAV and FLAC play in browsers too but are large.
- **Metadata.** The server reads the duration and the codec from the file header on upload. The Studio fills a missing duration from the browser.
- **Covers** do not need alt text. The audio's title describes it.
- **Transcripts.** **Transcribe** turns the speech into timed lines you can edit. The player shows them as captions ([Transcripts](#transcripts)).
- **Agents** upload with `upload_asset` and put the returned `audioValue` into the field with `create_document` or `edit_document` ([Media for agents](../images-and-media.md#media-for-agents)).

The value shape and the options are in the [schema reference](../../reference/schema/media-and-rich-text.md#audio).

## Transcripts

A transcript is the text of what is said in an audio or uploaded video file, in timed lines. It is stored on the field's value (`transcript`) and saved with the document.

- **Captions:** the Studio's audio player shows the lines while it plays. Websites add them to `<video>` and `<audio>` as WebVTT.
- **Search:** the [search engine](../search.md) indexes the transcript, so the document is found by what is said in it.
- **Accessibility:** captions and a readable transcript help people who cannot listen, and the European Accessibility Act asks for them on public video.

### Transcribe in the Studio

1. Open a document with an audio field, or a video field with an uploaded video.
2. In **Transcript**, click **Transcribe**. The file goes to the project's AI model. Long recordings take a minute or more.
3. Correct the lines. Each line has a start, an end and its text. **Play** starts the player at that line, and **Add line at current time** adds one.
4. Set the **Language** (`en`, `de`) if the model did not.
5. Save the document. **Transcribe again** replaces the transcript and your edits, after you confirm.

**More** copies the text or the WebVTT link, or removes the transcript.

The button is off when the project cannot transcribe. The panel says why:

- The project's model cannot transcribe. Anthropic and OpenRouter have no transcription endpoint.
- You may not use AI in the project (`ai:use`), or the project spent its AI budget.
- The dataset is private, and the project does not allow its media to be sent ([Private datasets and AI](other-files-and-privacy.md#private-datasets-and-ai)).

### Which model transcribes

Transcription uses an OpenAI or OpenAI-compatible `/audio/transcriptions` endpoint, for example OpenAI `whisper-1` or a Whisper server on your network.

- **Server admin › AI › Use for › Transcription** picks the connection and model ([Server AI: Transcription](../ai/models.md#transcription)).
- Without that setting, an OpenAI connection of the project's models transcribes with `whisper-1`.
- Anthropic cannot transcribe. A project that uses only Claude gets `409 transcription_unavailable` with a hint.

Every request is in the project's [AI log](../ai/projects.md#the-ai-log) as feature `transcribe`, with its cost, and counts toward the project's AI budget:

- **Priced models:** `whisper-1` by the minute (0.006 USD, OpenAI's list price), the `gpt-4o` transcribe models by the tokens they report.
- **Models without a price** (a Whisper server on your network): counted at 0.006 USD a minute anyway, marked `costEstimated` in the log. A transcription is never free for the budget.
- **Before sending:** the whole file's estimated cost must fit what is left of the budget. Otherwise the call is refused with `402 ai_budget_exceeded` and the estimate, and nothing is sent, so a long file never stops half-way.

### Long files

A provider takes at most 25 MB per request. The server sends files of up to 24 MB as they are.

- **MP3 and WAV** files up to 200 MB are split into parts under 24 MB, without decoding: MP3 at frame boundaries, WAV at whole samples. The parts are transcribed one after the other and joined, with their times moved by each part's start.
  - Junk between MP3 frames (a corrupted run, an embedded chunk) is skipped, and the audio after it is kept.
  - An MP3 that ends in more than 64 KB the server cannot read as frames is refused (`422 transcription_unsupported_asset`), so a transcript never silently misses the end.
- **Other formats** (M4A, Ogg, WebM, FLAC, MP4 video) must fit one request. A larger file is refused with `413 transcription_too_large`.

To fit an hour of speech into one request, convert it to MP3 at 64 kb/s mono (about 29 MB an hour, split into two parts).

Models that return text without timed lines (OpenAI's `gpt-4o` transcribe models) get lines anyway: the text is split into sentences, spread over the file's duration in proportion to their length. Correct their times in the Studio when captions must be exact.

### On the website

Query the transcript with the field:

```groq
*[_type == "post" && slug.current == $slug][0]{
  _id,
  "audio": audio{ "src": asset->url, transcript }
}
```

The text is `audio.transcript.text`. The timed lines are `audio.transcript.segments` (`start` and `end` in seconds).

The server serves the transcript as WebVTT:

```http
GET /p/:projectId/v1/transcripts/:dataset/<document id>.vtt?field=<field path>
```

The demo's podcast episode has one:

```bash
curl "$SEPARE/p/$PROJECT/v1/transcripts/production/separe-sessions-1.vtt?field=audio"
```

Use the URL as a `<track>` of a video:

```html
<video src="…" controls crossorigin="anonymous">
  <track kind="captions" srclang="en" label="English" default
    src="https://cms.example.com/p/p1/v1/transcripts/production/<document id>.vtt?field=intro">
</video>
```

- `field` is the field's path: `audio`, `media.audio`, or `body[_key=="a1"].audio` for a block.
- Anonymous requests read published documents of public datasets. Drafts need a token with `content:read` and `perspective=drafts`.
- A website on another domain needs its origin in **Settings › API › CORS origins**, as for any API read.
- Browsers show `<track>` captions on `<video>`. For `<audio>`, show the current line next to your player.

### Agents

`transcribe_asset` transcribes through MCP ([MCP tools](../../reference/mcp-tools/plugins.md#transcripts)).

- With `documentId` and `path`, it writes the transcript into the field of the document's draft:

  ```json
  { "documentId": "separe-sessions-1", "path": "audio" }
  ```

- With `assetId` only, it returns the transcript and writes nothing.
- `dryRun` returns the number of requests and the estimated cost, and sends nothing.

Agents can also write `transcript` themselves with `edit_document`, for example from a transcript they already have.
