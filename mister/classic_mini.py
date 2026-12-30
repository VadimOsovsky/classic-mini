#!/usr/bin/env python3
"""MiSTer USB input for NES Classic Mini and Famicom Mini (Hakchi)."""

import ctypes as c
import fcntl
import multiprocessing
import os
from pathlib import Path
import select
import signal
import socket
import struct
import subprocess
import sys
import threading
import time
from shlex import quote
from urllib.request import Request, urlopen

if __package__:
    from .usb_net import CLONE_NEWNET, enter_usb
else:
    from usb_net import CLONE_NEWNET, enter_usb


def stamp(message):
    print(f"[{time.monotonic():.3f}] {message}", flush=True)


def words(*items):
    return struct.pack("<" + "I" * len(items), *items)


def field(data, offset):
    return struct.unpack_from("<I", data, offset)[0]


def find_rndis():
    for path in Path("/sys/bus/usb/devices").iterdir():
        try:
            vid = (path / "idVendor").read_text().strip()
            pid = (path / "idProduct").read_text().strip()
            product = (path / "product").read_text().strip()
            if (vid, pid, product) != ("04e8", "6863", "classic"):
                continue
            data = (path / "descriptors").read_bytes()
            ctl = net = current = None
            endpoints = []
            while len(data) >= 2 and 2 <= data[0] <= len(data):
                entry, data = data[:data[0]], data[data[0]:]
                if entry[1] == 4 and len(entry) >= 9 and entry[3] == 0:
                    current = entry[2]
                    if tuple(entry[5:8]) in ((224, 1, 3), (2, 2, 255)):
                        ctl = current
                    elif entry[5] == 10:
                        net = current
                elif entry[1] == 5 and len(entry) >= 7 and net is not None and current == net:
                    if entry[3] & 3 == 2:
                        endpoints.append(entry[2])
            if ctl is not None and net is not None and len(endpoints) == 2:
                rx = next(ep for ep in endpoints if ep & 128)
                tx = next(ep for ep in endpoints if not ep & 128)
                return ctl, net, rx, tx
        except (OSError, StopIteration):
            continue
    return None


