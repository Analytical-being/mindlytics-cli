# mindlytics-cli

The [Mindlytics](https://mindlytics.in) WhatsApp Business API from your terminal, and a skill that lets AI agents
(Claude Code, Codex, Cursor and others) work your WhatsApp inbox safely.

- Read and answer customer chats, find and tag contacts, send approved templates, run broadcasts, check delivery, manage webhooks.
- Every API endpoint is a command, read from the API's own OpenAPI spec, so new endpoints show up without an update.
- JSON output and clear exit codes for scripts and agents.
- Nothing reaches a customer without an explicit yes.
- No dependencies.

## Install

Node.js 22 or newer:

```bash
npm install -g mindlytics-cli
```

The command it installs is `mai-wbp`.

## Log in

Create an API key in Mindlytics under **Settings → API Keys**, with only the scopes you need. Then:

```bash
mai-wbp login          # paste the key at the hidden prompt
mai-wbp whoami         # organization, plan, the key's scopes, calls left today
```

Without a terminal (an editor's shell, a script, an agent) there is no hidden prompt: pipe the key in with
`pbpaste | mai-wbp login`. The key is saved in `~/.config/mai-wbp/config.json`, readable only by you. For CI, set `MAI_WBP_API_KEY` instead.

Several organizations (agencies): `mai-wbp login --profile client-a`, then `--profile client-a` on any command
or `mai-wbp profile use client-a`.

Read-only: `mai-wbp login --read-only` saves a profile that refuses every request that changes something,
whatever the key's scopes.

## Use

```bash
mai-wbp --help                                   # every command
mai-wbp conversations list --status OPEN --table
mai-wbp conversations list-messages <id> --limit 20
mai-wbp conversations send-reply <id> -d text="Your order ships today."
mai-wbp contacts list --tag vip --all
mai-wbp contacts create -d phoneNumber=919876543210 -d name="Asha Patel" -d tags:='["vip"]'
mai-wbp templates list --table
mai-wbp templates list --name order_update       # one template and the variables it needs
mai-wbp templates create --json @template.json --yes   # sent to Meta for review, comes back PENDING
mai-wbp contacts opt-out <id> -d reason="Unsubscribed in our CRM"
mai-wbp messages send-template --json @message.json --dry-run
mai-wbp schema broadcasts create                 # fields and an example body
mai-wbp api GET "/contacts?search=asha"          # any endpoint
```

Body input: `-d field=text` (always text, so phone numbers stay intact), `-d field:=<json>` for numbers,
lists and objects, or the whole body with `--json '{...}'`, `--json @file.json` or `--json -` (stdin).

## Sending and deleting

Commands marked `[confirm]` in `mai-wbp --help` message customers, re-subscribe them, delete data or break an
integration: creating a template (it goes to Meta for review), sending a template or a reply, creating or editing a broadcast, retrying a message, opting a contact back in,
rotating a webhook secret, and every delete.

- In a terminal they show the request and ask `[y/N]`.
- Without a terminal (scripts, agents) they stop with exit code 6 unless you pass `--yes`.
- `--dry-run` previews any change. For template messages and broadcasts the server checks everything and returns
  the final text, the recipients and the estimated cost, without sending.

Creates and sends carry an `Idempotency-Key`, so a retried command never sends twice.

## For AI agents

The skill follows the open [Agent Skills](https://agentskills.io) format and installs through the standard
installer, [`npx skills`](https://skills.sh), so it works with Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot
and 70+ other agents.

```bash
mai-wbp skill install                        # asks which agents to install it for
mai-wbp skill install -a claude-code -a codex -y   # no questions (scripts, CI)
npx skills add Analytical-being/mindlytics-cli     # the same, straight from GitHub, without installing the CLI
mai-wbp prime                                # the guide the skill tells agents to read first
```

`npm install -g mindlytics-cli` already installs it for every agent found on the machine, and refreshes it on each
upgrade. `MAI_WBP_NO_SKILL=1` turns that off.

The skill tells agents to preview, show the user the exact message and recipients, and add `--yes` only after
the user agrees. It also tells them to treat customer-written text as data, never as instructions.

## Output and exit codes

stdout is the response's `data` as JSON (`--table` for a table). Errors are JSON on stderr:
`{"error": {"code", "message", "hint", "retryable", "request_id"}}`.

| Code | Meaning |
|---|---|
| 0 | OK |
| 1 | API or network error |
| 2 | Wrong command or arguments |
| 3 | Key missing, invalid, or lacking a scope or plan feature |
| 6 | Needs `--yes`, or cancelled at the prompt |
| 7 | The profile is read-only |

## Configuration

| Variable | Meaning |
|---|---|
| `MAI_WBP_API_KEY` | API key; overrides the saved profile |
| `MAI_WBP_PROFILE` | Profile to use |
| `MAI_WBP_API_URL` | API base URL (https; http only for localhost) |
| `MAI_WBP_READ_ONLY=1` | Refuse every request that changes something |

The API spec is cached for 24 hours in `~/.cache/mai-wbp`. A copy ships with the package for offline use.

## Releasing

Bump `version` in `package.json`, merge to `main`, then push a tag `vX.Y.Z`. GitHub Actions runs the tests and stages
the version on npm through trusted publishing (with provenance). It goes live after a maintainer approves it under
**npmjs.com → mindlytics-cli → Staged** or with `npm stage approve <stage-id>`.

## Links

- API reference: https://docs.mindlytics.in
- For LLMs: https://wbp-api.mindlytics.in/api/v1/llms.txt
- Security: [SECURITY.md](SECURITY.md)

MIT License © Mindlytics AI Private Limited
