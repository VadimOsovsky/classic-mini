"""Join the Mini USB network in a single-threaded child before exec."""
import ctypes as c
import os
import sys

CLONE_NEWNET = 0x40000000


def enter_usb(pid):
    # Executed only in the single-threaded supervisor's fork, before exec(ssh).
    with open(f"/proc/{pid}/ns/net", "rb", buffering=0) as namespace:
        libc = c.CDLL(None, use_errno=True)
        if libc.setns(namespace.fileno(), CLONE_NEWNET):
            raise OSError(c.get_errno(), "Cannot join USB network")


if __name__ == '__main__':
    enter_usb(int(sys.argv[1]))
    os.execvp(sys.argv[2], sys.argv[2:])