def tap_bridge(ctl, net, rx, tx, ready_pipe):
    lib = c.CDLL("libusb-1.0.so.0")
    ptr, int_t, u8, u16, uint = c.c_void_p, c.c_int, c.c_uint8, c.c_uint16, c.c_uint
    lib.libusb_init.argtypes = [c.POINTER(ptr)]
    lib.libusb_exit.argtypes = [ptr]
    lib.libusb_open_device_with_vid_pid.argtypes = [ptr, u16, u16]
    lib.libusb_open_device_with_vid_pid.restype = ptr
    lib.libusb_close.argtypes = [ptr]
    lib.libusb_claim_interface.argtypes = [ptr, int_t]
    lib.libusb_control_transfer.argtypes = [ptr, u8, u8, u16, u16, ptr, u16, uint]
    lib.libusb_bulk_transfer.argtypes = [ptr, u8, ptr, int_t, c.POINTER(int_t), uint]
    ctx = ptr()
    if lib.libusb_init(c.byref(ctx)):
        raise RuntimeError("libusb init failed")
    handle = None
    fd = None
    thread = None
    stop = threading.Event()

    def control(request_type, request, buffer, length):
        count = lib.libusb_control_transfer(handle, request_type, request, 0,
                                            ctl, buffer, length, 1000)
        if count < 0:
            raise RuntimeError(f"RNDIS control transfer failed ({count})")
        return count

    def command(kind, request_id, *payload):
        packet = words(kind, 12 + 4 * len(payload), request_id, *payload)
        control(0x21, 0, c.create_string_buffer(packet), len(packet))
        response = c.create_string_buffer(1024)
        for _ in range(20):
            size = control(0xa1, 1, response, len(response))
            data = response.raw[:size]
            if len(data) >= 16 and field(data, 0) == kind | 0x80000000:
                if field(data, 8) != request_id or field(data, 12) != 0:
                    raise RuntimeError(f"RNDIS command {kind} returned {data.hex()}")
                return data
            time.sleep(0.025)
        raise RuntimeError(f"No RNDIS response for command {kind}")

    def read_usb():
        buffer = c.create_string_buffer(16384)
        count = int_t()
        try:
            while not stop.is_set():
                result = lib.libusb_bulk_transfer(handle, rx, buffer, len(buffer), c.byref(count), 250)
                if result in (-1, -4):
                    # The pending read can fail just before sysfs removes the device.
                    stamp(f"USB read ended ({result})")
                    return
                if result not in (0, -7):
                    raise RuntimeError(f"RNDIS bulk read failed ({result})")
                data = buffer.raw[:count.value]
                while len(data) >= 44:
                    kind, size, start, length = struct.unpack_from("<IIII", data)
                    start += 8
                    if kind != 1 or size > len(data) or not 44 <= start <= size or start + length > size:
                        break
                    os.write(fd, data[start:start + length])
                    data = data[size:]
        finally:
            stop.set()

    try:
        handle = lib.libusb_open_device_with_vid_pid(ctx, 0x04e8, 0x6863)
        if not handle:
            raise RuntimeError("Could not open Classic Mini RNDIS USB device")
        for interface in (ctl, net):
            result = lib.libusb_claim_interface(handle, interface)
            if result:
                raise RuntimeError(f"Could not claim RNDIS interface {interface} ({result})")
        command(2, 1, 1, 0, 4096)
        response = command(4, 2, 0x01010102, 0, 0, 0)
        length, offset = field(response, 16), field(response, 20) + 8
        mac = response[offset:offset + length]
        if len(mac) != 6:
            raise RuntimeError("Classic Mini returned an invalid Ethernet address")
        command(5, 3, 0x0001010e, 4, 20, 0, 0x0f)
        fd = os.open("/dev/net/tun", os.O_RDWR)
        result = fcntl.ioctl(fd, 0x400454ca, struct.pack("16sH22x", b"famicom%d", 0x1002))
        dev = result.split(b"\0", 1)[0].decode()
        # iproute2 runs the batch in this child's private USB namespace.
        setup = (f"link set dev {dev} address {mac.hex(':')} up\n"
                 f"addr add 169.254.13.38/32 dev {dev}\n"
                 f"route add 169.254.13.37/32 dev {dev} src 169.254.13.38\n")
        subprocess.run(["ip", "-batch", "-"], input=setup.encode(), check=True)
        ready_pipe.send(True)
        ready_pipe.close()
        thread = threading.Thread(target=read_usb)
        thread.start()
        count = int_t()
        while not stop.is_set():
            ready, _, _ = select.select([fd], [], [], 0.25)
            if ready:
                frame = os.read(fd, 2048)
                packet = words(1, 44 + len(frame), 36, len(frame), 0, 0, 0, 0, 0, 0, 0) + frame
                if len(packet) % 64 == 0:
                    packet += b"\0"
                result = lib.libusb_bulk_transfer(handle, tx, c.create_string_buffer(packet),
                                                  len(packet), c.byref(count), 1000)
                if result in (-1, -4, -7) and (stop.is_set() or find_rndis() is None):
                    return
                if result or count.value != len(packet):
                    raise RuntimeError(f"RNDIS bulk write failed ({result})")
    finally:
        stop.set()
        if thread:
            thread.join()
        if fd is not None:
            os.close(fd)
        if handle:
            lib.libusb_close(handle)
        lib.libusb_exit(ctx)


# The console sends 32-bit Linux input_event records. uinput uses native longs.
SOURCE_EVENT = struct.Struct("<IIHHi")
HOST_EVENT = struct.Struct("@llHHi")
EV_SYN, EV_KEY, EV_ABS = 0, 1, 3
KEY_HOME, KEY_POWER = 102, 116
USER_KEYS = (29, 56, 100)  # MiSTer User: Ctrl + left Alt + right Alt
BUTTON_MAP = {304: 305, 305: 304, 314: 314, 315: 315}
LEFT, RIGHT, UP, DOWN = 704, 705, 706, 707
HAT_X, HAT_Y = 16, 17
CORE = Path("/tmp/CORENAME")


