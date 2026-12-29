"""Temporary NES state and still. Only use unoccupied MiSTer save slots."""
import asyncio
import base64
from contextlib import contextmanager
from dataclasses import dataclass
import os
from pathlib import Path
import secrets
import struct

if __package__:
    from . import kiosk
else:
    import kiosk

SAVES = Path('/media/fat/savestates/NES')
SHOTS = Path('/media/fat/screenshots')
MAX_FRAME = 1024 * 1024


class NoSlot(Exception):
    pass


def free_slot(rom):
    # Main falls back to the unnumbered legacy file for the first slot.
    for number in range(4, 0, -1):
        path = SAVES / f'{rom.stem}_{number}.ss'
        if number == 1 and os.path.lexists(SAVES / (rom.stem + '.ss')):
            continue
        if not os.path.lexists(path):
            return number, path
    raise NoSlot('All four slots are in use')


def complete_state(path):
    try:
        with path.open('rb') as f:
            header = f.read(8)
            if len(header) != 8:
                return None
            counter, words = struct.unpack('<II', header)
            if counter == 0xffffffff or not 0 < words <= 2**20:
                return None
            if os.fstat(f.fileno()).st_size != (words + 2) * 4:
                return None
            body = f.read(words * 4)
            if len(body) == words * 4:
                return header + body
    except FileNotFoundError:
        pass
    return None


def remove_own(path, data):
    try:
        if path.stat().st_size == len(data) and path.read_bytes() == data:
            path.unlink()
    except FileNotFoundError:
        pass


def keyboard():
    from websockets.legacy.client import connect
    return connect('ws://127.0.0.1:8182/api/ws', open_timeout=2, close_timeout=1)


async def restore(number):
    # F1-F4. The caller has seen Main read the staged slot on core load.
    async with keyboard() as ws:
        await ws.send('kbdRaw:' + str(58 + number))


async def screenshot(shot):
    for _ in range(50):
        try:
            if 0 < shot.stat().st_size <= MAX_FRAME:
                png = shot.read_bytes()
                if png.startswith(b'\x89PNG\r\n\x1a\n') and png.endswith(b'IEND\xaeB\x60\x82'):
                    shot.unlink()
                    return png
        except FileNotFoundError:
            pass
        await asyncio.sleep(.025)
    print('Classic Mini screenshot unavailable', flush=True)
    return b''


@dataclass
class Point:
    model: str
    code: str
    seconds: int
    state: bytes
    png: bytes

    def packet(self):
        image = base64.b64encode(self.png).decode('ascii') if self.png else '-'
        return f'point {self.code} {self.seconds} {image}'

    @contextmanager
    def stage(self, rom):
        number, path = free_slot(rom)
        # Re-evaluate the slots on resume. The original slot may now belong
        # to a manual save. Never truncate a file or remove a changed file.
        with path.open('xb') as f:
            f.write(self.state)
        try:
            yield number, path
        finally:
            remove_own(path, self.state)



async def grab_frame():
    shot = SHOTS / ('classicmini_' + secrets.token_hex(12) + '.png')
    if shot.exists():
        raise FileExistsError(shot)
    kiosk.send_command(f'screenshot {shot.name}\n'.encode('ascii'))
    png = await screenshot(shot)
    if not png:
        raise TimeoutError('No frame from the NES scaler')
    return png


async def save_state(rom):
    """Only invoked after the player confirms a Classic Mini position."""
    number, path = free_slot(rom)
    async with keyboard() as ws:
        if free_slot(rom) != (number, path):
            raise NoSlot('Slot changed during save')
        try:
            await ws.send('kbdRawDown:56')  # Left Alt
            await ws.send('kbdRaw:' + str(58 + number))
        finally:
            await ws.send('kbdRawUp:56')
    for _ in range(140):
        state = complete_state(path)
        if state:
            return state, path
        await asyncio.sleep(.025)
    raise TimeoutError('No complete save from NES')

