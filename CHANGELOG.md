# Changelog

## 0.6.0

Moving a session to another agent is now one click in the UI, and a handoff no longer misses parts of the session.

### Added

- **Hand off a session** in the web UI: pick any Codex, Claude Code, Gemini CLI, or Antigravity session, and one click captures it, copies the handoff, and opens it. It's on the Overview and Handoffs pages and in <kbd>⌘K</kbd>.
- `ctxpool copy [task]` copies a saved handoff again, with `--id` and `--no-transcript`.
- **Requests in between**: when the work moved on from the first request, the handoff lists what you asked for along the way.
- **The model** the session used, and how many requests, agent messages, and tool calls were read.
- The transcript excerpt says how many of the session's messages it holds, and marks attached images as not included.
- The MCP tools `get_latest_handoff`, `get_latest_agent_context`, `get_handoff_by_task`, and `get_handoff_files` take an optional `repo_path`, so agents working in different repos don't get each other's handoffs.
- `GET /api/sessions` and `POST /api/handoffs` for the UI.

### Fixed

- **Long sessions** are read in full. Logs over 16 MB used to lose their middle.
- **Claude Code**: prompts queued while the agent was working, answers to its questions, and the reason you gave for declining a command are now read. Rewound turns and declined or blocked calls no longer count as work done. Task lists kept with `TaskCreate` and `TaskUpdate` are read as the plan.
- **Codex**: rolled-back turns and declined commands no longer count, and plans are read from `Plan` items.
- `ctxpool sessions --all` covers every session instead of only the newest few and says when `--limit` hides some, and an ambiguous `--session` prefix is reported instead of guessed at.
- **Clipboard**: accented letters, emoji, and other non-ASCII text are copied correctly on macOS without a UTF-8 locale, and on Windows and WSL.
- Switches in the UI no longer draw their thumb over the label.

### Security

- More secrets are redacted: Slack and Discord webhooks, Google OAuth, SendGrid, xAI, Perplexity, Tavily, Groq, Replicate, Supabase, Linear, Notion, Docker, DigitalOcean, and Shopify tokens, age keys, quoted passwords with spaces, `--password` flags, and `curl -u` credentials. Text is redacted before it's shortened, so a cut-off secret can't slip through, and commit subjects are covered too.
- Handoffs saved by older versions are redacted again whenever they're read.
- `~/.ctxpool`, its folders, and the database are now readable only by you. Older versions left them readable by other accounts on the machine; this is corrected the next time you run `ctxpool`.
- Listing sessions, handing one off, and opening files are limited to the machine running the UI, even with `--host 0.0.0.0`.
- Dependencies are updated to versions without known vulnerabilities.
- Redacting very long lines no longer slows down sharply with length.

### Changed

- The handoff list loads from stored summaries instead of full transcripts and diffs, so it stays fast as handoffs add up. Existing stores are upgraded the first time they're opened.

## 0.5.0

The web UI is rebuilt around handoffs instead of the pack editor.

### Added

- **Overview dashboard**: the latest handoff and its next action, handoffs over time stacked by agent, a relay view of how each task moved between agents, check outcomes at handoff, and the most-handed-off files. Filter by 7, 30, or 90 days, or all time.
- **Handoffs list** with each source agent's logo, repo, branch and commit, checks, diff size, and phase, grouped by day. Filter by agent, task, or check status, or search.
- **Handoff detail** with tabs for the overview (next action, objective, plan progress, checks with exit codes, decisions, constraints, blockers), changed files with diffs, the transcript, and the exact markdown that was copied. A session activity strip shows edits and command runs in order, so checks that passed before the last edit stand out.
- **Continue in**: copies a command that starts Claude Code, Codex, or Gemini CLI with the handoff as the first prompt, or a prompt for any agent connected over MCP.
- **Connect agents** page with MCP setup for Claude Code, Codex, Gemini CLI, and Cursor, and which agents' session folders exist on this machine.
- <kbd>⌘K</kbd> search across handoffs, tasks, and packs. New handoffs appear without a reload.
- `ctxpool show --id <id>` prints a specific handoff.
- `/api/status` and `/api/handoffs?view=list` for the UI, and `/api/context-blocks?handoff=<id>`.

### Changed

