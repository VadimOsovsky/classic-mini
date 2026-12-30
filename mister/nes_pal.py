"""Prepare the optional NES PAL catalogue from regional, headered NES 2.0 ZIPs."""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile

if __package__:
    from .import_games import LIB, NES_NAMES, cartridge
else:
    from import_games import LIB, NES_NAMES, cartridge

MANIFEST = 'nes-pal.json'
REGION = 'nes-region'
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


def region(lib=LIB):
    try:
        value = (lib / REGION).read_bytes().strip()
    except FileNotFoundError:
        return 'us'
    return 'eu' if value == b'eu' else 'us'


def select(value, lib=LIB):
    if value not in ('us', 'eu'):
        raise ValueError('Invalid NES region')
    if value == 'eu':
        entries = json.loads((lib / MANIFEST).read_text())
        if not isinstance(entries, dict) or not all('CLV-P-' + key in entries for key in EUROPE):
            raise ValueError('Incomplete PAL catalogue')
    temp = lib / (REGION + '.new')
    temp.write_text(value + '\n', encoding='ascii')
    temp.replace(lib / REGION)


def enabled(code, lib=LIB):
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
