"""Launch Classic Mini games through Zaparoo, reading games over USB."""
import asyncio
from contextlib import asynccontextmanager
import ctypes
import errno
import json
import os
from pathlib import Path
import re
import sys
import time
from xml.sax.saxutils import escape

if __package__:
    from . import mini_usb, nes_pal, pause, slots, suspend
else:
    import mini_usb, nes_pal, pause, slots, suspend

CORE = Path('/tmp/CORENAME')
GAMES = Path('/media/fat/games/NES')
LIB = Path('/media/fat/linux/classic-mini')
WORLD = mini_usb.WORLD
LAUNCH_TIMEOUT = 12
NS_PER_SECOND = 1_000_000_000
BOOT_SETTLE = .2
RESTORE_SETTLE = .12


def resolve(model, code, games=GAMES, lib=LIB):
    pal = model == 'nes' and nes_pal.enabled(code, lib)
    name, _, _ = mini_usb.entry(model, code, pal, lib)
    if name.endswith('.fds'):
        if (games / 'boot0.rom').stat().st_size != 8192:
            raise ValueError('Missing FDS BIOS')
        return mini_usb.FDS_VIEW / name
    return mini_usb.RAM / model / name


@asynccontextmanager
async def cartridge(path, code):
    model = path.parent.name
    pal = model == 'nes' and nes_pal.enabled(code)
    data = await asyncio.to_thread(mini_usb.read_game, model, code, pal, use_database=True)
    if resolve(model, code) != path:
        raise RuntimeError('Mini game changed before launch')
    with mini_usb.staged(path, data):
        yield


async def rpc_call(method, params=None):
    from websockets.legacy.client import connect
    request = dict(jsonrpc='2.0', id=1, method=method)
    if params is not None:
        request['params'] = params
    async with connect('ws://127.0.0.1:7497/api', open_timeout=2, close_timeout=1) as rpc:
        await rpc.send(json.dumps(request))
        async for message in rpc:
            reply = json.loads(message)
            if reply.get('id') == 1:
                if 'error' in reply:
                    raise RuntimeError(reply['error'])
                return reply.get('result')
        raise RuntimeError('No Zaparoo acknowledgement')


def watch_rom(path):
    """Watch for a reader closing this ROM, even if media.active is early."""
    if sys.platform != 'linux':
        return None
    libc = ctypes.CDLL(None)
    if not hasattr(libc, 'inotify_init1'):
        return None
    fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
    if fd < 0:
        return None
    if libc.inotify_add_watch(fd, os.fsencode(path), 0x10) < 0:  # IN_CLOSE_NOWRITE
        os.close(fd)
        return None
    return fd


async def wait_closed(fd):
    loop = asyncio.get_running_loop()
    finished = asyncio.Event()
    loop.add_reader(fd, finished.set)
    try:
        await finished.wait()
    finally:
        loop.remove_reader(fd)


async def zaparoo(path, display='rgb'):
    fd = watch_rom(path)
    try:
        await launch_mgl(path, display)
        if fd is not None:
            await wait_closed(fd)
    finally:
        if fd is not None:
            os.close(fd)


async def resume(path, point, display='rgb'):
    with point.stage(path) as (number, staged):
        fd = watch_rom(staged)
        if fd is None:
            raise RuntimeError('Cannot confirm save state load')
        try:
            await zaparoo(path, display)
            # Main reads all four slots once during ROM initialization.
            await wait_closed(fd)
        finally:
            os.close(fd)
        # Allow core reset to deassert before sending the restore key.
        await asyncio.sleep(BOOT_SETTLE)
        if not await active_rom(path):
            raise RuntimeError('Lost game before restore')
        await suspend.restore(number)
        print('Classic Mini restored slot', number, path.name, flush=True)


async def load_game(path, point, display):
    # Main replaces both its PID and command FIFO. Watch in parallel with
    # Zaparoo: waiting for media.active first can expose the title screen.
    previous = pause.session_pid()
    load = asyncio.create_task(resume(path, point, display) if point else zaparoo(path, display))
    hidden = None
    try:
        while not load.done():
            done, _ = await asyncio.wait({load}, timeout=.01)
            if done:
                break
            pid = pause.session_pid()
            if not pid or pid == previous:
                continue
            try:
                await pause.set_black(True)
                hidden = pid
            except (OSError, ValueError) as error:
                # The capabilities file is published before input_poll opens
                # the FIFO. Missing pipe / no reader is normal at this point.
                if isinstance(error, OSError) and error.errno in (errno.ENOENT, errno.ENXIO):
                    continue
                print('Classic Mini launch blackout unavailable:', error, flush=True)
            break
        await load
        if hidden:
            # F1-F4 acknowledge dispatch only. Keep the picture hidden for
            # the restore and several complete frames, including at 50 Hz.
            await asyncio.sleep(RESTORE_SETTLE if point else BOOT_SETTLE)
            if pause.session_pid() != hidden:
                raise RuntimeError('Classic Mini session changed during launch')
    finally:
        if not load.done():
            load.cancel()
            await asyncio.gather(load, return_exceptions=True)
        if hidden and pause.session_pid() == hidden:
            await pause.set_black(False)


