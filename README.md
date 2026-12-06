# Orch

![Orch – one window for all your coding agents](assets/banner.png)

One window for all your **Claude Code**, **OpenAI Codex** and **Google Antigravity** sessions (Windows):
a sidebar with every session and its state (working / waiting for you / done), folder and name; the terminal
next to it; and an optional preview of the conversation with rendered markdown and math.

The UI is in English; Czech can be switched on in ⚙ Settings.

## Install
Download `Orch-Setup-<version>.exe` from [Releases](https://github.com/martinpolacek/Orch/releases/latest) and run it.
It installs for the current user only (no administrator rights) and creates desktop and Start menu shortcuts.

The installer is not code-signed, so Windows SmartScreen may warn the first time
("More info" → "Run anyway").

**Updates:** an installed Orch checks for a new version at start and then every 3 hours, downloads it in the
background and offers **Restart and update** in the bottom left. Running sessions resume after the restart.
A downloaded update is also installed when you simply close the app.

### Requirements
- Windows 10/11 x64
- [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`), signed in
- optional: [OpenAI Codex CLI](https://github.com/openai/codex) (`codex`) and the Antigravity CLI (`agy`)
- recommended: [Node.js](https://nodejs.org) on `PATH` (runs the hooks and the bridges between agents; without it Orch uses itself)
- for SSH sessions: key-based login without a password, and `claude` + `curl` on the server

## Usage
| | |
|---|---|
| `Ctrl+Shift+T` / **+ New** | new session (Claude, Codex, Antigravity, Claude / terminal over SSH, or CMD) |
| `Ctrl+Tab`, `Ctrl+Shift+Tab`, `Ctrl+1…9` | switch sessions |
| `F2` / double-click | rename |
| `Ctrl+V` | text, **images** (saved as PNG, the path is pasted) and files from Explorer |
| drag & drop files | pastes their paths |
| `Ctrl+C` with a selection / right click | copy; right click without a selection pastes |
| `Shift+Enter` | new line in the prompt |
| `Ctrl+Shift+M` | conversation preview |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | font size |

Session states: **waiting for you** (the agent needs a permission or an answer) · **working** · **done** · **ready** ·
**not running**. When a background session finishes or waits, Windows shows a notification.
Closed sessions stay in the list: **Enter** in their terminal / ▶ resumes the conversation, ↻ starts a new one
in the same folder. Sessions and folders in the list can be dragged; **+ folder** groups them.
The bottom left shows the account limits of the agent of the open session.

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

## SSH
**Claude over SSH**: host from `~/.ssh/config`, the folder list is loaded from the server. State and status line come
back through a reverse tunnel (`ssh -R`) – remote hooks send them with `curl` to Orch's local server; nothing is
installed on the server. Pasted images and files are uploaded with `scp` to `/tmp/orch-pastes/`.
**Terminal over SSH** opens a plain shell.

## How it works
- Electron + xterm.js + node-pty (ConPTY); every session runs the normal `claude` / `codex` / `agy`.
- Claude's state comes from hooks (`claude --settings %TEMP%\orch\hooks.json`; the global settings are not changed),
  Codex and Antigravity are tracked from terminal signals and their conversation logs on disk.
- Data: `%APPDATA%\Orch` (sessions, layout, settings, limits); pasted images in `%TEMP%\orch\pastes`.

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
