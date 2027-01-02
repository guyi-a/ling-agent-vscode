<p align="center">
  <img src="https://raw.githubusercontent.com/guyi-a/ling-agent-vscode/main/ling-vscode/media/icon.png" width="72" alt="Ling" />
</p>

<h1 align="center">Ling</h1>

<p align="center"><strong>Harness your workflow without leaving VS Code.</strong></p>

Ling is a local agent harness for VS Code. It handles tools, approvals, skills, and context, so you can stay in your editor and keep moving.

It can read and search your code, edit files, run commands, read PDF/DOCX/PPTX, and generate project-style comments. Writes and normal commands require approval by default; file edits are shown as native VS Code diffs.

Runs on **Windows x64** and **Apple Silicon Macs**, with **VS Code 1.96+**.

## Features

- **Chat and tools**: streaming replies, tool cards, file reads and edits, search, and command execution.
- **Approvals and diffs**: only file edits and commands require approval. Manual asks for file edits with diffs and non-whitelisted commands; Edit automatically allows file edits; Auto never asks. Command rules live in `.agents/settings.local.json`.
- **Computer use (Windows)**: observe and operate native applications through unified screenshot/UI Automation observations. One action is allowed per observation and returns a fresh state. A takeover approval covers the desktop for the current agent run, with a blue frame, light outer halo, centered HUD, physical-Esc stop, and an always-available Stop control.
- **Comment generation**: click `Generate comment` above a function, method, or class to generate a Python docstring or TS/JS JSDoc. Existing comments are included so the model can keep what is correct and fill in what is missing.
- **Context**: `@file` mentions resolved to workspace paths, editor and terminal selections, images, files, PDF/DOCX/PPTX.
- **Skills**: built-in `pdf`, `pptx`, `docx`, `inline-visualization`, `browser-bridge`, `frontend-design`, and `computer-use`, plus shared global `~/.agents/skills` and workspace `.agents/skills`. Built-ins take precedence; shared global filters and opt-in `.claude/skills` are available.
- **Custom commands**: prompt shortcuts in workspace `.agents/commands/*.md` and global `~/.agents/commands/*.md` with arguments and slash-menu integration in Orca/ACP and the TUI; VS Code input expands them once in the sidecar.
- **Prompting**: layered system prompts use section budgets/diagnostics and a cacheable stable prefix; concise self-introductions rather than a full product-manual skill.
- **Hooks**: optional `.agents/hooks.json` lifecycle commands (needs local opt-in; see README) with JSON stdin, timeout/failure isolation, and redacted `.agents/hooks.log` diagnostics.
- **Questions**: when the model needs a decision, it shows an interactive question card.
- **History**: isolated per workspace, with search, delete, single-message delete, and regenerate; the last conversation is restored when the panel reopens.
- **Works without a folder**: with no folder open, Ling uses a fixed scratch workspace.
- **Inline visualization**: `html type="renderer"` code blocks are rendered as diagrams in the chat.

## Install and configure

1. Install **Ling** from the VS Code Marketplace.
2. Click the Ling icon in the activity bar to open Chat, or run `Ling: Open Chat` from the command palette.
3. Click the gear icon in the panel and set **API Key**, **Model**, **API protocol**, and **API Base URL**, then save.

The default protocol is **OpenAI Chat Completions** with model `deepseek-flash` and base URL `https://api.deepseek.com/v1`. Choose **Anthropic Messages** for a native `/v1/messages` endpoint; the default becomes `deepseek-flash` at `https://api.deepseek.com/anthropic`. For native Anthropic, use `https://api.anthropic.com` and a Claude model.

Anthropic support covers streaming text, tools, thinking blocks, and images. Prompt caching, token counting, and the Files API are not exposed yet.

Settings are stored in Ling's own file:

- Windows: `%APPDATA%\Ling\config.json`
- macOS: `~/.config/ling-agent/config.json` (legacy `~/Library/Application Support/Ling/config.json` is read as a fallback)

The API key is stored there in plain text and is never written to project files, the history database, or logs.

