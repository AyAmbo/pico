"""Run via stdin in pico's read-only network helper, never on the desktop."""
import concurrent.futures
import json
import os
import re
import socket
import ssl
import struct
import subprocess
import sys
import time

# A fixed A query. The test does not send any names from the user's session.
QUESTION = b"\x07example\x03com\x00\x00\x01\x00\x01"


def via_vpn(address, protocol, port):
    result = subprocess.run(
        ["ip", "-j", "route", "get", address, "ipproto", protocol, "dport", str(port)],
        capture_output=True, timeout=2, check=False,
    )
    return result.returncode == 0 and bool(re.fullmatch(r"pico-wg[0-9]*", json.loads(result.stdout)[0].get("dev", "")))


def receive(sock, size):
    data = bytearray()
    while len(data) < size:
        chunk = sock.recv(size - len(data))
        if not chunk:
            raise OSError("Incomplete response")
        data.extend(chunk)
    return bytes(data)


def has_address(packet):
    """Check the answer records for an IN A result, skipping compressed owner names."""
    pos = 12 + len(QUESTION)
    for _ in range(struct.unpack_from("!H", packet, 6)[0]):
        while pos < len(packet):
            size = packet[pos]
            pos += 1
            if size == 0:
                break
            if size >= 192:
                pos += 1
                break
            if size > 63:
                return False
            pos += size
        kind, cls, _, length = struct.unpack_from("!HHIH", packet, pos)
        pos += 10 + length
        if pos > len(packet):
            return False
        if kind == cls == 1 and length == 4:
            return True
    return False


def dns(address, tcp):
    if not via_vpn(address, "tcp" if tcp else "udp", 53):
        return "blocked"
    start = time.monotonic()
    family = socket.AF_INET6 if ":" in address else socket.AF_INET
    try:
        with socket.socket(family, socket.SOCK_STREAM if tcp else socket.SOCK_DGRAM) as sock:
            sock.settimeout(1.5)
            sock.connect((address, 53))
            query = os.urandom(2) + struct.pack("!5H", 0x0100, 1, 0, 0, 0) + QUESTION
            if tcp:
                sock.sendall(struct.pack("!H", len(query)) + query)
                length, = struct.unpack("!H", receive(sock, 2))
                if length > 8192:
                    return "failed"
                response = receive(sock, length)
            else:
                sock.send(query)
                response = sock.recv(8192)
            flags, questions, answers = struct.unpack("!HHH", response[2:8])
            if (response[:2] != query[:2] or flags & 0xFA00 != 0x8000 or
                    questions != 1 or response[12:12 + len(QUESTION)].lower() != QUESTION):
                return "failed"
            if flags & 15 == 2:  # SERVFAIL is a server failure, unlike a negative reply.
                return "failed"
            if flags & 15 or not answers or not has_address(response):
                return "no answer"
            return max(1, round(1000 * (time.monotonic() - start)))
    except TimeoutError:
        return "timeout"
    except (OSError, struct.error):
        return "failed"


def primary_check(ip):
    result = dns(ip, False)
    if result in ("timeout", "failed"):
        return dns(ip, False)
    return result


def internet():
    # TLS to a numeric address, with certificate verification, independent of DNS.
    if not via_vpn("1.1.1.1", "tcp", 443):
        return False
    try:
        with socket.create_connection(("1.1.1.1", 443), timeout=3) as sock:
            with ssl.create_default_context().wrap_socket(sock, server_hostname="one.one.one.one"):
                return True
    except OSError:
        return False


def handshake_ages():
    result = subprocess.run(["wg", "show", "all", "latest-handshakes"],
                            capture_output=True, timeout=2, check=False, text=True)
    ages = {}
    for line in result.stdout.splitlines():
        device, _, timestamp = line.split()
        ages[device] = max(0, int(time.time()) - int(timestamp)) if int(timestamp) else None
    return ages


def check(primary, fallback, full):
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        public = pool.submit(internet) if full else None
        rows = []
        for backup, addresses in [(False, primary), (True, fallback)]:
            if not full and backup:
                # A policy response (e.g. filtered domain) is not a timeout.
                if any(isinstance(row["udp"], int) or row["udp"] == "no answer" for row in rows):
                    break
            pending = [(ip, pool.submit(dns, ip, False) if full or backup else pool.submit(primary_check, ip),
                        pool.submit(dns, ip, True) if full else None)
                       for ip in addresses]
            for ip, udp, tcp in pending:
                u, t = udp.result(), tcp.result() if tcp else None
                rows.append(dict(address=ip, backup=backup, udp=u, tcp=t,
                                 routed=u != "blocked" and t != "blocked"))
        connected = public.result() if public else False
        ages = handshake_ages() if full else {}
        return dict(resolvers=rows, internet=connected, handshakes=ages, handshakeAge=ages.get("pico-wg"))


print(json.dumps(check(**json.loads(sys.argv[1]))))