async def active_rom(path):
    active = await rpc_call('media.active')
    return bool(active and active.get('mediaPath') == str(path) and read(CORE) == 'NES')


async def identify(model):
    # Survive a service restart mid-game. Never send hotkeys for an arbitrary
    # ROM or trust a client-supplied code as evidence of the current game.
    active = await rpc_call('media.active')
    path = Path((active or {}).get('mediaPath') or '')
    world = 'CLV-P-NAAAE' if model == 'nes' else 'CLV-P-HAAAJ'
    code = world if path.name == WORLD else path.name.partition(' - ')[0]
    if resolve(model, code) != path or read(CORE) != 'NES':
        raise ValueError('Not a Classic Mini game')
    return code, path


def publish(path, text):
    temp = path.with_suffix('.new')
    temp.write_text(text)
    temp.replace(path)


def _system(path, lib):
    # Both consoles can launch the same World ROM, without a code in its name.
    code = path.name.partition(' - ')[0]
    if path.parent.name == 'famicom' or code.startswith('CLV-P-H'):
        return 'Dendy' if nes_pal.region(lib, 'famicom') == 'dendy' else 'NTSC'
    return 'PAL' if nes_pal.enabled(code, lib) else 'NTSC'


def mgl_for(path, display, lib=LIB):
    return _mgl(path, display, _system(path, lib), lib)


def _mgl(path, display, system, lib=LIB):
    pal = system == 'PAL'
    if system == 'Dendy':
        display = 'av'
    position = '+8' if display == 'rgb' else '+6'
    if display == 'av':
        if pal or system == 'Dendy':
            position = '+7'
        elif nes_pal.region(lib) == 'eu':
            # Keep the European catalogue's NTSC games at their previous position.
            position = '+10'
    options = [('System Type', system), ('Savestates to SDCard', 'On')]
    # The Junior forces AV in hardware. Main would write even a hidden
    # filter option, overwriting the saved Japanese RF/NTSC selection.
    if system != 'Dendy':
        composite = {'rf': 'RF', 'av': 'Budget TV', 'rgb': 'Off'}[display]
        options.append(('PAL Video Filter' if pal else 'Composite Filter',
                        'Off' if pal and display == 'rf' else composite))
    options += [
        ('Analog H-Position', position),
        ('Palette', 'Custom' if pal and display == 'rgb' else 'NES Classic'),
        ('Scandoubler Fx', 'None'),
        ('Overscan', 'Vertical Overscan' if display == 'rgb' else 'Normal'),
        ('Vertical Crop', 'Disabled'),
        ('Scale', 'Normal'),
    ]
    if path.suffix == '.fds':
        # The tablet supplies the core's dedicated FDS button.
        options.append(('Disk Swap', 'FDS button'))
    return (f'<mistergamedescription><rbf>{pause.RBF}</rbf>'
            + ''.join(f'<option name="{name}" value="{value}"/>' for name, value in options)
            + f'<file delay="0" type="f" index="0" path="{escape(str(path))}"/>'
            + '</mistergamedescription>')


async def launch_mgl(path, display='rgb'):
    system = _system(path, LIB)
    mgl = _mgl(path, display, system)
    previous = pause.session_pid()
    text = '**mister.mgl:"' + mgl.replace('"', '^"') + '"'
    if system == 'PAL' and display == 'rgb':
        # FC3 in an MGL would persist the selection in the user's NES.f3.
        # Main reads the selector before processing the ROM entry.
        with nes_pal.palette_override() as palette:
            fd = watch_rom(palette)
            if fd is None:
                raise RuntimeError('Cannot monitor PAL palette load')
            try:
                await rpc_call('launch', {'text': text})
                await wait_closed(fd)
            finally:
                os.close(fd)
    else:
        await rpc_call('launch', {'text': text})
    while True:
        if read(CORE) == 'NES':
            pid = pause.session_pid()
            if pid and pid != previous and await active_rom(path):
                return
        await asyncio.sleep(.15)


def read(path):
    try:
        return path.read_text().strip()
    except OSError:
        return ''


