# Connect MCP tools

[pico home](../README.md) · [Guides](README.md) · [Permissions](PERMISSIONS.md) · [FAQ](FAQ.md)

An MCP server lets pi use tools supplied by another program or service. Save its setup once in **Settings → MCP** and choose which container sessions can connect. Only enable servers you trust. A local command can run as soon as the session starts, before the model asks to use any tools.

## Try a server in one session

1. Open **Settings → MCP** with **Profile defaults** selected. Choose **Add server** or **Import** a JSON file with an `mcpServers` object.
2. Give the server a short name and choose its connection. For example, if you already have a Node.js MCP server in your workspace, choose **Session container**, enter `node` as the executable and put `/workspace/server.mjs` on the first argument line. Enter each additional argument on its own line.
3. Start with **Direct** discovery. Leave **Enable by default in this profile** off and save.
4. Choose the session under **Settings for** or open that session’s **Permissions → MCP**. Turn on the server. **Start & check** starts pi if needed. Opening the page alone leaves a stopped session stopped.
5. Check the connection state and expand **Tool permissions**. Use **Test & reconnect** when pi is idle to reconnect and discover tools without sending a model prompt or calling a tool.

## Choose where it runs

| Connection | Best for | What it can use |
| --- | --- | --- |
| Session container | Project tools that need your files | The session’s workspace, installed software, linked folders and network |
| Separate container | A service that needs its own environment or credentials | A disposable container with the session’s image and network. It receives its own settings, without workspace mounts, linked folders, session installs or model credentials. |
| Remote HTTP | An existing Streamable HTTP service | A URL reached from the session’s network. Use HTTPS for private data. For OAuth, open `/mcp` in Terminal. |

For local programs, install dependencies in a [container template](CONTAINERS.md#choose-a-container-template). **Required template** restricts the server to sessions using that template. Existing sessions keep their saved recipe until you apply the updated template in **Container**. A separate server container starts fresh each time, so include its program in the image.

Host sessions use pi’s own MCP configuration. Pico does not launch profile server commands on the desktop.

## Control access and context

- **Profile defaults** apply to container sessions that have no override. Use the reset arrow on a session rule to follow the profile again. Server changes wait for current work to finish. Stop the session if you need to disconnect immediately.
- **Session-local tools** appear only in the session that found them. Select that session in **Settings → MCP** to manage its tool rules. A server saved or imported into the profile library appears in every container session. Its discovered tools can also have profile defaults. Check **Enable by default in this profile** and the individual session switch to see where it can run. Existing explicit profile rules still apply.
- **Other MCP tools** covers new tools and resources. The initial setting is **Ask**. Set individual tools to **Allow**, **Ask** or **Off**. These rules govern pi’s tool calls. Shell commands and extensions can use other interfaces within the access you grant them.
- **Direct** lists tools for the model. **On demand** lets the model find them with `tool_search`. **Code mode** exposes tools to `codemode`. Enable the corresponding tool in **Permissions → Extensions**. **Hidden** keeps the connection open without offering its tools to the model. Switch the server off to disconnect.

## Move or recover a setup

**Import** understands common stdio and Streamable HTTP definitions. Imported servers start off. Review executable paths, arguments, URLs and credentials before enabling them. For advanced pi options, keep a session-local configuration.

Enter sensitive values in **Environment variables** or **HTTP headers**. Pico passes these values literally, including dollar signs and a leading `!`. Pico stores these in plain text in the profile’s `pico-mcp.json`. Keep the profile and full backups private. A session that uses a local or HTTP connection receives its values. For a separate container, only the server receives them. **Duplicate** and **Export** omit the values but include URLs, arguments and paths, so keep secrets out of those fields.

When editing a server, leave a saved value blank to keep it. Changing the connection, URL, command, arguments, working directory or required template requires re-entering the values or removing their rows. Switching back to the original destination before saving keeps the saved values.

Pico preserves regular `/pico/agent/mcp.json` and `/pico/agent/mcp-auth.json` files within the same session, including after container replacement. Keep scripts in `/workspace` or the template. Other generated files under `/pico/agent` can be replaced. Pico does not automatically trust a workspace’s `.pi/mcp.json`.

A name saved in Settings takes precedence over a matching session entry, even when switched off. Adding or importing a disabled server leaves unrelated running sessions alone. A name collision can require a restart. Removing it from Settings frees that name. Check for an older entry in the session file before removing it.

If an earlier version already discarded a configuration, import a saved copy or add the server once. For a failed connection, check the program or URL, network, template and sign-in, then use **Test & reconnect**. If the separate server container has exited, this starts a replacement with its saved configuration and refreshes the available tools. If the library is damaged, restore `pico-mcp.json` from backup. Chat remains available with MCP disabled.

If the same MCP call or batch fails in three consecutive steps, pico interrupts the run. Reordering object keys or calls counts as the same attempt. A successful result, changed arguments or a different tool breaks the sequence. Check whether a previous call changed anything before continuing. Pico does not replay the failed action automatically.
