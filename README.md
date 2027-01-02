# Ling

**Harness your workflow without leaving VS Code.**

Ling is a local agent harness for VS Code. It handles tools, approvals, skills, and context, so you can stay in your editor and keep moving.

- Marketplace: <https://marketplace.visualstudio.com/items?itemName=ling-agent.ling-agent>
- User guide: [`ling-vscode/README.md`](ling-vscode/README.md)
- Engineering guide: [`AGENTS.md`](AGENTS.md)

## Architecture

```text
Clients
  VS Code extension (ling-vscode/)
    extension.ts / SidecarClient / React webview
  Terminal client (ling-cli/)
    ling-agent npm package / Ink TUI / `ling`
                 │
                 │ stdio JSON-RPC (NDJSON)
                 ▼
Local Python harness (ling/)
  ling_rpc -> ling_agent -> ling_core -> ling_ai
                 │
                 ├─ tools (files / search / commands / documents /
                 │         browser / web / MCP / skills / memory / plan)
                 ├─ approvals / file state / local settings
                 ├─ context compaction
                 ├─ retrieval (BM25 + embeddings + RRF)
                 └─ storage (SQLite)
```

The extension provides the chat UI, editor integration, approval diffs, settings, and history. The Python harness owns the agent loop, model streaming, tools, retrieval, and persistence. The harness ships as a single executable inside the VSIX; in development it runs directly from `ling/`.

## Repository layout

| Path | Contents |
|---|---|
| `ling-vscode/` | VS Code extension, React webview, build scripts |
| `ling-cli/` | TypeScript/Node terminal client (`ling-agent` npm package) |
| `ling/` | Local Python agent harness |
| `.agents/skills/` | Source of built-in skills |
| `.github/workflows/` | Test and release CI |
| `AGENTS.md` | Engineering conventions and commands |

Harness layers:

- `ling_ai/`: model-facing types, events, streams, and provider adapters (OpenAI Chat Completions, Anthropic Messages).
- `ling_core/`: generic agent loop, tool registry, hooks.
- `ling_agent/`: sessions, approvals, tools, compaction, retrieval, storage.
- `ling_rpc/`: stdio JSON-RPC server.
- `ling_retrieval/`: BM25, vector search, and evaluation.
- `ling_comment/`: Python docstring and TS/JS JSDoc generation.

## Local development

### Python harness

```powershell
cd ling
python -m pytest -q
```

A single test module can also run directly:

```powershell
python -W error -m tests.test_ling_agent_approvals
```

### Terminal client

```powershell
cd ling-cli
npm install
npm run build
node bin/ling.js --check
node bin/ling.js --workspace E:\some-workspace
```

The terminal client requires Node.js >= 22 and supports Windows x64 and macOS arm64. `npm test` runs the Ink component tests; `node scripts/tui-smoke.mjs` runs a real sidecar smoke test (model calls, publish-time only). The npm package `ling-agent` is not published yet.

### VS Code extension

```powershell
cd ling-vscode
npm install
npm test
```

`npm test` runs TypeScript typechecking, webview tests, the extension build, and Python RPC tests.

Useful scripts:

```powershell
npm run build          # typecheck + esbuild + vite
npm run build:sidecar  # PyInstaller onefile
npm run package:vsix   # current platform; or pass -- --target darwin-arm64
npm run sync:skills    # .agents/skills -> resources/skills
```

### Run the development host

Open `ling-vscode/` in VS Code and press **F5**, or run:

```powershell
code --extensionDevelopmentPath=<repo>/ling-vscode --new-window <repo>
```

Development mode uses the Python source in `ling/`; no sidecar rebuild is needed.

## How it works

