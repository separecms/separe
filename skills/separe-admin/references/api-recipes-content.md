# HTTP recipes: content, media and collaboration

Actions without a tool of their own, as the arguments of `call_api`. How to read a recipe: [api-recipes](api-recipes.md).

## Pages, databases and templates

- Delete a page of a tree (its subpages move up one level): `{ "method": "POST", "path": "/p/<project>/v1/tree/<dataset>/<type>/delete", "body": { "id": "<page id>", "children": "reparent" }, "dryRun": true, "confirm": true }`
- Cover and description above a database: `{ "method": "PATCH", "path": "/v1/projects/<project>/datasets/<dataset>/types/<type>/header", "body": { "description": "Every open project" }, "dryRun": true }`
- The template New starts from (`null`: a blank page): `{ "method": "PUT", "path": "/v1/projects/<project>/datasets/<dataset>/types/<type>/default-template", "body": { "template": "<template id>" }, "dryRun": true }`
- Plan a new document on a calendar day: `{ "method": "POST", "path": "/p/<project>/v1/calendar/<dataset>/plan", "body": { "type": "<type>", "date": "2027-03-01", "title": "Spring launch" }, "dryRun": true }`
- Refresh old embed previews: `{ "method": "POST", "path": "/v1/projects/<project>/embeds/refresh", "body": { "olderThanDays": 30 }, "dryRun": true }`

## Media

- Make image sizes before the first visitor: `{ "method": "POST", "path": "/p/<project>/v1/assets/<dataset>/warm", "body": { "all": true }, "dryRun": true }`
- Store one oversized image again at the limit: `{ "method": "POST", "path": "/p/<project>/v1/assets/<dataset>/<asset id>/optimize", "dryRun": true }`
- Point stored file URLs at the current media address: `{ "method": "POST", "path": "/v1/projects/<project>/media/rewrite-urls", "dryRun": true, "confirm": true }`
- Dismiss suggested tags (`tags` left out: all of them): `{ "method": "DELETE", "path": "/p/<project>/v1/assets/<dataset>/<asset id>/suggested-tags", "query": { "tags": "<tag>" }, "confirm": true }`

## Form submissions

- Delete a note on a submission: `{ "method": "DELETE", "path": "/p/<project>/v1/forms/<dataset>/<type>/submissions/<id>/notes/<note key>", "confirm": true }`
- Erase submissions with their history and files (for good): `{ "method": "POST", "path": "/p/<project>/v1/forms/<dataset>/<type>/submissions/delete", "body": { "ids": ["<id>"] }, "confirm": true }`

## Notes

- Create a notebook: `{ "method": "POST", "path": "/p/<project>/v1/notes/<dataset>/notebooks", "body": { "title": "Clients" }, "dryRun": true }`
- Rename it: `{ "method": "PATCH", "path": "/p/<project>/v1/notes/<dataset>/notebooks/<id>", "body": { "title": "Customers" } }`
- Delete it (its notes stay): `{ "method": "DELETE", "path": "/p/<project>/v1/notes/<dataset>/notebooks/<id>", "dryRun": true, "confirm": true }`
- Put an earlier version of a note back: `{ "method": "POST", "path": "/p/<project>/v1/notes/<dataset>/<note id>/revisions/restore", "body": { "revision": "<revision id>" }, "dryRun": true }`
- Follow a note (`false`: unfollow): `{ "method": "POST", "path": "/p/<project>/v1/notes/<dataset>/<note id>/follow", "body": { "following": true } }`

## Discussions

- Create a category: `{ "method": "POST", "path": "/v1/projects/<project>/discussions/categories", "body": { "name": "Ideas" } }`
- Change it: `{ "method": "PATCH", "path": "/v1/projects/<project>/discussions/categories/<id>", "body": { "description": "What we could build" } }`
- Delete it (its discussions stay): `{ "method": "DELETE", "path": "/v1/projects/<project>/discussions/categories/<id>", "confirm": true }`
- Edit your post: `{ "method": "PATCH", "path": "/v1/projects/<project>/discussions/posts/<post id>", "body": { "body": "The corrected text" }, "dryRun": true }`
- Move a reply to the Trash: `{ "method": "DELETE", "path": "/v1/projects/<project>/discussions/posts/<post id>", "confirm": true }`
- React to a post: `{ "method": "POST", "path": "/v1/projects/<project>/discussions/posts/<post id>/reactions", "body": { "emoji": "👍" } }`
- Take the reaction back: `{ "method": "DELETE", "path": "/v1/projects/<project>/discussions/posts/<post id>/reactions", "query": { "emoji": "👍" }, "confirm": true }`
- Follow a discussion: `{ "method": "POST", "path": "/v1/projects/<project>/discussions/<id>/follow", "body": { "following": true } }`

## Inbox

- Ask people to review a document: `{ "method": "POST", "path": "/v1/projects/<project>/inbox/review-requests", "body": { "documentId": "<id>", "users": ["<user id or email>"], "note": "Please check the prices" } }`
- Follow a saved view (`list_views`): `{ "method": "PUT", "path": "/v1/projects/<project>/inbox/subscriptions", "body": { "viewId": "<view id>", "on": true } }`
