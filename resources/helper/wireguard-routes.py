"""Configure additional peers in the protected network helper before the worker starts."""
import json
from pathlib import Path
import subprocess
import sys


def run(*args, config=None):
    # wg can include key material in parse errors. Never propagate its diagnostics.
    subprocess.run(args, check=True, input=config, text=True, stderr=subprocess.DEVNULL)


def add_peer(device, tunnel):
    mtu, _, host, port, *addresses = tunnel["args"]
    run("ip", "link", "add", device, "type", "wireguard")
    run("wg", "setconf", device, "/dev/stdin", config=tunnel["config"])
    run("ip", "link", "set", device, "mtu", mtu)
    for address in addresses:
        run("ip", "address", "add", address, "dev", device, "noprefixroute")
    run("ip", "link", "set", device, "up")
    if ":" in host:
        run("ip6tables", "-A", "OUTPUT", "-p", "ipv6-icmp", "--icmpv6-type",
            "neighbor-solicitation", "-d", "ff02::1:ff00:0/104", "-j", "ACCEPT")
        run("ip6tables", "-A", "OUTPUT", "-p", "ipv6-icmp", "--icmpv6-type",
            "neighbor-advertisement", "-m", "hl", "--hl-eq", "255", "-j", "ACCEPT")
    # Insert before the DNS and LAN exceptions. Only marked WireGuard packets
    # can use the underlying network, even if a peer itself uses UDP port 53.
    run("ip6tables" if ":" in host else "iptables", "-I", "OUTPUT", "-p", "udp",
        "-d", host, "--dport", port, "-m", "mark", "--mark", "51820", "-j", "ACCEPT")


def configure(tunnels):
    primary = tunnels[0]
    run("/usr/local/bin/pico-wireguard", *primary["args"], config=primary["config"])
    # The original helper sets up default routes. A routes-only session must
    # have no path to destinations outside its peers and explicit local grants.
    for family, default in [("-4", "0.0.0.0/0"), ("-6", "::/0")]:
        if family == "-6" and primary["args"][1] != "1":
            continue
        if default not in primary["networks"]:
            run("ip", family, "route", "del", "default", "table", "51820")
            run("ip", family, "route", "add", "unreachable", "default", "table", "51820")

    families = set()
    for i, peer in enumerate(tunnels):
        device = "pico-wg" + (str(i) if i else "")
        if i:
            add_peer(device, peer)
            for family in {"-6" if ":" in n else "-4" for n in peer["networks"]}:
                run("ip6tables" if family == "-6" else "iptables", "-I", "OUTPUT", "-o", device, "-j", "ACCEPT")
        for prefix in peer["networks"]:
            if prefix.endswith("/0"):
                continue
            family = "-6" if ":" in prefix else "-4"
            families.add(family)
            run("ip", family, "route", "add", prefix, "dev", device, "table", "51821")
            # Losing an interface must not reroute its private traffic to the default VPN.
            run("ip", family, "route", "add", "unreachable", prefix, "metric", "32767", "table", "51821")

    # One shared table gives longest-prefix matching independently of UI order.
    # The outer encrypted packets carry mark 51820 and use the original routes.
    for family in families:
        run("ip", family, "rule", "add", "pref", "79", "not", "fwmark", "51820", "lookup", "51821")

    Path("/run/pico-vpn-routes").write_bytes(Path("/run/pico-vpn-init").read_bytes())


try:
    configure(json.load(sys.stdin))
except (OSError, ValueError, subprocess.SubprocessError):
    sys.exit("WireGuard route setup failed. Check tunnel addresses, listen ports and route conflicts.")
