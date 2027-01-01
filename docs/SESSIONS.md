# Sessions and metrics

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

Use **Ctrl+N** for a new session and **Ctrl+K** to find an existing one. Pin conversations you revisit often. Archiving moves a session to the collapsed **Archived** section. [Groups](COLLABORATION.md) keep related sessions together.

Filter the sidebar by **Needs input**, **Working** or **Unread**. Press **Ctrl+Shift+Y** to go to the next approval. Use **Select** to move or archive several sessions together. Check the access preview when a group controls who can reach those sessions.

Choose **New session like this…** in a session’s sidebar menu to reuse a model, container template, network rules or tool decisions. The new session starts with an empty conversation and workspace. Select and confirm any linked folders separately. Session approvals, port forwards and environment variables stay with the original session.

To archive inactive sessions or reclaim space from stopped containers, set up [automatic cleanup](CONTAINERS.md#automatic-cleanup) in **Settings → Sessions**.

## Starting a session

**On demand** is the default for new and existing sessions. Read a conversation, review side chats and metrics, browse the workspace or change access without starting pi. Opening an active session reconnects to the same process.

The header shows **No container** after deletion or before the first launch. **Stopped** means the container still exists. You can choose a model and thinking level in either state. Pico saves the selection for the next start. The list uses profile settings and recently discovered models. Start pi to see the live list from extensions.

Sending a message or side question, running a command that needs pi, or selecting **Terminal** starts pi and creates or resumes the container. The first request can take longer. Use **Start** in the header to prepare it in advance. Returning to a saved Terminal tab leaves a stopped session alone.

To start pi as soon as you open a conversation, set **Settings → Sessions → Start pi → When opening a session**. This applies across profiles in this installation. Archived sessions stay stopped until you unarchive them.

## System instructions

In chat or terminal, choose **⋯ → System instructions**. For profile defaults, open **Settings → Permissions → Pi → System instructions**. **Use profile defaults** restores inheritance when you save.

- **Edit** adds project rules to pi’s prompt. Use the switch to pause custom instructions without losing the text. Agent awareness is independent. The token estimate uses roughly four characters per token and warns about large drafts when the model’s context size is known.
- **Preview** assembles your draft with pi’s base prompt, loaded project files, enabled skills and Pico guidance. If pi is stopped, you can still edit and preview Pico additions without starting it.
- **Last run** shows the prompt at the start of the latest run in this pi process, including run-time extension contributions. It clears when pi stops. Extensions and providers can still modify the outgoing request.
- **Advanced** replaces pi’s base prompt, including its default tool guidance. Leave it empty to restore pi’s base. Existing project context and skill settings still apply.
- **Save for next run** leaves the current run alone. The instructions are stored with the profile. Pico injects them for the run without adding another message to your saved conversation. A response or an extension could still repeat them.

Keep credentials out of instructions. **Include additional instructions in pi-subagents prompts** is optional. Child processes in the same container share files and model access even when automatic inclusion is off. For separate permissions, [delegate to another session](COLLABORATION.md#delegate-a-task).

## Chat and terminal

Click **Chat** or **Terminal**, or press **Ctrl+J**. You can start a prompt in one view, switch while
the answer streams and steer the same turn from the other view. Approvals and standard extension
dialogs remain available in either view. If an extension opens a custom terminal screen, choose
**Show terminal** to interact with it. Switching views never requires a sync command.

The embedded terminal uses pi’s interactive SDK with xterm. External programs that need their own
operating-system terminal, such as a separate full-screen editor, can behave differently here.

When you click a web link, pico shows the full address and highlights the destination. Choose **Open in browser** to open it once, **Copy link** to copy the address, or **Cancel** to stay in pico. This also applies to forwarded ports. File and session links still open inside pico.

| In the terminal | In pico's chat |
|---|---|
| Prompts, multi-line, images | Composer with paste / drag & drop of images and files |
| Steering while running, follow-ups | By default, <kbd>Enter</kbd> steers and <kbd>Alt+Enter</kbd> queues a follow-up |
| <kbd>Esc</kbd> to interrupt | <kbd>Esc</kbd> or the stop button (queued text returns to the composer) |
| `!cmd` / `!!cmd` | Same syntax, streamed output |
| `@file` | `@` file completion over the workspace and granted folders |
| Extension commands, prompt templates, `/skill:…` | Autocompleted from pi, run natively |
| <kbd>F6</kbd> in the composer | Focus the session tabs to navigate with Tab and Shift+Tab |
| `/model`, `/thinking`, <kbd>Ctrl+P</kbd>, <kbd>Shift+Tab</kbd> | Model & thinking picker, same shortcuts |
| `/tree`, double <kbd>Esc</kbd>, `/fork`, `/clone` | Tree dialog, inline edit with branch switcher, fork & clone |
| `/compact`, `/reload`, `/export`, `/import`, `/copy`, `/name`, `/session`, `/new`, `/resume`, `/hotkeys`, `/changelog`, `/quit` | Native |
| `/settings` | Open Settings |
| `/login`, `/logout` | Settings → Providers & models (API keys natively, OAuth via pi's login flow) |
| Extension dialogs, notifications, status, widgets | Native cards, toasts, status bar and widget strips |
| `/mcp`, `/llama`, `/share`, `/bug`, `/trust`, `/scoped-models`, custom TUI components | Built-in terminal commands open Terminal. Custom extension screens offer **Show terminal**. |

Choose **Settings → Sessions → While the agent works** to reverse those delivery keys in Chat. Steering guides the current turn. A follow-up waits for the turn to finish. When pi supports individual queue changes, select a pending message to edit or remove it. If pi already took the message, pico leaves the other entries alone.

See [workspace review and drafts](WORKSPACE.md) for file links, quotes, stashing and the paste preview.

## Reading long conversations

Choose a view at the top right of Chat. The preference applies across sessions. Switching keeps you on the same turn and leaves the transcript and model context intact.

- **Compact** folds earlier steps while the agent works. The current step stays visible.
- **Standard** shows each step as it happens and folds the work when the turn ends.
- **Detailed** keeps every step visible. Click a tool to inspect its output.

Click a folded line to see the intermediate messages and tool calls. Errors, unfinished tools and branch choices stay visible. Work after a summary and new requests from other agents get their own fold, so you can still see the previous answer. A steering message stays in the current turn.

**Preparing** means the model is still composing a tool call. When the provider streams the input, Chat shows the tool name, path when available and a live preview of recent code or command lines. Click the header to collapse or reopen it. The preview can change before execution. Any required approval still comes before the tool runs.

Open a thinking block to pause automatic scrolling. It stays expanded and keeps your place as a tool starts or the turn finishes. Closing the last open thought or tool lets the view fold those steps again. A group you expanded yourself stays open until you close it. Use **Jump to latest** to follow new output again.

Chat initially shows up to 24 recent prompts since the latest compaction. Select **Load earlier messages** at the top for another page. The prompt counter opens a list that searches the full text of every prompt on the active branch. Long matches show the words around your search term. The marks on the right preview prompts on hover and jump on click. Long histories show a sample of marks. Use the list for any prompt. Chat keeps your place, draft and expanded turns when you visit Terminal.

**Working** counts active time. Thinking, tools and compaction have their own timers. Pauses and input waits are shown separately. After 15 seconds of quiet, the timer shows how long ago activity was observed.

## Automatic compaction

Click **% ctx** below the Chat input or open **Settings → Sessions → Automatic compaction**. Pi summarizes older messages to make room for new work. The original conversation stays in your session history.

The sidebar and session header show the animated working icon and **Compacting** while pi prepares the summary. If pi resumes the turn, the label changes to **Working** until the turn finishes.

Automatic compaction is on by default. Under **Token settings**, adjust how much space pi leaves for new work and how much recent history stays in full.

- **Reserved tokens** defaults to 16,384. On a model with a 131,072-token context, pi starts compacting above 114,688 tokens. Increase the reserve if you often work with screenshots or large tool results.
- **Recent tokens to keep** defaults to about 20,000. A smaller value gives the summary more room. Very small values can cause even the latest request to be summarized. Keep the two settings together below the context size of the models you use.

**Save compaction settings** updates the active profile and running sessions. Stopped sessions pick up changes when started. If a running session cannot update immediately, pico tells you. Model-specific token settings in the profile’s `agent/settings.json` still take priority.

If a request fills the window before the next check, pi can summarize and retry the interrupted turn once. A rate limit follows the provider retry settings instead. If the summary fails or the request still does not fit, try `/compact`, send a smaller request or switch to a model with more context. Manual compaction remains available with automatic compaction off.

## Images and history

- Attach up to 10 images per message. Pico tells you how many it skipped if you select more than fit. Remove an image to make room or send the others in a second message.
- Click an image in a message or tool result to enlarge it. Use the wheel or zoom controls to scale it, and drag to inspect another area.
- If a preview is missing or cannot be decoded, click **Retry preview**. A damaged or unsupported file may need to be opened or converted separately.
- Chat uploads are saved at their original resolution. Pi gets a file path alongside the inline attachment, so tools can inspect or crop the original.
- **Delete from here** on a prompt or answer removes that message and its descendants in the current session, including tool calls and results. Independent branches, workspace files, original uploads and previously recorded usage are kept.
- Export JSONL for the original transcript or HTML for reading. Exports replace the destination only after a complete copy. Forking and trimming require a valid transcript up to 512 MiB. Fork and Clone copy workspace files and attachments, so allow space for both.
- **Check inherited access.** On this computer a copy keeps approved folder links and can inherit host approval. A write through a linked folder changes the original project. Review **Access** before running the copy.

## Models and metrics

- Model and thinking choices are saved in the session before the first prompt. If the selected model becomes unavailable, check the warning and choose another model.
- Use `/model provider/model-id` to choose a specific provider. If several models match, pico opens the picker. Confirm the provider before sending.
- The context meter follows completed messages and tool results during a run. Edits to `models.json` prompt active sessions to restart pi so the new model limits take effect.
- Choose a card under **Provider totals** to filter usage. Partial costs include only answers with known prices. Older records with a zero amount and no pricing information may show as unavailable.
- **Metrics → Models** compares answers, speed, token use, cache hits, cost and estimated time to first token (TTFT). Narrow panels group the same measurements below each model. Network and queue delays affect read speed estimates.

## Side chat

Open **Side chat** beside the Chat and Terminal switch. Choose a mode next to the panel title.

| Mode | What you can do |
| --- | --- |
| **Diagnostics** | Check elapsed time, last output, approvals, retries and container activity locally. No model request is made. |
| **Ask** (default) | Ask about the conversation and read permitted project files. For example, “Which module parses the CSV header?” |
| **Work** | Give the side agent a separate task. It can edit permitted files and run commands in the shared session container. |

**Live activity** shows the main task in any mode. Expand it to see process and resource information or to request an alert for new output or completion.

In Chat, type `/side Where are the import tests?` or `/btw`. In Terminal, the same commands prepare an editable question. You can also select text in an answer and use **Ask in side chat**. Escape closes the panel. The square in the side composer cancels only the side request. You can visit another session in this profile while the request runs. Use its activity indicator to return, handle an approval or cancel. Cancelling leaves completed changes in place.

### Project access and Work

Ask and Work follow the session’s tool and path permissions. **Read** opens text files. Enable **ls**, **find** and **grep** under **Permissions** for directory listings, filename lookup and text search. When those tools are off, include the file path in your question. A newly granted folder must be mounted before a container session can use it.

In Work, expand **Shared workspace · Confirm changes**. By default, pico asks before each edit, write or command. Review the proposed operation and choose **Allow once** or **Deny**. **Use session rules** skips the extra confirmations. Existing Ask and Deny rules still apply. Commands run in the current container with its existing network rules. Host sessions support file tools only.

Choose **Use a private project copy** before sending a Work request to avoid modifying the main workspace. That side conversation keeps its own files across restarts. The copy contains the workspace only, up to 30,000 entries or 1 GiB. It skips linked folders, symbolic links, `.git`, `node_modules`, `.venv`, `__pycache__` and `.cache`. Shell commands are unavailable in this mode. **Promote side chat** creates a container session with the selected conversation and a copy of those files. Shared chats promote with an empty workspace. Deleting a side chat deletes its private copy.

### Models and history

Set the default in **Permissions → Pico → Side chat**. You can select a separate model and thinking level in the panel. In containers, allow any extra model under [Model access](PERMISSIONS.md#model-access) first. A single-request local server may queue the side question until the main agent finishes. A second endpoint can help.

The model receives recent visible messages, activity, side history and results of its permitted lookups. Answers stream into the panel with a tool log, token count and cost. An empty answer gets one automatic retry with tools disabled. If it still fails, the question stays in the composer. For Work, check any changes before manually retrying.

Use **Add to main draft** to review text before sending it. **Side chat history** in the session menu reopens previous conversations.

See [side chat in the gallery](GALLERY.md#sessions) or [review what goes to the provider](../SECURITY.md#agent-communication-and-side-chats).

## Keyboard shortcuts

These are the defaults. Open **Settings → Shortcuts** to change app commands. Chat and terminal also have their own keys.

| Shortcut | Action |
|---|---|
| <kbd>Ctrl+Shift+P</kbd> | Search commands |
| <kbd>Ctrl+Alt+A</kbd> | Choose theme |
| <kbd>Ctrl+Alt+Shift+A</kbd> | Cycle light, dark and system modes |
| <kbd>Ctrl+Shift+Y</kbd> | Next approval |
| <kbd>Ctrl+N</kbd> | New session |
| <kbd>Ctrl+K</kbd> | Search sessions |
| <kbd>Ctrl+Shift+F</kbd> | Search prompts on the active branch |
| <kbd>Alt+↑</kbd> / <kbd>Alt+↓</kbd> | Previous or next prompt |
| <kbd>Ctrl+B</kbd> | Toggle the sidebar |
| <kbd>Ctrl+J</kbd> | Toggle chat / terminal |
| <kbd>Ctrl+,</kbd> | Settings |
| <kbd>Ctrl</kbd> <kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd> | Zoom |
| <kbd>Esc</kbd> | Close side chat when open, otherwise interrupt the agent in chat |
