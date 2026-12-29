"""Optional OSD suppression for the lifetime of a Classic Mini session."""

import os
from pathlib import Path
import stat
import time

ROOT = Path(__file__).parent
ENABLED = ROOT / "hide-osd"
RESTORE = ROOT / "restore-osd"
SETTINGS = Path("/media/fat/config/zaparoo_settings.bin")
CAPABILITIES = Path("/tmp/zaparoo_main")
COMMAND = Path("/dev/MiSTer_cmd")


def kiosk_enabled():
    # Read the documented Zaparoo settings layout for confirmation only.
    # Do not assume an unknown layout means kiosk was originally off.
    data = SETTINGS.read_bytes()
    if len(data) != 16 or data[1] not in (0, 1):
        raise ValueError("Unknown Zaparoo settings format")
    return bool(data[1])


def request_kiosk(on):
    version, pid, *commands = CAPABILITIES.read_text().split()
    if (version != "1" or "kiosk" not in commands or not pid.isdecimal()
            or Path(f"/proc/{pid}/comm").read_text().strip() != "MiSTer_Zaparoo"):
        raise ValueError("Current Main does not advertise Zaparoo kiosk")
    send_command(b"zaparoo_kiosk on\n" if on else b"zaparoo_kiosk off\n")


def send_command(command):
    # Main replaces the FIFO during a core change. Never wait for a reader.
    fd = os.open(COMMAND, os.O_WRONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    try:
        if not stat.S_ISFIFO(os.fstat(fd).st_mode):
            raise ValueError("Invalid MiSTer command FIFO")
        if os.write(fd, command) != len(command):
            raise OSError("Incomplete MiSTer command")
    finally:
        os.close(fd)


class Kiosk:
    """Only restore kiosk if Classic Mini turned it on in the first place."""

    def __init__(self):
        self.applied = None
        self.pending = None
        self.wanted = None
        self.retry_at = 0
        self.error = None

    def update(self, active):
        wanted = active and ENABLED.is_file()
        if wanted != self.wanted:
            self.wanted = wanted
            self.retry_at = 0
        if self.applied == wanted or time.monotonic() < self.retry_at:
            return
        try:
            if not wanted and not RESTORE.is_file():
                self.applied = False
                return
            if kiosk_enabled() == wanted and self.pending in (None, wanted):
                if not wanted:
                    RESTORE.unlink(missing_ok=True)
                self.applied = wanted
                self.pending = None
                self.error = None
                return
            if wanted and not RESTORE.is_file():
                # Main persists kiosk. Remember ownership across power loss
                # before changing anything, even when /tmp is wiped on boot.
                with RESTORE.open("xb") as marker:
                    marker.write(b"off\n")
                    marker.flush()
                    os.fsync(marker.fileno())
            request_kiosk(wanted)
            self.pending = wanted
            self.applied = None
            self.retry_at = time.monotonic() + 0.2
            print("Classic Mini requested kiosk", "on" if wanted else "off", flush=True)
        except (OSError, ValueError) as error:
            self.applied = None
            if str(error) != self.error:
                self.error = str(error)
                print("Classic Mini kiosk:", error, flush=True)
            self.retry_at = time.monotonic() + 1

    def close(self):
        # Give Main a chance to acknowledge an in-flight command on shutdown.
        if RESTORE.is_file():
            self.retry_at = 0
            for _ in range(12):
                self.update(False)
                if self.applied is False:
                    return
                time.sleep(0.05)

