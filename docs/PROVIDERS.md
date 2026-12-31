# Providers and models

[pico home](../README.md) · [Guides](README.md) · [Network settings](NETWORKING.md) · [Gallery](GALLERY.md#providers-and-models)

Open **Settings → Providers & models**. Search by name, model ID, host or port. Each profile has its own connections, credentials and default model.

## Connect a server

1. Choose **Add provider**. For a built-in service, search pi’s catalog. For your own server, start with **LM Studio**, **vLLM**, **Ollama** or **Custom endpoint**.
2. In **Connection**, check the provider ID, display name, API format and endpoint URL. The local presets use OpenAI Chat Completions and a placeholder key. For a server on the same computer, try `http://host.containers.internal:1234/v1` with your server’s port. In a container, `localhost` reaches the container itself.
3. Choose authentication. **API key** saves a key to the active profile. **Sign in** asks for permission before starting pi’s login terminal. If you choose **Allow sign-in**, pi may open your browser for that attempt. For an inline key or environment reference such as `$MODEL_API_KEY`, expand **JSON key and request headers**. In container sessions, set the variable in the session’s environment. Pico passes referenced credential variables and common API key variables to the model service and removes them from the worker launch environment. Other environment variables may be visible to commands. Prefer profile credentials for secrets.
4. Choose **Add model** and enter the exact ID the server accepts. On a fresh profile, copy the first ID manually from your model server. Use the star beside a chat model to set the default for new sessions.
5. Choose **Review changes**, check the values and affected sessions, then **Save changes**. Create a session with that model, click **Start** to run its container, then return here to [discover additional models](#test-a-connection). Send a short prompt to verify inference.

**Authentication is separate from the model draft.** Saving a profile key, removing a credential or signing in takes effect independently of **Save changes**. Pi normally prefers a stored credential over an inline key, then falls back to the provider’s environment variables. A value beginning with `!` can run a command when pi uses it. Only use commands you trust.

## Test a connection

In **Connection → Test connection & find models**, choose a running container session. Pico asks the server for its model list from inside that session. The session’s [LAN and VPN rules](NETWORKING.md) apply. Pico never retries from the host or follows a redirect.

By default the request omits keys and headers. Only include them if you trust both the server and the session. A stored key requires the saved provider URL. Checks cannot use sign-in tokens, shell commands or environment references. If the server requires them, add the model manually.

Select the IDs to import. Verify limits, pricing, reasoning and image input separately. The green dot means pi lists a chat model as available. A successful connection check means the endpoint answered from the selected session at the time shown. Neither proves a prompt will succeed.

## Edit models

- **Model ID** goes to the server. **Display name** is a label. If two variants have the same label, look at the IDs and token limits. Duplicate a model to start a variant, then set the real ID.
- **Chat** includes models that can read images. **Image generation** produces images. **Decision** models classify inputs. Only chat models can be starred.
- **Pricing** uses US dollars per million tokens. Set input, output, cache read and cache write rates individually. Expand **Advanced** for model-specific options. For a local server that uses session affinity, open **Connection → Compatibility**.
- **Copy settings** lets you select fields and destination models of the same type. Check the preview before applying. For example, copy the context limit alone to keep each model’s own prices.
- For a model supplied by pi, edit its overrides. Clear a field to inherit it again or choose **Reset overrides**. Removing provider settings keeps separately stored credentials and built-in catalog entries.

## Session model access

Choose the primary model from the session header. For a second model in side chat or an extension, allow it in [Permissions → Pi → Model access](PERMISSIONS.md#model-access). A profile provider and an approved model serve different purposes. Saving a new provider does not give every container permission to use it.

In container sessions, provider authentication and model discovery run separately from the worker. Commands in provider configuration run in the helper environment and cannot depend on files or tools in the project. Extensions that require direct access to the original `models.json` or credentials may need a different integration.

## Save and recover

Form edits stay in memory while you navigate within the active profile. Save before switching profiles or closing pico. **JSON** shows the selected provider. **models.json** opens the whole file. Both start masked. Choose **Reveal & edit** to work on the original values and **Apply to draft** to return to the forms. Check redacted copies for private URLs or custom fields before sharing.

Pico checks the draft against the active pi installation’s schema when available. It flags duplicate IDs, invalid limits and negative prices. If another program changed the configuration, compare the draft with disk before reloading. **Restore previous** brings the last good configuration and default selection into the draft for review. The private backup at `models.previous.json` in the profile folder can contain inline secrets. Treat exported profiles as sensitive.

Model changes take effect when pi restarts. To let active turns finish, select **Restart pi when each session is idle** in the review. Changes to network access can take effect immediately and interrupt work. Check [provider access](NETWORKING.md) before changing an endpoint in use.

For additional fields and extension-specific settings, see [pi’s model guide](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/docs/models.md) and [configuration reference](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/docs/models-configuration.md) for the bundled version.
