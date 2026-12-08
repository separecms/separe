// TES-585: the document_type of a discussion post in `comments` (006_discussions.sql). `~` is in no type name, so no
// comment code takes it for a document. Its own module: the file source (src/files/sources/discussions.ts) needs it
// without importing the discussion service (an import cycle through the comments service).
export const DISCUSSION_TYPE = '~discussion'
