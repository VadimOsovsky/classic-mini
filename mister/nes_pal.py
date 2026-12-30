"""Prepare the optional NES PAL catalogue from regional, headered NES 2.0 ZIPs."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import re
from pathlib import Path
import subprocess
import zipfile

if __package__:
    from . import nes_library
    from .import_games import LIB, NES_NAMES, cartridge
else:
    import nes_library
    from import_games import LIB, NES_NAMES, cartridge

MANIFEST = 'nes-pal.json'
REGION = 'nes-region'
REGIONS = {
    'nes': (REGION, 'us', 'eu'),
    'famicom': ('famicom-region', 'jp', 'dendy'),
}
COLLECTION = 'nes-extra.json'


def extra(code):
    return bool(re.fullmatch(r'CLV-P-NX[A-Z]{2}E', code))


def collection(lib=LIB):
    path = lib / COLLECTION
    return json.loads(path.read_text()) if path.exists() else {}


FOLDER = 'NES PAL'
EUROPE = {
    'NAAAE': 'Super Mario Bros. (Europe)',
    'NAACE': 'Super Mario Bros. 3 (Europe)',
    'NAADE': 'Super Mario Bros. 2 (Europe)',
    'NAAHE': 'Excitebike (Europe)',
    'NAANE': 'Legend of Zelda, The (Europe) (Rev 1)',
    'NAAPE': "Kirby's Adventure (Europe)",
    'NAAQE': 'Metroid (Europe)',
    'NAARE': 'Balloon Fight (Europe)',
    'NAASE': 'Zelda II - The Adventure of Link (Europe) (Rev 2)',
    'NAATE': 'Punch-Out!! (Europe)',
    'NAAWE': 'Mario Bros. (Europe) (PAL-MA-0)',
    'NAAXE': 'Dr. Mario (Europe)',
    'NAAZE': 'StarTropics (Europe)',
    'NABBE': 'Mega Man 2 (Europe)',
    'NABCE': "Ghost'n Goblins (Europe)",
    'NABKE': 'Bubble Bobble (Europe)',
    'NABME': 'Pac-Man (Europe)',
    'NABNE': 'Galaga (Europe)',
    'NABQE': 'Castlevania (Europe)',
    'NABRE': 'Gradius (Europe)',
    'NABVE': 'Probotector II - Return of the Evil Forces (Europe)',
    'NABXE': "Castlevania II - Simon's Quest (Europe)",
    'NACBE': 'Shadow Warriors - Ninja Gaiden (Europe)',
    'NACHE': 'Double Dragon II - The Revenge (Europe)',
}
# The Mini and the multi-region releases have identical PRG + CHR data.
# Reuse the installed cartridges after checking everything past the header.
SHARED = {
    'NAAEE': 'aa408f5a6b97c0d738e7e8b489a5617ad4a9ecdee2b05c4ee504210ce31b2825',
    'NAAFE': '950ebe68e7f74219b9e5e104200b03165d59c24264f02e32c12be967fd311ac2',
    'NAAUE': '002bb62441c1625051555109bce93ff2e2a2badb534a350b6d17ad0d7e7ef023',
    'NAAVE': 'ee8b884dec3b2c5c0b92e4d6aee61d6ee4191ecdcd7cd4c96733bf54ecbed962',
}


# Measured on the FPGA, PAL Budget TV at neutral settings. Each 24-bit RGB
# triple is the mean of the centre of a flat patch across both PAL line phases.
PAL_RGB = bytes.fromhex("""
    6A6A6A 002378 080C99 2D0099 4F0078 62003C 620000 4F1200 2D2A00 083D00 004800 004600 00393C 000000 000000 000000
    AEAEAE 0C53B4 3238DD 5E21DD 8515B4 9C1770 9C2621 863F00 5E5A00 337100 0C7D00 007B20 006B70 000000 000000 000000
    FFFFFF 69A8F6 8B90FF B27CFF D471F6 E873C2 E8807B D4963F B2AE1D 8BC21D 69CD3F 56CB7B 56BEC1 525252 000000 000000
    FFFFFF C7DEFA D3D5FF E2CEFF EFCAFA F6CBE8 F6CFCD EFD8B7 E2E0AB D3E8AB C7ECB7 C0EBCD BFE6E7 B9B9B9 000000 000000