class UInput:
    """Keep the original names and USB IDs so existing MiSTer mappings work."""

    def __init__(self, name, product, keys, axes=()):
        self.fd = os.open("/dev/uinput", os.O_WRONLY)
        try:
            fcntl.ioctl(self.fd, 0x40045564, EV_KEY)
            for key in keys:
                fcntl.ioctl(self.fd, 0x40045565, key)
            limits = [0] * 256
            if axes:
                fcntl.ioctl(self.fd, 0x40045564, EV_ABS)
                for axis in axes:
                    fcntl.ioctl(self.fd, 0x40045567, axis)
                    limits[axis], limits[64 + axis] = 1, -1
            self.write(struct.pack("<80sHHHHI256i", name.encode(), 0x06,
                                   0x1D6B, product, 1, 0, *limits))
            fcntl.ioctl(self.fd, 0x5501)
        except BaseException:
            self.close()
            raise

    def write(self, data):
        if os.write(self.fd, data) != len(data):
            raise OSError("Incomplete uinput write")

    def emit(self, kind, code, value):
        self.write(HOST_EVENT.pack(0, 0, kind, code, value))

    def close(self):
        os.close(self.fd)


class MenuButtons:
    """A wired pad and a receiver can hold the same button for one player."""

    def __init__(self, player):
        self.player = player
        self.wired = set()
        self.wireless = set()

    def update(self, buttons, wireless=False):
        before = self.wired | self.wireless
        if wireless:
            self.wireless = buttons
        else:
            self.wired = buttons.copy()
        after = self.wired | self.wireless
        for code in sorted(before - after):
            notify_tablet(f"key {self.player} {code} 0")
        for code in sorted(after - before):
            notify_tablet(f"key {self.player} {code} 1")


def receiver_paths(root=Path("/sys/class/input")):
    # Switch mode has evdev but may have no joydev (js*) node on MiSTer.
    for event in sorted(root.glob("event*")):
        device = event / "device"
        try:
            vendor = (device / "id/vendor").read_text().strip()
            if vendor not in ("2dc8", "057e"):
                continue
            product = (device / "id/product").read_text().strip()
            if (vendor, product) == ("2dc8", "3106"):
                if (device / "device/../product").read_text().strip() != "8BitDo Receiver":
                    continue
            elif (vendor, product) != ("057e", "2009"):
                continue
            if (device / "id/bustype").read_text().strip() != "0003":
                continue
            # Only the gamepad has both hat axes. Exclude the IMU, keyboard
            # and mouse interfaces that share the same USB identifiers.
            axes = (device / "capabilities/abs").read_text().split()
            hats = (1 << HAT_X) | (1 << HAT_Y)
            if axes and int(axes[-1], 16) & hats == hats:
                yield Path("/dev/input") / event.name
        except (OSError, ValueError):
            continue


def receiver_buttons(fd):
    # MiSTer has EVIOCGRAB. Read snapshots without competing for its stream.
    bits = int.from_bytes(fcntl.ioctl(fd, 0x80604518, bytes(96)), "little")  # EVIOCGKEY
    # NSO Famicom A/B arrive as 305/304, the inverse of Clovercon.
    buttons = {code for code, key in BUTTON_MAP.items() if bits & (1 << key)}
    for axis, negative, positive in ((HAT_X, LEFT, RIGHT), (HAT_Y, UP, DOWN)):
        data = fcntl.ioctl(fd, 0x80184540 + axis, bytes(24))  # EVIOCGABS
        value = struct.unpack_from("i", data)[0]
        if value:
            buttons.add(negative if value < 0 else positive)
    return buttons


class Receivers:
    """Poll up to two local 8BitDo receivers only while the tablet owns input."""

    def __init__(self, menus):
        self.menus = menus
        self.devices = {}
        self.scan_at = 0

    def scan(self, now):
        if now < self.scan_at:
            return
        self.scan_at = now + 1
        for path in receiver_paths():
            if path in self.devices:
                continue
            used = {menu for _, menu, _ in self.devices.values()}
            menu = next((item for item in self.menus if item not in used), None)
            if menu is None:
                break
            try:
                stream = path.open("rb", buffering=0)
            except OSError:
                continue
            try:
                # Ignore buttons already held on entering MENU or pause.
                blocked = receiver_buttons(stream)
            except OSError:
                stream.close()
                continue
            self.devices[path] = stream, menu, blocked
            stamp(f"8BitDo Receiver {path} -> menu player {menu.player}")

    def disconnect(self, path):
        stream, menu, _ = self.devices.pop(path)
        stream.close()
        menu.update(set(), wireless=True)

    def changes(self):
        updates = []
        for path, (stream, menu, blocked) in list(self.devices.items()):
            try:
                buttons = receiver_buttons(stream)
            except OSError:
                self.disconnect(path)
                continue
            blocked.intersection_update(buttons)
            buttons -= blocked
            if buttons != menu.wireless:
                updates.append((menu, buttons))
        return updates

    def close(self):
        for path in list(self.devices):
            self.disconnect(path)
        self.scan_at = 0


