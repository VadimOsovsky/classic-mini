"""Four Classic Mini points per game, independent of MiSTer's own save slots."""
import base64
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import struct
from tempfile import NamedTemporaryFile
import threading

if __package__:
    from . import nes_pal, suspend
else:
    import nes_pal, suspend

POINTS = Path('/media/fat/linux/classic-mini/points')
# Version, random revision, elapsed seconds, PNG and state sizes, state digest.
# Followed by the directory entry checksum, PNG and finally the much larger state.
_HEADER = struct.Struct('<4s8sIII32s')
_MAX_STATE = (2**20 + 2) * 4
_lock = threading.Lock()


def _path(model, code, index):
    if (model not in ('nes', 'famicom') or not isinstance(code, str)
            or not re.fullmatch(r'CLV-P-[A-Z0-9]{5}', code)
            or type(index) is not int or not 0 <= index < 4):
        raise ValueError('Invalid Classic Mini slot')
    prefix = model
    if model == 'nes' and nes_pal.enabled(code, POINTS.parent):
        prefix = 'nes-pal'
    elif model == 'famicom' and nes_pal.region(POINTS.parent, model) == 'dendy':
        prefix = 'famicom-dendy'
    return POINTS / f'{prefix}-{code}-{index}.point'


def _check_state(state):
    if not isinstance(state, bytes) or not 12 <= len(state) <= _MAX_STATE:
        raise ValueError('Invalid state size')
    counter, words = struct.unpack_from('<II', state)
    if counter == 0xffffffff or (words + 2) * 4 != len(state):
        raise ValueError('Incomplete state')


def _check_png(png):
    if (not isinstance(png, bytes) or len(png) > suspend.MAX_FRAME or
            (png and not (png.startswith(b'\x89PNG\r\n\x1a\n') and png.endswith(b'IEND\xaeB\x60\x82')))):
        raise ValueError('Invalid frame')


def _checksum(path, header, png):
    # Bind the point to the exact game, console and slot, even if renamed.
    digest = hashlib.sha256(path.name.encode('ascii') + header)
    digest.update(png)
    return digest.digest()


def _read(path, full=False):
    if path.is_symlink():
        raise ValueError('Invalid point path')
    try:
        file = path.open('rb', buffering=0)
    except FileNotFoundError:
        return None
    with file:
        header = file.read(_HEADER.size)
        if len(header) != _HEADER.size:
            raise ValueError('Incomplete point header')
        version, revision, seconds, size, length, digest = _HEADER.unpack(header)
        if (version not in (b'CMP1', b'CML1') or size > suspend.MAX_FRAME or not 12 <= length <= _MAX_STATE
                or length % 4 or os.fstat(file.fileno()).st_size != len(header) + 32 + size + length):
            raise ValueError('Invalid point layout')
        checksum = file.read(32)
        png = file.read(size)
        if len(png) != size or checksum != _checksum(path, header, png):
            raise ValueError('Damaged point metadata')
        _check_png(png)
        state = None
        if full:
            state = file.read(length)
            _check_state(state)
            if hashlib.sha256(state).digest() != digest:
                raise ValueError('Damaged state')
        return revision.hex(), seconds, png, state, version == b'CML1'


def packet(model, code) -> str:
    with _lock:
        return _packet(model, code)


def masks(model):
    """Send every card's occupancy without sending thumbnails or NES state."""
    if model not in ('nes', 'famicom'):
        raise ValueError('Invalid model')
    result = {}
    with _lock:
        for path in POINTS.glob(model + '-*.point'):
            match = re.fullmatch(model + r'-(?:pal-|dendy-)?(CLV-P-[A-Z0-9]{5})-([0-3])\.point', path.name)
            if not match or path.is_symlink():
                continue
            code, index = match.groups()
            if path != _path(model, code, int(index)):
                continue
            with path.open('rb') as f:
                marker = f.read(4)
            if marker in (b'CMP1', b'CML1'):
                bit = 16 if marker == b'CML1' else 1
                result[code] = result.get(code, 0) | (bit << int(index))
    return 'masks ' + json.dumps(result, separators=(',', ':'))


def _packet(model, code):
    entries = []
    for index in range(4):
        record = _read(_path(model, code, index))
        if record is None:
            entries.append(None)
        else:
            revision, seconds, png, _, locked = record
            image = base64.b64encode(png).decode('ascii') if png else '-'
            entries.append(dict(id=revision, image=image, seconds=seconds))
            if locked:
                entries[-1]['locked'] = True
    return f'slots {code} ' + json.dumps(entries, separators=(',', ':'))


