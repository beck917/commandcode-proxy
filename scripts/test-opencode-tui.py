"""Open the real OpenCode TUI in a sized Linux PTY and check rendered text."""

import fcntl
import os
import pty
import re
import select
import struct
import subprocess
import sys
import termios
import time


def check_tui(host, base, session):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 55, 175, 0, 0))
    child = subprocess.Popen(
        [host, "--server", base, "--session", session],
        stdin=slave, stdout=slave, stderr=slave, start_new_session=True,
    )
    os.close(slave)
    chunks = bytearray()
    text = ""
    deadline = time.monotonic() + 18
    required = ["Command Code", "Cache (loaded session messages)", "Hit rate 80%", "5-hour: $1.00 / $3.00"]
    signalled_ready = False
    requested_refresh = False
    try:
        while time.monotonic() < deadline and child.poll() is None:
            if not select.select([master], [], [], 0.2)[0]:
                continue
            try:
                chunks.extend(os.read(master, 64 * 1024))
            except OSError:
                break
            # Strip CSI and OSC controls. The text was written by the renderer.
            plain = re.sub(rb"\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]", b"", chunks)
            text = plain.decode("utf-8", errors="replace")
            if not signalled_ready and all(phrase in text for phrase in required):
                print("sidebar-ready", flush=True)
                signalled_ready = True
            if signalled_ready and not requested_refresh and "Plan: go-alternate" in text:
                os.write(master, b"/commandcode-usage")
                time.sleep(0.2)
                os.write(master, b"\r")
                requested_refresh = True
            if requested_refresh and "5-hour: $2.00 / $3.00" in text:
                return
        missing = [phrase for phrase in required if phrase not in text]
        raise RuntimeError(f"TUI render/refresh incomplete (missing={missing}, account_switched={requested_refresh}): {text[-2500:]}")
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        os.close(master)


if __name__ == "__main__":
    check_tui(*sys.argv[1:])
