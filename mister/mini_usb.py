"""Read verified games and artwork over the Mini's private USB network."""
from contextlib import contextmanager
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile

if __package__:
    from . import import_games as stock, nes_library, nes_pal
else:
    import import_games as stock, nes_library, nes_pal


RAM = Path('/tmp/famicom-usb-bridge/rom')
FDS_VIEW = stock.ROOT / 'USB' / 'famicom'
EXTRAS = '/var/lib/classic-mini'
WORLD = 'Super Mario Bros. (World).nes'
WORLD_SHA = '0b3d9e1f01ed1668205bab34d6c82b0e281456e137352e4f36a9b2cfa3b66dea'


def entry(model, code, pal, lib=stock.LIB):
    library = nes_library.current(lib, model)
    if library is not None:
        return library.entry(code, pal)
    if model == 'nes' and nes_pal.extra(code):
        region = 'eu' if pal else 'us'
        item = nes_pal.collection(lib).get('games', {}).get(code, {}).get(region)
        if not item or not re.fullmatch(r'[A-Za-z0-9 .()_-]+', item['label']):
            raise ValueError('Unknown collection game')
        name = f"{code} - {item['label']}.nes"
        return name, f'{EXTRAS}/nes/{code}-{region}.nes', item['sha256']
    if model not in stock.MODELS or not code.startswith('CLV-P-') or code[6:] not in stock.MODELS[model][2]:
        raise ValueError('Unknown Mini game')
    european = pal and code[6:] in nes_pal.EUROPE
    manifest = nes_pal.MANIFEST if european else model + '.json'
    item = json.loads((lib / manifest).read_text())[code]
    name = item['file']
    disk = code[6:] in stock.DISKS
    ext = 'fds' if disk else 'nes'
    if not re.fullmatch(code + r' - [a-zA-Z0-9 .()_-]+\.' + ext, name):
        raise ValueError('Invalid Mini entry')
    if european:
        return name, f'{EXTRAS}/nes/{code}.nes', item['sha256']
    if code in ('CLV-P-NAAAE', 'CLV-P-HAAAJ'):
        return WORLD, f'{EXTRAS}/{model}/world.nes', WORLD_SHA
    source = code + ('.qd' if disk else '.nes')
    return name, f'{stock.GAMES}/{code}/{source}', item['sha256']


def session(model):
    if __package__:
        from . import classic_mini as mini
    else:
        import classic_mini as mini
    worker, connected = mini.STATE.read_text().split()
    pid = int(mini.STATE.with_name('network.pid').read_text())
    if connected != model or not worker.isdecimal() or pid <= 0:
        raise RuntimeError('Mini not ready')
    return worker, pid


def transfer(model, command, data=b'', timeout=5, *, owner=None):
    # tablet.py has worker threads. Enter setns in a fresh interpreter, never
    # in the server or a preexec_fn of a multithreaded process.
    if __package__:
        from . import classic_mini as mini
    else:
        import classic_mini as mini
    board = stock.MODELS[model][0]
    guard = f'set -e; test "$(cat /etc/clover/boardtype)" = {board}; '
    before = session(model)
    if owner is not None and before != owner:
        raise RuntimeError('Mini reconnected before transfer')
    helper = Path(__file__).with_name('usb_net.py')
    args = [sys.executable, '-B', '-S', str(helper), str(before[1]), *mini.SSH, guard + command]
    result = subprocess.check_output(args, input=data, timeout=timeout)
    if session(model) != before:
        raise RuntimeError('Mini reconnected during transfer')
    return result


def disk_image(raw):
    if len(raw) == 131016 and raw.startswith(b'FDS\x1a\x02'):
        raw = raw[16:]
    if len(raw) != 131000:
        raise ValueError('Expected two disk sides')
    for pos in (0, 65500):
        side = raw[pos:pos + 65500]
        if not side.startswith(b'\x01*NINTENDO-HVC*') or side[56] != 2 or not side[57]:
            raise ValueError('Invalid disk side')
        cursor = 58
        for _ in range(side[57]):
            if side[cursor:cursor + 1] != b'\x03' or side[cursor + 16:cursor + 17] != b'\x04':
                raise ValueError('Invalid disk block')
            cursor += 17 + int.from_bytes(side[cursor + 13:cursor + 15], 'little')
        if cursor > len(side):
            raise ValueError('Truncated disk side')
    return raw