class PlayClock:
    """Keep a monotonic origin while running, an elapsed duration while paused."""
    def __init__(self, path):
        self.path = path
        self.session = None
        self.origin = None
        self.elapsed = 0

    def _checkpoint(self):
        # /tmp survives tablet.py restarts, but never a reboot of the clock.
        pid, code = self.session
        if not pid:
            return
        stamp = f'paused {self.elapsed}' if self.origin is None else f'playing {self.origin}'
        try:
            publish(self.path, f'{pid} {code} {stamp}\n')
        except OSError as error:
            # A failed checkpoint must not interrupt gameplay or a save.
            print('Classic Mini play time unavailable on restart:', error, flush=True)

    def recover(self):
        # Called after tablet.py has released any abandoned hardware pause.
        try:
            pid, code, mode, stamp = self.path.read_text().split()
            value = int(stamp)
        except (OSError, ValueError):
            return
        if not re.fullmatch(r'CLV-P-[A-Z0-9]{5}', code) or pid != pause.session_pid():
            return
        if mode not in ('playing', 'paused'):
            return
        now = time.monotonic_ns()
        elapsed = now - value if mode == 'playing' else value
        if 0 <= elapsed < 2**32 * NS_PER_SECOND:
            self.session = pid, code
            self.origin = now - elapsed
            if mode == 'paused':
                self._checkpoint()

    def start(self, pid, code, seconds=0):
        self.session = pid, code
        self.origin = time.monotonic_ns() - seconds * NS_PER_SECOND
        self._checkpoint()

    def freeze(self, pid, code):
        self.elapsed = (time.monotonic_ns() - self.origin
                        if self.session == (pid, code) and self.origin is not None else 0)
        self.session = pid, code
        self.origin = None
        self._checkpoint()
        return min(0xffffffff, self.elapsed // NS_PER_SECOND)

    def unfreeze(self, pid):
        if self.session and self.session[0] == pid and self.origin is None:
            self.origin = time.monotonic_ns() - self.elapsed
            self._checkpoint()


class Launcher:
    def __init__(self, guard, stopping, exit_game):
        self.guard = guard
        self.marker = guard.with_name('paused')
        self.stopping = stopping
        self.exit_game = exit_game
        self.cancelled = False
        self.pending = self.code = self.task = None
        self.clock = PlayClock(guard.with_name('playtime'))
        self.display = 'rgb'
        self.saving = False
        self.disk_pid = self.disk_side = None
        self.flip_after = 0
        self.flipping = False
        self.point = self.paused = self.pause_pid = self.registered = None

    def block_input(self):
        # The worker is a separate process. A deadline recovers from crashes.
        publish(self.guard, str(time.monotonic() + LAUNCH_TIMEOUT + 1))

    def stopped(self):
        return self.cancelled or self.stopping()

    def discard(self):
        self.marker.unlink(missing_ok=True)
        self.point = self.paused = self.pause_pid = self.registered = None

    def finish(self, changed):
        self.pending = self.task = None
        self.guard.unlink(missing_ok=True)
        changed()

    def held(self):
        return bool(self.paused and self.pause_pid == pause.session_pid())

    def select_region(self, model, region):
        lib = slots.POINTS.parent
        if model == 'famicom' and self.held():
            # A saved game stays on the FPGA while the menu browses another
            # region. Keep its original region across repeated menu changes.
            stamp = self.guard.with_name('famicom-session')
            if not read(stamp).startswith(self.pause_pid + ' '):
                publish(stamp, f'{self.pause_pid} {nes_pal.region(lib, model)}\n')
        nes_pal.select(region, lib, model)
        self.registered = None

    def recover_region(self):
        # A service restart releases the old game. Its ROM path is identical
        # in both regions, so match the live Mini core PID before a new save.
        saved = read(self.guard.with_name('famicom-session')).split()
        if len(saved) != 2 or saved[1] not in ('jp', 'dendy') or saved[0] != pause.session_pid():
            return
        lib = slots.POINTS.parent
        if nes_pal.region(lib, 'famicom') != saved[1]:
            nes_pal.select(saved[1], lib, 'famicom')

    async def release_pause(self, pid):
        """Best-effort cleanup on disconnect, restart or interrupted Reset."""
        for button, release in (('MiniBlack', pause.set_black), ('MiniPause', pause.set_paused)):
            if not pid or pause.session_pid() != pid:
                return
            try:
                await release(False)
            except (OSError, ValueError) as error:
                print('Classic Mini could not release', button, error, flush=True)
            else:
                if button == 'MiniPause':
                    self.clock.unfreeze(pid)

    def mode(self):
        if self.pending:
            return 'launching ' + self.pending
        if self.paused:
            if self.held():
                return 'menu'
            # A different game was started from outside Classic Mini.
            self.discard()
            self.code = None
        if read(CORE) == 'MENU':
            self.code = None
            self.disk_pid = self.disk_side = None
            return 'menu'
        return 'playing ' + (self.code or '-')

    def disk_status(self):
        if self.disk_pid and self.disk_pid == pause.session_pid():
            return f'disk {self.code} {self.disk_pid} {self.disk_side}'
        return None

    async def flip(self, code, pid, side):
        def ready():
            return (not self.stopped() and not self.task and not self.saving
                    and self.mode() == 'playing ' + code
                    and self.disk_status() == f'disk {code} {pid} {side}')

        if self.flipping or time.monotonic() < self.flip_after or not ready():
            return False
        self.flipping = True
        try:
            active_code, path = await asyncio.wait_for(identify('famicom'), 2)
            if active_code != code or path.suffix != '.fds' or not ready():
                return False
            # MapperFDS waits 2,978,000 CPU cycles (1.66 s NTSC, 1.68 s Dendy).
            self.flip_after = time.monotonic() + 1.7
            await pause.flip_disk(pid)
            self.disk_side = 'B' if side == 'A' else 'A'
            return True
        except Exception as error:
            print('Classic Mini FDS input failed:', repr(error), flush=True)
            return False
        finally:
            self.flipping = False

    def reset(self, model, changed, failed):
        if self.task or self.saving or self.paused or model not in ('nes', 'famicom') or read(CORE) != 'NES':
            return
        if not pause.supported():
            failed('suspend')
            return
        try:
            self.block_input()
        except OSError:
            failed('suspend')
            return
        self.cancelled = False
        self.task = asyncio.create_task(self.return_to_menu(model, changed, failed))

    async def return_to_menu(self, model, changed, failed):
        started = time.monotonic()
        path = pid = None
        try:
            self.code, path = await asyncio.wait_for(identify(model), 2)
            if self.stopped():
                return
            pid = pause.session_pid()
            if not pid:
                raise RuntimeError('Classic Mini NES session ended before Reset')
            publish(self.marker, f'{pid} {os.getpid()}\n')
            await pause.set_paused(True)
            seconds = self.clock.freeze(pid, self.code)
            # Pause takes effect in vblank. Wait for a complete replay frame.
            await asyncio.sleep(.065)
            png = await suspend.grab_frame()
            if self.stopped() or pause.session_pid() != pid:
                return
            # MiniBlack also masks the scaler used for the floating card.
            await pause.set_black(True)
            if self.stopped() or pause.session_pid() != pid:
                return
            point = suspend.Point(model, self.code, seconds, b'', png)
            self.pause_pid = pid
            self.paused = self.point = point
            self.registered = None
            print('Classic Mini paused', self.code, pid, 'PNG', len(png),
                  round(time.monotonic() - started, 3), flush=True)
        except Exception as error:
            print('Classic Mini Reset failed:', repr(error), flush=True)
            if not self.stopped():
                failed('suspend')
        finally:
            try:
                if pid and not self.paused:
                    await self.release_pause(pid)
                    self.marker.unlink(missing_ok=True)
                if self.stopped() and path:
                    await self.exit_if_active(path)
            finally:
                self.finish(changed)

    async def save(self, model, code, index, expected, notify):
        point = self.point
        if (not point or (model, code) != (point.model, point.code)
                or self.saving or self.task or not self.held() or self.stopped()):
            return 'save'
        self.saving = True
        try:
            path = resolve(model, code)
            if not await asyncio.wait_for(active_rom(path), 2) or not self.held():
                return 'save'
            # No Alt+Fn or disk write on Reset. Only a confirmed A in the
            # slots panel may transfer the paused hardware state to disk.
            data, slot = await suspend.save_state(path)
            try:
                if self.point is not point or not self.held() or self.stopped():
                    return 'save'
                saved = suspend.Point(model, code, point.seconds, data, point.png)
                revision = await asyncio.to_thread(slots.save, saved, index, expected)
            finally:
                suspend.remove_own(slot, data)
            if self.point is point:
                self.registered = index, revision
                self.point = None
                notify(slots.packet(model, code).encode('ascii'))
            print('Classic Mini saved', code, 'position', index + 1, flush=True)
        except Exception as error:
            print('Classic Mini save failed:', repr(error), flush=True)
            return 'full' if isinstance(error, suspend.NoSlot) else 'save'
        finally:
            self.saving = False

    async def edit(self, action, model, code, index, expected, dest, other, notify):
        if self.saving or self.task or self.stopped() or self.mode() != 'menu':
            return 'edit'
        self.saving = True
        try:
            resolve(model, code)
            changes = await asyncio.to_thread(slots.edit, action, model, code, index,
                                              expected, dest, other)
            if self.registered and self.code == code:
                self.registered = changes.get(self.registered[1], self.registered)
            notify(slots.packet(model, code).encode('ascii'))
        except (OSError, ValueError, KeyError) as error:
            print('Classic Mini slot edit failed:', repr(error), flush=True)
            return 'edit'
        finally:
            self.saving = False

    def request(self, message, model, changed, failed):
        if not isinstance(message, str):
            return 'unavailable'
        match = re.fullmatch(r'(launch|resume) (nes|famicom) (CLV-P-[A-Z0-9]{5})'
                             r'(?: ([0-3]) ([a-f0-9]{16}))?(?: (rgb|rf|av))?', message)
        if not match:
            return 'unavailable'
        action, console, code, index, expected, display = match.groups()
        if console != model:
            return 'not-ready'
        try:
            dendy = model == 'famicom' and nes_pal.region(slots.POINTS.parent, model) == 'dendy'
        except OSError:
            return 'unavailable'
        # Older tablets still send their Japanese preference after another
        # tablet selects Dendy. Never apply that preference to the Junior.
        display = 'av' if dendy else (display or 'rgb')
        if not dendy and display not in ('rgb', 'av' if model == 'nes' else 'rf'):
            return 'unavailable'
        if self.saving or self.task or self.mode() != 'menu':
            return 'busy'
        point = None
        direct = False
        if action == 'resume':
            if index is None:
                # START on the floating card uses the actual paused machine.
                # A changed display option applies to the next full launch.
                if not self.held() or not self.point or (self.point.model, self.point.code) != (model, code):
                    return 'resume'
                point, direct, display = self.point, True, self.display
            else:
                try:
                    point = slots.load(model, code, int(index), expected)
                except (OSError, ValueError):
                    return 'resume'
                direct = (self.held() and self.code == code and display == self.display
                          and self.registered == (int(index), expected))
        elif index is not None:
            return 'unavailable'
        try:
            path = resolve(model, code)
            self.block_input()
        except (OSError, KeyError, TypeError, ValueError):
            return 'unavailable'
        self.cancelled = False
        self.pending = code
        changed()
        self.task = asyncio.create_task(self.start(path, changed, failed, point, display, direct))

    async def exit_if_active(self, path):
        if read(CORE) == 'NES' and await asyncio.wait_for(active_rom(path), 2):
            await asyncio.to_thread(self.exit_game)

    async def load(self, path, point, display):
        async with cartridge(path, self.pending):
            if self.stopped():
                raise RuntimeError('Mini disconnected before launch')
            await load_game(path, point, display)

    async def start(self, path, changed, failed, point, display, direct):
        try:
            if self.stopped():
                return
            if direct:
                if not await asyncio.wait_for(active_rom(path), 2) or not self.held():
                    raise RuntimeError('Paused session changed before resume')
                await pause.set_black(False)
                if not self.held():
                    raise RuntimeError('Paused session changed while restoring picture')
                try:
                    await pause.set_paused(False)
                except (OSError, ValueError):
                    if self.held():
                        await pause.set_black(True)
                    raise
                self.clock.unfreeze(self.pause_pid)
                print('Classic Mini continued in place', self.pause_pid, flush=True)
            else:
                await asyncio.wait_for(self.load(path, point, display), timeout=LAUNCH_TIMEOUT)
                pid = pause.session_pid()
                self.clock.start(pid, self.pending, point.seconds if point else 0)
                self.disk_pid = self.disk_side = None
                if path.suffix == '.fds':
                    self.disk_pid = pid
                    # The 8-byte state header precedes 64-bit registers.
                    # MapperFDS stores the side in SSREG_INDEX_MAP2[24:23].
                    self.disk_side = 'B' if point and point.state[8 + 33 * 8 + 2] & 0x80 else 'A'
                    self.flip_after = 0
            if self.stopped():
                await self.exit_if_active(path)
                return
            self.discard()
            self.code = self.pending
            self.display = display
            print('Classic Mini playing', self.code, display, path.name, flush=True)
        except Exception as error:
            print('Classic Mini launch failed:', repr(error), flush=True)
            if not self.held() and (point or self.stopped()):
                await self.exit_if_active(path)
            failed('full' if isinstance(error, suspend.NoSlot) else 'resume' if point else 'failed')
        finally:
            self.finish(changed)

