"""Control Classic Mini NES pause and picture independently through Zaparoo Main."""
import asyncio
import os
from pathlib import Path
import re
import secrets
from xml.etree import ElementTree

if __package__:
    from . import kiosk
else:
    import kiosk

CORE = Path('/tmp/CORENAME')
PROC = Path('/proc')
STATE = Path('/tmp/zaparoo_input_state')
RBF = 'linux/classic-mini/core/NES'
TIMEOUT = 0.4
_lock = None


def _our_core(args):
    # Main normally passes the resolved RBF first, then an optional MGL.
    # Never let an MGL override an explicit path to a different RBF.
    if not args:
        return False
    if args[0] in (RBF + '.rbf', '/media/fat/' + RBF + '.rbf'):
        return True
    mgl = args[0] or (args[1] if len(args) > 1 else '')
    path = Path(mgl)
    if not path.is_absolute() or path.suffix.lower() != '.mgl' or not path.is_file():
        return False
    with path.open('rb') as file:
        xml = file.read(65537)
    if len(xml) > 65536 or b'<!' in xml:
        return False
    try:
        root = ElementTree.fromstring(xml)
    except (ElementTree.ParseError, LookupError):
        return False
    if root.tag != 'mistergamedescription' or len(root.findall('.//rbf')) != 1:
        return False
    return root.findtext('rbf', '').strip() in (RBF, '/media/fat/' + RBF, RBF + '.rbf',
                                               '/media/fat/' + RBF + '.rbf')


def _pid():
    version, pid, *commands = kiosk.CAPABILITIES.read_text().split()
    if version != '1' or 'input' not in commands or not re.fullmatch('[1-9][0-9]*', pid):
        raise ValueError('Main does not advertise Zaparoo input')
    main = PROC / pid
    if (main / 'comm').read_text().strip() != 'MiSTer_Zaparoo':
        raise ValueError('Stale Zaparoo Main PID')
    args = os.fsdecode((main / 'cmdline').read_bytes()).split('\0')
    if (Path(args[0]).name != 'MiSTer_Zaparoo' or not _our_core(args[1:])
            or CORE.read_text().strip() != 'NES'):
        raise ValueError('Classic Mini NES core is not active')
    return pid


def supported() -> bool:
    """Check the running Main and core without sending input."""
    try:
        _pid()
        return True
    except (OSError, ValueError):
        return False


def session_pid():
    try:
        return _pid()
    except (OSError, ValueError):
        return None


async def _send(pid, button, action):
    nonce = secrets.token_hex(12)
    if _pid() != pid:
        raise ValueError(f'Main changed before {button} command')
    kiosk.send_command(f'zaparoo_input {nonce} 1 {action} core:{button}\n'.encode('ascii'))
    loop = asyncio.get_running_loop()
    deadline = loop.time() + TIMEOUT
    while True:
        try:
            reply = STATE.read_bytes().split()
        except FileNotFoundError:
            reply = []
        if len(reply) == 4 and reply[:2] == [b'1', pid.encode()] and reply[3] == nonce.encode():
            if reply[2] != b'ok':
                raise ValueError('Zaparoo input refused: ' + reply[2].decode('ascii', 'replace'))
            if _pid() != pid:
                raise ValueError(f'Main changed during {button} command')
            return
        if loop.time() >= deadline:
            raise TimeoutError(f'No confirmation of {button} {action}')
        await asyncio.sleep(.01)


async def set_paused(on: bool):
    """Freeze or resume the game without changing the picture control."""
    await _set_input('MiniPause', on)


async def set_black(on: bool):
    """Hide or show the game without changing pause or audio."""
    await _set_input('MiniBlack', on)


def _input_lock():
    global _lock
    # Main publishes only its most recent reply. Create the serializer inside
    # the running event loop for Python 3.9.
    if _lock is None:
        _lock = asyncio.Lock()
    return _lock


async def flip_disk(pid):
    # Main releases a tap itself, even if the tablet disconnects. Never retry
    # a missing acknowledgement: a second tap could undo the first one.
    async with _input_lock():
        await _send(pid, 'FDS', 'tap')


async def _set_input(button, on):
    """Return once Main acknowledges this input, or raise on failure."""
    if type(on) is not bool:
        raise ValueError(f'Expected boolean {button} state')
    pid = _pid()
    async with _input_lock():
        try:
            await _send(pid, button, 'down' if on else 'up')
        except (OSError, ValueError, asyncio.CancelledError) as error:
            # A missing acknowledgement can mean a successful press. Retry
            # only this key's release, never all player input or another PID.
            try:
                await _send(pid, button, 'up')
            except (OSError, ValueError):
                pass
            else:
                if not on and not isinstance(error, asyncio.CancelledError):
                    return
            raise
