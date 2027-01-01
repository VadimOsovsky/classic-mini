"""Classic Mini status, input and catalogue launches, bound to MiSTer loopback."""
import asyncio
from pathlib import Path
import re
import signal
import socket
import sys
import time
from urllib.parse import urlsplit

if __package__:
    from . import mini_assets, mini_settings, mini_usb, nes_pal, slots
    from .classic_mini import exit_game
    from .launcher import Launcher
else:
    import mini_assets, mini_settings, mini_usb, nes_pal, slots
    from classic_mini import exit_game
    from launcher import Launcher

STATE = Path("/tmp/famicom-usb-bridge/console")
WORKER = b"/media/fat/linux/classic-mini/classic_mini.py"
FEED = STATE.with_name("tablet.sock")
CLIENTS = set()


def current(state=STATE, proc=Path("/proc")):
    try:
        pid, model = state.read_text().split()
        if model == "off" or not pid.isdecimal():
            return "off"
        if WORKER not in (proc / pid / "cmdline").read_bytes().split(b"\0"):
            return "off"
        return model if model in ("nes", "famicom", "stopping", "connecting") else "unknown"
    except (OSError, ValueError):
        return "off"


LAUNCH = Launcher(STATE.with_name("launching"), lambda: current() not in ("nes", "famicom"), exit_game)
ASSETS = mini_assets.Assets(current)
SETTINGS = None
_releases = set()


def disconnect(model):
    global SETTINGS
    SETTINGS = None
    ASSETS.clear()
    LAUNCH.cancelled = True
    if model == "stopping":
        # Power will exit the core. Keep the frame still until it does.
        return
    pid = LAUNCH.pause_pid
    LAUNCH.discard()
    if pid:
        task = asyncio.create_task(LAUNCH.release_pause(pid))
        _releases.add(task)
        task.add_done_callback(_releases.discard)


def distribute(sock):
    data = sock.recv(128)
    pid, _, event = data.partition(b" ")
    if data == b"reset":
        # Local --reset control, private to the USB worker directory.
        LAUNCH.reset(current(), broadcast, lambda reason: broadcast(b"error " + reason.encode()))
        return
    if event == b"state":
        model = current()
        if model in ("stopping", "off"):
            disconnect(model)
    else:
        try:
            if not STATE.read_bytes().startswith(pid + b" "):
                return
            if event == b"reset":
                # The physical switch works even with no WebSocket clients.
                LAUNCH.reset(current(), broadcast, lambda reason: broadcast(b"error " + reason.encode()))
                return
            if not CLIENTS or LAUNCH.mode() != "menu":
                return
        except OSError:
            return
    broadcast(event)


def broadcast(event=b"state"):
    for queue in CLIENTS:
        enqueue(queue, event)


def enqueue(queue, event):
    if queue.full():
        # A dropped key-up would leave the browser repeating a direction.
        # Discard stale actions and resync this client on a clean connection.
        while not queue.empty():
            queue.get_nowait()
        queue.put_nowait(b"resync")
        return
    queue.put_nowait(event)


async def load_settings(model):
    global SETTINGS
    if SETTINGS is None or SETTINGS.model != model or not SETTINGS.connected():
        SETTINGS = mini_settings.Settings(model)
    await SETTINGS.load(slots.POINTS.parent, LAUNCH)


async def change_region(model, region):
    settings = SETTINGS
    if settings is None or settings.model != model:
        return 'settings'
    async with settings.lock:
        if current() != model or LAUNCH.task or LAUNCH.saving or LAUNCH.mode() != 'menu':
            return 'busy'
        try:
            # A pending swap must finish under its original region.
            slots.recover()
            nes_pal.check_region(region, slots.POINTS.parent, model)
            changed = region != nes_pal.region(slots.POINTS.parent, model)
        except (OSError, ValueError):
            return 'region'
        # Keep launches and edits on the old slot set until USB confirms the write.
        LAUNCH.saving = True
        try:
            await settings.save({'region': region})
            if SETTINGS is not settings or current() != model:
                return 'settings'
            if changed:
                LAUNCH.select_region(model, region)
                # Keep the FPGA paused behind the menu, as after a slot save.
                LAUNCH.point = None
            broadcast(b'region')
        except mini_settings.ERRORS as error:
            print('Classic Mini region save failed:', error, flush=True)
            return 'settings'
        finally:
            LAUNCH.saving = False