class Pad(UInput):
    def __init__(self, player, menu=None):
        super().__init__(f"Famicom Mini Pad {player}", 0x0104 + player,
                         BUTTON_MAP.values(), (HAT_X, HAT_Y))
        self.held = set()
        self.player = player
        self.menu = menu or MenuButtons(player)
        self.target = None

    def event_path(self):
        sysname = bytearray(64)
        fcntl.ioctl(self.fd, 0x8040552C, sysname)  # UI_GET_SYSNAME(64)
        node = Path("/sys/class/input") / sysname.split(b"\0", 1)[0].decode()
        event = next(node.glob("event*"), None)
        return "/dev/input/" + event.name if event else None

    def route(self, target):
        if self.target == target:
            return
        # Release to the OLD destination. A held A/START must never become
        # a press in the game, or start a second game on return to MENU.
        if self.held:
            for code in sorted(self.held):
                self.forward(EV_KEY, code, 0)
            self.forward(EV_SYN, 0, 0)
        self.target = target

    def close(self):
        try:
            self.route(None)
        finally:
            super().close()

    def forward(self, kind, code, value):
        if self.target is None:
            return
        if kind == EV_SYN and code == 0 and self.target == "game":
            self.emit(EV_SYN, 0, 0)
        elif kind == EV_KEY and value in (0, 1):
            if code not in BUTTON_MAP and code not in (LEFT, RIGHT, UP, DOWN):
                return
            if (code in self.held) == bool(value):
                return
            if value:
                self.held.add(code)
            else:
                self.held.remove(code)
            if self.target == "menu":
                self.menu.update(self.held)
            elif code in BUTTON_MAP:
                self.emit(EV_KEY, BUTTON_MAP[code], value)
            else:
                self.emit(EV_ABS, HAT_X, (RIGHT in self.held) - (LEFT in self.held))
                self.emit(EV_ABS, HAT_Y, (DOWN in self.held) - (UP in self.held))


class Reset(UInput):
    """Return via the local launcher on NES. Preserve User on other cores."""

    def __init__(self):
        super().__init__("Famicom Mini HOME", 0x0107, USER_KEYS)
        self.suspending = False
        self.pressed_at = None
        self.release_at = None
        self.enabled = False

    def route(self, target):
        self.enabled = target == "game"
        if not self.enabled:
            self.suspending = False
        if not self.enabled and self.pressed_at is not None:
            self.send(False)

    def send(self, down):
        keys = USER_KEYS if down else reversed(USER_KEYS)
        events = b"".join(HOST_EVENT.pack(0, 0, EV_KEY, key, int(down)) for key in keys)
        self.write(events + HOST_EVENT.pack(0, 0, EV_SYN, 0, 0))
        self.pressed_at = time.monotonic() if down else None
        self.release_at = None

    def forward(self, kind, code, value):
        if not self.enabled or (kind, code) != (EV_KEY, KEY_HOME):
            return
        if self.suspending:
            if value == 0:
                self.suspending = False
            return
        if value == 1:
            try:
                if CORE.read_text().strip() == "NES":
                    # The target can change between polling and reading HOME.
                    if launch_pending() or valid_paused():
                        return
                    self.suspending = True
                    notify_tablet("reset")
                    return
            except OSError:
                pass
            if self.release_at is not None:
                self.send(False)
            if self.pressed_at is None:
                self.send(True)
        elif value == 0 and self.pressed_at is not None:
            self.release_at = self.pressed_at + 0.04

    def tick(self, now):
        if self.release_at is not None and now >= self.release_at:
            self.send(False)

    def close(self):
        try:
            self.route(None)
        finally:
            super().close()


def exit_game():
    request = Request("http://127.0.0.1:8182/api/launch/menu", method="POST")
    with urlopen(request, timeout=4) as response:
        print("Classic Mini -> Exit game", response.status)


