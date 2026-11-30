# Security

Report a vulnerability privately to hello@mindlytics.in, not in a public issue. We answer within 3 working days.

How mai-wbp handles your key:

- Stored only in `~/.config/mai-wbp/config.json` with owner-only permissions (0600); never printed in full.
- Sent only as an `Authorization` header, only over https (http only to localhost), and never on a redirect.
- No telemetry: the CLI talks only to the API URL you configured.
- No runtime dependencies.