## Comment generation

Place the cursor in a function, method, or class. `Generate comment` appears above the function; you can also right-click and choose `Generate Comment`, or run `Ling: Generate Comment` from the command palette.

Supported languages:

- **Python**: Google-style docstrings.
- **TypeScript / JavaScript**: JSDoc with `@param` and `@returns`.
- **TSX / JSX**: supported.
- **Arrow functions**: `const foo = (a: number) => ...` is supported.

A diff preview opens after generation:

- Accept: `Ctrl+Alt+Enter`, or click `✓` in the diff title bar.
- Reject: `Ctrl+Alt+Backspace`, or click `✕`.
- Accepting writes the comment and **saves the file**; rejecting leaves the file untouched.

If a function already has a docstring or JSDoc, Ling sends the original comment to the model, asks it to preserve correct content and fill gaps, then replaces the original with the new comment.

Limitations:

- Python, TypeScript, JavaScript, TSX, and JSX only.
- The file must already be saved to disk.
- Python single-line function bodies (`def f(): return 1`) are not supported.
- Python falls back to text scanning without a language server; TS/JS uses VS Code's built-in TypeScript language service.

## Chat and tools

Describe what you need in Chat, and Ling decides which tools to call:

- read files and directories;
- search text;
- write or edit files;
- run commands;
- read PDF, DOCX, and PPTX;
- load skills;
- ask you questions.

Tool calls appear as cards that expand to show arguments and results. While a run is active, click **Stop** to the right of the composer; you can send the next message immediately after stopping.

### Explore subagent

For research tasks that would otherwise flood the conversation with intermediate results, Ling delegates to a read-only explore subagent:

- The subagent can only read, search, and browse files; it cannot edit files, run commands, or ask questions.
- It uses a separate context and returns only a summary to the main conversation.
- A **Subagent** card shows live tool calls and intermediate output while it runs.
- When it finishes, the card shows the summary; click **View trace** to review the full execution trace.

The main conversation continues only after a foreground subagent finishes, so this fits tasks that need a research result immediately.

### Background research

When research can proceed while the main conversation keeps working, Ling runs the explore subagent in the background and returns a task id immediately. The **Subagent** card shows queued, running, and finished states.

- Background tasks use the same read-only explore agent and isolated context as foreground research.
- Open **Tasks** in the header to see every background task in the current session and stop a queued or running one.
- When tasks finish, Ling posts one **Background tasks finished** notification and resumes the main conversation automatically. Tasks that finish together share one notification and one continuation.
- Task history is stored with the session, so reopening the conversation restores the task list.

### Background commands

Long-running commands can keep running after the main conversation moves on. Ling can start one directly with `run_command(background: true)`, or you can click **Run in background** while a foreground command is running:

- The process is not interrupted; it becomes a **Command** task with its own status and exit code.
- Each command carries a short description supplied by Ling; it labels the task in the Tasks panel and in the completion notification.
- Full output is written to `.agents/background/<task-id>.log`; the completion notification includes the exit code and a short output tail.
- Open **Tasks** to view command tasks and their logs, or to stop one; stopping terminates the process tree.
- Commands moved to the background keep running if you cancel the current run. They stop when the sidecar closes.
- Foreground commands are capped by **Command timeout** (3600s by default); a longer `timeout_seconds` is clamped to that setting.
- When a foreground command reaches that limit, Ling terminates the process tree, reports the effective timeout, and warns that files the command was writing may be incomplete. Check them before retrying.

### Browser (Kro Bridge)

Ling can drive the Edge browser you are already using. Install the **Kro Browser Bridge** extension in Edge first; Ling's sidecar starts a local bridge and does not go through MCP.

- The bridge starts listening on `127.0.0.1:17323` only on the first `browser_bridge` call.
- In the extension, choose Port Auto detect or enter `17323`, then click Reconnect until Connected.
- Only one bridge can own port 17323 at a time. If Claude Code's `kro-bridge` MCP is also running, stop or remove it first.
- The model checks `extension_status` first. If the extension is not connected, it stops and asks you to fix it; it does not silently fall back to another browser.
- Browser tools (including mutations and `execute_script`) do not require approval in any mode.