- **Context packs** group blocks the way they export, save as you edit, show where their tokens go, and take blocks from a handoff through **Add to pack**.
- Handoffs saved before 0.2 no longer show injected harness text (environment context, AGENTS.md, system reminders) as the objective, decisions, or constraints.
- Light, dark, and system themes, and a layout that works on phones.
- Copy buttons fall back to a legacy copy when the Clipboard API is unavailable, such as when the UI is opened from another device with `--host 0.0.0.0`.

## 0.4.0

Antigravity CLI joins Codex, Claude, and Gemini as a handoff source. Upgrading from 0.1.x? Read 0.3.0 and 0.2.0 too; 0.2.0 has breaking changes.

### Added

- **Antigravity CLI sessions** are a handoff source. ContextPool reads `agy`'s conversation databases in `~/.gemini/antigravity-cli/conversations` without writing to them, decoding each step with the field numbers from the protos `agy` ships. It reads your prompts, the agent's replies, shell commands with exit codes (including background commands that report later), file edits, and the latest checkpoint summary, which covers turns `agy` has compacted. Titles and workspaces come from `agy`'s conversation index, and subagent conversations are skipped. Older conversations saved as opaque `.pb` files are skipped. Set `CTXPOOL_ANTIGRAVITY_DIR` to read another folder.
- `--from antigravity`, and an Antigravity line in `ctxpool status`.

## 0.3.0

Gemini CLI joins Codex and Claude as a handoff source. Upgrading from 0.1.x? This release also includes everything under 0.2.0, including its breaking changes.

### Added

- **Gemini CLI sessions** are a handoff source. ContextPool reads the chat files in `~/.gemini/tmp/<project>/chats`, both the current `.jsonl` format and older `.json` files. It reads your prompts (without `@file` contents), Gemini's replies, shell commands with exit codes, file edits, the `write_todos` plan, and the plan file from `exit_plan_mode`. Rewound turns and subagent chats are skipped. It honors `GEMINI_CLI_HOME`.
- `--from gemini`, and a Gemini line in `ctxpool status` and the MCP setup help.

### Changed

- **Session selection** asks which agent to use whenever more than one agent was active in the workspace in the last 10 minutes, not just Codex and Claude.

## 0.2.0

Handoffs now come from what the agent actually did, not from guessing at transcript text.

### Changed

- **Session parsing** reads current Codex logs (typed `item_completed` events) and Claude Code logs as they are written today. Tool output is no longer mistaken for user messages.
- **Plans** come from the agent's own to-do tools (`TodoWrite`, `update_plan`, task tools). **Check results** come from real exit codes, and piped checks such as `npm test | tail` are judged by their output.
- **Verification** flags checks that passed before the last edit.
- **Next action** follows a fixed priority: failing check, blocker, in-progress step, next step, unverified changes, then open to-dos.
- **Session selection** skips Codex subagent and reviewer threads and Claude subagent transcripts, and matches sessions started anywhere in the repo. It honors `CODEX_HOME` and `CLAUDE_CONFIG_DIR`.
- **Handoff markdown** is shorter and ordered for the next agent. Empty sections are omitted.
- **Secrets** are redacted at capture, including OpenAI, Anthropic, GitHub, AWS, Stripe, Slack, and JWT formats. `.env` and key files are left out of diffs. Commit SHAs and UUIDs are no longer redacted by mistake.
- **Store** uses the built-in `node:sqlite` in WAL mode, so the CLI, UI, and MCP server can write at the same time without losing data. Existing databases open as-is.
- **UI server** rejects requests addressed to other hostnames, cross-origin writes, and non-JSON writes. It sends security headers and does not follow symlinks out of a repository.
- **MCP tools** are marked read-only. `get_latest_agent_context` no longer returns the full packet with transcript and diffs.
- **CLI** output is redesigned, and every listing command supports `--json`.
- **Web UI** is redesigned and shares its pack rendering with the server.

### Breaking

- Requires Node.js 22.13 or later.
- `ctxpool import codex|claude` is replaced by `ctxpool sessions`.
- Ollama is opt-in: pass `--ollama` or set `ollama.enabled` in `config.json`. `--no-ollama` is still accepted.
- Context packs leave transcript blocks out of exports unless **Include transcript** is on.
- `--budget` is a token budget for the transcript excerpt.

## 0.1.1

- Initial open-source release.