@contextmanager
def _writing():
    # Serialize the comparison and rename, including across service restarts.
    with _lock:
        POINTS.mkdir(parents=True, exist_ok=True)
        if os.name != 'posix':
            _recover()
            yield
            return
        import fcntl
        fd = os.open(POINTS, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            _recover()
            yield
            os.fsync(fd)
        finally:
            os.close(fd)


def save(point: suspend.Point, index, expected) -> str:
    path = _path(point.model, point.code, index)
    seconds, png, state = point.seconds, point.png, point.state
    if type(seconds) is not int or not 0 <= seconds <= 0xffffffff:
        raise ValueError('Invalid play time')
    _check_png(png)
    _check_state(state)
    with _writing():
        current = _read(path, full=True)
        if expected != (current[0] if current else '-') or (current and current[4]):
            raise ValueError('Slot changed')
        revision, temp = _prepare(path, seconds, png, state, False)
        try:
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)
    return revision


def _prepare(path, seconds, png, state, locked):
    revision = secrets.token_bytes(8)
    header = _HEADER.pack(b'CML1' if locked else b'CMP1', revision, seconds, len(png),
                          len(state), hashlib.sha256(state).digest())
    file = NamedTemporaryFile(dir=POINTS, prefix='.saving-', delete=False)
    temp = Path(file.name)
    try:
        with file:
            file.write(header)
            file.write(_checksum(path, header, png))
            file.write(png)
            file.write(state)
            file.flush()
            os.fsync(file.fileno())
    except BaseException:
        temp.unlink(missing_ok=True)
        raise
    return revision.hex(), temp


def _recover():
    # A swap cannot be committed with one rename. Replay the two prepared
    # replacements after power loss, checking both the old and new revisions.
    journal = POINTS / '.move'
    if not journal.exists():
        return
    model, code, steps = json.loads(journal.read_text())
    for index, before, after, name in steps:
        path = _path(model, code, index)
        current = _read(path)
        actual = current[0] if current else '-'
        if actual == after:
            continue
        if actual != before:
            raise ValueError('Unexpected slot during recovery')
        if after == '-':
            path.unlink()
        else:
            if not re.fullmatch(r'\.saving-[a-zA-Z0-9_-]+', name):
                raise ValueError('Bad staging file')
            os.replace(POINTS / name, path)
            if _read(path, full=True)[0] != after:
                raise ValueError('Bad staged revision')
    journal.unlink()


def recover():
    if (POINTS / '.move').exists():
        with _writing():
            pass


def edit(action, model, code, index, expected, dest=None, other=None):
    """Return old revision -> new position and revision for live resume."""
    src = _path(model, code, index)
    with _writing():
        a = _read(src, full=True)
        if not a or a[0] != expected:
            raise ValueError('Stale source')
        if action == 'delete':
            if a[4]:
                raise ValueError('Locked')
            # Keep a reversible copy outside the four visible positions.
            archive = POINTS / '.trash' / expected
            archive.mkdir(parents=True, exist_ok=False)
            src.rename(archive / src.name)
            return {expected: None}
        if action == 'lock':
            rev, temp = _prepare(src, a[1], a[2], a[3], not a[4])
            try:
                os.replace(temp, src)
            finally:
                temp.unlink(missing_ok=True)
            return {expected: (index, rev)}
        if action != 'move' or dest == index:
            raise ValueError('Invalid move')
        dst = _path(model, code, dest)
        b = _read(dst, full=True)
        if (b[0] if b else '-') != other:
            raise ValueError('Stale destination')
        rev, temp = _prepare(dst, *a[1:])
        changes = {expected: (dest, rev)}
        steps = [(dest, other, rev, temp.name)]
        temps = [temp]
        journal = POINTS / '.move'
        staging = POINTS / '.move.new'
        try:
            if b:
                rev, temp = _prepare(src, *b[1:])
                temps.append(temp)
                changes[other] = index, rev
                steps.append((index, expected, rev, temp.name))
            else:
                steps.append((index, expected, '-', ''))
            with staging.open('w') as f:
                json.dump([model, code, steps], f)
                f.flush()
                os.fsync(f.fileno())
            os.replace(staging, journal)
            _recover()
        finally:
            if not journal.exists():
                for temp in temps + [staging]:
                    temp.unlink(missing_ok=True)
        return changes


def load(model, code, index, expected) -> suspend.Point:
    current = _read(_path(model, code, index), full=True)
    if not current or expected != current[0]:
        raise ValueError('Missing or changed slot')
    _, seconds, png, state, _ = current
    return suspend.Point(model, code, seconds, state, png)