class Power:
    def __init__(self, notify=lambda: None):
        self.ready_usb = None
        self.triggered_at = None
        self.notify = notify

    @property
    def triggered(self):
        return self.triggered_at is not None

    def forward(self, kind, code, value):
        if (kind, code) != (EV_KEY, KEY_POWER) or value not in (0, 1):
            return
        self.shutdown(f"Power switch event {value}")

    def shutdown(self, reason):
        # A normal Power event is also followed by USB removal.
        if self.triggered:
            return
        self.triggered_at = time.monotonic()
        stamp(reason)
        self.notify()
        try:
            # A paused NES is still running and needs the same exit as a
            # playing one. While loading, the launcher handles the stopping
            # state once the requested ROM is positively identified.
            if not launch_pending() and CORE.read_text().strip() in ("NES", "NES_PAL", "NES_Dendy"):
                exit_game()
        except OSError as error:
            print("Power:", error)

    def close(self):
        pass

    def check_detach(self):
        if not self.ready_usb or self.triggered:
            return
        # A failed bulk read can precede sysfs removal. A service restart
        # with the same USB device still present must leave the game alone.
        for attempt in range(7):
            if attempt:
                time.sleep(0.05)
            if attached() != self.ready_usb:
                self.shutdown("Classic Mini USB detached")
                return

    def wait_for_detach(self, usb):
        # Hakchi closes SSH well before the physical USB disconnect. Don't
        # signal OFF or reconnect input to a console which is still stopping.
        while usb and attached() == usb:
            if time.monotonic() - self.triggered_at >= 8:
                stamp("Power timeout, USB still attached. Rechecking input")
                return False
            time.sleep(0.1)
        return True


# Only the RNDIS transport and its SSH clients enter the USB network.
# The event loop retains MiSTer's localhost for Power and the future PWA.
SSH = ["ssh", "-F", "/dev/null", "-T", "-o", "BatchMode=yes",
       "-o", "ConnectTimeout=2", "-o", "ServerAliveInterval=2",
       "-o", "ServerAliveCountMax=2", "-o", "StrictHostKeyChecking=no",
       "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR",
       "root@169.254.13.37"]
READ_DEVICE = r"""sprites=/usr/share/clover-ui/resources/sprites
read -r board </etc/clover/boardtype
case "$board" in
    dp-hvc) model=famicom ;;
    dp-nes) model=nes ;;
    *) model=unknown
       if [ -f "$sprites/hvc.json" ] && [ ! -f "$sprites/nes.json" ]; then model=famicom
       elif [ -f "$sprites/nes.json" ] && [ ! -f "$sprites/hvc.json" ]; then model=nes
       fi ;;
esac
mask=0
input=
for node in /sys/class/input/event*; do
    read -r name <"$node/device/name" || continue
    case "$name" in
        "Nintendo Clovercon - controller1") mask=$((mask | 1)) ;;
        "Nintendo Clovercon - controller2") mask=$((mask | 2)) ;;
    esac
    if [ "$name" = "$1" ]; then input="/dev/input/${node##*/}"; fi
done
[ -n "$input" ] || exit 1
exec 3<"$input"
printf 'ready %s %s\n' "$model" "$mask"
exec cat <&3
"""
STATE = Path("/tmp/famicom-usb-bridge/console")
LAUNCHING = STATE.with_name("launching")
PAUSED = STATE.with_name("paused")
CAPABILITIES = Path("/tmp/zaparoo_main")
PROC = Path("/proc")
TABLET = b"/media/fat/linux/classic-mini/tablet.py"
PID_FILE = STATE.with_name("pid")
FEED = str(STATE.with_name("tablet.sock"))
_sender = None


def notify_tablet(message):
    """Best effort. A slow or absent tablet must never block uinput."""
    global _sender
    try:
        if _sender is None:
            _sender = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
            _sender.setblocking(False)
        _sender.sendto(f"{os.getpid()} {message}".encode(), FEED)
    except OSError:
        pass


def publish(model):
    # One atomic snapshot per transition. The server verifies the process ID.
    pending = STATE.with_suffix(f".{os.getpid()}.new")
    pending.write_text(f"{os.getpid()} {model}\n")
    pending.replace(STATE)
    notify_tablet("state")
    stamp("Classic Mini state: " + model)


def stop_process(process):
    if process.poll() is None:
        process.terminate()
    process.stdout.close()
    try:
        process.wait(timeout=1)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