- **Approvals**: Manual / Edit automatically / Auto. Only file edits and commands request approval; commands use a per-workspace whitelist in `.agents/settings.local.json`.
- **Agent loop**: No default model-step cap; a run continues until the model stops or the user cancels. `LING_MAX_STEPS` remains an optional advanced/eval limit and legacy `maxSteps` config values are ignored.
- **Background work**: explore subagents and long-running commands can continue after the turn; the Tasks panel tracks status, exit codes, and logs.
- **Read before edit**: `edit_file` and overwriting `write_file` require a prior `read_file` in the session.
- **Live command output**: foreground `run_command` stdout/stderr streams incrementally to ACP clients (throttled/coalesced with a bounded tail) and is replaced by the complete final result on completion; background commands continue via task notifications/logs.
- **Shared `.agents` configuration**: workspace skills, commands, memory, plans, attachments, and optional MCP config live under `.agents/`; global skills and commands live in `~/.agents/skills` / `~/.agents/commands`, global memory in `~/.agents/memory`, and global MCP config in `~/.agents/mcp.json`. Legacy `.ling` paths are no longer redirected (old attachment metadata is still resolved read-only).
- **Orca browser/desktop routing**: when Ling runs as an Orca custom ACP agent, its self-owned `browser-bridge` / `computer-use` skills and `browser_bridge` / `computer_*` tools are hidden; browser and desktop work uses the shared `orca-cli` and `orca-computer-use` skills instead. VS Code, TUI, and generic ACP keep Ling's own browser/computer capabilities.
- **ACP sessions**: `initialize` advertises `resume`, `delete`, `close`, `list`, and `fork`. Resume restores the persisted session without replaying historical tool calls; `session/list` maps workspace sessions; `session/fork` clones committed history into a new session; `session/close` cancels/disposes a live session without deleting its history (child-session close still stops subagents). Portable fork/rewind creates a fresh Ling session with Orca history context and keeps the existing Orca title; old chats without an ACP session ID mapping are documented as non-resumable and left untouched.
- **ACP images and vision**: Orca ACP image prompt blocks are validated (up to 4 images, 4 MB each, PNG/JPEG/WebP/GIF/BMP) and saved under `.agents/attachments/`; only workspace-relative paths are sent to the sidecar. Non-vision models reject images with a clear message, and session storage keeps attachment references without persisting image base64.
- **Prompting**: system prompts are layered into stable core → tool descriptions → dynamic context (workspace/instructions/memory/skills) → mode/host policies; section budgets cap large inputs and keep the stable prefix cacheable. Prompt composition and diagnostics are reported with context breakdown; the removed `ling-self` manual is not loaded by any built-in skill.
- **Hooks**: optional trusted `.agents/hooks.json` commands for `session_start`, `user_prompt_submit`, `pre_tool_use`, `post_tool_use`, `stop`, and `session_end`. Workspace hooks require local opt-in (`.agents/settings.local.json` `{"hooks":{"enabled":true}}` or `LING_WORKSPACE_HOOKS=1`); `LING_HOOKS_ENABLED=0` disables all. Hooks get JSON on stdin, have per-hook timeouts, fail open without breaking the run, and write redacted JSONL diagnostics to `.agents/hooks.log`.
- **Skills**: built-in > global `~/.agents/skills` (without `source: ling`) > global `.claude/skills` (opt-in) > workspace `.agents/skills` > workspace `.claude/skills` (opt-in); built-ins are mirrored to the global library. Shared global skills can be filtered with `LING_GLOBAL_SKILLS_ALLOW` / `LING_GLOBAL_SKILLS_DENY`; `LING_CLAUDE_SKILLS=1` optionally adds `.claude/skills` as a lower-priority fallback. Shared frontmatter supports `disable-model-invocation`, `user-invocable`, `argument-hint`, `allowed-tools` (parsed and surfaced as guidance), and `$ARGUMENTS`/`$1` placeholders; the prompt index is bounded to 64 skills, 240 chars per description, and 12,000 chars total. `/skill-name args` works through ACP commands, the TUI slash menu, and VS Code input, expanding once in the sidecar for TUI/VS Code and in the ACP bridge for Orca. On the Orca surface, Ling also loads Orca's packaged `orca-chat-visuals` skill (from `ORCA_CLI_COMMAND` resources) and derives the per-chat `ORCA_CHAT_SCRATCH_DIR` from `ORCA_USER_DATA_PATH` + `ORCA_AGENT_SESSION_ID`, allowing `write_file` only inside that scratch directory so Orca can render `::orca-visual` pages; those writes still follow the session approval mode.
- **Custom commands**: prompt shortcuts live in `<workspace>/.agents/commands/*.md` and `~/.agents/commands/*.md` (workspace overrides global; `LING_GLOBAL_COMMANDS_ROOT` overrides the global root). Files are flat Markdown with lowercase-kebab names; frontmatter supports `description` (falls back to the first body line) and `argument-hint`, and bodies support `$ARGUMENTS`/`${ARGUMENTS}`/`$1` placeholders. Commands are prompt templates only—they never execute shell commands or change approval rules. Reserved built-in names are rejected; explicit `/name args` resolves built-in > custom command > same-name skill; invalid files are skipped with diagnostics. `commands.list`/`commands.load` feed the Orca/ACP `available_commands_update` menu and the TUI slash menu, while VS Code raw input is expanded once by the sidecar.
- **File mentions and context**: explicit `@path` and quoted `@"path with spaces"` mentions in a prompt resolve existing workspace files (relative or inside-workspace absolute paths) into a bounded `Referenced files` block with relative and absolute paths and `read_file`/`extract_document_text` guidance; email addresses, inline/fenced code, missing files, and escaping paths are ignored, and up to 8 files are kept. Raw user text remains the display title, and the same sidecar behavior serves Orca ACP, TUI, and VS Code (including Orca generic ACP, which sends `@file` as plain text).
- **Instructions and memory**: `AGENTS.md` takes precedence; `CLAUDE.md` is used only when `AGENTS.md` is absent. Global memory migrates non-destructively from the old platform directory to `~/.agents/memory`.
- **MCP**: global `~/.agents/mcp.json` with legacy migration, plus opt-in workspace `.agents/mcp.json` (workspace MCP servers can launch local processes, so they stay disabled until explicitly trusted); stdio, Streamable HTTP, SSE, and OAuth are supported. MCP env/headers and credentials are never written to session records or logs.
- **Local approval settings**: `.agents/settings.local.json` stores command whitelist rules (`permissions.allowCommands`) and workspace MCP trust (`mcp.workspaceConfig`) and is not committed. There are no built-in command exemptions; the approval card’s “don’t ask again” action writes the rule automatically.
- **Runtime state**: project `.agents/` holds memory, plans, and caches; sessions, credentials, and MCP OAuth state live in the user's local app-data directory.