### Computer use (Windows)

Ling can inspect and operate native Windows applications through UI Automation. This is for app windows that are not covered by the Kro Bridge, not for web pages.

- `computer_list` shows windows and monitors; `computer_observe` returns one point-in-time `observation_id` with a screenshot, UIA refs, focused element, and document text; `computer_launch` opens an app and waits for its window; `computer_focus` restores and foregrounds an existing window; `computer_stop` ends control.
- `computer_act` performs exactly one action from the latest observation and immediately returns a fresh observation. UIA actions (`click`, `set_value`, `type`, `press_key`, `focus`, `toggle`, `expand`/`collapse`, `select`, `scroll`, `drag`) use refs from that observation. Coordinate actions (`click_at`, `scroll_at`, `drag_at`, and `type` with x/y) use its screenshot pixels. Stale observations and captures are rejected. `type` pastes through the helper's clipboard and restores text content; it never shells out to PowerShell. `press_key` accepts both `"ctrl+s"` and `key: "s", modifiers: ["ctrl"]`.
- `computer_observe` and `computer_screenshot` are read-only and do not need takeover. Screenshots are saved under `%LOCALAPPDATA%\ling-agent\computer\captures\` and attached to the tool result. Terminals, password managers, the lock screen, and elevated windows are blocked. Use `computer_observe` for normal work and `computer_screenshot` only when a screenshot-only compatibility call is needed; screenshots are not stored in SQLite.
- `computer_launch` resolves Windows system paths and App Paths instead of relying on `PATH`, waits for the new window, and returns its id. If the app is already running, including a window hidden to the tray, it restores and reuses that window instead of starting a second instance. Use it for native apps; `run_command` is for shell work and has its own approvals, so it can interrupt a control session.
- Computer tools do not require approval; hard-denied apps and windows remain blocked by the Computer Use policy.
- While controlling, every monitor gets a solid blue inner frame, a light outer halo, and a centered top HUD. Press a physical `Esc` (or `Ctrl+Alt+Shift+Backspace`), use the chat banner, or use the status bar to stop. The session also ends automatically when the agent run finishes, and on timeout (10 minutes), 90 seconds of idling, or sidecar exit; the overlay and banner disappear with it.
- Terminals, password managers, UAC/secure desktop, the lock screen, and elevated windows are never controllable. Elevated windows can be observed, but values are redacted. Settings → Computer use can disable the feature, change TTL/idle timeouts, and add more blocked executables.
- Actions use UIA patterns first; click/scroll/drag fall back to `SendInput`. Text input uses the clipboard when it only contains text and falls back to Unicode `SendInput`. Screenshot-coordinate clicking supports Qt, Electron, and custom-drawn apps; there is no OCR, so the model inspects the returned image directly.
- Audit events are written to `%LOCALAPPDATA%\ling-agent\computer\audit-YYYY-MM-DD.jsonl` (30-day retention by default). Input text and values are never logged.

### MCP

MCP servers use a shared global config plus optional per-workspace config:

- Global config: `~/.agents/mcp.json` (`LING_MCP_CONFIG` overrides the path)
- Workspace config: `<workspace>/.agents/mcp.json` — **opt-in** per workspace by setting `{"mcp":{"workspaceConfig":true}}` in `.agents/settings.local.json`, or globally with `LING_WORKSPACE_MCP=1`. Same-name entries in the workspace override global entries.
- Legacy config `%APPDATA%\Ling\mcp.json` (Windows) or `~/Library/Application Support/Ling/mcp.json` (macOS) is copied once to `~/.agents/mcp.json` with owner-only permissions and kept in place. If copying fails, Ling reads the legacy file read-only and shows a diagnostic.
- OAuth credentials: `%LOCALAPPDATA%\ling-agent\mcp-auth\` on Windows or `~/Library/Application Support/ling-agent/mcp-auth/` on macOS.
- Tool manifest cache: `mcp-cache.json` under the same app state directory.

Stdio, Streamable HTTP, SSE fallback, static headers, and PKCE OAuth are supported. Windows credentials are encrypted with DPAPI; macOS uses an AES-GCM key protected by the system Keychain. Settings → MCP can open the global config file, enable or disable global servers, and re-authorize.

### Approval modes

Switch modes from the mode button at the bottom-right of the composer, or press **Shift+Tab** to cycle:

- **Manual**: every file edit/write requires approval and shows a diff; commands require approval unless they match the workspace whitelist.
- **Edit automatically**: file edits/writes are allowed without approval; commands follow the same whitelist/approval behavior as Manual.
- **Auto**: no approvals at all (file edits, commands, and other tools all run without prompting); workspace path checks and Computer Use policy hard denies still apply.

Plan mode is currently exposed as an Orca/ACP `/plan` slash command (a session state separate from approval modes) while the VS Code plan UI is not yet updated.

Approval mode is saved per session; a new session starts in Manual.

### Approval card

You can use the mouse or the number keys:

- `1`: Yes, allow once.
- `2`: For edits/writes, “allow all edits this session” switches to Edit automatically. For commands, “don't ask again” saves command rules. For compound commands, one rule is saved per subcommand.
- `3`: No.
- `4`: Type a rejection reason. Press Enter to deny and return the text to the model as a tool error.
- `Esc`: Cancel the run.

“Don't ask again” writes to the project's `.agents/settings.local.json` (gitignored):

```json
{
  "permissions": {
    "allowCommands": ["npm:*", "git status"]
  }
}
```

`npm:*` and `npm install:*` are prefix matches; rules without a trailing `:*` match exactly. There are no built-in command exemptions: every command must match the workspace whitelist in Manual and Edit automatically, and Auto bypasses command approvals entirely.

Compound commands are split on `&&`, `||`, `;`, `|`, `|&`, `&`, and newlines. Every subcommand must match the whitelist before the command runs without a prompt. Selecting `2` saves a separate prefix rule for each subcommand, up to five; complex commands (shell redirection, substitutions, parentheses, unparseable syntax, or more than five subcommands) save one exact-command rule as a fallback.

### Reasoning effort

The same mode menu offers five effort levels:

```text
Low · Medium · High · Extra high · Max
```

The default is **High**. Higher effort spends more reasoning tokens. The choice is saved in Ling's settings and sent with every message; no restart is required.

### File edit diffs

When `write_file` or `edit_file` waits for approval, VS Code opens a native diff:

- The left side is the file on disk; the right side is the proposed content. New files have an empty left side.
- Inline View (single-column red/green) is the default. Control it with the VS Code setting `ling.diff.inlineView`; turn it off for side-by-side.
- Press `1` to allow or `3` to deny in the approval card, or click `✓` / `✕` in the diff title bar.
- Files over 1 MB, binary content, and missing `old_text` do not show a diff, but approval still applies.
- An existing file must be read with `read_file` first. One read per session is enough for repeated `edit_file` calls; external changes require reading again.
- Changes made by `run_command` do not show a diff.

### Message actions

- Each completed assistant response has one Copy button at the bottom. It copies the intermediate text, compact tool lines, and the final answer in original order.
- User messages can be copied or deleted from their hover actions; deletion requires confirmation.
- The latest model reply can be regenerated.
- Messages cannot be deleted or regenerated while a run is active.

## Context

### Editor and terminal selections

- **Editor**: select code and click `Add N lines to Ling chat` on the first selected line, or right-click `Add Editor Selection to Ling Chat`.
- **Terminal**: select terminal text and right-click `Add Terminal Selection to Ling Chat`.
- **Chat**: select message text to `Copy` or `Quote` it into the composer.

Each message supports up to four selections, each up to 50,000 characters. Editor selections in history can be clicked to return to the original location.

### Images and files

Use `+` at the bottom-left of the composer to pick files, or paste/drag images directly.

- Up to four attachments per message (images and files combined).
- Images: PNG, JPEG, WebP, GIF, BMP; up to 4 MB each.
- Images are copied to the workspace `.agents/attachments/`; messages store references only.
- Other files are not copied; each file can be up to 25 MB and is read by tools when needed.
- Image-only messages are supported.

Add `.agents/attachments/`, `.agents/spills/`, and `.agents/code-index/` to your project `.gitignore`; `.agents/memory/` and `.agents/skills/` can be committed.

### Document reading

`extract_document_text` supports PDF, DOCX, and PPTX:

- Workspace-relative and absolute paths are supported.
- `page_from` / `page_to` apply to PDF and PPTX (1-based, inclusive).
- Output includes text, truncation status, page count, and warnings; PDF uses `--- Page N ---` and PPTX uses `--- Slide N ---`.
- DOCX preserves headings and tables; PPTX merges text by paragraph.
- Up to 25 MB per file.
- `.doc`, `.ppt`, `.xlsx`, and image OCR are not supported; scanned PDFs report a missing text layer.

## Shared `.agents` layout, instructions and memory

- Workspace: `.agents/skills/`, `.agents/commands/`, `.agents/memory/`, `.agents/plans/`, `.agents/attachments/`, `.agents/settings.local.json`, and optional `.agents/mcp.json`.
- Global: `~/.agents/skills/`, `~/.agents/commands/`, `~/.agents/memory/`, and `~/.agents/mcp.json`. On first use, global memory and MCP config are copied non-destructively from the old platform directories; the old files are kept.
- Legacy `.ling` paths are no longer redirected; only old session attachment metadata is still resolved read-only to `.agents/attachments/`.
- Project instructions: `AGENTS.md` is preferred; `CLAUDE.md` is read only when `AGENTS.md` is absent. Both are never merged, so Orca-managed `AGENTS.md` blocks stay intact.

## Skills

Ling loads skills from these locations, highest priority first:

- Built-in: `<extension>/resources/skills/<name>/SKILL.md`
- Global: `~/.agents/skills/<name>/SKILL.md` without `source: ling`
- Optional global fallback: `~/.claude/skills/<name>/SKILL.md` when `LING_CLAUDE_SKILLS=1`
- Workspace: `<workspace>/.agents/skills/<name>/SKILL.md`
- Optional workspace fallback: `<workspace>/.claude/skills/<name>/SKILL.md` when `LING_CLAUDE_SKILLS=1`

Built-ins take precedence; a same-name global or workspace skill cannot override them. On startup, Ling mirrors built-ins into the global library and marks them with `source: ling`. Upgrades only replace managed copies that have not been modified locally, using per-skill hashes; unmarked directories are never touched. When a built-in skill is removed, its unmodified managed copy is cleaned up; locally modified copies are left untouched. To customize a built-in, copy it and use a different `name`.

`~/.agents/skills` is shared with other agents. To exclude unrelated entries, set `LING_GLOBAL_SKILLS_ALLOW` and/or `LING_GLOBAL_SKILLS_DENY` to comma-, semicolon-, or newline-separated name patterns (`*` and `?` wildcards supported); workspace skills are not filtered.

Ling puts only a skill's `name` and `description` into context. When the model decides to use one, it calls `load_skill` for the full body, then uses `skill_path` / `scripts_path` for scripts.

Built-in skills: `pdf`, `pptx`, `docx`, `inline-visualization`, `browser-bridge`, `frontend-design`, `computer-use`.

When Ling runs inside Orca native chat, Orca's packaged `orca-chat-visuals` skill is also loaded (taking precedence over global/workspace skills) together with the per-chat scratch directory derived by the Ling CLI. The HTML visual file is written into that scratch directory (still subject to the active approval mode), and Orca renders the `::orca-visual` directive from the reply. Orca's other packaged or linked project skills are not injected through custom ACP.

PDF/PPTX/DOCX generation and conversion scripts depend on external tools such as `uv`, pandoc, LibreOffice, and Chrome. Missing tools produce clear command errors without affecting skill loading.

## Custom commands

Custom commands are prompt shortcuts stored as flat Markdown files:

- Workspace: `<workspace>/.agents/commands/<name>.md` (overrides a same-name global command)
- Global: `~/.agents/commands/<name>.md` (`LING_GLOBAL_COMMANDS_ROOT` overrides the directory)

The file name is the command name and must be lowercase kebab-case (for example `review.md` → `/review`). Frontmatter is optional:

```markdown
---
description: Review a change
argument-hint: "[path] [--fix]"
---

