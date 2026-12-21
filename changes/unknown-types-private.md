Summary:
- Security: documents of a type missing from the schema are private, not public (TES-914).

## Security
- **Documents of a type the schema does not know are private.** When a type left the schema while its documents stayed (a schema deploy that removes it, or a project snapshot restored with an older schema, such as one from before the `knowledge` module was removed), anonymous readers and tokens without a grant could read those documents. They are now treated as documents of a private type: the public API, the CDN, search and webhooks leave them out, and members with `content:read` still see them so an admin can restore the type or delete them ([Private types and datasets](../guides/access-control/private-content.md#private-types-and-datasets)).
