#!/usr/bin/env python3
"""Local egress guard for private mode. Standard library only; run it with `python3 -I`.

A minimal HTTPS CONNECT proxy on 127.0.0.1. It blocks every Anthropic / Claude / telemetry host and
writes one line per connection attempt (time, verdict, host:port) to the log file. No content is logged.

  egress_guard.py <port> <logfile>     run the guard
  egress_guard.py --check <host>...    print "BLOCK <host>" or "ALLOW <host>" per host and exit
"""
import asyncio
import sys
import time

BLOCKED_SUFFIXES = (
    "anthropic.com", "claude.ai", "claude.com", "clau.de",
    "statsig.com", "statsigapi.net", "featuregates.org",
    "sentry.io", "datadoghq.com", "datadoghq.eu",
)


def blocked(host):
    """True when the host is a blocked domain or any subdomain of one."""
    host = host.lower().strip().strip("[]").rstrip(".")
    return any(host == s or host.endswith("." + s) for s in BLOCKED_SUFFIXES)


def split_target(target):
    """'host:443' or '[::1]:443' -> (host, port)."""
    host, _, port = target.rpartition(":")
    if not host:
        host, port = target, "443"
    return host.strip("[]"), int(port or 443)


class Guard:
    def __init__(self, logfile):
        self.log_file = open(logfile, "a", buffering=1)

    def log(self, verdict, target):
        self.log_file.write("%s\t%s\t%s\n" % (time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), verdict, target))

    @staticmethod
    async def pipe(reader, writer):
        try:
            while True:
                data = await reader.read(65536)
                if not data:
                    break
                writer.write(data)
                await writer.drain()
        except Exception:
            pass
        finally:
            try:
                writer.close()
            except Exception:
                pass

    @staticmethod
    async def reply(writer, status):
        writer.write(("HTTP/1.1 %s\r\nContent-Length: 0\r\n\r\n" % status).encode())
        await writer.drain()
        writer.close()

    async def handle(self, reader, writer):
        try:
            head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 30)
        except Exception:
            writer.close()
            return
        line = head.split(b"\r\n", 1)[0].decode("latin-1")
        parts = line.split()
        # Plain-HTTP proxy requests are refused: only CONNECT tunnels (HTTPS) pass.
        if len(parts) < 2 or parts[0].upper() != "CONNECT":
            self.log("DENY-NON-CONNECT", " ".join(parts[:2])[:200].split("?")[0])
            await self.reply(writer, "403 Forbidden")
            return
        target = parts[1]
        try:
            host, port = split_target(target)
        except ValueError:
            self.log("DENY-BAD-TARGET", target[:200])
            await self.reply(writer, "400 Bad Request")
            return
        if blocked(host):
            self.log("BLOCK", target)
            await self.reply(writer, "403 Forbidden")
            return
        try:
            up_r, up_w = await asyncio.wait_for(asyncio.open_connection(host, port), 15)
        except Exception as e:
            self.log("FAIL", "%s (%s)" % (target, type(e).__name__))
            await self.reply(writer, "502 Bad Gateway")
            return
        self.log("ALLOW", target)
        writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        await writer.drain()
        await asyncio.gather(self.pipe(reader, up_w), self.pipe(up_r, writer))


async def serve(port, logfile):
    guard = Guard(logfile)
    server = await asyncio.start_server(guard.handle, "127.0.0.1", port)
    async with server:
        await server.serve_forever()


def main(argv):
    if len(argv) >= 2 and argv[0] == "--check":
        for h in argv[1:]:
            print("%s %s" % ("BLOCK" if blocked(h) else "ALLOW", h))
        return 0
    if len(argv) != 2:
        sys.stderr.write(__doc__)
        return 2
    try:
        asyncio.run(serve(int(argv[0]), argv[1]))
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