Review $1 in detail. Focus on $ARGUMENTS.
```

`description` falls back to the first non-empty body line; `argument-hint` is shown in the Orca/ACP and TUI slash menus. Bodies support `$ARGUMENTS`, `${ARGUMENTS}`, `$1`, and `${2}`; without placeholders the expanded prompt includes `User arguments:`. Commands are prompt templates only—they never run shell commands or change approval/Plan rules.

Built-in command names such as `help`, `compact`, `plan`, `context`, and `rename` are reserved and skipped with a diagnostic, as are malformed, empty, oversized, or unreadable files. Explicit `/name args` resolves built-in > custom command > same-name skill; a skill shadowed by a command remains available to the model through `load_skill`. Invalid files are skipped without affecting other commands.

## Interactive questions

When the model needs a decision, a question card appears above the composer:

- Up to four questions per request, each with up to ten options.
- Single-select, multi-select, and custom text answers are supported.
- Answers are returned to the model as tool results.

## Messages during a run

You can keep typing while a task runs:

- New messages are queued (up to 20) and sent in order after the current task.
- Queued messages appear above the composer; click `Send now` to interrupt the current task and send immediately.
- `Stop` or `Cancel run` clears the queue.
- The queue is in memory only and is lost when Ling restarts.

## History

Click the history button at the top of Chat to view sessions for the current workspace:

- Search by title, message text, and attachment name.
- Delete sessions with an inline confirmation.
- Opening history restores user messages, model replies, tool cards, and approvals; sending again continues the same session.
- Sessions are isolated per workspace and do not appear in other projects.

## No-folder workspace

With no folder open, Ling uses a fixed workspace:

- Windows: `%LOCALAPPDATA%\ling-agent\scratch`
- macOS: `~/Library/Application Support/ling-agent/scratch`

Chat, attachments, history, file tools, and command tools all work there; Chat shows `No folder` at the top. Without a folder, edit diffs do not open automatically, but approvals still appear in Ling's card.

## Context management

Long conversations do not keep full tool output in the model window forever:

- Tool results over 12,000 characters are written to `.agents/spills/<session>/<call>.txt`; the model sees about 2,000 characters of preview plus the file path. A single result is capped at 50,000 characters.
- Near the context limit, older history is folded into a summary; the model sees the summary plus recent complete messages. The last five user turns are kept by default.
- Full history remains in the local database and UI; chat adds only a `Context compacted · N messages folded` marker.
- The context window and kept-turn count are configurable in Settings.

## Inline visualization

When the model emits a block like this, Ling renders a diagram instead of source:

````text
```html type="renderer"
<svg ...>...</svg>
```
````

- Updates roughly every 70 ms while streaming.
- Rendered in a sandboxed iframe; scripts and external resources are blocked.
- Height follows content; width follows the message area.
- **Expand** opens a larger overlay with 50–400% zoom, a 100% reset, and a bottom-right resize handle. The panel size is remembered.
- `Copy` (source) and `Source` (expand source) are available at the top-right.

Only `html` blocks with `type="renderer"` are rendered; normal code blocks are unchanged.

## Settings

Click the gear at the top-right of Chat to open Settings:

| Setting | Default | Description |
|---|---|---|
| API Key | empty | Saving an empty value deletes the stored key |
| Model | `deepseek-flash` | Model name; both protocols default to `deepseek-flash` |
| API protocol | OpenAI Chat Completions | Must match the endpoint: OpenAI Chat Completions or Anthropic Messages |
| API Base URL | `https://api.deepseek.com/v1` | Endpoint; Anthropic defaults to `https://api.deepseek.com/anthropic` |
| Reasoning effort | `High` | Low / Medium / High / Extra high / Max |
| Diff view | Inline | Or Side by side |
| Max steps per message | 50 | 1–100 |
| Parallel tools | 4 | 1–16 |
| Command timeout | 3600s | 1–3600 |
| Approval timeout | 120s | 1–3600 |
| Context window | 1,000,000 | 1024–10,000,000 |
| Keep recent user turns | 5 | 0–50 |
| Embedding model | `text-embedding-v4` | Change when switching providers |
| Embedding base URL | `https://dashscope.aliyuncs.com/compatible-mode/v1` | Change for another compatible service |
| Embedding API Key | empty | Empty reuses the main key for OpenAI-compatible chat; Anthropic needs its own embedding key |
| Skills | — | Read-only list with source and path |