def read_game(model, code, pal, lib=stock.LIB, *, use_database=False):
    games = nes_library.current(lib, model)
    if use_database:
        if __package__:
            from . import nes_database
        else:
            import nes_database
        owner = session(model)
        games = nes_database.read(model)
        active = nes_library.current(lib, model)
        if active is not None and (not isinstance(games, nes_library.Library) or games.get(code) != active.get(code)):
            raise ValueError('NES catalogue changed, refresh the menu')
    if isinstance(games, nes_library.Library):
        name, source, digest = games.entry(code, pal)
    else:
        name, source, digest = entry(model, code, pal, lib)
        if games is not None:
            if code not in games or games[code]['hidden']:
                raise ValueError('Game unavailable in NES catalogue')
            source = nes_database.source(games[code], 'rom', source, pal)
    raw = transfer(model, f'test -f {source} && test ! -L {source} && test "$(wc -c < {source})" -le 1048576 && cat {source}')
    if use_database and session(model) != owner:
        raise RuntimeError('NES reconnected during launch')
    if source.endswith('.qd'):
        data = stock.qd_to_fds(raw)
    elif source.endswith('.fds'):
        data = disk_image(raw)
    else:
        data = stock.cartridge(raw)
    if digest is not None and stock.sha(data) != digest:
        raise ValueError(f'Unexpected image for {name}')
    if not isinstance(games, nes_library.Library) and pal and code[6:] in nes_pal.SHARED and stock.sha(data[16:]) != nes_pal.SHARED[code[6:]]:
        raise ValueError('Unexpected multi-region cartridge')
    return data


def release_fds():
    source = RAM / 'famicom'
    if source.is_dir() and FDS_VIEW.is_dir() and source.samefile(FDS_VIEW):
        subprocess.run(['umount', '-l', str(FDS_VIEW)], check=True, timeout=2)


@contextmanager
def staged(path, data):
    # Zaparoo identifies .fds by the NES library root. Expose tmpfs there
    # only while loading, and never write through the SD card path.
    disk = path.suffix == '.fds'
    if disk and path.parent != FDS_VIEW:
        raise ValueError('Unexpected FDS path')
    source = RAM / 'famicom' / path.name if disk else path
    source.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if disk:
        release_fds()
        FDS_VIEW.mkdir(parents=True, exist_ok=True)
        if FDS_VIEW.is_symlink() or FDS_VIEW.is_mount() or any(FDS_VIEW.iterdir()):
            raise OSError('FDS mount point is in use')
    out = source.open('xb')
    try:
        with out:
            out.write(data)
        if disk:
            subprocess.run(['mount', '--bind', str(source.parent), str(FDS_VIEW)], check=True, timeout=2)
            if not source.samefile(path):
                raise OSError('FDS image is not visible')
        yield
    finally:
        source.unlink(missing_ok=True)
        if disk:
            release_fds()


def clean_ram():
    # Recover only our dedicated tmpfs files after an unclean server exit.
    release_fds()
    for model in stock.MODELS:
        for path in (RAM / model).glob('*'):
            if path.name == WORLD or re.fullmatch(r'CLV-P-[A-Z]{5} - .+\.(nes|fds)', path.name):
                path.unlink()


def install_extras(model, games=stock.ROOT.parent, lib=stock.LIB):
    """Provision World and optional PAL versions without overwriting existing games."""
    images = {'world.nes': (games / WORLD).read_bytes()}
    if stock.sha(images['world.nes']) != WORLD_SHA:
        raise ValueError('Unexpected World version')
    if model == 'nes' and (lib / nes_pal.MANIFEST).exists():
        for key in nes_pal.EUROPE:
            code = 'CLV-P-' + key
            name, _, digest = entry(model, code, True, lib)
            data = (games / 'Classic Mini' / nes_pal.FOLDER / name).read_bytes()
            if stock.sha(stock.cartridge(data)) != digest:
                raise ValueError(name)
            images[code + '.nes'] = data
    upload(model, images)
    print(f'{len(images)} extra releases verified on Mini')


def upload(model, images):
    if not images or any(not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*', name) for name in images):
        raise ValueError('Unsafe upload name')
    sums = ''.join(f'{stock.sha(data)}  {name}\n' for name, data in images.items())
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode='w') as bundle:
        for name, data in images.items():
            item = tarfile.TarInfo(name)
            item.size = len(data)
            bundle.addfile(item, io.BytesIO(data))
    # Extract into private staging. Hard links never replace a different file.
    command = f"""umask 077
mkdir -p {EXTRAS}/{model}
cd {EXTRAS}/{model}
temp=$(mktemp -d .upload.XXXXXX)
cd "$temp"
tar xf -
printf '%s' '{sums}' | sha256sum -c - >/dev/null
for file in *; do
    if test -e "../$file"; then cmp "$file" "../$file"; else ln "$file" "../$file"; fi
    unlink "$file"
done
cd ..
rmdir "$temp"
sync"""
    transfer(model, command, archive.getvalue(), timeout=120)