## Orca custom ACP limitations

When Ling runs as an Orca custom ACP agent, some host-only capabilities cannot be supplied by Ling alone (see the local design doc for details):

- **Steering** remains queued until the current turn ends; Orca custom ACP does not enable inline steering injection.
- **Orca `/mcp` panel, MCP resources/prompts, and MCP apps**: Ling maintains its own `~/.agents/mcp.json` and exposes MCP servers as tools; it does not inject Orca's MCP or render Orca MCP panels/apps.
- **Prompt suggestions** are an Orca host opt-in fallback (uses another enabled predictor agent); Ling cannot supply its own suggestions through ACP. **Account usage/quota and per-session cost** are not injectable; `usage_update` reports context tokens only (Orca ignores `usage_update.cost`).
- **Background commands** show a start receipt plus a completion notice; Orca custom ACP has no native background task row/Stop. Background subagents use Orca child updates and can be stopped through `session/close`.
- **Fork/rewind** uses Orca's portable session flow (plus Ling's `session/fork`); native Claude-style checkpoints are not available for custom ACP.
- **Computer/browser** work uses Orca's shared `orca-cli` / `orca-computer-use` skills and CLI on the Orca surface; Ling hides its own browser/computer tools there.
- **`@file` mentions** arrive as plain text from Orca generic ACP; Ling resolves existing workspace files itself into a `Referenced files` context block.
- **Visuals**: Ling bridges Orca's packaged `orca-chat-visuals` skill and per-chat scratch directory so assistant replies can emit `::orca-visual` pages; Orca's other skill-profile/skillRoots packaged or linked project skills are still not projected through custom ACP.

## Release

Versions follow semantic versioning. Before releasing, update `package.json`, `package-lock.json`, and `CHANGELOG.md`, run the full test suite, then:

```powershell
git tag -a vX.Y.Z -m "Release X.Y.Z"
git push origin main
git push origin vX.Y.Z
```

A `v*` tag triggers GitHub Actions: build and test the Windows x64 and Apple Silicon sidecars, package both platform VSIXs, and publish them to the Marketplace via OIDC. No manual VSIX upload or PAT is required.

## More

- User-facing features, settings, privacy, and limits: [`ling-vscode/README.md`](ling-vscode/README.md)
- Engineering conventions and pitfalls: [`AGENTS.md`](AGENTS.md)

## License

MIT. See [`ling-vscode/LICENSE`](ling-vscode/LICENSE).
