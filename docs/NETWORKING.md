# Networking and port forwarding

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

## Choose a network

**Full internet** is the initial default. Set a default in **Settings → Containers** or open the session’s **Container** tab and choose **Network mode**. Finish running jobs before changing modes. The container may need to be [replaced](CONTAINERS.md#keep-tools-across-container-changes).

| Mode | What the session can reach |
| --- | --- |
| **Full internet** | The internet and your local network |
| **LAN only** | Local services, with DNS off by default |
| **LAN + allowlist** | The LAN plus connections to allowed external addresses over TCP ports 80 and 443. |
| **WireGuard** | The VPN, plus any direct host ports or LAN exceptions you choose |

In **LAN + allowlist**, provider access starts enabled. It can allow hosts for other configured providers as well as the current model. Review the list or disable the provider exception and specify just the hosts you need. If a required name cannot be resolved, check DNS and retry the start.

In LAN and WireGuard modes a helper sets up the network before the session starts. If setup fails, pico keeps the session stopped. [APT downloads](CONTAINERS.md#install-software-inside-a-session) follow the session rules. [Template builds](CONTAINERS.md#choose-a-container-template) and [pi updates](GETTING_STARTED.md#updates) use separate connections.

## Preview a container website

In a session’s **Container** tab, open **Port forwarding**. Enter the port used by the web server,
such as `3000` or `5173`, then choose **Add forward**. Click the
`127.0.0.1` link, check the address and choose **Open in browser**. The local port can be left blank to pick a free port, or set
explicitly to keep the same URL across restarts.

Adding or removing a forward takes effect while the container is running. Forwarding listens on
localhost and is saved with the session. Leaving the local port blank can give you a new URL the
next time the container starts.

## Connect multiple WireGuard networks

Open **Container → WireGuard** for one session or **Settings → Containers → WireGuard** for profile defaults. Each connection uses a separate client `.conf` with one peer and no hooks. Pico sets up the tunnels in the container’s network helper. Your desktop’s network settings stay unchanged.

For example, to reach two private networks and send other traffic through an internet VPN, use this setup.

| Connection | Configuration | Destinations |
| --- | --- | --- |
| Primary | `internet.conf` | `0.0.0.0/0` and, if supported, `::/0` |
| Additional tunnel | `office.conf` | `10.20.0.0/16` |
| Additional tunnel | `lab.conf` | `10.30.0.0/16` or a single server such as `10.30.0.8/32` |

1. Select or import your primary configuration. Only the primary can supply a default route. For private networks only, choose a primary that lists just its private prefixes under `AllowedIPs`.
2. Choose **Add tunnel** for each additional network. Use **Import .conf files** to select several new configurations together. If no unused configurations are available, **Add tunnel** opens the file picker.
3. Check **Networks** for each tunnel. Enter one or more comma-separated CIDR ranges. They must fit within that peer’s `AllowedIPs`. A full-tunnel file used here needs explicit, narrower ranges.
4. Finish active jobs and choose **Apply routes**. This can replace the container. Open **Test connection** to check each peer. A private peer may first need traffic to one of its destinations before a handshake appears.

There is no fixed tunnel count in pico. Give each tunnel distinct routes. With overlapping ranges the most specific VPN route wins, ahead of direct LAN access. A disconnected tunnel’s private routes stay blocked. Omit `ListenPort` or give each peer a different port. Use a separate client configuration for each simultaneous connection.

DNS starts with the primary configuration. To resolve private names, select a **Custom** DNS server that can resolve them and whose address is routed through the right tunnel. All names use the session’s DNS settings. In a private-only setup, the public internet test can fail as expected.

## Use a local model with WireGuard

In the session’s **Container** tab, choose **WireGuard** and import a full-tunnel client `.conf` with one peer and no hooks.
By default all traffic goes through the VPN. To reach a local model, choose the exception that fits your setup.

- **On this computer**, add `1234` under **Direct host ports (TCP)** for a provider at `http://host.containers.internal:1234/v1`. Use the port your server listens on. This gives the session direct TCP access to that port.
- **On another LAN device**, enable **Allow direct LAN access** and use the server’s local IP. An empty subnet list uses detected private networks. Enter a CIDR such as `192.168.0.10/32` to allow a single device.

DNS stays on the VPN, including when a resolver shares a subnet with a local device. The host resolves the VPN endpoint at startup.

WireGuard needs Linux kernel support. Use a distinct client configuration for each simultaneous session. Imported files contain private keys and travel with the profile.

A forward lets your browser reach a service **inside** a container. A direct host port lets the container reach a service **on your computer**. Enable only the direction you need.

## Choose WireGuard DNS

Choose **Settings → Containers → WireGuard** for profile defaults or **Container → WireGuard** in one session. Select an imported configuration, then open **DNS settings**. Finish active jobs and [save important files and tools](CONTAINERS.md#keep-tools-across-container-changes) before choosing **Apply DNS**. Changing the network configuration can replace the container.

| Primary DNS | Servers |
| --- | --- |
| VPN configuration (default) | The imported `DNS` line in order, or `1.1.1.1` if omitted |
| Cloudflare | `1.1.1.1`, `1.0.0.1` |
| Google | `8.8.8.8`, `8.8.4.4` |
| Custom | Up to eight comma-separated IP addresses. IPv6 requires an IPv6 tunnel. |

The choice leaves the imported configuration intact. Changing the original file on disk does not update the copy in pico. The agent sees a read-only resolver file. Most Linux tools use only its first three entries. If your fourth server is the only one working, place that address first under **Custom** or use automatic fallback.

**Automatic fallback** is off by default. To enable it, choose a backup with at least one different address and apply the change. Pico checks the primary servers over UDP at startup and roughly every 30 seconds. It uses up to three responding servers. If all fail, pico checks the backup and uses working backup servers until the primary recovers. A negative answer such as a filtered domain does not trigger a switch. If neither set works, pico keeps the last selection and warns you.

Both sets use the VPN. The selected resolver can see the names you look up. During an outage, a public backup may receive private names and may be unable to resolve them. Choose a trusted resolver. Automatic switches keep the container and running jobs intact. A program that caches DNS settings may need a restart.

## Test a WireGuard connection

Open the running session’s **Container → DNS settings → Test connection**. The report separates four checks.

- **VPN handshake** shows how recently each peer responded. If there is no handshake, check the VPN configuration and whether another session is using its key.
- **Internet** tests a TLS connection at `1.1.1.1` without using DNS. Some networks block this endpoint even when other sites work.
- **Session DNS** checks whether the worker can resolve `example.com` with its system resolver.
- **DNS servers** shows the route, UDP and TCP response times for each configured address. A manual test queries every listed server, including backups. The automatic check only contacts the backup when needed. Both use the fixed name `example.com`.

If internet access works and DNS fails, try a different primary resolver. If TCP succeeds while UDP times out, normal lookups can still fail. If names resolve but one site fails, check that site separately.