Saving restarts Ling's background process; changes apply to the next request. Settings cannot be opened while a run is active.

Semantic search is optional. DeepSeek does not provide embeddings, so configure a separate supported service, for example:

- Alibaba Cloud DashScope: base URL `https://dashscope.aliyuncs.com/compatible-mode/v1`, model `text-embedding-v4`
- SiliconFlow: base URL `https://api.siliconflow.cn/v1`, model `BAAI/bge-m3`

With embeddings configured, `search_codebase` takes BM25 and vector candidates and fuses them with RRF. Changed models, documents, or indexes are updated incrementally per chunk, so editing one function does not re-embed the whole repository. Without embeddings or on failure, it falls back to keyword-only search. Switching embedding models clears old vectors and rebuilds.

The first search builds the vector index synchronously: a few hundred chunks take tens of seconds, then updates are incremental. Tool results report `mode` as `hybrid` or `bm25`.

**Code index** at the bottom of Settings can also be triggered manually (`Ling: Build Code Index` in the command palette). It uses the same incremental logic: unchanged mtime/size skips a file; changed files re-embed only chunks whose `content_hash` changed, preserving vectors for other functions. Without embeddings it builds a keyword-only index.

## Privacy and security

- The API key is stored in plain text in Ling's per-user config file (`%APPDATA%\Ling\config.json` on Windows, `~/.config/ling-agent/config.json` on macOS; legacy macOS config is read as a fallback); it is not written to project files, the history database, or logs.
- Model requests go directly to the API endpoint you configure. Conversation content, attachments, tool output, and workspace context may be sent to that provider.
- With semantic search enabled, code chunk text is sent to your embedding service when indexing; without it, only local keyword search is used.
- Ling has no cloud proxy and no telemetry.
- Writes outside the workspace are blocked by default; `write_file` / `edit_file` only modify paths inside the workspace.
- `run_command` can execute arbitrary PowerShell or POSIX shell commands subject to approval mode. Manual and Edit automatically require either approval or a matching workspace whitelist rule; Auto runs commands without prompting.
- Image attachments are copied to the project's `.agents/attachments/`; conversation history is stored under Ling's per-user application state directory.

## Known limitations

- The Marketplace build supports **Windows x64** and **Apple Silicon Macs**. Intel Macs are not packaged yet.
- Comment generation supports Python, TypeScript, JavaScript, TSX, and JSX only; Python single-line function bodies are not supported.
- Document reading has no OCR and does not support `.doc`, `.ppt`, or `.xlsx`.
- PDF/PPTX/DOCX generation scripts require external tools.
- File changes made by `run_command` do not show a diff.
- The in-run message queue is in memory only and is lost on restart.
- Some internal compaction parameters are not exposed in Settings.

## Feedback

Report issues or request features on GitHub:

https://github.com/guyi-a/ling-agent-vscode/issues

## Development

```powershell
cd ling-vscode
npm install
npm run build
npm test
```

Build the Python runtime:

```powershell
npm run build:sidecar
```

Open the `ling-vscode` directory in VS Code and press `F5` to start the Extension Development Host.

## License

MIT
