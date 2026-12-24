Summary:
- Security: a request that may reach public addresses only could go out on an open connection to a private address of the same name.

### Security
- Every outbound request has a connection of its own. Before, a request that is limited to public addresses (a step of an automation, a snapshot target) could reuse a connection that another part of the server had opened to a private address of the same host name and port, for example to an AI provider in the internal network, without the check of the address. It needed the name of that host and a request within a few seconds.
