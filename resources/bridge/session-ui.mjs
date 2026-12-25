// The same extension request can be answered in either view. Only the SDK
// process resolves it, including on timeout, cancellation and session changes.
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

export class SessionUi {
  // A command may finish after a view switch. Route its editor changes to the originating editor.
  chatInput = new AsyncLocalStorage();
  pending = new Map();
  customDialogs = new Set();

  constructor(send) {
    this.send = send;
  }

  answer(response) {
    this.pending.get(response.id)?.(response);
  }

  cancel() {
    for (const resolve of this.pending.values()) resolve({ cancelled: true });
  }

  dialog(method, fields, opts = {}) {
    const id = randomUUID();
    const { signal, timeout } = opts;
    return new Promise((resolve) => {
      let timer;
      const cancel = () => this.answer({ id, cancelled: true });
      this.pending.set(id, (response) => {
        this.pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        this.send({ type: "ui_closed", id });
        if (method === "confirm") resolve(!response.cancelled && response.confirmed === true);
        else resolve(response.cancelled ? undefined : response.value);
      });
      if (signal?.aborted) return cancel();
      signal?.addEventListener("abort", cancel, { once: true });
      if (timeout > 0) timer = setTimeout(cancel, timeout);
      this.send({ type: "extension_ui_request", id, method, ...fields, timeout });
    });
  }

  // InteractiveMode supplies the real editor, widgets, custom components and
  // command actions. Intercept its binding once per AgentSession, including
  // replacements made by /new, /fork or /resume. Never bind extensions twice.
  bind(session) {
    const bind = session.bindExtensions.bind(session);
    session.bindExtensions = (options) => {
      const ui = options.uiContext;
      if (!ui) return bind(options);
      this.editor = ui;
      const mirror = (method, fields) => this.send({ type: "extension_ui_request", id: randomUUID(), method, ...fields });
      const shared = {
        ...ui,
        select: (title, options, opts) => this.dialog("select", { title, options }, opts),
        confirm: (title, message, opts) => this.dialog("confirm", { title, message }, opts),
        input: (title, placeholder, opts) => this.dialog("input", { title, placeholder }, opts),
        editor: (title, prefill) => this.dialog("editor", { title, prefill }),
        custom: async (...args) => {
          const key = randomUUID();
          this.customDialogs.add(key);
          this.send({ type: "terminal_dialog", open: true });
          try {
            return await ui.custom(...args);
          } finally {
            this.customDialogs.delete(key);
            if (!this.customDialogs.size) this.send({ type: "terminal_dialog", open: false });
          }
        },
        notify: (message, notifyType) => {
          mirror("notify", { message, notifyType });
          ui.notify(message, notifyType);
        },
        setStatus: (statusKey, statusText) => {
          mirror("setStatus", { statusKey, statusText });
          ui.setStatus(statusKey, statusText);
        },
        setWidget: (widgetKey, content, opts) => {
          if (!content || Array.isArray(content)) mirror("setWidget", { widgetKey, widgetLines: content, widgetPlacement: opts?.placement });
          ui.setWidget(widgetKey, content, opts);
        },
        setEditorText: (text) => {
          if (this.chatInput.getStore()) mirror("set_editor_text", { text });
          else ui.setEditorText(text);
        },
      };
      return bind({
        ...options,
        uiContext: shared,
        commandContextActions: {
          ...options.commandContextActions,
          navigateTree: async (...args) => {
            // pi's TUI prefills its own editor during branch selection. A
            // selection from chat must leave a pending terminal draft alone.
            const saved = this.chatInput.getStore() ? ui.getEditorText() : undefined;
            try {
              return await options.commandContextActions.navigateTree(...args);
            } finally {
              if (saved !== undefined && ui.getEditorText() !== saved) ui.setEditorText(saved);
            }
          },
        },
        onError: (error) => {
          this.send({ type: "extension_error", extensionPath: error.extensionPath, event: error.event, error: String(error.error) });
          options.onError?.(error);
        },
      });
    };
  }
}

// pi-tui's Terminal interface. xterm provides the screen and input. Only
// terminal frames use this path. Chat gets SDK events, never parsed ANSI.
export class SessionTerminal {
  columns = 120;
  rows = 32;
  kittyProtocolActive = false;
  visible = false;
  screenSetup = "";

  constructor(send, StdinBuffer) {
    this.send = send;
    this.StdinBuffer = StdinBuffer;
  }

  start(onInput, onResize) {
    this.screenSetup = "";
    this.buffer?.destroy();
    this.buffer = new this.StdinBuffer();
    this.buffer.on("data", onInput);
    this.buffer.on("paste", (text) => onInput("\x1b[200~" + text + "\x1b[201~"));
    this.onResize = onResize;
    this.write("\x1b[?2004h");
  }

  stop() {
    this.buffer?.destroy();
    this.buffer = undefined;
    this.onResize = undefined;
    this.write("\x1b[?2004l");
  }

  input(data) {
    this.buffer?.process(data);
  }

  resize(cols, rows) {
    this.columns = cols;
    this.rows = rows;
    this.onResize?.();
  }

  attach(viewId, visible) {
    this.viewId = viewId;
    this.visible = visible;
    if (visible) this.write("\x1b[?2004h" + this.screenSetup);
  }

  write(data) {
    // pi-tui enables fullscreen and mouse reporting once, before drawing
    // its first frame. Restore those modes on a fresh xterm as well.
    if (data.startsWith("\x1b[?1049h") && data.length < 256) this.screenSetup = data;
    if (this.visible) this.send({ type: "terminal_data", viewId: this.viewId, data });
  }

  async drainInput() {}
  setProgramStatus() {}
  setProgress() {}
  setTitle() {}
  hideCursor() {
    this.write("\x1b[?25l");
  }
  showCursor() {
    this.write("\x1b[?25h");
  }
  clearLine() {
    this.write("\x1b[2K\r");
  }
  clearFromCursor() {
    this.write("\x1b[J");
  }
  clearScreen() {
    this.write("\x1b[2J\x1b[H");
  }
  moveBy(lines) {
    if (lines) this.write("\x1b[" + Math.abs(lines) + (lines > 0 ? "B" : "A"));
  }
}