class Channel:
    """One named evdev stream. A reconnect drops only this channel's state."""

    def __init__(self, name, factory):
        self.name = name
        self.factory = factory
        self.reader = self.device = None
        self.model = None
        self.mask = 0
        self.buffer = b""
        self.retry_at = 0
        self.open_until = 0

    def connect(self, bridge_pid):
        command = "sh -c " + quote(READ_DEVICE) + " mini " + quote(self.name)
        self.reader = subprocess.Popen(SSH + [command], stdout=subprocess.PIPE,
                                       preexec_fn=lambda: enter_usb(bridge_pid))
        self.open_until = time.monotonic() + 5

    def check_open(self, now):
        if self.reader is not None and self.device is None and now >= self.open_until:
            stamp(f"No input header from {self.name}, reconnecting")
            self.close()

    def feed(self, chunk, debug=False):
        data = self.buffer + chunk
        if self.device is None:
            header, sep, body = data.partition(b"\n")
            if not sep and len(header) < 32:
                self.buffer = data
                return
            fields = header.split()
            if (len(fields) != 3 or fields[0] != b"ready"
                    or fields[1] not in (b"nes", b"famicom", b"unknown")
                    or fields[2] not in (b"0", b"1", b"2", b"3")):
                raise RuntimeError(f"Unexpected USB stream for {self.name}")
            self.model = fields[1].decode("ascii")
            self.mask = int(fields[2])
            data = body
            self.device = self.factory()
            label = "pad" if isinstance(self.device, Pad) else "button"
            stamp(f"Classic Mini {label} ready: {self.name}")
        end = len(data) - len(data) % SOURCE_EVENT.size
        self.buffer = data[end:]
        for _, _, kind, code, value in SOURCE_EVENT.iter_unpack(data[:end]):
            if debug and kind == EV_KEY:
                print(f"{self.name}: {code} = {value}")
            self.device.forward(kind, code, value)

    def close(self):
        if self.device is not None:
            self.device.close()
            self.device = None
        if self.reader is not None:
            stop_process(self.reader)
            self.reader = None
        self.buffer = b""
        self.model = None
        self.mask = 0


def mister_processes():
    for pid in os.listdir("/proc"):
        if pid.isdecimal():
            try:
                with open("/proc/" + pid + "/comm", "rb") as comm:
                    if comm.readline().strip() in (b"MiSTer", b"MiSTer_Zaparoo"):
                        yield pid
            except OSError:
                continue


def opened_by_mister(pads):
    """Wait for MiSTer's input rescan, including when a core is starting."""
    events = {pad.event_path() for pad in pads}
    if not events or None in events or len(events) != len(pads):
        return False
    for pid in mister_processes():
        try:
            remaining = events.copy()
            directory = f"/proc/{pid}/fd/"
            for fd in os.listdir(directory):
                try:
                    remaining.discard(os.readlink(directory + fd))
                except OSError:
                    continue
                if not remaining:
                    return True
        except OSError:
            continue
    return False


def pads_ready(model, expected, pads):
    if model == "famicom":
        expected = 3  # Both fixed controllers, even if the driver is still probing.
    present = sum(1 << (pad.player - 1) for pad in pads)
    return bool(present and (present & expected) == expected and opened_by_mister(pads))


def launch_pending():
    try:
        return LAUNCHING.exists() and float(LAUNCHING.read_text()) > time.monotonic()
    except (OSError, ValueError):
        return False


def valid_paused():
    """A pause belongs to one NES instance and one live tablet server."""
    try:
        main, tablet = PAUSED.read_text().split()
        if not main.isdecimal() or not tablet.isdecimal():
            return False
        args = (PROC / tablet / "cmdline").read_bytes().split(b"\0")
        # The watcher runs python3 -B -u tablet.py. An unrelated process
        # using that file as an argument must not acquire the pads on PID reuse.
        if not args[0].rsplit(b"/", 1)[-1].startswith(b"python3"):
            return False
        if next((arg for arg in args[1:] if not arg.startswith(b"-")), None) != TABLET:
            return False
        if (PROC / main / "comm").read_text().strip() != "MiSTer_Zaparoo":
            return False
        # Main restarts on core changes. CORENAME may still say NES while
        # a different PID has already taken over the command FIFO.
        version, pid, *commands = CAPABILITIES.read_text().split()
        return (version == "1" and pid == main and "input" in commands
                and CORE.read_text().strip() == "NES")
    except (OSError, ValueError):
        return False


def input_target(model):
    if model not in ("nes", "famicom"):
        return None
    try:
        # Main already says NES before the requested game has been mounted.
        # A dead launcher cannot mute the controllers indefinitely.
        if launch_pending():
            return None
        core = CORE.read_text().strip()
    except (OSError, ValueError):
        return None
    if core == "MENU" or (core == "NES" and valid_paused()):
        return "menu"
    return "game" if core else None


