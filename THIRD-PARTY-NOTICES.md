# Third-party notices

Separe adapts parts of the open source projects below. Each part keeps its license notice in the files that carry it, and the adapted code is distributed with Separe under the license of the file that contains it ([LICENSING.md](LICENSING.md)). The packages Separe depends on are named, with their licenses, in the lockfiles.

## Chat SDK adapters (MIT, Vercel, Inc.)

- **Source**: `@chat-adapter/gchat` 4.49.0, part of the Chat SDK (<https://github.com/vercel/chat>).
- **Adapted in**: `src/chat/google-chat.ts` (the chat channels module): the Google Chat thread id format, the rule for the project-number token (signed by `chat@system.gserviceaccount.com`, checked against that account's certificates), the reply option for threads and the shapes of card clicks. No code of the package's dependencies was taken.
- **License**:

```text
MIT License

Copyright (c) 2026 Vercel, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
