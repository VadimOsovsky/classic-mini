"""Copy the stock catalogue from an attached Mini to MiSTer. Run on MiSTer only."""
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import tarfile

ROOT = Path('/media/fat/games/NES/Classic Mini')
LIB = Path('/media/fat/linux/classic-mini')
GAMES = '/var/squashfs/usr/share/games/nes/kachikachi'
NAMES = {
    'HAAAJ': 'Super Mario Bros.', 'HAACJ': 'Super Mario Bros. 3',
    'HAADJ': 'Super Mario USA', 'HAAEJ': 'Donkey Kong', 'HAAHJ': 'Excitebike',
    'HAAMJ': 'Mario Open Golf', 'HAANJ': 'Zelda no Densetsu', 'HAAPJ': 'Hoshi no Kirby',
    'HAAQJ': 'Metroid', 'HAARJ': 'Balloon Fight', 'HAASJ': 'Link no Bouken',
    'HAAUJ': 'Ice Climber', 'HAAWJ': 'Mario Bros.', 'HAAXJ': 'Dr. Mario',
    'HABBJ': 'Rockman 2', 'HABCJ': 'Makaimura', 'HABLJ': 'Final Fantasy III',
    'HABMJ': 'Pac-Man', 'HABNJ': 'Galaga', 'HABQJ': 'Akumajou Dracula',
    'HABRJ': 'Gradius', 'HABVJ': 'Super Contra', 'HACAJ': 'Yie Ar Kung-Fu',
    'HACBJ': 'Ninja Ryuukenden', 'HACCJ': 'Solomon no Kagi', 'HACEJ': 'Tsuppari Oozumou',
    'HACHJ': 'Double Dragon II', 'HACJJ': 'Downtown Nekketsu Monogatari',
    'HACLJ': 'Downtown Nekketsu Koushinkyoku', 'HACPJ': 'Atlantis no Nazo',
}


def qd_to_fds(data):
    """QD stores two extra bytes after each disk block. FDS omits them."""
    if len(data) != 2 * 65536:
        raise ValueError('Expected a two-sided Quick Disk')
    output = bytearray()
    for start in range(0, len(data), 65536):
        side = data[start:start + 65536]
        cursor = 0

        def block(kind, size):
            nonlocal cursor
            end = cursor + size
            if end + 2 > len(side) or side[cursor] != kind:
                raise ValueError(f'Bad disk block at {cursor}')
            payload = side[cursor:end]
            cursor = end + 2
            return payload

        result = bytearray(block(1, 56))
        if result[1:15] != b'*NINTENDO-HVC*':
            raise ValueError('Unexpected disk signature')
        count = block(2, 2)
        result += count
        for _ in range(count[1]):
            header = block(3, 16)
            result += header
            result += block(4, 1 + int.from_bytes(header[13:15], 'little'))
        if any(side[cursor:]) or len(result) > 65500:
            raise ValueError('Unexpected additional disk data')
        output += result.ljust(65500, b'\0')
    return bytes(output)


def cartridge(data):
    if data[32:40] == b'WUP-FAGJ' and data[48:52] == b'NES\x00':
        start = int.from_bytes(data[8:12], 'little')
        end = int.from_bytes(data[12:16], 'little')
        if (start, end, len(data)) != (48, 41024, 41072):
            raise ValueError('Unknown Excitebike wrapper')
        data = b'NES\x1a' + data[start + 4:end]
    if len(data) < 16 or data[:4] != b'NES\x1a':
        raise ValueError('Not an iNES file')
    size = 16 + 16384 * data[4] + 8192 * data[5] + (512 if data[6] & 4 else 0)
    if size != len(data):
        raise ValueError('Invalid cartridge length')
    return data


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_console():
    import classic_mini as mini
    pid = int(mini.STATE.with_name('network.pid').read_text())
    if not mini.STATE.read_text().endswith(' famicom\n'):
        raise RuntimeError('Famicom not connected')
    paths = []
    for key in NAMES:
        ext = 'qd' if key in {'HAANJ', 'HAAQJ', 'HAASJ', 'HABQJ'} else 'nes'
        paths.append(f'CLV-P-{key}/CLV-P-{key}.{ext}')

    def run(command):
        guard = f'set -e; test "$(cat /etc/clover/boardtype)" = dp-hvc; cd {GAMES}; '
        return subprocess.check_output(mini.SSH + [guard + command + ' ' + ' '.join(paths)],
                                       preexec_fn=lambda: mini.enter_usb(pid), timeout=60)

    sums = {name: digest for digest, name in (line.split() for line in run('sha256sum').decode().splitlines())}
    with tarfile.open(fileobj=io.BytesIO(run('tar cf -')), mode='r:') as archive:
        if set(archive.getnames()) != set(paths) or len(archive.getmembers()) != len(paths):
            raise ValueError('Unexpected game list')
        files = {}
        for member in archive:
            if not member.isfile() or not 16 <= member.size <= 2**20:
                raise ValueError(member.name)
            data = archive.extractfile(member).read()
            if sha(data) != sums[member.name]:
                raise ValueError('Transfer failed ' + member.name)
            files[Path(member.name).name] = data
    return files


def install(files, root=ROOT, lib=LIB):
    targets = {}
    manifest = {}
    for name, raw in files.items():
        code, ext = name.rsplit('.', 1)
        if not re.fullmatch(r'CLV-P-H[A-Z]{3}J', code) or ext not in ('qd', 'nes'):
            raise ValueError(name)
        disk = ext == 'qd'
        data = qd_to_fds(raw) if disk else cartridge(raw)
        output = code + ' - ' + NAMES[code[6:]] + ('.fds' if disk else '.nes')
        targets[root / 'Famicom' / output] = data
        # Unchanged cartridge files are already byte-for-byte copies.
        if raw != data:
            targets[lib / 'originals' / 'famicom' / name] = raw
        manifest[code] = dict(file=output, source=name, original=sha(raw), sha256=sha(data))
    if set(manifest) != {'CLV-P-' + k for k in NAMES} or len(manifest) != 30:
        raise ValueError('Incomplete stock collection')
    targets[lib / 'famicom.json'] = (json.dumps(manifest, indent=2, sort_keys=True) + '\n').encode()
    for file, data in targets.items():
        if file.exists() and file.read_bytes() != data:
            raise FileExistsError(file)
    for file, data in targets.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        if not file.exists():
            with file.open('xb') as out:
                out.write(data)
        if sha(file.read_bytes()) != sha(data):
            raise IOError(file)
    print(f'{len(manifest)} games verified, {len(targets) - 31} original containers preserved')


if __name__ == '__main__':
    install(read_console())