def forward_inputs(bridge, debug, power):
    def stopping():
        route(None)
        publish("stopping")

    reset = Channel("sunxi-keyboard", Reset)
    power.notify = stopping
    usb = attached()
    switch = Channel("gpio-keys", lambda: power)
    active = model = None
    expected = 0
    started = time.monotonic()
    recheck = True

    menus = [MenuButtons(1), MenuButtons(2)]
    receivers = Receivers(menus)
    controls = [Channel(f"Nintendo Clovercon - controller{menu.player}",
                        lambda m=menu: Pad(m.player, m)) for menu in menus] + [reset]
    channels = controls + [switch]

    def route(target, updates=()):
        if target == "menu":
            receivers.scan(time.monotonic())
            for menu, buttons in updates:
                menu.update(buttons, wireless=True)
        else:
            receivers.close()
        for channel in controls:
            if channel.device is not None:
                channel.device.route(target)

    check_at = 0
    try:
        while bridge.is_alive():
            now = time.monotonic()
            streams = {}
            for channel in channels:
                channel.check_open(now)
                if channel.reader is None and now >= channel.retry_at:
                    channel.connect(bridge.pid)
                if channel.reader is not None:
                    streams[channel.reader.stdout] = channel
            timeout = 0.025 if recheck else 0.25
            if receivers.devices:
                timeout = 0.012
            if reset.device is not None:
                reset.device.tick(time.monotonic())
                if reset.device.release_at is not None:
                    timeout = max(0, reset.device.release_at - time.monotonic())
            readable = select.select(list(streams), [], [], timeout)[0]
            updates = receivers.changes()
            # Reading pause ownership from /proc on every 12 ms sample is
            # expensive. Revalidate on any input or the usual idle cadence.
            if (receivers.devices and not (readable or updates or recheck)
                    and time.monotonic() < check_at):
                continue
            check_at = time.monotonic() + 0.25
            # Check even on timeout so a held direction is released when
            # the core changes without any further physical button events.
            route(input_target(active), updates)
            for stream in readable:
                channel = streams[stream]
                chunk = os.read(stream.fileno(), 4096)
                if chunk:
                    opening = channel.device is None
                    channel.feed(chunk, debug)
                    if power.triggered:
                        return not power.wait_for_detach(usb)
                    if opening and channel.device is not None:
                        model = channel.model
                        expected |= channel.mask
                        recheck = True
                else:
                    # An NES may have just one controller. Retry missing devices
                    # independently so a second pad can appear during gameplay.
                    if channel.device is not None:
                        if isinstance(channel.device, Pad):
                            expected &= ~(1 << (channel.device.player - 1))
                        recheck = True
                    # inetd can start a little later than the USB interface.
                    delay = 0.08 if now - started < 1.5 else (0.5 if channel.device else 3)
                    channel.close()
                    channel.retry_at = time.monotonic() + delay
            if recheck:
                pads = [ch.device for ch in channels[:2] if ch.device is not None]
                # Creating HOME makes MiSTer close and rescan its input devices.
                # Check the final set, even when both pads connected first.
                ready = (reset.device is not None and switch.device is not None
                         and pads_ready(model, expected, pads))
                state = model if ready else "connecting"
                route(input_target(state))
                if state != active and (ready or active is not None):
                    if state in ("nes", "famicom"):
                        power.ready_usb = usb
                    publish(state)
                    active = state
                recheck = not ready
    finally:
        route(None)
        for channel in channels:
            channel.close()


def bind_to_parent(parent):
    # Linux PR_SET_PDEATHSIG. Never leave libusb claimed by an orphaned worker.
    libc = c.CDLL(None, use_errno=True)
    if libc.prctl(1, signal.SIGTERM, 0, 0, 0):
        raise OSError(c.get_errno(), "Cannot watch parent process")
    if os.getppid() != parent:
        sys.exit("USB supervisor already exited")


def usb_network(ready, parent):
    signal.signal(signal.SIGTERM, signal.SIG_DFL)
    bind_to_parent(parent)
    libc = c.CDLL(None, use_errno=True)
    if libc.unshare(CLONE_NEWNET):
        raise OSError(c.get_errno(), "Cannot isolate USB network")
    interface = find_rndis()
    if interface is None:
        sys.exit("No Classic Mini Hakchi USB device")
    tap_bridge(*interface, ready)


