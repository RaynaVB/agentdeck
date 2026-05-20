# AgentDeck

A minimal desktop agent harness. Chat with Claude, let it call local tools, approve every side-effectful action.

![Approval modal](docs/screenshot.png)

## What it is

AgentDeck is a small Electron app that hosts an LLM agent with access to four local tools: read files, write files, run shell commands, and fetch URLs. Destructive tool calls (writes and shell) require explicit user approval before they execute. Every tool call is logged to an inspectable trace view.

This is the canonical shape of an agentic harness, built small enough to read in an afternoon.

## Architecture

```
┌─────────────────────────────────────────────────────┐
│  RENDERER PROCESS (the UI — HTML/CSS/JS)            │
│  - Chat window, message list, approval modal        │
│  - Trace/log panel                                  │
│  - NO direct access to fs, shell, or API keys       │
└─────────────────────┬───────────────────────────────┘
                      │  IPC (via contextBridge)
                      │  - sendMessage(text)
                      │  - approveToolCall(id)
                      │  - rejectToolCall(id)
                      ▼
┌─────────────────────────────────────────────────────┐
│  MAIN PROCESS (the privileged layer — Node.js)      │
│  - Holds ANTHROPIC_API_KEY                          │
│  - Calls Anthropic API with tool definitions        │
│  - Receives tool_use blocks from model              │
│  - Pauses, asks renderer for user approval          │
│  - Executes approved tools, returns results to model│
│  - Logs every step to trace store                   │
└─────────────────────┬───────────────────────────────┘
                      │
        ┌─────────────┼─────────────┬──────────────┐
        ▼             ▼             ▼              ▼
   fs.readFile   fs.writeFile   child_process    fetch
                                  .exec
```

The renderer process is treated as untrusted because it renders output from an LLM, which is itself untrusted. All side-effectful operations are mediated by IPC into the main process. Destructive operations require user approval before the main process will execute them.

## Security model

- `contextIsolation: true` and `nodeIntegration: false` on the BrowserWindow
- The renderer has no direct access to `fs`, `child_process`, or any Node API
- The `ANTHROPIC_API_KEY` lives only in the main process, never in the renderer
- `write_file` and `run_shell` require user approval via a blocking modal
- Shell commands time out after 10 seconds

## The four tools

| Tool | Purpose | Approval |
|------|---------|----------|
| `read_file` | Read a text file | Auto |
| `write_file` | Write/overwrite a file | **Required** |
| `run_shell` | Execute a shell command (10s timeout) | **Required** |
| `fetch_url` | HTTP GET | Auto (logged) |

## Intentionally minimal stack

No TypeScript, no bundler, no UI framework, no CSS framework. ~600 lines of code across main, preload, and renderer. The point is to make every piece readable.

- **Electron** — cross-platform desktop shell
- **Vanilla JS + HTML + CSS** — no framework, stays close to the metal
- **`@anthropic-ai/sdk`** — official Anthropic client
- **JSON file** — conversation persistence via `app.getPath('userData')`
- **`electron-builder`** — packaging for macOS and Windows

## What's intentionally not here

- No streaming responses (responses arrive whole)
- No parallel tool execution (tool calls run sequentially)
- No shell sandboxing (commands run with full user permissions — that's why approval matters)
- No multi-conversation support (one conversation, persisted to JSON)
- No model selection UI (Sonnet 4.6, hardcoded)

These are real limitations. A production agentic harness solves all of them.

## Run locally

1. `npm install`
2. Copy `.env.example` to `.env` and add your Anthropic API key
3. `npm start`

## Build

```bash
npm run build:mac   # produces .dmg
npm run build:win   # produces .exe
```

## What I learned

- **The tool-use loop is more subtle than the docs make it look.** Multiple tool calls can happen in a single turn, and the model may chain calls across turns before giving a final text response. Without a turn limit, the agent can loop indefinitely.
- **The renderer/main split forces you to think about trust boundaries.** Every IPC message is a place where untrusted output (from the LLM) crosses into a privileged context (Node.js). Making that boundary explicit changes how you reason about safety.
- **Approval UX is the actual product surface.** Tools and models can be perfect, but if approval is annoying, users either rubber-stamp everything (defeating safety) or abandon the app. That tradeoff is invisible until you build it.
- **The API key security model is architectural, not just a config detail.** Keeping the key in the main process and never exposing it to the renderer isn't just good practice — it's the reason the renderer/main split exists in the first place.
