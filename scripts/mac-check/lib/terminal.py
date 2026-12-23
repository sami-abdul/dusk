#!/usr/bin/python3
"""One Terminal window: a login zsh on a pseudo-terminal, with only what macOS gives a new window.

    terminal.py <home> <folder to open in>

What arrives on stdin is typed into it. What it prints goes to stdout. It ends when the shell ends.
When stdin closes, the window closes, as when a person presses the red button.
"""
import fcntl
import os
import pty
import select
import struct
import sys
import termios

home, folder = sys.argv[1], sys.argv[2]
env = {
    "HOME": home,
    "USER": os.environ["USER"],
    "LOGNAME": os.environ["USER"],
    "SHELL": "/bin/zsh",
    "TERM": "xterm-256color",
    "TERM_PROGRAM": "Apple_Terminal",
    "TMPDIR": os.environ.get("TMPDIR", "/tmp/"),
    "LANG": "en_US.UTF-8",
    "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
}
pid, window = pty.fork()
if pid == 0:
    os.chdir(folder)
    # A name that starts with a dash makes a login shell, as Terminal does.
    os.execve("/bin/zsh", ["-zsh"], env)
fcntl.ioctl(window, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 200, 0, 0))

typed = sys.stdin.fileno()
watch = [window, typed]
while True:
    ready, _, _ = select.select(watch, [], [])
    if window in ready:
        try:
            out = os.read(window, 65536)
        except OSError:
            break
        if not out:
            break
        os.write(sys.stdout.fileno(), out)
    if typed in ready:
        keys = os.read(typed, 65536)
        if not keys:
            break
        while keys:
            keys = keys[os.write(window, keys):]
os.close(window)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status) & 0xFF)