async def change_settings(model, payload, initial, queue):
    settings = SETTINGS
    try:
        if settings is None or settings.model != model or current() != model:
            raise RuntimeError('Mini not ready')
        await settings.update(payload, initial)
    except mini_settings.ERRORS as error:
        print('Classic Mini settings save failed:', error, flush=True)
        enqueue(queue, b'settings-failed')
    else:
        if SETTINGS is settings:
            for client in CLIENTS:
                enqueue(client, b'settings-ok' if client is queue else b'settings')


async def receive(ws, queue):
    def failed(reason):
        enqueue(queue, b"error " + reason.encode())
    async for command in ws:
        model = current()
        options = isinstance(command, str) and re.fullmatch(r'(settings|settings-init) (nes|famicom) (.+)', command)
        if options:
            # Let an in-flight USB write finish even if the tablet goes to sleep.
            await asyncio.shield(change_settings(options[2], options[3], options[1] == 'settings-init', queue))
            continue
        selection = isinstance(command, str) and re.fullmatch(r'region (nes|famicom) (us|eu|jp|dendy)', command)
        if selection:
            reason = 'busy' if model != selection[1] else await asyncio.shield(change_region(*selection.groups()))
            if reason:
                failed(reason)
            continue
        flip = isinstance(command, str) and re.fullmatch(
            r'flip famicom (CLV-P-H[A-Z]{3}J) ([1-9][0-9]*) ([AB])', command)
        if flip:
            if model == 'famicom' and await LAUNCH.flip(*flip.groups()):
                broadcast()
            else:
                failed('disk')
            continue
        reset = isinstance(command, str) and re.fullmatch(
            r'reset (famicom|nes) (CLV-P-[A-Z0-9]{5}|-)', command)
        if reset:
            # A stale tablet must not pause a different game after reconnect.
            if model != reset[1] or LAUNCH.mode() != 'playing ' + reset[2]:
                failed('suspend')
            else:
                LAUNCH.reset(model, broadcast, failed)
            continue
        edit = isinstance(command, str) and re.fullmatch(
            r'(lock|delete|move) (famicom|nes) (CLV-P-[A-Z0-9]{5}) ([0-3]) ([0-9a-f]{16})'
            r'(?: ([0-3]) (-|[0-9a-f]{16}))?', command)
        if edit:
            op, machine, code, index, expected, dest, other = edit.groups()
            if model != machine or (op == 'move') != (dest is not None):
                failed('edit')
                continue
            reason = await LAUNCH.edit(op, model, code, int(index), expected,
                                       int(dest) if dest else None, other, broadcast)
            if reason:
                failed(reason)
            else:
                enqueue(queue, f'edited {code} {op} {expected}'.encode('ascii'))
            continue
        match = isinstance(command, str) and re.fullmatch(
            r'(slots|save) (famicom|nes) (CLV-P-[A-Z0-9]{5})(?: ([0-3]) (-|[0-9a-f]{16}))?', command)
        if match and model == match[2]:
            op, _, code, index, expected = match.groups()
            if op == 'slots' and index is None:
                try:
                    enqueue(queue, slots.packet(model, code).encode('ascii'))
                except (OSError, ValueError):
                    failed('slots')
                continue
            if op != 'save' or index is None:
                failed('save')
                continue
            reason = await LAUNCH.save(model, code, int(index), expected, broadcast)
        else:
            reason = LAUNCH.request(command, model, broadcast, failed)
        if reason:
            failed(reason)