""")
PALETTE_SLOT = Path('/media/fat/config/NES.f3')
PALETTE_DIR = Path('/tmp/famicom-usb-bridge')


def release_palette(slot=PALETTE_SLOT, directory=PALETTE_DIR):
    """Clean up only our own temporary view, including after a service restart."""
    selector = directory / 'nes-pal.f3'
    if selector.exists() and slot.exists() and selector.samefile(slot):
        subprocess.run(['umount', '-l', str(slot)], check=True, timeout=2)


@contextmanager
def palette_override(slot=PALETTE_SLOT, directory=PALETTE_DIR):
    """Preload Custom before Main opens the ROM, without writing the user's NES.f3."""
    directory.mkdir(exist_ok=True, parents=True)
    release_palette(slot, directory)
    palette = directory / 'nes-pal.pal'
    selector = directory / 'nes-pal.f3'
    palette.write_bytes(PAL_RGB)
    selector.write_bytes(bytes(palette).ljust(1024, b'\0'))
    # The target must exist. Delete only the empty placeholder we made.
    placeholder = None
    if not slot.exists():
        slot.touch(exist_ok=False)
        placeholder = slot.stat().st_ino
    try:
        subprocess.run(['mount', '--bind', str(selector), str(slot)], check=True, timeout=2)
        if not selector.samefile(slot):
            raise OSError('PAL palette selector is not visible')
        yield palette
    finally:
        release_palette(slot, directory)
        if placeholder is not None and slot.exists() and slot.stat().st_ino == placeholder and not slot.stat().st_size:
            slot.unlink()


def region(lib=LIB, model='nes'):
    filename, default, alternate = REGIONS[model]
    try:
        value = (lib / filename).read_bytes().strip()
    except FileNotFoundError:
        return default
    return alternate if value == alternate.encode('ascii') else default


def check_region(value, lib=LIB, model='nes'):
    _, default, alternate = REGIONS[model]
    if value not in (default, alternate):
        raise ValueError('Invalid console region')
    if value == 'eu' and nes_library.current(lib) is None:
        entries = json.loads((lib / MANIFEST).read_text())
        if not isinstance(entries, dict) or not all('CLV-P-' + key in entries for key in EUROPE):
            raise ValueError('Incomplete PAL catalogue')


def select(value, lib=LIB, model='nes'):
    check_region(value, lib, model)
    filename = REGIONS[model][0]
    temp = lib / (filename + '.new')
    temp.write_text(value + '\n', encoding='ascii')
    temp.replace(lib / filename)


def enabled(code, lib=LIB):
    library = nes_library.current(lib)
    if library is not None:
        return region(lib) == 'eu' and library.pal(code)
    if extra(code):
        return region(lib) == 'eu' and 'eu' in collection(lib).get('games', {}).get(code, {})
    return (code.startswith('CLV-P-N') and (code[6:] in EUROPE or code[6:] in SHARED)
            and region(lib) == 'eu')


def prepare(source, dest):
    entries = {}
    files = {}
    for key, title in EUROPE.items():
        code = 'CLV-P-' + key
        name = title + '.nes'
        with zipfile.ZipFile(source / (title + '.zip')) as archive:
            if archive.namelist() != [name] or archive.getinfo(name).file_size > 2**20:
                raise ValueError(f'Unexpected archive contents for {title}')
            data = cartridge(archive.read(name))
        if data[7] & 12 != 8 or data[12] & 3 != 1:
            raise ValueError(f'Expected a PAL NES 2.0 cartridge for {title}')
        label = title.split(' (Europe)')[0] if key in ('NABVE', 'NACBE') else NES_NAMES[key]
        filename = f'{code} - {label} (Europe).nes'
        files[dest / FOLDER / filename] = data
        entries[code] = dict(file=filename, source=name, sha256=hashlib.sha256(data).hexdigest())
    files[dest / MANIFEST] = (json.dumps(entries, indent=2, sort_keys=True) + '\n').encode()
    for path, data in files.items():
        if path.exists() and path.read_bytes() != data:
            raise FileExistsError(path)
    for path, data in files.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        if not path.exists():
            with path.open('xb') as f:
                f.write(data)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('dest', type=Path)
    args = parser.parse_args()
    prepare(args.source, args.dest)
