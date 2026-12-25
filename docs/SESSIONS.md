# Sessions and metrics

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

Use **Ctrl+N** for a new session and **Ctrl+K** to find an existing one. Pin conversations you revisit often. Archiving moves a session to the collapsed **Archived** section. [Groups](COLLABORATION.md) keep related sessions together.

## Chat and terminal

Click **Chat** or **Terminal**, or press **Ctrl+J**. You can start a prompt in one view, switch while
the answer streams and steer the same turn from the other view. Approvals and standard extension
dialogs remain available in either view. If an extension opens a custom terminal screen, choose
**Show terminal** to interact with it. Switching views never requires a sync command.

The embedded terminal uses pi’s interactive SDK with xterm. External programs that need their own
operating-system terminal, such as a separate full-screen editor, can behave differently here.

| In the terminal | In pico's chat |
|---|---|
| Prompts, multi-line, images | Composer with paste / drag & drop of images and files |
| Steering while running, follow-ups | <kbd>Enter</kbd> steers, <kbd>Alt+Enter</kbd> queues a follow-up |
| <kbd>Esc</kbd> to interrupt | <kbd>Esc</kbd> or the stop button (queued text returns to the composer) |
| `!cmd` / `!!cmd` | Same syntax, streamed output |
| `@file` | `@` file completion over the workspace and granted folders |
| Extension commands, prompt templates, `/skill:…` | Autocompleted from pi, run natively |
| `/model`, `/thinking`, <kbd>Ctrl+P</kbd>, <kbd>Shift+Tab</kbd> | Model & thinking picker, same shortcuts |
| `/tree`, double <kbd>Esc</kbd>, `/fork`, `/clone` | Tree dialog, inline edit with branch switcher, fork & clone |
| `/compact`, `/reload`, `/export`, `/import`, `/copy`, `/name`, `/session`, `/new`, `/resume`, `/hotkeys`, `/changelog`, `/quit` | Native |
| `/login`, `/logout`, `/settings` | Settings → Providers & models (API keys natively, OAuth via pi's login flow) |
| Extension dialogs, notifications, status, widgets | Native cards, toasts, status bar and widget strips |
| `/mcp`, `/llama`, `/share`, `/bug`, `/trust`, `/scoped-models`, custom TUI components | Built-in terminal commands open Terminal. Custom extension screens offer **Show terminal**. |

## Images and history

- Click an image in a message or tool result to enlarge it. Use the wheel or zoom controls to scale it, and drag to inspect another area.
- Chat uploads are saved at their original resolution. Pi gets a file path alongside the inline attachment, so tools can inspect or crop the original.
- **Delete from here** on a prompt or answer removes that message and its descendants in the current session, including tool calls and results. Independent branches, workspace files, original uploads and previously recorded usage are kept.
- Export JSONL for the original transcript or HTML for reading. Exports replace the destination only after a complete copy. Forking and trimming require a valid transcript up to 512 MiB. A fork copies workspace files and attachments, so allow space for both.

## Models and metrics

- Use `/model provider/model-id` to choose a specific provider. If several models match, pico opens the picker. Confirm the provider before sending.
- The context meter follows completed messages and tool results during a run. Edits to `models.json` prompt active sessions to restart pi so the new model limits take effect.
- **Metrics → Models** compares answers, speed, token use, cache hits, cost and estimated time to first token (TTFT). Narrow panels group the same measurements below each model. Network and queue delays affect read speed estimates.

## Side chat

Open **Side chat** next to the Chat and Terminal switch. **Live details** shows the current tool, recent output, elapsed time, retries and approvals. A running container can also report CPU, memory, traffic and processes. Set an alert for new output or completion. Select **Diagnostics only** to keep this view free of model requests.

In Chat, type `/side Is the job still running?` or `/btw` to open a side conversation. In Terminal, the same commands prepare an editable question. You can also start from a running tool or select part of an answer and use **Ask in side chat**. Escape closes the panel. The square inside the side composer cancels only the side request.

A side question sends recent visible messages, activity and limited tool output to the chosen provider. The model can ask for more parent history and diagnostics. It has no shell, file tools or control over the main agent. A local server that processes one request at a time may queue the side question. Choose a lightweight model on a second endpoint to avoid that wait. Set the default in **Permissions → Pico → Side chat**.

Each answer has its own token and cost display. Use **Add to main draft** to review text before sending it. **Side chat history** in the session menu reopens previous conversations. **Promote side chat** creates a new container session with the selected conversation and an empty workspace.

See [side chat in the gallery](GALLERY.md#sessions) or [review what goes to the provider](../SECURITY.md#agent-communication-and-side-chats).

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| <kbd>Ctrl+N</kbd> | New session |
| <kbd>Ctrl+K</kbd> | Search sessions |
| <kbd>Ctrl+B</kbd> | Toggle the sidebar |
| <kbd>Ctrl+J</kbd> | Toggle chat / terminal |
| <kbd>Ctrl+,</kbd> | Settings |
| <kbd>Ctrl</kbd> <kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd> | Zoom |
| <kbd>Esc</kbd> | Close side chat when open, otherwise interrupt the agent in chat |