async def send_state(ws, queue=None):
    # Older menus treat any unrecognised event as a new console model.
    # Keep region messages opt-in for each connected tablet.
    with_region = ws.path == "/classic-mini/ws?region=1"
    if not with_region and ws.path != "/classic-mini/ws":
        await ws.close(code=1008)
        return
    last, due = None, 0
    if queue is None:
        queue = asyncio.Queue(maxsize=32)
    last_mode = None
    last_disk = None
    last_point = None
    CLIENTS.add(queue)
    event = b"state"
    try:
        while not ws.closed:
            if event == b"resync":
                await ws.close(code=1013)
                return
            model = current()
            now = time.monotonic()
            changed = model != last
            if changed and model in ('nes', 'famicom') and (ASSETS.lib / 'web/mini' / model / 'layout.json').exists():
                # Slot masks must use this console's PAL map before the first
                # WebSocket message, even if the tablet still has cached art.
                status, _, _ = await ASSETS.request(mini_assets.PREFIX + model + '/menu.json', {})
                if status != 200:
                    await ws.close(code=1013)
                    return
            if changed and model in ('nes', 'famicom'):
                try:
                    await load_settings(model)
                except mini_settings.ERRORS as error:
                    print('Classic Mini settings unavailable:', error, flush=True)
                if current() != model:
                    continue
            mode = LAUNCH.mode()
            if changed or now >= due:
                await ws.send(model)
                last, due = model, now + 2
            region_changed = model in ('nes', 'famicom') and (changed or event == b'region')
            if region_changed and with_region:
                await ws.send('region ' + nes_pal.region(slots.POINTS.parent, model))
            if with_region and model in ('nes', 'famicom') and (changed or event.startswith(b'settings')):
                payload = SETTINGS.payload() if SETTINGS and SETTINGS.model == model else 'error'
                status = {b'settings-ok': 'ok ', b'settings-failed': 'failed '}.get(event, '')
                await ws.send('settings ' + status + payload)
            if event.startswith((b"slots ", b"edited ")) and model in ("nes", "famicom"):
                await ws.send(event.decode("ascii"))
            point = LAUNCH.point if model in ("nes", "famicom") and mode == "menu" else None
            if point is not last_point or (changed and model in ("nes", "famicom")):
                await ws.send(point.packet() if point else "point -")
                last_point = point
            if changed or mode != last_mode:
                await ws.send(mode)
                last_mode = mode
            disk = LAUNCH.disk_status() if model == 'famicom' and mode.startswith('playing ') else None
            if disk != last_disk:
                if disk or mode.startswith('playing '):
                    await ws.send(disk or 'disk -')
                last_disk = disk
            if region_changed and slots.POINTS.is_dir():
                try:
                    await ws.send(await asyncio.to_thread(slots.masks, model))
                except OSError as error:
                    print("Classic Mini slot overview unavailable:", error)
            if event.startswith(b"error ") or (
                    event.startswith(b"key ") and mode == "menu" and model in ("nes", "famicom")):
                await ws.send(event.decode("ascii"))
            try:
                event = await asyncio.wait_for(queue.get(), 0.25)
            except asyncio.TimeoutError:
                event = b"state"
    finally:
        CLIENTS.discard(queue)


async def session(ws):
    from websockets.exceptions import ConnectionClosed
    origin = ws.request_headers.get("Origin")
    if origin and urlsplit(origin).netloc != ws.request_headers.get("Host"):
        await ws.close(code=1008)
        return
    queue = asyncio.Queue(maxsize=32)
    reader = asyncio.create_task(receive(ws, queue))
    try:
        await send_state(ws, queue)
    except ConnectionClosed:
        pass
    finally:
        reader.cancel()
        await asyncio.gather(reader, return_exceptions=True)


async def main():
    sys.path.insert(0, str(Path(__file__).with_name("websockets-13.1-py3-none-any.whl")))
    from websockets.legacy.server import serve

    try:
        slots.recover()
        LAUNCH.recover_region()
    except (OSError, ValueError) as error:
        print("Classic Mini slot or region recovery failed:", repr(error), flush=True)
    nes_pal.release_palette()
    async with serve(session, "127.0.0.1", 8196, max_size=256, max_queue=1,
                     process_request=ASSETS.request, open_timeout=65,
                     compression=None, ping_interval=10, ping_timeout=5):
        STATE.parent.mkdir(mode=0o700, exist_ok=True)
        mini_usb.clean_ram()
        LAUNCH.guard.unlink(missing_ok=True)
        if LAUNCH.marker.exists():
            saved = LAUNCH.marker.read_text().split()
            if saved:
                await LAUNCH.release_pause(saved[0])
            LAUNCH.marker.unlink(missing_ok=True)
        LAUNCH.clock.recover()
        FEED.unlink(missing_ok=True)
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
            sock.bind(str(FEED))
            sock.setblocking(False)
            loop = asyncio.get_running_loop()
            loop.add_reader(sock, distribute, sock)
            print("Classic Mini tablet and game launcher ready")
            shutdown = asyncio.Event()
            loop.add_signal_handler(signal.SIGTERM, shutdown.set)
            try:
                await shutdown.wait()
            finally:
                loop.remove_reader(sock)
                FEED.unlink(missing_ok=True)
                await LAUNCH.release_pause(LAUNCH.pause_pid)
                if _releases:
                    await asyncio.gather(*_releases)
                LAUNCH.discard()


if __name__ == "__main__":
    if sys.argv[1:] == ["--reset"]:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as control:
            control.sendto(b"reset", str(FEED))
    else:
        asyncio.run(main())

