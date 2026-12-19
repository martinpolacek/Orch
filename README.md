# Orch

![Orch – one window for all your coding agents](assets/banner.png)

One window for all your **Claude Code**, **OpenAI Codex** and **Google Antigravity** sessions (Windows, macOS, Linux):
a sidebar with every session and its state (working / waiting for you / done), folder and name; the terminal
next to it; and an optional preview of the conversation with rendered markdown and math.

The UI is in English; Czech can be switched on in ⚙ Settings.

![Orch in action: sessions with live state, subagents, preview and settings](assets/demo.gif)

<sub>Screens use demo data.</sub>

## Install
Download from [Releases](https://github.com/martinpolacek/Orch/releases/latest):

### Windows
`Orch-Setup-<version>.exe` – run it. It installs for the current user only (no administrator rights) and creates
desktop and Start menu shortcuts. The installer is not code-signed yet, so Windows SmartScreen may warn the first
time ("More info" → "Run anyway"). Signing is prepared in the release workflow (see [SIGNING.md](SIGNING.md)).

### macOS
`Orch-<version>-mac-arm64.dmg` (Apple Silicon) – open it and drag Orch to Applications. The app is not notarized
by Apple (that needs a paid developer account), so the first start is blocked: open **System Settings → Privacy &
Security** and click **Open Anyway** (or run `xattr -dr com.apple.quarantine /Applications/Orch.app` once).

### Linux
`Orch-<version>-linux-x86_64.AppImage` – `chmod +x Orch-*.AppImage` and run it. Some distributions need `libfuse2`
for AppImages.

**Updates:** an installed Orch checks for a new version at start and then every 3 hours. On Windows and Linux
(AppImage) it downloads it in the background and offers **Restart and update** in the bottom left; running sessions
resume after the restart, and a downloaded update is also installed when you simply close the app. On macOS it
offers **Download** (macOS installs updates automatically only for notarized apps).

macOS and Linux builds are new and less tested than Windows – please report anything that does not work.

### Requirements
- Windows 10/11 x64, macOS 12+ on Apple Silicon, or Linux x64
- [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`), signed in
- optional: [OpenAI Codex CLI](https://github.com/openai/codex) (`codex`) and the Antigravity CLI (`agy`)
- recommended: [Node.js](https://nodejs.org) on `PATH` (runs the hooks and the bridges between agents; without it Orch uses itself)
- for SSH sessions: key-based login without a password, and `claude` + `curl` on the server

## Usage
| | |
|---|---|
| `Ctrl+Shift+T` / **+ New** | new session (Claude, Codex, Antigravity, Claude / terminal over SSH, or CMD / Terminal) |
| `Ctrl+Tab`, `Ctrl+Shift+Tab`, `Ctrl+1…9` | switch sessions |
| `F2` / double-click | rename |
| `Ctrl+V` | text, **images** (saved as PNG, the path is pasted) and files from Explorer / Finder |
| drag & drop files | pastes their paths |
| `Ctrl+C` with a selection / right click | copy; right click without a selection pastes |
| `Shift+Enter` | new line in the prompt |
| `Ctrl+Shift+M` | conversation preview |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | font size |

On macOS use `Cmd` instead of `Ctrl` for these shortcuts (`Ctrl+C` stays the interrupt in the terminal).

Session states: **waiting for you** (the agent needs a permission or an answer) · **working** · **done** · **ready** ·
**not running**. When a background session finishes or waits, the system shows a notification.
Closed sessions stay in the list: **Enter** in their terminal / ▶ resumes the conversation, ↻ starts a new one
in the same folder. Sessions and folders in the list can be dragged; **+ folder** groups them.
The bottom left shows the account limits of the agent of the open session.
Click the model in the top bar to change the model and effort (Claude, Codex and Antigravity).

![Orch: a Claude session with Codex and Antigravity subagents and the preview panel](assets/screenshot.png)

## Settings ⚙
- **main** – the agent that runs in new sessions (Claude / Codex / Antigravity); **subagent** – who may be called by the others.
- For every CLI you see whether it is installed and signed in (**Sign in** opens a terminal with the login).
- **Agents in the same folder can message each other** (off by default) – see below.
- **Language** – English or Czech.

## Subagents across CLIs
The main agent can call the others as subagents, e.g. "send this to Codex" or "let Antigravity look at it, read-only".
In Claude they are the `codex` / `antigravity` agents (the Agent tool, also in the background and in parallel); in Codex
they are custom agents passed to that session only (`-c agents.*`); in Antigravity they are the files
`~/.gemini/config/agents/orch-*.md` (written by Orch and removed when turned off). From the Codex / Antigravity sandbox
the request goes through `relay.js` (a file in TEMP) and Orch starts the agent outside the sandbox.
The subagent shows up in the sidebar with a badge, and the preview shows its conversation.

## Agents in the same folder message each other
When turned on in ⚙, every session gets a `peer` agent: "call agent XY" puts the message into the chat of session XY
(waits if it is busy, starts it if it is not running), waits for the reply and returns it. Works locally and between
SSH sessions on the same server in the same folder. Stopping the agent interrupts the other session (like Ctrl+C).
Calls in a circle (A waits for B and B calls A) are refused.

## Git worktrees
Tick **New git worktree** in the New session dialog and the session runs in its own copy of the repository
(`<repo>/.worktrees/<branch>`, a new branch from the current commit, or an existing branch if you type its name).
Several agents can then work on one project in parallel without overwriting each other's files. It works the same
for Claude, Codex, Antigravity and CMD. The sidebar shows the branch; `.worktrees/` is added to the repository's
local `.git/info/exclude`, so nothing is committed. Sessions in worktrees of one folder still count as the same
folder for messaging. When you remove the session, Orch asks whether to delete the worktree folder too
(the branch and its commits are always kept; a worktree with uncommitted changes is never deleted).

## Conversation history
The clock button in the sidebar (`Ctrl+Shift+H`) lists every past Claude Code, Codex and Antigravity conversation
on this computer, newest first, with its title, folder and prompts. Search across titles, prompts and folders, filter
by agent or by the folder of the open session, and **Resume** a conversation as a new session (or open it if it is
already in Orch). **Fork** (Claude) starts a new conversation that carries the whole history of the old one, so you can
try a different direction without touching the original. Orch only reads the CLIs' own conversation files; the
extracted titles and prompts are cached in Orch's data folder.

## Commit, push and pull requests
Click the branch in the top bar to open the **Git** panel for the session's folder: the changed files with their
diff, a commit message, **Commit**, **Commit and push**, **Push** and **Pull request…** (title, description, base
branch, draft). Pull requests use the [GitHub CLI](https://cli.github.com) (`gh`, installed and signed in); the
panel shows the existing pull request of the branch. **Let the agent commit** puts a request into the agent's
prompt instead, so the agent writes the commit message itself. It works for local and SSH sessions (over SSH the
commands run on the server) and fits worktree sessions: let an agent work on its branch, then push it and open a
pull request.

## SSH
**Claude over SSH**: host from `~/.ssh/config`, the folder list is loaded from the server. State and status line come
back through a reverse tunnel (`ssh -R`) – remote hooks send them with `curl` to Orch's local server; nothing is
installed on the server. Pasted images and files are uploaded with `scp` to `/tmp/orch-pastes/`.
**Terminal over SSH** opens a plain shell.

## How it works
- Electron + xterm.js + node-pty (ConPTY on Windows); every session runs the normal `claude` / `codex` / `agy`.
- Claude's state comes from hooks (`claude --settings <temp>/orch/hooks.json`; the global settings are not changed),
  Codex and Antigravity are tracked from terminal signals and their conversation logs on disk.
- Data: `%APPDATA%\Orch` on Windows, `~/Library/Application Support/Orch` on macOS, `~/.config/Orch` on Linux
  (sessions, layout, settings, limits); pasted images in `<temp>/orch/pastes`.
- On macOS and Linux Orch takes `PATH` from your login shell, so CLIs installed in `~/.local/bin`, Homebrew etc.
  are found even when Orch is started from the Dock or a launcher. The **CMD** session is your login shell there.

## Security and privacy
Orch is a local window around the official CLIs. It has no account, no server and no telemetry.

**Network.** Orch itself only checks GitHub Releases for updates. Everything else goes through the CLIs you run
(Claude Code, Codex, Antigravity) and their own accounts. The settings dialog runs `claude auth status`,
`codex login status` and `agy usage` to show whether each CLI is signed in; Orch never reads their credential files.

**Local hook server.** Session state reaches Orch over HTTP on `127.0.0.1`, on a random port with a random token
that changes on every start. Nothing listens on other interfaces.

**What Orch changes on your machine**
- Claude Code: nothing global. Hooks, status line and extra agents are passed per session with `--settings` /
  `--agents`; `~/.claude/settings.json` is not touched.
- Codex: nothing global. Its extra agents are passed per session with `-c agents.*`; their config files live in `<temp>/orch`.
- Antigravity: only accepts agents from files, so Orch writes `~/.gemini/config/agents/orch-claude.md`,
  `orch-codex.md` (and `orch-peer.md` if messaging is on). They are marked as managed by Orch and removed when
  the feature is turned off.
- Data in Orch's data folder (`%APPDATA%\Orch`, `~/Library/Application Support/Orch`, `~/.config/Orch`): the
  session list (names, folders, last prompt, title), layout, settings, last known account limits, logs of subagent
  runs and, once you open History, an index of conversation titles and prompts read from the CLIs' own conversation
  files (it never leaves the computer). Pasted images go to `<temp>/orch/pastes`.

**Agents calling agents.** Subagents run with these permissions: Codex `workspace-write` (or `read-only`),
Antigravity in its sandbox (read-only: file-writing tools denied), Claude in `auto` permission mode (read-only:
no Edit/Write). Requests from the Codex / Antigravity sandbox go through a file in `<temp>/orch/spool` and are
accepted only with the token of a running Orch session. Messaging between sessions is off by default.

**SSH sessions.** Nothing is installed on the server. The remote hooks use `curl` through a reverse tunnel
(`ssh -R`) to the local hook server. On a shared server, other users can see the session token in the process
list and files pasted into `/tmp/orch-pastes/` – use SSH sessions on shared machines with that in mind.

Found a security problem? Please open a [private security advisory](https://github.com/martinpolacek/Orch/security/advisories/new)
instead of a public issue.

## Development
```
npm install          # also creates out/Orch/Orch.exe (Electron with Orch's name and icon)
npm start            # runs Orch from the sources
npm run dist         # builds the installer into dist/ (without publishing)
```
The logo is `assets/logo.svg`; `node_modules/electron/dist/electron.exe scripts/render-art.js` renders the banner and
the 1024 px icon, `python scripts/make-icons.py` builds `icon.png` / `icon.ico`.
Automated test: `ORCH_SMOKE=<folder> out/Orch/Orch.exe` (hidden window, separate data; results in `result.json`
and screenshots; more scenarios are enabled by the `ORCH_SMOKE_*` variables in `src/smoke.js`).

**Releases:** every push to `main` runs the [workflow](.github/workflows/release.yml), which sets the version to
`major.minor.<run number>` (major.minor from `package.json`), builds the installer and publishes it as a GitHub Release.
Installed copies download it themselves.

## License
[MIT](LICENSE)