def run_session(debug=False):
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    # Fork before creating any threads. Only the child owns libusb and the TAP.
    ctx = multiprocessing.get_context("fork")
    rx, tx = ctx.Pipe(duplex=False)
    bridge = ctx.Process(target=usb_network, args=(tx, os.getpid()))
    power = Power()
    try:
        publish("connecting")
        bridge.start()
        tx.close()
        STATE.with_name("network.pid").write_text(str(bridge.pid))
        if not rx.poll(5) or not rx.recv():
            sys.exit("USB network did not start")
        stamp("USB network ready")
        while forward_inputs(bridge, debug, power):
            # A Power event without a USB detach must not latch the session off.
            publish("connecting")
            power = Power()
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        tx.close()
        rx.close()
        try:
            if bridge.pid is not None:
                stop_child(bridge)
            # The watcher can interrupt select before libusb reports removal.
            power.check_detach()
        finally:
            publish("off")


def stop_child(child):
    if child.is_alive():
        child.terminate()
    child.join(2)
    if child.is_alive():
        stamp(f"Stopping unresponsive process {child.pid}")
        child.kill()
        child.join()


def attached():
    for path in Path("/sys/bus/usb/devices").iterdir():
        if ":" in path.name or path.name.startswith("usb"):
            continue
        try:
            if ((path / "idVendor").read_text().strip() == "04e8"
                    and (path / "idProduct").read_text().strip() == "6863"
                    and (path / "product").read_text().strip() == "classic"):
                return path.name, (path / "devnum").read_text().strip()
        except OSError:
            continue
    return None


def automatic_session(parent):
    bind_to_parent(parent)
    log = STATE.with_name("log")
    if log.exists():
        log.replace(STATE.with_name("previous.log"))
    with log.open("w") as out:
        os.dup2(out.fileno(), 1)
        os.dup2(out.fileno(), 2)
    try:
        run_session()
    except KeyboardInterrupt:
        pass


def running_pid():
    try:
        pid = int(PID_FILE.read_text())
        args = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
        if os.fsencode(__file__) in args:
            return pid
    except (OSError, ValueError):
        pass
    return None


def session_active(previous=None):
    try:
        pid, model = STATE.read_text().split()
        known = model in ("nes", "famicom", "stopping")
        resuming = model == "connecting" and previous == pid
        if (known or resuming) and running_pid() == int(pid):
            return pid
    except (OSError, ValueError):
        pass
    return None


def watch():
    if __package__:
        from .kiosk import Kiosk
    else:
        from kiosk import Kiosk
    kiosk = Kiosk()
    session = None
    # Listen before the initial scan so devices already attached at boot work too.
    # Only sysfs determines identity. A notification merely wakes up the scan.
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    STATE.parent.mkdir(mode=0o700, exist_ok=True)
    events = socket.socket(socket.AF_NETLINK, socket.SOCK_DGRAM, 15)
    events.bind((0, 1))
    current = child = None
    retry = 0
    stamp("Classic Mini watcher ready")
    try:
        while True:
            found = attached()
            if child and not child.is_alive():
                child.join()
                child = None
            if found != current:
                stamp(f"USB {current} -> {found}")
                current = found
                retry = 0
                if child:
                    stop_child(child)
                    child = None
            if found and not child:
                with STATE.with_name("lock").open("a") as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX)
                    # A manual stop removes pid. Only retry stale pid files.
                    if running_pid():
                        retry = None
                    elif retry is None and PID_FILE.exists():
                        retry = time.monotonic() + 1
                    if retry is not None and time.monotonic() >= retry:
                        child = multiprocessing.get_context("fork").Process(
                            target=automatic_session, args=(os.getpid(),))
                        child.start()
                        PID_FILE.write_text(f"{child.pid}\n")
                        retry = None
                    fcntl.flock(lock, fcntl.LOCK_UN)
            session = session_active(session) if found else None
            kiosk.update(session is not None)
            wake = [events] + ([child.sentinel] if child else [])
            if events in select.select(wake, [], [], 1)[0]:
                while True:
                    try:
                        events.recv(8192, socket.MSG_DONTWAIT)
                    except BlockingIOError:
                        break
    finally:
        events.close()
        kiosk.close()
        if child:
            stop_child(child)


def main():
    if "--watch" in sys.argv:
        watch()
    else:
        run_session("--debug" in sys.argv)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
